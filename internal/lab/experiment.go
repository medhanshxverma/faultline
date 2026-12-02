package lab

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

type Record struct {
	Arrival  float64 `json:"relative_arrival_ms"`
	Duration float64 `json:"expected_duration_ms"`
	Priority int     `json:"priority"`
	Copies   int     `json:"submission_copies"`
	Fail     int     `json:"fail_attempts"`
}
type Workload struct {
	Name     string   `json:"name"`
	Checksum string   `json:"checksum"`
	Rows     []Record `json:"rows"`
	Source   string   `json:"source"`
}

func Catalog(path string) (map[string]Workload, error) {
	out := map[string]Workload{}
	files, err := filepath.Glob(filepath.Join(path, "*.json"))
	if err != nil {
		return nil, err
	}
	for _, f := range files {
		p, err := os.ReadFile(f)
		if err != nil {
			return nil, err
		}
		name := strings.TrimSuffix(filepath.Base(f), ".json")
		var rows []Record
		if err = json.Unmarshal(p, &rows); err != nil {
			return nil, err
		}
		if len(rows) == 0 {
			return nil, fmt.Errorf("empty workload %s", name)
		}
		for _, r := range rows {
			if r.Arrival < 0 || r.Duration < 0 || r.Priority < 0 || r.Priority > 9 {
				return nil, fmt.Errorf("invalid workload %s", name)
			}
		}
		sort.SliceStable(rows, func(i, j int) bool { return rows[i].Arrival < rows[j].Arrival })
		var metadata []struct {
			Source string `json:"source_dataset"`
		}
		if err = json.Unmarshal(p, &metadata); err != nil {
			return nil, err
		}
		out[name] = Workload{name, Digest(p), rows, metadata[0].Source}
	}
	return out, nil
}

type Config struct {
	Name          string  `json:"name"`
	Workload      string  `json:"workload"`
	Count         int     `json:"count"`
	Speed         float64 `json:"speed"`
	DurationScale float64 `json:"duration_scale"`
	Policy        string  `json:"policy"`
	Max           int     `json:"max_attempts"`
	Immediate     bool    `json:"immediate_retry"`
	Capacity      int     `json:"capacity"`
	Fault         string  `json:"fault"`
	Target        string  `json:"target"`
	FaultMS       int     `json:"fault_ms"`
	Onset         int     `json:"onset_ms"`
}

func (c Config) Validate(w Workload) error {
	if len(c.Name) < 1 || len(c.Name) > 80 || c.Count < 1 || c.Count > min(1000, len(w.Rows)) || c.Speed < 0.1 || c.Speed > 10000 || c.DurationScale < 0.001 || c.DurationScale > 10 || c.Max < 1 || c.Max > 8 || c.Capacity < 1 || c.Capacity > 1000 {
		return errors.New("invalid experiment bounds")
	}
	if c.Policy != "fifo" && c.Policy != "priority" {
		return errors.New("invalid scheduling policy")
	}
	if w.Rows[c.Count-1].Arrival/c.Speed > 300000 {
		return errors.New("arrival window exceeds five minutes; increase replay speed")
	}
	for _, r := range w.Rows[:c.Count] {
		if r.Duration*c.DurationScale > 10000 {
			return errors.New("scaled task exceeds ten seconds; reduce duration scale")
		}
	}
	switch c.Fault {
	case "", "none":
	case "crash", "drain", "slow":
		if c.Target != "worker-a" && c.Target != "worker-b" {
			return errors.New("invalid worker target")
		}
	case "latency", "disconnect":
		if c.Target != "worker-db" {
			return errors.New("invalid proxy target")
		}
	default:
		return errors.New("invalid fault")
	}
	if c.Fault != "" && c.Fault != "none" && (c.FaultMS < 300 || c.FaultMS > 30000 || c.Onset < 0 || c.Onset > 60000) {
		return errors.New("invalid fault interval")
	}
	return nil
}

type Engine struct {
	Store
	Catalog map[string]Workload
	Version string
	Proxy   string
	Host    string
}

