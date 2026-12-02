package lab

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5"
	"io"
	"net/http"
	"time"
)

// All proxy paths and the upstream proxy name are constants; the operator supplies neither.
func (e Engine) proxyRequest(ctx context.Context, method, path string, body any) error {
	if e.Proxy == "" {
		return errors.New("worker-db proxy is unavailable in this profile")
	}
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, method, e.Proxy+path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	client := http.Client{Timeout: time.Second}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 && !(method == "DELETE" && res.StatusCode == 404) {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 256))
		return fmt.Errorf("proxy returned %d: %s", res.StatusCode, msg)
	}
	return nil
}
func (e Engine) FaultTick(ctx context.Context) error {
	tx, err := e.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var id int64
	var kind, target, run string
	var applied, expired, abandoned, cancelled bool
	err = tx.QueryRow(ctx, `SELECT f.id,kind,target,experiment,applied_at IS NOT NULL,coalesce(applied_at+duration_ms*interval '1 millisecond'<=clock_timestamp(),false),
 requested_at+interval '6 seconds'<clock_timestamp(),e.status='cancelled' FROM faults f JOIN experiments e ON e.id=f.experiment WHERE ended_at IS NULL FOR UPDATE OF f SKIP LOCKED LIMIT 1`).Scan(&id, &kind, &target, &run, &applied, &expired, &abandoned, &cancelled)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	network := kind == "latency" || kind == "disconnect"
	end := expired || cancelled || (!applied && abandoned)
	var problem string
	if end && network {
		// Reconcile unknown outcomes as well as successfully acknowledged applies.
		if kind == "latency" {
			err = e.proxyRequest(ctx, "DELETE", "/proxies/worker-db/toxics/faultline-delay", nil)
		} else {
			err = e.proxyRequest(ctx, "POST", "/proxies/worker-db", map[string]any{"enabled": true})
		}
		if err != nil && e.Proxy != "" {
			return err
		}
	} else if network && !applied {
		if kind == "latency" {
			err = e.proxyRequest(ctx, "POST", "/proxies/worker-db/toxics", map[string]any{"name": "faultline-delay", "type": "latency", "stream": "downstream", "attributes": map[string]int{"latency": 120, "jitter": 0}})
		} else {
			err = e.proxyRequest(ctx, "POST", "/proxies/worker-db", map[string]any{"enabled": false})
		}
		if err != nil {
			problem = err.Error()
			if e.Proxy != "" { // The call may have applied. A later tick restores the proxy before the run closes.
				_, qerr := tx.Exec(ctx, "UPDATE faults SET error=$2,requested_at=clock_timestamp()-interval '7 seconds' WHERE id=$1", id, problem)
				if qerr != nil {
					return qerr
				}
				return tx.Commit(ctx)
			}
			end = true
		} else {
			if _, err = tx.Exec(ctx, "UPDATE faults SET applied_at=clock_timestamp() WHERE id=$1", id); err != nil {
				return err
			}
			if err = event(ctx, tx, run, "fault_applied", target, kind); err != nil {
				return err
			}
		}
	}
	if end {
		if !applied && problem == "" {
			problem = "fault did not reach target before cleanup"
		}
		if _, err = tx.Exec(ctx, "UPDATE faults SET ended_at=clock_timestamp(),error=coalesce(error,nullif($2,'')) WHERE id=$1", id, problem); err != nil {
			return err
		}
		ev := "fault_ended"
		detail := kind
		if problem != "" {
			ev = "fault_error"
			detail = problem
		}
		if err = event(ctx, tx, run, ev, target, detail); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}
