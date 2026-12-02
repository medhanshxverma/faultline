// Command probe observes a private Faultline trial cluster created by reliability_v2.py.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"faultline/internal/lab"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func precommit(ctx context.Context, db *pgxpool.Pool, run string) error {
	// The worker has already committed its claim before this lock can succeed.
	// Restrict the trial to one job so the blocked statement is unambiguous.
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background())
	var claim lab.Claim
	for {
		err = tx.QueryRow(ctx, `SELECT id,worker,attempt FROM jobs
          WHERE experiment=$1 AND status='running' AND attempt=1 ORDER BY id
          FOR UPDATE SKIP LOCKED LIMIT 1`, run).Scan(&claim.ID, &claim.Worker, &claim.Generation)
		if err == nil {
			break
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		time.Sleep(4 * time.Millisecond)
	}
	var at time.Time
	var statement string
	var resultCount int
	// Match both the SQL operation in Store.Finish and the blocker connection
	// owned by this transaction; lease-renewal and unrelated waits do not qualify.
	for {
		err = tx.QueryRow(ctx, `SELECT clock_timestamp(),query,
          (SELECT count(*) FROM results WHERE job_id=$2)
          FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'
          AND query='SELECT id FROM jobs WHERE id=$1 FOR UPDATE'
          AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`,
			"faultline-trial-"+claim.Worker, claim.ID).Scan(&at, &statement, &resultCount)
		if err == nil {
			break
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if _, err = tx.Exec(ctx, "SELECT pg_stat_clear_snapshot()"); err != nil {
			return err
		}
		time.Sleep(4 * time.Millisecond)
	}
	if resultCount != 0 {
		return errors.New("unexpected result before completion")
	}
	receipt := map[string]any{"job_id": claim.ID, "worker": claim.Worker, "generation": claim.Generation,
		"at": at.UTC(), "blocked_statement": statement, "wait_event_type": "Lock", "result_rows_at_boundary": resultCount}
	if err = json.NewEncoder(os.Stdout).Encode(receipt); err != nil {
		return err
	}
	// Release only once the driver has reaped the worker. EOF also releases
	// on a crashing parent. The context timeout bounds an abandoned probe.
	release := make(chan struct{})
	go func() { _, _ = bufio.NewReader(os.Stdin).ReadString('\n'); close(release) }()
	select {
	case <-release:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
func stale(ctx context.Context, db *pgxpool.Pool, run, idText string) error {
	id, err := strconv.ParseInt(idText, 10, 64)
	if err != nil {
		return err
	}
	var c lab.Claim
	var before, after string
	err = db.QueryRow(ctx, `SELECT j.id,j.spec,a.worker,a.generation,r.outcome
      FROM jobs j JOIN attempts a ON a.job_id=j.id JOIN results r ON r.job_id=j.id
      WHERE j.experiment=$1 AND j.id=$2 AND j.status='succeeded' AND j.attempt>1 AND a.generation=1`,
		run, id).Scan(&c.ID, &c.Spec, &c.Worker, &c.Generation, &before)
	if err != nil {
		return err
	}
	store := lab.Store{DB: db, Lease: 1500 * time.Millisecond, Limit: 1000}
	err = store.Finish(ctx, c, "deliberately late probe outcome", "")
	if !errors.Is(err, lab.ErrFence) {
		return fmt.Errorf("expected fencing rejection, got %v", err)
	}
	if err = db.QueryRow(ctx, "SELECT outcome FROM results WHERE job_id=$1", id).Scan(&after); err != nil {
		return err
	}
	if before != after {
		return errors.New("stale completion changed the result")
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]any{"job_id": id, "generation": 1, "error": lab.ErrFence.Error(),
		"before": before, "after": after})
}
func execute() error {
	args := os.Args[1:]
	if len(args) < 2 {
		return errors.New("probe command and trial id required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cfg, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	if cfg.ConnConfig.Host != "127.0.0.1" {
		return errors.New("probe requires a private loopback cluster")
	}
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return err
	}
	defer db.Close()
	var cluster string
	err = db.QueryRow(ctx, "SELECT current_setting('cluster_name')").Scan(&cluster)
	if err != nil {
		return err
	}
	if !strings.HasPrefix(cluster, "faultline_v2_trial_") || cluster != os.Getenv("FAULTLINE_TRIAL_CLUSTER") {
		return errors.New("incorrect trial cluster")
	}
	switch args[0] {
	case "rtt":
		conn, err := db.Acquire(ctx)
		if err != nil {
			return err
		}
		defer conn.Release()
		started := time.Now().UTC()
		timings := make([]float64, 0, 3)
		for i := 0; i < 3; i++ {
			begin := time.Now()
			var one int
			if err = conn.QueryRow(ctx, "SELECT 1").Scan(&one); err != nil {
				return err
			}
			timings = append(timings, float64(time.Since(begin).Microseconds())/1000)
		}
		return json.NewEncoder(os.Stdout).Encode(map[string]any{"started_at": started, "finished_at": time.Now().UTC(), "round_trip_ms": timings})
	case "precommit":
		return precommit(ctx, db, args[1])
	case "stale":
		if len(args) != 3 {
			return errors.New("missing job id")
		}
		return stale(ctx, db, args[1], args[2])
	case "mark":
		if len(args) != 5 {
			return errors.New("expected event kind, role and detail")
		}
		if args[2] != "process_exit" && args[2] != "process_registered" && args[2] != "precommit_observed" {
			return errors.New("unknown observation")
		}
		var at time.Time
		err = db.QueryRow(ctx, `INSERT INTO events(experiment,kind,worker,detail) VALUES($1,$2,$3,$4) RETURNING at`, args[1], args[2], args[3], args[4]).Scan(&at)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(map[string]any{"at": at.UTC(), "kind": args[2], "worker": args[3]})
	default:
		return errors.New("unknown command")
	}
}
func main() {
	if err := execute(); err != nil {
		log.Fatal(err)
	}
}