func (e Engine) Start(ctx context.Context, key string, c Config) (string, error) {
	w := e.Catalog[c.Workload]
	if err := c.Validate(w); err != nil {
		return "", err
	}
	tx, err := e.DB.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(8120342)"); err != nil {
		return "", err
	}
	var id string
	var match bool
	err = tx.QueryRow(ctx, "SELECT id,config=$2::jsonb FROM experiments WHERE request_key=$1", key, c).Scan(&id, &match)
	if err == nil {
		if !match {
			return "", ErrConflict
		}
		return id, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	var active bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM experiments WHERE status IN ('running','paused'))`).Scan(&active); err != nil {
		return "", err
	}
	if active {
		return "", fmt.Errorf("%w: a run is already active", ErrConflict)
	}
	env := map[string]any{"os": runtime.GOOS, "arch": runtime.GOARCH, "logical_cpus": runtime.NumCPU(), "go": runtime.Version(), "host_class": e.Host, "lease_ms": e.Lease.Milliseconds(), "seed": 42}
	err = tx.QueryRow(ctx, `INSERT INTO experiments(name,config,source,checksum,code_version,request_key,environment,participants)
 VALUES($1,$2,$3,$4,$5,$6,$7,(SELECT coalesce(jsonb_agg(id ORDER BY id),'[]') FROM workers WHERE heartbeat>now()-interval '2 seconds')) RETURNING id`, c.Name, c, w.Source, w.Checksum, e.Version, key, env).Scan(&id)
	if err != nil {
		return "", err
	}
	if err = event(ctx, tx, id, "experiment_started", "", "admission opened"); err != nil {
		return "", err
	}
	return id, tx.Commit(ctx)
}
func event(ctx context.Context, tx pgx.Tx, run, kind, worker, detail string) error {
	_, err := tx.Exec(ctx, "INSERT INTO events(experiment,kind,worker,detail) VALUES($1,$2,nullif($3,''),$4)", run, kind, worker, detail)
	return err
}
func (e Engine) Tick(ctx context.Context) error {
	tx, err := e.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var id, checksum string
	var c Config
	var cursor, elapsed int
	err = tx.QueryRow(ctx, `SELECT id,config,cursor,(offset_ms+extract(epoch from clock_timestamp()-resumed_at)*1000)::int,checksum FROM experiments WHERE status='running' FOR UPDATE SKIP LOCKED LIMIT 1`).Scan(&id, &c, &cursor, &elapsed, &checksum)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	ctx, span := tracer.Start(ctx, "scheduler.admit_due_jobs")
	defer span.End()
	w := e.Catalog[c.Workload]
	if checksum != w.Checksum {
		return errors.New("active workload checksum mismatch")
	}
	rejected := 0
	end := min(c.Count, cursor+24)
	for cursor < end && w.Rows[cursor].Arrival/c.Speed <= float64(elapsed) {
		r := w.Rows[cursor]
		spec := Spec{Type: "timing", Duration: int(math.Round(r.Duration * c.DurationScale)), Priority: r.Priority, Max: c.Max, Immediate: c.Immediate}
		if r.Fail > 0 || c.Workload == "transient" {
			spec.Type = "transient"
		}
		if r.Fail >= c.Max && r.Fail > 1 || c.Workload == "permanent" {
			spec.Type = "permanent"
		}
		key := fmt.Sprintf("%s/%d", id, cursor)
		_, err = e.insert(ctx, tx, key, id, spec, min(c.Capacity, e.Limit))
		if errors.Is(err, ErrCapacity) {
			rejected++
		} else if err != nil {
			return err
		} else if r.Copies > 1 || c.Workload == "duplicate" {
			if _, err = e.insert(ctx, tx, key, id, spec, min(c.Capacity, e.Limit)); err != nil {
				return err
			}
			if err = event(ctx, tx, id, "duplicate_submission", "", key); err != nil {
				return err
			}
		}
		cursor++
	}
	_, err = tx.Exec(ctx, "UPDATE experiments SET cursor=$2,rejected=rejected+$3 WHERE id=$1", id, cursor, rejected)
	if err != nil {
		return err
	}
	if c.Fault != "" && c.Fault != "none" && elapsed >= c.Onset {
		_, err = tx.Exec(ctx, `INSERT INTO faults(experiment,kind,target,duration_ms) SELECT $1,$2,$3,$4 WHERE NOT EXISTS(SELECT FROM faults WHERE experiment=$1)`, id, c.Fault, c.Target, c.FaultMS)
		if err != nil {
			return err
		}
	}
	if cursor == c.Count {
		var done bool
		err = tx.QueryRow(ctx, `SELECT NOT EXISTS(SELECT FROM jobs WHERE experiment=$1 AND status IN ('queued','running','retry_wait')) AND
 ($2 OR EXISTS(SELECT FROM faults WHERE experiment=$1 AND ended_at IS NOT NULL))`, id, c.Fault == "" || c.Fault == "none").Scan(&done)
		if err != nil {
			return err
		}
		if done {
			if _, err = tx.Exec(ctx, "UPDATE experiments SET status='completed',completed_at=clock_timestamp() WHERE id=$1", id); err != nil {
				return err
			}
			if err = event(ctx, tx, id, "experiment_completed", "", "all accepted jobs settled"); err != nil {
				return err
			}
		}
	}
	return tx.Commit(ctx)
}
func (e Engine) Control(ctx context.Context, id, action string) error {
	tx, err := e.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var state string
	if err = tx.QueryRow(ctx, "SELECT status FROM experiments WHERE id=$1 FOR UPDATE", id).Scan(&state); err != nil {
		return err
	}
	var q string
	switch action {
	case "pause":
		if state != "running" {
			return ErrConflict
		}
		q = "UPDATE experiments SET status='paused',offset_ms=offset_ms+extract(epoch from clock_timestamp()-resumed_at)*1000 WHERE id=$1"
	case "resume":
		if state != "paused" {
			return ErrConflict
		}
		q = "UPDATE experiments SET status='running',resumed_at=clock_timestamp() WHERE id=$1"
	case "cancel":
		if state == "completed" || state == "cancelled" {
			return ErrConflict
		}
		q = "UPDATE experiments SET status='cancelled',completed_at=clock_timestamp() WHERE id=$1"
		if _, err = tx.Exec(ctx, `UPDATE jobs SET status='cancelled',expires=NULL,updated_at=clock_timestamp(),reason='operator cancelled' WHERE experiment=$1 AND status IN ('running','queued','retry_wait')`, id); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `UPDATE attempts SET finished_at=clock_timestamp(),reason='operator cancelled' WHERE finished_at IS NULL AND job_id IN(SELECT id FROM jobs WHERE experiment=$1)`, id); err != nil {
			return err
		}
	default:
		return errors.New("invalid action")
	}
	if _, err = tx.Exec(ctx, q, id); err != nil {
		return err
	}
	if err = event(ctx, tx, id, "experiment_"+action, "", "operator request"); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
