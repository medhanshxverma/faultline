# Measuring two bottlenecks in a PostgreSQL job queue

Four worker processes completed a fixed 1,000-job workload at a median **114.5 jobs/s on V1 and 610.9 jobs/s on V2**, a 5.34× increase. Median per-trial completion p95 fell from 1,015.5 to 157.2 ms. Both configurations used eight execution slots, the same task bytes and the same submission protocol. The 25 original V1 experiments are a different series. [Three original-binary trials and sixteen final trials](../benchmarks/scale-v2/)

![Worker throughput by process count and the four-worker population sweep before and after the admission index](media/performance-v2.png)

## Worker capacity

Each cell below is the median of three independent 1,000-job runs. Efficiency is throughput divided by worker count times the reciprocal of the one-worker median. Occupancy is the sum of recorded claim-to-finish intervals divided by elapsed time times total slots. It includes the time an attempt holds its lease during database operations. The points in the chart show the individual runs.

| Version | Workers | Jobs/s, median (range) | Speedup vs V2 one worker | Efficiency | Lease occupancy | Completion p95 |
|---|---:|---:|---:|---:|---:|---:|
| V1 | 4 | 114.5 (114.5–114.6) | — | — | 13.2% | 1,015.5 ms |
| V2 | 1 | 182.8 (182.2–183.5) | 1.00× | 100% | 84.0% | 614.0 ms |
| V2 | 2 | 363.3 (363.0–365.1) | 1.99× | 99% | 82.4% | 283.1 ms |
| V2 | 4 | 610.9 (587.6–611.2) | 3.34× | 84% | 68.7% | 157.2 ms |
| V2 | 8 | 928.7 (927.7–929.0) | 5.08× | 64% | 52.2% | 103.0 ms |

**Why V1 left slots empty.** A worker claimed in batches until full, then returned to a control loop paced by a 70 ms ticker. An 8 ms task could release its slot early and wait for the next tick. V2 sends a coalescing wake-up when a task releases capacity. Heartbeats, drain commands and periodic empty-queue checks still use the control clock. Claims and completions retain their original transaction boundaries. With refill alone the four-worker median already reached 604.9 jobs/s. A regression test supplies just one control tick and requires six tasks to finish through a single slot. [Worker](../internal/lab/worker.go) · [Regression](../internal/lab/refill_test.go) · [Intermediate trial data](../benchmarks/refill-only/)

## Population sweep

Four workers, two slots each. The 1,000-job row uses medians of per-run statistics. Each larger row is one complete trial per configuration. Queue time covers admission to first claim. Completion time covers admission to terminal update. Acceptance measures the HTTP caller's request-to-response time. All values except throughput are milliseconds.

| Jobs | Jobs/s, refill only → indexed | Final acceptance p95 | Final queue p50 / p95 / p99 | Final completion p50 / p95 / p99 |
|---:|---:|---:|---:|---:|
| 1,000 | 604.9 → 610.9 | 3.6 | 88.5 / 148.3 / 162.0 | 97.7 / 157.2 / 171.7 |
| 5,000 | 606.6 → 606.5 | 3.0 | 95.8 / 156.3 / 167.3 | 104.7 / 166.2 / 177.0 |
| 10,000 | 535.2 → 608.1 | 3.3 | 97.8 / 158.4 / 168.5 | 107.0 / 167.6 / 177.6 |
| 25,000 | 542.5 → 603.9 | 3.4 | 97.1 / 159.9 / 169.6 | 106.1 / 168.8 / 178.6 |
| 50,000 | 369.0 → 592.7 | 4.5 | 95.5 / 158.4 / 176.8 | 104.7 / 168.0 / 187.1 |

**Why growing history slowed admission.** Before the index, the 50k run's acceptance p95 was 37.885 ms while execution p95 stayed at 9.524 ms. Every admission counted outstanding jobs under a capacity-protecting advisory lock. On the same drained 50k table, seven measurements of that count gave a median 3.174 ms. Its sequential scan visited 2,595 shared buffers and discarded 50,000 settled rows. A partial index covering only queued, running and retry-wait rows reduced the median to 0.002 ms and the recorded plan to one buffer. The query remained under the same lock. That comparison isolates the count on a drained table. The full rerun measures the additional cost of maintaining the index on active work. [Plans and samples](../benchmarks/probes-v2/admission-plan.json) · [Migration](../migrations/003_outstanding_admission.sql)

At 50k, acceptance p95 fell to 4.515 ms and throughput increased 61%. **Post-admission completion p95 rose** from 109.1 to 168.0 ms. Faster admission left more accepted work waiting for a worker. A closed-loop producer can move waiting between the client and the queue. These two p95 values describe different populations and clocks and cannot be added to obtain a request-to-result p95.

