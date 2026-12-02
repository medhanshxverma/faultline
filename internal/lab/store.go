package lab

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
)

var tracer = otel.Tracer("faultline/lab")
var ErrFence = errors.New("lease is expired or superseded")
var ErrCapacity = errors.New("queue capacity reached")
var ErrConflict = errors.New("idempotency key already used for a different request")

type Store struct {
	DB    *pgxpool.Pool
	Lease time.Duration
	Limit int
}
type Spec struct {
	Type      string `json:"type"`
	Text      string `json:"text,omitempty"`
	Duration  int    `json:"duration_ms,omitempty"`
	Priority  int    `json:"priority"`
	Max       int    `json:"max_attempts"`
	Immediate bool   `json:"immediate_retry,omitempty"`
}

func (s Spec) Validate() error {
	switch s.Type {
	case "sha256", "word_count", "timing", "transient", "permanent":
	default:
		return errors.New("unknown task type")
	}
	if len(s.Text) > 4096 || s.Duration < 0 || s.Duration > 10000 || s.Priority < 0 || s.Priority > 9 || s.Max < 1 || s.Max > 8 {
		return errors.New("task parameters exceed limits")
	}
	return nil
}
func Digest(p []byte) string { v := sha256.Sum256(p); return hex.EncodeToString(v[:]) }

func (s Store) Submit(ctx context.Context, key, run string, spec Spec) (int64, error) {
	ctx, span := tracer.Start(ctx, "queue.submit")
	defer span.End()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)
	id, err := s.insert(ctx, tx, key, run, spec, s.Limit)
	if err != nil {
		return 0, err
	}
	return id, tx.Commit(ctx)
}
func (s Store) insert(ctx context.Context, tx pgx.Tx, key, run string, spec Spec, limit int) (int64, error) {
	if err := spec.Validate(); err != nil {
		return 0, err
	}
	if len(key) < 1 || len(key) > 160 {
		return 0, errors.New("invalid idempotency key")
	}
	// Serialize admission decisions, including concurrent submissions for the same key.
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(8120341)"); err != nil {
		return 0, err
	}
	data, err := json.Marshal(spec)
	if err != nil {
		return 0, err
	}
	hash := Digest(append(data, run...))
	var id int64
	var existing string
	err = tx.QueryRow(ctx, "SELECT id,hash FROM jobs WHERE key=$1", key).Scan(&id, &existing)
	if err == nil {
		if existing != hash {
			return 0, ErrConflict
		}
		return id, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return 0, err
	}
	var full bool
	if err = tx.QueryRow(ctx, `SELECT count(*) >= $1 FROM jobs WHERE status IN ('queued','running','retry_wait')`, limit).Scan(&full); err != nil {
		return 0, err
	}
	if full {
		return 0, ErrCapacity
	}
	carrier := propagation.MapCarrier{}
	otel.GetTextMapPropagator().Inject(ctx, carrier)
	err = tx.QueryRow(ctx, `INSERT INTO jobs(key,hash,experiment,spec,priority,status,traceparent) VALUES($1,$2,nullif($3,'')::uuid,$4,$5,'queued',$6) RETURNING id`, key, hash, run, data, spec.Priority, carrier.Get("traceparent")).Scan(&id)
	return id, err
}

type Claim struct {
	ID         int64
	Generation int
	Spec       Spec
	Parent     string
	Worker     string
}

