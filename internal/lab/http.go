package lab

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
	"io"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

type querier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

func readRows(ctx context.Context, db querier, q string, args ...any) ([]json.RawMessage, error) {
	rows, err := db.Query(ctx, "SELECT to_jsonb(r) FROM ("+q+") r", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []json.RawMessage{}
	for rows.Next() {
		var raw json.RawMessage
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		out = append(out, raw)
	}
	return out, rows.Err()
}
func (e Engine) Snapshot(ctx context.Context, id string) (map[string]any, error) {
	tx, err := e.DB.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	out := map[string]any{}
	for _, item := range []struct{ name, query string }{
		{"experiment", "SELECT * FROM experiments WHERE id=$1"},
		{"jobs", "SELECT id,status,priority,attempt,worker,reason,spec,traceparent,created_at,updated_at FROM jobs WHERE experiment=$1 ORDER BY id"},
		{"attempts", "SELECT a.* FROM attempts a JOIN jobs j ON a.job_id=j.id WHERE j.experiment=$1 ORDER BY job_id,generation"},
		{"results", "SELECT r.* FROM results r JOIN jobs j ON r.job_id=j.id WHERE j.experiment=$1 ORDER BY job_id"},
		{"events", "SELECT id,job_id,at,kind,worker,attempt,detail FROM events WHERE experiment=$1 ORDER BY at,id"},
		{"faults", "SELECT * FROM faults WHERE experiment=$1 ORDER BY id"},
	} {
		v, err := readRows(ctx, tx, item.query, id)
		if err != nil {
			return nil, err
		}
		if item.name == "experiment" {
			if len(v) == 0 {
				return nil, pgx.ErrNoRows
			}
			out[item.name] = v[0]
		} else {
			out[item.name] = v
		}
	}
	return out, tx.Commit(ctx)
}
func jsonOut(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, n int, err error) {
	jsonOut(w, n, map[string]string{"error": err.Error()})
}
func decode(w http.ResponseWriter, r *http.Request, v any) error {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		return err
	}
	if err := d.Decode(&struct{}{}); err != io.EOF {
		return errors.New("expected one JSON object")
	}
	return nil
}

const summarySQL = `SELECT count(*) accepted,count(*) FILTER(WHERE status IN ('queued','retry_wait')) queued,count(*) FILTER(WHERE status='running') running,
 count(*) FILTER(WHERE status='succeeded') succeeded,count(*) FILTER(WHERE status='dead_lettered') dead_lettered,count(*) FILTER(WHERE status='cancelled') cancelled,
 coalesce(sum(attempt),0) attempts,coalesce(sum(greatest(attempt-1,0)),0) retries,
 count(*) FILTER(WHERE status='succeeded' AND updated_at>now()-interval '10 seconds')/10.0 throughput,
 percentile_cont(0.95) WITHIN GROUP(ORDER BY extract(epoch from updated_at-created_at)*1000) FILTER(WHERE status='succeeded') p95_ms,
 (SELECT count(*) FROM attempts WHERE reason='lease expired') lease_expirations,
 (SELECT count(*) FROM events WHERE kind='stale_completion') fenced_completions,
 (SELECT coalesce(sum(rejected),0) FROM experiments) rejected_arrivals,
 (SELECT percentile_cont(0.95) WITHIN GROUP(ORDER BY extract(epoch FROM a.started_at-j.created_at)*1000)
 FROM attempts a JOIN jobs j ON j.id=a.job_id WHERE a.generation=1) first_wait_p95_ms,
 (SELECT percentile_cont(0.95) WITHIN GROUP(ORDER BY extract(epoch FROM finished_at-started_at)*1000)
 FROM attempts WHERE reason='') execution_p95_ms,
 (SELECT count(*) FROM workers WHERE heartbeat>now()-interval '2 seconds') active_workers FROM jobs`