## What still limits scaling

In the indexed 50k run, 394 of 748 observations of active PostgreSQL client sessions were waiting for the admission advisory lock. Another 64 observed lightweight locks and 29 observed I/O. Database counter deltas show zero deadlocks, 112 blocks read and 13,499,635 hits. Busy sessions sampled every 200 ms give a view of where requests accumulate. Individual counts cannot estimate the percentage of wall time spent in a wait. The Go API, scheduler and workers together used 41.433 CPU seconds and peaked at 145.02 MiB summed resident memory in that run. This excludes the PostgreSQL server, load generator, filesystem cache and browser. [Full 50k result](../benchmarks/scale-v2/v2-50000-w4-t1.json)

| 5,000-job diagnostic, eight workers | Jobs/s | HTTP acceptance p95 | Task execution p95 | Sampled admission waits / active observations |
|---|---:|---:|---:|---:|
| Eight clients, 8 ms task delay | 907.7 | 2.574 ms | 9.551 ms | 25 / 52 |
| One client, 8 ms delay | 874.6 | 0.745 ms | 9.998 ms | 0 / 24 |
| Eight clients, zero delay | 1,472.2 | 7.125 ms | 2.762 ms | 47 / 82 |

Reducing the number of clients removed observed advisory waits and also reduced achieved throughput. Removing the task delay increased throughput by 62% and increased acceptance latency. Execution time, serialized admission and the submission/drain barriers all matter. These single probes do not isolate network overhead or establish a maximum claim rate. [Probe records](../benchmarks/probes-v2/)

**Valkey decision.** Keep PostgreSQL as the only queue for this release. Completion wake-ups and the partial index addressed two measured causes without another failure boundary. A delivery stream would still need durable admission, ownership fencing and a transactional outbox to survive a crash between database and stream writes. Consumer-group redelivery would add pending-entry reclamation and duplicate-delivery tests. A future comparison would need evidence that claiming or wake-up dominates after accounting for admission and task time, then matched trials including a delivery outage. There is no Valkey benchmark or performance claim in this release. [Valkey pending-entry reclamation](https://valkey.io/commands/xautoclaim/) · [Queue design](architecture.md)

## Measurement and reproduction

Trials ran natively on one Apple M5, 10 logical CPUs, 16 GiB, macOS 27.2.1 arm64, Go 1.27.4 and PostgreSQL 17.12 with I/O timing enabled. The database instance was dedicated to this series, with a fresh schema, new API, scheduler and worker processes for each trial. OS caches and host background load persisted. There were no warm-up deletions or discarded slow measured trials. An early fixed-port launch encountered a bind failure before accepting work. The driver now chooses an ephemeral port. The larger series has no confidence intervals. Performance across machines, over a WAN or under sustained unbounded arrivals remains unmeasured.

Eight keep-alive HTTP clients submit up to 128 jobs and wait for that wave to settle before the next one. Every job waits 8 ms and computes a real SHA-256 over its indexed string. Throughput divides successful logical jobs by monotonic elapsed time from first submission through the last observed drain. Each result contains the workload hash, durations, percentiles, resource samples summarized into counters, and row reconciliation. The driver compares all acknowledged IDs against durable rows and checks each digest independently. All **102,000** jobs in the sixteen indexed primary trials succeeded on the first attempt. The three V1 trials add 3,000 jobs. Healthy trials have no recovery interval. Failure recovery windows are reported separately. [Driver](../scripts/scale_v2.py) · [Failure study](failure_v2.md)

Use a disposable local PostgreSQL database and a role that can create schemas. Set DATABASE_URL in your shell. The harness rejects non-loopback database hosts, retains trial schemas and writes per-service logs to the supplied file. The Studio has its own 1,000-job bound. These trials exercise the regular job API directly.

```sh
python3 -m venv .local/perf-env
.local/perf-env/bin/pip install -r benchmarks/scale-v2-requirements.txt
mkdir -p .local/results
go build -o .local/faultline ./cmd/faultline
.local/perf-env/bin/python scripts/scale_v2.py --binary .local/faultline \
  --version v2 --revision "$(git rev-parse --short HEAD)" --jobs 50000 --workers 4 \
  --log .local/results/services.log --output .local/results/50000-w4.json
```

Repeat for the listed sizes and worker counts. For the matched baseline, unpack the public v1.0.0 tag into a separate directory, build that checkout's binary there, and use the current driver with --source pointing to the unpacked checkout, --binary pointing to its binary and --version v1. The source directory determines which migrations the binary runs. The full sequence uses three trials per worker count at 1,000 jobs and one trial per larger size. Render the bundled chart with matplotlib installed and `python3 scripts/plot_v2.py`.
