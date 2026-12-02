# Architecture

Faultline separates admission, scheduling and execution into independent operating-system processes. PostgreSQL holds every accepted job, attempt, experiment cursor and result. Shutting down the browser leaves a running experiment under scheduler control.

## Following a job

1. The Go API authenticates the operator and validates a bounded task. A transaction resolves the idempotency key, checks admission capacity and inserts the job. The API sends its acknowledgment after the commit.
2. A worker locks an eligible row with `FOR UPDATE SKIP LOCKED`, increments its generation and records an attempt. The transaction ends before execution starts.
3. The worker computes a SHA-256 digest, counts words or executes a labeled timing task. A separate goroutine renews the lease. Worker capacity defaults to two concurrent tasks.
4. A valid completion writes one primary-keyed result, closes the attempt and records the terminal transition in one transaction. The scheduler reclaims an expired generation, records the reason and calculates a bounded retry delay.
5. The control room fetches a repeatable-read snapshot after an SSE notification. An export includes job rows, attempts, result timestamps, fault records, ordered events and the experiment configuration. A static recording adds a reconciled measurement summary.

## Process and storage layout

```text
Control room ── HTTP / SSE ── Go API ───────────────────────┐
                                                         │
Normalized workload ── scheduler ── admission / reclaim ──┼── PostgreSQL
                          │                              │     jobs / attempts
                          │ fixed local fault            │     events / results
                          ▼                              │     experiments / faults
                       Toxiproxy ◀── worker A / B        │
                          └──────── worker DB traffic ───────▶ PostgreSQL

Go services ── OTLP/HTTP ── collector ── Jaeger
Prometheus ── scrape API /metrics ── Grafana reads Prometheus
```

The worker route goes through the named proxy in the network-fault profile. API and scheduler have independent connections to the database so they can record an outage on the worker route. A separate integration harness interrupts the API route to test its acknowledgment boundary.

## Table ownership

- **jobs** holds the typed input, canonical payload hash, admission key, active generation, lifecycle state and trace context. The partial readiness and expiry indexes cover queue scans and reclamation.
- **attempts** records start, most recent renewal, expiry, finish and reason per job generation. One worker can own multiple distinct attempts.
- **results** contains one local outcome per job. PostgreSQL enforces uniqueness at commit.
- **events** is the time-ordered history. A trigger appends lifecycle events within the same transaction as the state mutation. Experiment and job indexes support replay and drill-down.
- **workers** tracks process boot identity, latest heartbeat and concurrency capacity. A restarted process reuses its service name with a fresh boot UUID.
- **experiments** stores the immutable workload hash, input transformations, policy, environment, participant names and durable admission cursor. One active experiment keeps attribution and fault cleanup tractable.
- **faults** records the fixed target, requested duration, application acknowledgment, cleanup and any error. The unique active-fault index prevents overlapping faults.

## Dependency choices

Go's contexts and goroutines provide cancellation and bounded execution. pgx exposes PostgreSQL locking, transaction and pool primitives. The OpenTelemetry SDK carries W3C context through an asynchronous database row. Prometheus reads low-cardinality aggregate metrics. Grafana displays those series. Jaeger stores traces in a bounded in-memory local backend. Toxiproxy isolates worker network conditions without host network changes. Docker Compose describes service identity, storage and port visibility. k6 sets an independent offered arrival rate.

React, TypeScript and Vite produce a static client shared by the local application and replay bundle. The custom accessible SVG topology has only a handful of fixed nodes. D3 scales map observed timestamps and queue counts to chart coordinates. Lucide supplies control icons. React Markdown renders the bundled engineering notes. Python's standard library normalizes data and reconciles exports. Playwright operates the built client with a headless Chromium shell.

## Implementation map

- [Service entry point](../cmd/faultline/main.go)
- [Transactional store](../internal/lab/store.go)
- [Worker and heartbeat loop](../internal/lab/worker.go)
- [Admission clock and operator actions](../internal/lab/experiment.go)
- [Local fault controller](../internal/lab/fault.go)
- [Read and write HTTP paths](../internal/lab/http.go)
- [Database schema](../migrations/001_lab.sql)
- [Replay derivation](../frontend/src/model.ts)
- [Offline reconciliation](../scripts/measure.py)

## V2 capacity and recovery

Each completed task releases its slot and signals the worker claim loop. A buffered signal coalesces simultaneous completions. Idle workers also poll on the control tick, which checks heartbeat and drain commands. A partial outstanding-job index covers the admission capacity check as completed history accumulates. V2 supports one through eight processes in the native supervisor. The Compose example starts two. The supervised failure harness can terminate two owned processes together independently of the single-active-fault API. [Worker and population study](performance_v2.md) · [Controlled process-loss study](failure_v2.md)
