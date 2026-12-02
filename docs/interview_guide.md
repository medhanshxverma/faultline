# Defending Faultline in an interview

Start with one logical job. Follow its submission into PostgreSQL, name the transaction that makes it runnable, follow its worker attempt, and find the constraint that protects the result. Then move the crash point. A good answer explains what the client knows, what the next worker can safely do and where to find the evidence.

Use the recorded worker-crash experiment as a small case file. This script picks an expired attempt from the actual export and prints the full job history. It also works if the experiment is rerun with different IDs.

```sh
python3 - <<'PY'
import json
from pathlib import Path
run = json.loads(Path("experiments/worker-crash.json").read_text())
old = next(a for a in run["attempts"] if a["reason"] == "lease expired")
job = old["job_id"]
for e in run["events"]:
    if e["job_id"] == job:
        print(e["at"], e["kind"], e["attempt"], e["worker"], e["detail"])
print("results", [r["outcome"] for r in run["results"] if r["job_id"] == job])
PY
```

For code exercises, use a disposable local database and set `TEST_DATABASE_URL` to its connection string. The integration helper creates a uniquely named schema per test and drops it during cleanup. With that variable absent the PostgreSQL cases skip. Run `go test -race -v ./internal/lab` and read each executed test name. [Test fixture](../internal/lab/store_test.go) · [Go race detector](https://go.dev/doc/articles/race_detector)

## How a worker runs

| Topic | Mechanism to explain | Exercise |
| --- | --- | --- |
| Go goroutines | Each call to `Work` belongs to an independently launched worker process. Each successful claim starts a task goroutine. Another goroutine renews its lease. A process crash takes down all its goroutines. [Worker](../internal/lab/worker.go) · [Supervisor](../scripts/services.py) | Draw two processes at capacity two. For one executing task per process, mark which goroutines and leases survive an exit of worker A. |
| Channels and synchronization | A buffered `slots` channel bounds active tasks. A `WaitGroup` lets a draining worker wait for them. Closing `stop` and receiving from `joined` orders the last renewal before `Finish`. [Worker](../internal/lab/worker.go) | Trace every send, receive and close, including cancellation. Explain why finishing before the renewal goroutine exits would make the sequence harder to reason about. |
| Race conditions | The race detector identifies unsynchronized memory access in executed Go paths. Concurrent SQL ownership needs separate database invariants. The claim test uses a synchronized set to detect duplicate claims while eight goroutines consume real rows. [Tests](../internal/lab/store_test.go) | Increase the parallel claimers in the test and repeat with `-race -count=10`. Explain how SQL bugs can appear even when the race detector stays quiet. |
| Context cancellation | `signal.NotifyContext` stops the claim loop on shutdown. Already-started tasks get their own deadline and can drain. A failed renewal cancels the task context. A later reaper can recover the abandoned lease. [Process startup](../cmd/faultline/main.go) · [Worker](../internal/lab/worker.go) | Make a local unit test cancel the context of a ten-second timing task after a few milliseconds. Check both the returned failure and time taken. Explain what a CPU-heavy future task would need to poll. |

## Where a job becomes durable

| Topic | Mechanism to explain | Exercise |
| --- | --- | --- |
| Database transactions | Submission writes the logical job and a trigger records its first event. Claim and result commit have their own transaction boundaries. Local work happens between those transactions. [Store](../internal/lab/store.go) · [Migration](../migrations/001_lab.sql) | In a test-only schema, begin a transaction, insert a queued job and roll it back. Query both jobs and events. Predict what would break if the event were written after commit. |
| Row-level locking | `FOR UPDATE OF j SKIP LOCKED` picks an eligible row while other transactions can progress on other rows. The updated row and attempt become visible together on commit. [Claim query](../internal/lab/store.go) · [PostgreSQL locking](https://www.postgresql.org/docs/current/explicit-locking.html) | In two database sessions, hold a lock on the earliest queued job in one and run the candidate selection in the other. Explain the implications for strict global FIFO. |
| Job leasing | PostgreSQL assigns a deadline. The worker renews at a fraction of the lease length. The deadline bounds how long a lost worker can retain ownership when the scheduler is healthy. Reclaim and retry may add further delay. [Store](../internal/lab/store.go) · [Worker](../internal/lab/worker.go) | Use one exported expired attempt. Calculate the intervals from its last heartbeat to expiry, expiry to attempt closure, and closure to the next claim. Explain the distinct sources of delay. |
| Fencing tokens | The attempt generation increases on a new claim. Result settlement checks running state, generation and expiry under a job-row lock. The results primary key protects the sink as a second invariant. [Store](../internal/lab/store.go) · [Fence test](../internal/lab/store_test.go) | Follow `TestExpiredAndSupersededCompletion` line by line. Identify the case an expiry check covers before a new generation exists. Predict which assertion would fail if the generation predicate were removed. |
| Idempotency | A key resolves to one job. A digest binds its typed payload and run identity to that key. A matching retry reuses the job ID, and a conflicting retry gets an error. Deduplication precedes the capacity check. [Submission](../internal/lab/store.go) · [HTTP handling](../internal/lab/http.go) | Submit an identical request twice, change one payload field under the same key, then use a different key. Predict IDs, statuses and result count before reading them. |
| At-least-once processing | A worker can finish computation and disappear before committing. Another generation can repeat the work. Within PostgreSQL, a successful logical job has one committed output. External side effects require cooperation from their receiver. [Worker](../internal/lab/worker.go) · [Result commit](../internal/lab/store.go) | Draw a timeline where a hypothetical email was delivered immediately before a crash. Design the receiver's deduplication key. Explain what the database can establish about delivery when no acknowledgment arrives. |

## Overload and scheduling

| Topic | Mechanism to explain | Exercise |
| --- | --- | --- |
| Retry storms | Many first attempts can fail together. If they are eligible again immediately, workers and the database compete with the incoming workload. The synthetic transient fixture creates a controlled failure on the first attempt of each job. [Task execution](../internal/lab/store.go) · [Cases](../scripts/measure.py) | Compare the `immediate` and `backoff` cases. Bin second-attempt start times by 100 ms. Does a smoother distribution cost extra completion time in this run? |
| Exponential backoff | `retryDelay` increases a capped upper bound with the generation. The sample lies between half the cap and the cap, inclusive. Immediate retries use zero delay. Jitter introduces variability even when the workload seed stays fixed. [Retry policy](../internal/lab/store.go) | Compute the lower and upper bounds for generations 1, 2 and 8. Strengthen the unit test to check each generation's expected interval instead of checking only global bounds. |
| Dead-letter handling | Failed attempts close separately. Once the job exhausts its budget, the database moves it to terminal `dead_lettered` and retains the failure reason and history. [Settlement](../internal/lab/store.go) · [State constraint](../migrations/001_lab.sql) | Run a permanent failure with a three-attempt budget. Report logical jobs, failed attempts and committed results as three separate counts. Explain a manual reprocessing design that preserves original evidence. |
| Transactional outbox | PostgreSQL holds both current job state and results today. A future stream relay needs a durable record of what to publish. Writing an outbox entry in the submission transaction closes the commit-before-publish gap. [Submission](../internal/lab/store.go) · [Extension design](reliability_model.md) | Sketch the tables and two transactions. Kill the hypothetical relay after publishing but before marking delivery. Show why duplicate messages are possible and how the existing job generation still protects results. |
| Backpressure | Admission counts outstanding `queued`, `running` and `retry_wait` jobs under a global admission lock. An over-capacity submission is refused. Replay records the refusal and advances its offered-work cursor. [Store](../internal/lab/store.go) · [Replay](../internal/lab/experiment.go) | In the saturation cases reconcile offered, rejected, accepted and terminal jobs. Double the admission limit with fixed worker capacity. Predict which of queue wait, rejected attempts and service rate can change. |
| Scheduling | FIFO uses eligible timestamp and ID. Priority scheduling orders eligible priority classes before those tie breakers. Continuous arrivals at high priority can starve a low-priority job. [Claim query](../internal/lab/store.go) · [Workloads](../scripts/generate_workloads.py) | Compare FIFO and priority using the mixed-priority fixture. Compute median first-claim wait per class and maximum wait. Explain why the neutral-priority Azure sample serves as a control for this comparison. |

## Following an incident

| Topic | Mechanism to explain | Exercise |
| --- | --- | --- |
| Distributed tracing | The API extracts incoming W3C context. Submission injects a `traceparent` into the row, and a worker extracts it when starting an execution span. The result span uses that execution context. The SDK can batch-export over OTLP/HTTP. [Telemetry](../internal/lab/telemetry.go) · [Store](../internal/lab/store.go) · [Worker](../internal/lab/worker.go) | Submit a direct job and identify the saved trace ID and worker attempt. Which database events can you still inspect if the exporter is unavailable? Explain why job IDs belong on spans and events rather than Prometheus labels. |
| Network failures | A fixed target represents the worker database route. Disabling it can stall claim, renewal or completion while the API still talks to PostgreSQL. A timeout can happen after the remote side applied a change. [Fault controller](../internal/lab/fault.go) | Draw the path taken by a job submission and by its worker result. Disconnect the worker link for one local experiment. Identify a failed operation, an expired attempt if present, and the first later successful commit. |
| Health checks | The API liveness handler reports a responsive process. Readiness pings PostgreSQL. Worker health comes from a time-bounded pulse and a worker boot ID. Job ownership has its own deadline. [HTTP health endpoints](../internal/lab/http.go) · [Worker pulse](../internal/lab/worker.go) | Describe a case where API readiness is good and workers cannot reach the database. Which check would detect a worker servicing heartbeats yet executing tasks slowly? What additional measurements would you inspect? |
| Fault recovery | The scheduler reaps expired leases. It records an attempt closure, permits another generation and eventually sees a terminal job. Ending a configured fault, recovering one affected job and clearing the backlog are different timestamps. [Scheduler](../cmd/faultline/main.go) · [Reaper](../internal/lab/store.go) · [Measurement](../scripts/measure.py) | In the crash recording, calculate all three timestamps. Compare the first successful retried attempt with the summary's recovery value. Explain how a second unrelated retry could complicate that metric in a busier system. |
| Docker networking | Native services use local addresses. Compose services can reach each other by service DNS name and container port. Inside a container, loopback addresses that container. Proxy control and database traffic follow different paths. [Native supervisor](../scripts/services.py) · [Proxy paths](../internal/lab/fault.go) · [Compose networking](https://docs.docker.com/compose/how-tos/networking/) | Draw the network from the configured connection strings. Mark the operator entry point, database traffic, proxy management path, and the services that can continue writing recovery evidence during a worker-link fault. |

## Reading measurements

| Topic | Mechanism to explain | Exercise |
| --- | --- | --- |
| Latency percentiles | The benchmark sorts successful jobs' end-to-end durations, computed as terminal timestamp minus creation timestamp. It interpolates between adjacent samples. First-claim wait is a separate interval. Small samples provide weak tail estimates. [Analysis](../scripts/measure.py) · [API summary](../internal/lab/http.go) | Compute p95 by hand for 100, 110, 130 and 300 ms using the implemented rule. Explain why filtering to successes can conceal the experience of rejected or failed requests. |
| Throughput | Completed successes divided by experiment wall time gives run throughput. The live summary uses successes in a trailing ten-second window. Configured arrival rate describes offered work. These denominators answer different questions. [Analysis](../scripts/measure.py) · [Live summary](../internal/lab/http.go) | Recompute throughput from the baseline export, then count successes in a 500 ms slice. Explain why the two rates differ and how pauses or fault cleanup periods enter the run denominator. |
| Workload replay | Relative arrival offsets control admission timing. Arrival speed and duration scaling are independent. PostgreSQL persists the replay cursor so accepted jobs and progress advance atomically. The scheduler can submit multiple due rows during one tick. [Replay](../internal/lab/experiment.go) · [Normalization](../scripts/acquire_datasets.py) | Use one Azure 2021 record to derive a replay offset and scaled duration. Repeat with a 2019 row and identify which timestamps were generated. Compare intended submission offsets with actual job creation times. |
| Performance measurement | Fixed workload checksum, row count, speed, duration scale, worker count and host matter. The admission path has different bottlenecks from background execution. k6's open-model arrival executor can record dropped iterations when it cannot issue the target load. [Benchmark harness](../scripts/measure.py) · [k6 arrival model](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/constant-arrival-rate/) | Repeat a baseline at least three times on one host. Report all observations and their range, then change one parameter. Record load-generator drops, HTTP rejections, accepted jobs and completions separately. |

## What to rebuild personally

AI assisted with the implementation, test harness, dataset transformations, measurements and drafting of this guide. The repository demonstrates the behavior of its code. Personal mastery requires being able to reproduce and modify it independently.

1. Reimplement the claim transaction from its invariants in a disposable branch. Use parallel claimers and the stale-completion test to check it.
2. Extend the retry or scheduling policy, predict one measurable effect and one failure mode, and run two otherwise identical experiments.
3. Reconstruct a crash on paper using only a fresh JSON export. Classify what was directly recorded, what was inferred, and what cannot be known from the available telemetry.
4. Give a five-minute walkthrough without the UI. Locate the result primary key, worker cancellation path, row lock and replay cursor. State which guarantees stop at PostgreSQL and identify one experiment that could falsify a proposed extension.

For deeper study, contrast the single-primary laboratory with protocols that coordinate replicas under failure. MIT's course materials provide a route into consensus and replicated state machines. [MIT distributed systems](https://pdos.csail.mit.edu/6.5840/)

## Walk through the V2 evidence

1. Open the precommit replay. Pause at the row-lock observation for Job 1. Identify which transaction holds the row and which one is waiting. Continue past the successful commit to the rejected generation. Explain why an external email could still be sent twice. [Fault evidence](failure_v2.md)
2. Compute four-worker speedup using the three 1,000-job trials for each worker count. Explain why a 5.34× version improvement at four workers and a 3.34× one-to-four-worker speedup answer different questions. [Comparisons](performance_v2.md)
3. Inspect the 50k plans. Find the number of rows discarded and the shared buffers hit before and after indexing. Explain why the end-to-end percentile measured from durable admission increased even though more jobs finished per second. [Query plans](../benchmarks/probes-v2/admission-plan.json)
4. Sketch the failure between inserting a job into PostgreSQL and publishing its delivery message in a hypothetical second queue. Identify where an outbox, a message ID and generation checks would be needed. Decide what measurement would justify that additional work.
5. Inspect the failure command that reached no worker. Locate the missing application timestamp and the explicit fault error, then separate the jobs' successful terminal states from the experiment's unsuccessful intervention.