func (s Store) Claim(ctx context.Context, worker string) (Claim, error) {
	ctx, span := tracer.Start(ctx, "queue.claim")
	defer span.End()
	tx, err := s.DB.Begin(ctx)
	var c Claim
	if err != nil {
		return c, err
	}
	defer tx.Rollback(ctx)
	c.Worker = worker
	err = tx.QueryRow(ctx, `WITH candidate AS (
 SELECT j.id FROM jobs j LEFT JOIN experiments e ON j.experiment=e.id
 WHERE j.status IN ('queued','retry_wait') AND j.available<=clock_timestamp()
 ORDER BY CASE WHEN coalesce(e.config->>'policy','priority')='priority' THEN j.priority ELSE 0 END DESC,j.available,j.id
 FOR UPDATE OF j SKIP LOCKED LIMIT 1)
 UPDATE jobs SET status='running',worker=$1,attempt=attempt+1,expires=clock_timestamp()+$2*interval '1 millisecond',
 updated_at=clock_timestamp(),reason='lease acquired' FROM candidate WHERE jobs.id=candidate.id RETURNING jobs.id,attempt,spec,traceparent`, worker, s.Lease.Milliseconds()).Scan(&c.ID, &c.Generation, &c.Spec, &c.Parent)
	if err != nil {
		return c, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO attempts(job_id,generation,worker,expires) SELECT id,attempt,worker,expires FROM jobs WHERE id=$1`, c.ID)
	if err != nil {
		return c, err
	}
	return c, tx.Commit(ctx)
}
func (s Store) Renew(ctx context.Context, c Claim) error {
	tag, err := s.DB.Exec(ctx, `WITH locked AS MATERIALIZED (SELECT id FROM jobs WHERE id=$1 FOR UPDATE), renewed AS (UPDATE jobs SET expires=clock_timestamp()+$3*interval '1 millisecond'
 FROM locked WHERE jobs.id=locked.id AND attempt=$2 AND status='running' AND expires>clock_timestamp() RETURNING expires)
 UPDATE attempts SET heartbeat=clock_timestamp(),expires=renewed.expires FROM renewed WHERE job_id=$1 AND generation=$2`, c.ID, c.Generation, s.Lease.Milliseconds())
	if err == nil && tag.RowsAffected() != 1 {
		return ErrFence
	}
	return err
}
func retryDelay(generation int, immediate bool) int {
	if immediate {
		return 0
	}
	capMS := min(4000, 100<<min(generation-1, 6))
	return capMS/2 + rand.IntN(capMS/2+1)
}
func (s Store) Finish(ctx context.Context, c Claim, outcome string, failure string) error {
	ctx, span := tracer.Start(ctx, "result.commit")
	defer span.End()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// Evaluate the clock after acquiring the row. A lock-only transaction may
	// have held us past expiry without creating a new tuple version.
	if _, err = tx.Exec(ctx, "SELECT id FROM jobs WHERE id=$1 FOR UPDATE", c.ID); err != nil {
		return err
	}
	var valid bool
	err = tx.QueryRow(ctx, `SELECT status='running' AND attempt=$2 AND expires>clock_timestamp() FROM jobs WHERE id=$1`, c.ID, c.Generation).Scan(&valid)
	if err != nil {
		return err
	}
	if !valid {
		if _, err = tx.Exec(ctx, `INSERT INTO events(experiment,job_id,kind,worker,attempt,detail)
        SELECT experiment,id,'stale_completion',$2,$3,'fencing check rejected completion' FROM jobs WHERE id=$1`, c.ID, c.Worker, c.Generation); err != nil {
			return err
		}
		if err = tx.Commit(ctx); err != nil {
			return err
		}
		return ErrFence
	}
	if err = s.settle(ctx, tx, c, outcome, failure); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
func (s Store) settle(ctx context.Context, tx pgx.Tx, c Claim, outcome, failure string) error {
	ctx, span := tracer.Start(ctx, "queue.settle_attempt")
	defer span.End()
	state := "succeeded"
	delay := 0
	if failure != "" {
		state = "dead_lettered"
		if c.Generation < c.Spec.Max {
			state = "retry_wait"
			delay = retryDelay(c.Generation, c.Spec.Immediate)
		}
	} else {
		if _, err := tx.Exec(ctx, "INSERT INTO results(job_id,outcome) VALUES($1,$2)", c.ID, outcome); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, "UPDATE attempts SET finished_at=clock_timestamp(),reason=$3 WHERE job_id=$1 AND generation=$2", c.ID, c.Generation, failure); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE jobs SET status=$2,expires=NULL,updated_at=clock_timestamp(),available=clock_timestamp()+$3*interval '1 millisecond',reason=$4 WHERE id=$1`, c.ID, state, delay, failure)
	return err
}
func (s Store) Reap(ctx context.Context) error {
	ctx, span := tracer.Start(ctx, "scheduler.reclaim")
	defer span.End()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var c Claim
	err = tx.QueryRow(ctx, `SELECT id,attempt,spec FROM jobs WHERE status='running' AND expires<=clock_timestamp() ORDER BY expires FOR UPDATE SKIP LOCKED LIMIT 1`).Scan(&c.ID, &c.Generation, &c.Spec)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if err = s.settle(ctx, tx, c, "", "lease expired"); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
func Execute(ctx context.Context, c Claim) (string, string) {
	select {
	case <-ctx.Done():
		return "", ctx.Err().Error()
	case <-time.After(time.Duration(c.Spec.Duration) * time.Millisecond):
	}
	switch c.Spec.Type {
	case "sha256":
		return Digest([]byte(c.Spec.Text)), ""
	case "word_count":
		return fmt.Sprint(len(strings.Fields(c.Spec.Text))), ""
	case "transient":
		if c.Generation == 1 {
			return "", "transient application error"
		}
	case "permanent":
		return "", "permanent application error"
	}
	return fmt.Sprintf("completed %d ms timing task", c.Spec.Duration), ""
}