func (e Engine) Handler(token string) http.Handler {
	mux := http.NewServeMux()
	var rejected, requests, nanos atomic.Uint64
	wrap := func(fn func(http.ResponseWriter, *http.Request) (any, error)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			v, err := fn(w, r)
			if err != nil {
				status := 503
				if errors.Is(err, pgx.ErrNoRows) {
					status = 404
				}
				if errors.Is(err, ErrCapacity) {
					status = 429
				}
				if errors.Is(err, ErrConflict) {
					status = 409
				}
				if r.Method == "POST" {
					rejected.Add(1)
				}
				fail(w, status, err)
				return
			}
			jsonOut(w, 200, v)
		}
	}
	mux.HandleFunc("GET /api/healthz", func(w http.ResponseWriter, r *http.Request) { jsonOut(w, 200, "ok") })
	mux.HandleFunc("GET /api/readyz", wrap(func(w http.ResponseWriter, r *http.Request) (any, error) { return "ready", e.DB.Ping(r.Context()) }))
	mux.HandleFunc("GET /api/workloads", func(w http.ResponseWriter, r *http.Request) { jsonOut(w, 200, e.Catalog) })
	for path, q := range map[string]string{"workers": `SELECT id,boot,heartbeat,capacity,registered_at,heartbeat>now()-interval '2 seconds' AS healthy,(SELECT count(*) FROM jobs WHERE status='running' AND worker=w.id) AS active FROM workers w ORDER BY id`, "jobs": "SELECT id,status,attempt,worker,created_at,updated_at,spec FROM jobs ORDER BY id DESC LIMIT 100", "experiments": "SELECT * FROM experiments ORDER BY started_at DESC LIMIT 100", "events": "SELECT * FROM events ORDER BY id DESC LIMIT 80", "metrics/summary": summarySQL} {
		mux.HandleFunc("GET /api/"+path, wrap(func(w http.ResponseWriter, r *http.Request) (any, error) { return readRows(r.Context(), e.DB, q) }))
	}
	for path, q := range map[string]string{"": "SELECT j.*,r.outcome FROM jobs j LEFT JOIN results r ON r.job_id=j.id WHERE j.id=$1", "/attempts": "SELECT * FROM attempts WHERE job_id=$1 ORDER BY generation", "/events": "SELECT * FROM events WHERE job_id=$1 ORDER BY at,id"} {
		mux.HandleFunc("GET /api/jobs/{id}"+path, wrap(func(w http.ResponseWriter, r *http.Request) (any, error) {
			id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
			if err != nil {
				return nil, pgx.ErrNoRows
			}
			rows, err := readRows(r.Context(), e.DB, q, id)
			if err == nil && len(rows) == 0 && path == "" {
				return nil, pgx.ErrNoRows
			}
			return rows, err
		}))
	}
	mux.HandleFunc("GET /api/experiments/{id}", wrap(func(w http.ResponseWriter, r *http.Request) (any, error) {
		if _, err := uuid.Parse(r.PathValue("id")); err != nil {
			return nil, pgx.ErrNoRows
		}
		return e.Snapshot(r.Context(), r.PathValue("id"))
	}))
	mux.HandleFunc("POST /api/jobs", func(w http.ResponseWriter, r *http.Request) {
		var s Spec
		if err := decode(w, r, &s); err != nil {
			fail(w, 400, err)
			return
		}
		if err := s.Validate(); err != nil {
			fail(w, 400, err)
			return
		}
		wrap(func(w http.ResponseWriter, r *http.Request) (any, error) {
			id, err := e.Submit(r.Context(), r.Header.Get("Idempotency-Key"), "", s)
			return map[string]any{"id": id}, err
		})(w, r)
	})
	mux.HandleFunc("POST /api/experiments", func(w http.ResponseWriter, r *http.Request) {
		var c Config
		if err := decode(w, r, &c); err != nil {
			fail(w, 400, err)
			return
		}
		if err := c.Validate(e.Catalog[c.Workload]); err != nil {
			fail(w, 400, err)
			return
		}
		wrap(func(w http.ResponseWriter, r *http.Request) (any, error) {
			id, err := e.Start(r.Context(), r.Header.Get("Idempotency-Key"), c)
			return map[string]string{"id": id}, err
		})(w, r)
	})
	mux.HandleFunc("POST /api/experiments/{id}/{action}", wrap(func(w http.ResponseWriter, r *http.Request) (any, error) {
		if _, err := uuid.Parse(r.PathValue("id")); err != nil {
			return nil, pgx.ErrNoRows
		}
		err := e.Control(r.Context(), r.PathValue("id"), r.PathValue("action"))
		return map[string]bool{"ok": err == nil}, err
	}))
	mux.HandleFunc("GET /api/stream", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		flush, ok := w.(http.Flusher)
		if !ok {
			return
		}
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			var n int64
			err := e.DB.QueryRow(r.Context(), "SELECT coalesce(max(id),0) FROM events").Scan(&n)
			if err != nil {
				return
			}
			fmt.Fprintf(w, "data: %d\n\n", n)
			flush.Flush()
			select {
			case <-r.Context().Done():
				return
			case <-ticker.C:
			}
		}
	})
	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, r *http.Request) {
		rows, err := readRows(r.Context(), e.DB, summarySQL)
		if err != nil {
			fail(w, 503, err)
			return
		}
		var vals map[string]any
		_ = json.Unmarshal(rows[0], &vals)
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		var memory runtime.MemStats
		runtime.ReadMemStats(&memory)
		fmt.Fprintf(w, "faultline_api_heap_bytes %d\nfaultline_api_goroutines %d\n", memory.HeapAlloc, runtime.NumGoroutine())
		for k, v := range vals {
			if v != nil {
				fmt.Fprintf(w, "faultline_%s %v\n", k, v)
			}
		}
		fmt.Fprintf(w, "faultline_rejected_requests_total %d\nfaultline_http_requests_total %d\nfaultline_http_duration_seconds_sum %f\n", rejected.Load(), requests.Load(), float64(nanos.Load())/1e9)
	})
	mux.Handle("/", http.FileServer(http.Dir("frontend/dist")))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.Path == "/" && r.URL.RawQuery == "" {
			http.Redirect(w, r, "/?live=1", http.StatusTemporaryRedirect)
			return
		}
		if r.Method == "POST" {
			auth := r.Header.Get("Authorization")
			if token == "" || subtle.ConstantTimeCompare([]byte(auth), []byte("Bearer "+token)) != 1 {
				fail(w, 401, errors.New("local operator token required"))
				return
			}
			if r.URL.Path == "/api/jobs" || r.URL.Path == "/api/experiments" {
				key := r.Header.Get("Idempotency-Key")
				if len(key) < 1 || len(key) > 160 {
					fail(w, 400, errors.New("Idempotency-Key required (1–160 bytes)"))
					return
				}
			}
		}
		if !strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/api/stream" {
			mux.ServeHTTP(w, r)
			return
		}
		start := time.Now()
		defer func() { requests.Add(1); nanos.Add(uint64(time.Since(start))) }()
		ctx := otel.GetTextMapPropagator().Extract(r.Context(), propagation.HeaderCarrier(r.Header))
		ctx, span := tracer.Start(ctx, "api."+r.Method)
		defer span.End()
		ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
		defer cancel()
		mux.ServeHTTP(w, r.WithContext(ctx))
	})
}
