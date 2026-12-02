package lab

import (
	"context"
	"errors"
	"log"
	"os"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/propagation"
)

// Pulse owns process registration and accepts commands addressed only to this worker.
func (s Store) pulse(ctx context.Context, id, boot string, capacity int) (string, error) {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	var fault int64
	var kind, run string
	var applied bool
	err = tx.QueryRow(ctx, `SELECT f.id,f.kind,f.experiment,f.applied_at IS NOT NULL FROM faults f JOIN experiments e ON e.id=f.experiment WHERE f.target=$1 AND f.ended_at IS NULL AND e.status IN ('paused','running') FOR UPDATE OF f`, id).Scan(&fault, &kind, &run, &applied)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	if kind != "" && !applied {
		if _, err = tx.Exec(ctx, "UPDATE faults SET applied_at=clock_timestamp() WHERE id=$1", fault); err != nil {
			return "", err
		}
		if err = event(ctx, tx, run, "fault_applied", id, kind); err != nil {
			return "", err
		}
	} else if applied && (kind == "crash" || kind == "drain") {
		return "hold", tx.Commit(ctx)
	}
	if _, err = tx.Exec(ctx, `INSERT INTO workers(id,boot,capacity) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET registered_at=CASE WHEN workers.boot<>excluded.boot THEN clock_timestamp() ELSE workers.registered_at END,boot=excluded.boot,heartbeat=clock_timestamp(),capacity=excluded.capacity`, id, boot, capacity); err != nil {
		return "", err
	}
	return kind, tx.Commit(ctx)
}
func (s Store) Work(ctx context.Context, id string, capacity int) error {
	tick := time.NewTicker(70 * time.Millisecond)
	defer tick.Stop()
	return s.work(ctx, id, capacity, tick.C)
}

func (s Store) work(ctx context.Context, id string, capacity int, pulses <-chan time.Time) error {
	boot := uuid.NewString()
	var wg sync.WaitGroup
	defer wg.Wait()
	slots := make(chan struct{}, capacity)
	// Coalesce task completions. One notification can refill every free slot.
	freed := make(chan struct{}, 1)
	kind := "hold"
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-freed:
			// A running worker can refill immediately after a committed attempt.
		case <-pulses:
			var err error
			kind, err = s.pulse(ctx, id, boot, capacity)
			if err != nil {
				kind = "hold"
				if ctx.Err() == nil {
					log.Printf("worker heartbeat: %v", err)
				}
				continue
			}
			switch kind {
			case "crash":
				os.Exit(75)
			case "drain":
				return nil
			}
		}
		if kind == "hold" {
			continue
		}
		for claimed := 0; claimed < capacity && len(slots) < capacity; claimed++ {
			c, err := s.Claim(ctx, id)
			if err != nil {
				if !errors.Is(err, pgx.ErrNoRows) && ctx.Err() == nil {
					log.Printf("claim: %v", err)
				}
				break
			}
			slots <- struct{}{}
			wg.Add(1)
			go func(c Claim, slow bool) {
				defer wg.Done()
				s.perform(c, slow)
				<-slots
				select {
				case freed <- struct{}{}:
				default:
				}
			}(c, kind == "slow")
		}
	}
}
func (s Store) perform(c Claim, slow bool) {
	parent := otel.GetTextMapPropagator().Extract(context.Background(), propagation.MapCarrier{"traceparent": c.Parent})
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	ctx, span := tracer.Start(ctx, "worker.execute")
	defer span.End()
	span.SetAttributes(attribute.Int64("job.id", c.ID), attribute.String("worker.id", c.Worker), attribute.Int("attempt", c.Generation))
	stop := make(chan struct{})
	joined := make(chan struct{})
	go func() {
		defer close(joined)
		ticker := time.NewTicker(s.Lease / 3)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := s.Renew(ctx, c); err != nil {
					span.RecordError(err)
					cancel()
					return
				}
			}
		}
	}()
	if slow {
		c.Spec.Duration += 700
	}
	result, failure := Execute(ctx, c)
	close(stop)
	<-joined
	if ctx.Err() != nil {
		return
	}
	if err := s.Finish(ctx, c, result, failure); err != nil {
		span.RecordError(err)
		log.Printf("job=%d attempt=%d commit: %v", c.ID, c.Generation, err)
	}
}
