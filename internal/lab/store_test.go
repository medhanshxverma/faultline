package lab

import (
	"context"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestTaskAndBounds(t *testing.T) {
	for _, s := range []Spec{{Type: "shell", Max: 1}, {Type: "sha256", Max: 0}, {Type: "timing", Max: 1, Duration: 10001}} {
		if s.Validate() == nil {
			t.Fatal(s)
		}
	}
	c := Claim{Spec: Spec{Type: "sha256", Text: "abc"}}
	v, f := Execute(context.Background(), c)
	if f != "" || v != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" {
		t.Fatal(v, f)
	}
	for i := 1; i <= 8; i++ {
		for j := 0; j < 100; j++ {
			v := retryDelay(i, false)
			if v < 50 || v > 4000 || retryDelay(i, true) != 0 {
				t.Fatal(v)
			}
		}
	}
}
func isolated(t *testing.T) Store {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL required for PostgreSQL integration")
	}
	ctx := context.Background()
	root, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err = root.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close(); root.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE"); root.Close() })
	if err = Migrate(ctx, db, "../../migrations"); err != nil {
		t.Fatal(err)
	}
	return Store{db, 250 * time.Millisecond, 100}
}
func TestConcurrentClaimsAndIdempotency(t *testing.T) {
	s := isolated(t)
	s.Lease = 10 * time.Second
	ctx := context.Background()
	spec := Spec{Type: "sha256", Text: "abc", Max: 2}
	var wg sync.WaitGroup
	for i := 0; i < 30; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if _, err := s.Submit(ctx, fmt.Sprint(i%15), "", spec); err != nil {
				t.Error(err)
			}
		}(i)
	}
	wg.Wait()
	spec.Text = "different"
	if _, err := s.Submit(ctx, "0", "", spec); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	var ids sync.Map
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for {
				c, err := s.Claim(ctx, fmt.Sprint(i))
				if errors.Is(err, pgx.ErrNoRows) {
					return
				}
				if err != nil {
					t.Error(err)
					return
				}
				if _, dup := ids.LoadOrStore(c.ID, true); dup {
					t.Error("duplicate active claim")
				}
				if err = s.Finish(ctx, c, "ok", ""); err != nil {
					t.Error(err)
				}
			}
		}(i)
	}
	wg.Wait()
	var n int
	if err := s.DB.QueryRow(ctx, "SELECT count(*) FROM results").Scan(&n); err != nil || n != 15 {
		t.Fatal(n, err)
	}
}
func TestExpiredAndSupersededCompletion(t *testing.T) {
	s := isolated(t)
	ctx := context.Background()
	_, err := s.Submit(ctx, "case", "", Spec{Type: "timing", Max: 2, Immediate: true})
	if err != nil {
		t.Fatal(err)
	}
	old, err := s.Claim(ctx, "worker-a")
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(s.Lease + 30*time.Millisecond)
	if !errors.Is(s.Renew(ctx, old), ErrFence) || !errors.Is(s.Finish(ctx, old, "late", ""), ErrFence) {
		t.Fatal("expired lease accepted")
	}
	if err = s.Reap(ctx); err != nil {
		t.Fatal(err)
	}
	next, err := s.Claim(ctx, "worker-b")
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Finish(ctx, old, "overwritten", ""); !errors.Is(err, ErrFence) {
		t.Fatal(err)
	}
	if err = s.Finish(ctx, next, "valid", ""); err != nil {
		t.Fatal(err)
	}
	if err = s.Finish(ctx, next, "duplicate", ""); !errors.Is(err, ErrFence) {
		t.Fatal(err)
	}
	var n int
	s.DB.QueryRow(ctx, "SELECT count(*) FROM results WHERE outcome='valid'").Scan(&n)
	if n != 1 {
		t.Fatal("incorrect sink")
	}
}
func TestDeadLetterPriorityAndCapacity(t *testing.T) {
	s := isolated(t)
	s.Limit = 2
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		_, err := s.Submit(ctx, fmt.Sprint(i), "", Spec{Type: "permanent", Priority: i, Max: 1})
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Submit(ctx, "full", "", Spec{Type: "timing", Max: 1}); !errors.Is(err, ErrCapacity) {
		t.Fatal(err)
	}
	c, err := s.Claim(ctx, "worker-a")
	if err != nil || c.Spec.Priority != 1 {
		t.Fatal(c, err)
	}
	if err = s.Finish(ctx, c, "", "permanent application error"); err != nil {
		t.Fatal(err)
	}
	var state string
	if err = s.DB.QueryRow(ctx, "SELECT status FROM jobs WHERE id=$1", c.ID).Scan(&state); err != nil || state != "dead_lettered" {
		t.Fatal(state, err)
	}
	if _, err = s.DB.Exec(ctx, "UPDATE jobs SET status='queued' WHERE id=$1", c.ID); err == nil {
		t.Fatal("invalid transition accepted")
	}
}

func TestFencingAfterLockWait(t *testing.T) {
	s := isolated(t)
	ctx := context.Background()
	_, err := s.Submit(ctx, "lock", "", Spec{Type: "timing", Max: 2})
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.Claim(ctx, "worker-a")
	if err != nil {
		t.Fatal(err)
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT id FROM jobs WHERE id=$1 FOR UPDATE", c.ID); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- s.Finish(ctx, c, "late", "") }()
	time.Sleep(s.Lease + 50*time.Millisecond)
	if err = tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err = <-done; !errors.Is(err, ErrFence) {
		t.Fatalf("expired while awaiting row lock: %v", err)
	}
	var n int
	if err = s.DB.QueryRow(ctx, "SELECT count(*) FROM results").Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
}
