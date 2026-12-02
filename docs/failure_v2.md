# Losing a worker between execution and result commit

V2 job 1 finished its 336 ms timing task on worker-a. Its result transaction was trying to acquire the job row when the supervisor terminated the process. At that instant the result table contained zero rows for the job. PostgreSQL kept the accepted job and its first attempt. After the lease expired, worker-b claimed generation 2, executed the task again and committed one result. The affected job's commit occurred **1.583 seconds after the supervisor observed worker-a exit**. An explicit late completion for generation 1 received a fencing error and left the existing value intact. [Recorded incident](../experiments/v2-precommit.json)

## How the boundary was established

A private test connection locked the already-claimed job row while worker-a was executing. The probe waited until PostgreSQL identified this connection as the blocker's owner in `pg_blocking_pids` and the worker's named session reported a lock wait on the exact first query of `Store.Finish`. The call to `Finish` follows the return from `Execute` and shutdown of its lease-renewal goroutine. The probe checked the result count in the same observation. The supervisor then sent SIGKILL to its own worker child, waited for the child to exit, recorded the observation and released the row. [Test probe](../tests/v2/probe/main.go) · [Worker](../internal/lab/worker.go) · [Result transaction](../internal/lab/store.go)

| Replay clock | Durable observation |
| ---: | --- |
| 0.007 s | Job 1 admitted |
| 0.055 s | Generation 1 claimed by worker-a |
| 0.411 s | Supervisor recorded the precommit lock wait |
| 0.424 s | Supervisor recorded worker-a's exit |
| 1.566 s | Scheduler expired the first lease |
| 1.667 s | Worker-b claimed generation 2 |
| 2.008 s | Successful state transition recorded |
| 2.015 s | Experiment reconciled |
| 2.055 s | Generation 1 completion rejected and audited |

Database-clock events mark when the observer committed its evidence. Both the task's local execution and the eventual stored result matter in this example. An external effect performed during execution could have happened twice. The uniqueness guarantee covers the local PostgreSQL result for each accepted job.

## Trial matrix

Ten measured scenarios produced **297 accepted jobs, 287 successes and ten expected dead letters**, across 411 attempts. Reconciliation found zero outstanding jobs, unexplained job IDs or duplicate committed result rows. The 56 rejected arrivals came from the capacity-limited burst. The API and unavailable-target controls below are separate populations. [Manifest and checksums](../benchmarks/reliability-v2/manifest.json)

| Controlled condition | Offered | Accepted | Successes | Dead letters | Attempts | Observed effect |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Exit at the result boundary | 1 | 1 | 1 | 0 | 2 | One expired generation and one fenced late completion |
| Two workers exit together | 30 | 30 | 30 | 0 | 34 | Two worker exits while both held leases, four expirations |
| Two successive exits of worker-a | 48 | 48 | 48 | 0 | 51 | Three expired leases across two distinct boots |
| Graceful exit and process restart | 32 | 32 | 32 | 0 | 32 | The in-flight job committed before exit, replacement registered a fresh boot UUID |
| Temporary worker database disconnection | 24 | 24 | 24 | 0 | 30 | Six leases expired, first retried success 3.801 s after fault application |
| 120 ms downstream database delay | 64 | 64 | 64 | 0 | 64 | Measured query round-trip median 120.624 ms during the fault |
| Saturated queue, limit eight | 64 | 8 | 8 | 0 | 8 | Fifty-six arrivals rejected at admission |
| Transient errors, exponential backoff with jitter | 40 | 40 | 40 | 0 | 80 | Forty first attempts failed, peak 18 queued |
| Same transient errors, immediate retry | 40 | 40 | 40 | 0 | 80 | Forty first attempts failed, peak 11 queued |
| Permanent application errors | 10 | 10 | 0 | 10 | 30 | Every job reached its three-attempt budget |

In the overlapping-loss trial, the supervisor sent two SIGKILL signals 0.022 ms apart. It confirmed that both processes had exited before starting a replacement. Worker-c remained available. The four affected jobs committed 4.525–5.012 seconds after their respective worker-exit observations. During the repeated-loss trial the driver waited for a fresh boot identity and fresh work acquired by that boot before sending the next signal. Recovery ranged from 4.866 to 5.017 seconds for the three affected jobs. These windows include retry eligibility and queue wait. [Overlapping exits](../experiments/v2-overlap.json) · [Repeated exits](../experiments/v2-repeated.json)

For the latency trial the driver timed three sequential `SELECT 1` requests on a connection routed through the same named Toxiproxy link as the workers. All three in-fault requests fell between the database-clock application and cleanup instants. Median round trip was 0.140 ms before the fault, 120.624 ms during it and 0.128 ms after cleanup. The first in-fault request took 241.341 ms. These are three small phase samples. [Raw timing observations](../benchmarks/reliability-v2/latency.json.gz)

The two retry policies used the same 40 arrivals and three-worker configuration. End-to-end p95 was 550 ms with jitter and 433 ms with immediate retries in these single trials. Both had 40 retries. This pair measures behavior for one recoverable first-attempt error per job. It cannot rank retry policies for a shared dependency outage.

## Failed application and duplicate submissions

**Unreachable fault target.** The harness stopped worker-b, waited until its heartbeat became stale, and requested a crash on that role. The scheduler recorded “fault did not reach target before cleanup” and left the application timestamp empty. All 12 accepted jobs completed on the healthy workers. The run was ineligible as a successful fault application. The archive retains the error and the separate job-only reconciliation. [Failed fault recording](../benchmarks/reliability-v2/unavailable-target.json.gz)

**API database interruption.** A second API instance used its own proxy to the private database. With that link disabled it returned HTTP 503 for submission. After restoration, 24 concurrent identical submissions with the same key returned one logical job ID. That job made one attempt and stored the SHA-256 of the submitted input. Reusing the key with different input returned HTTP 409. The accepted population here is one. [API control evidence](../benchmarks/reliability-v2/manifest.json)

Including the 12 jobs in the failed-application control and the one API job brings the three populations to **310 accepted, 300 successful and ten expected dead letters**. The original V1 recordings and the separate V2 scale series have their own denominators.

## Reproduction and interpretation

The completed matrix used PostgreSQL 17.12, Go 1.27.4 and Toxiproxy 2.13.0 on the Apple M5 arm64 test Mac. Three independent Go worker processes each provided two execution slots. Lease duration was 1,500 ms. The release binary used the same worker code for all conditions. The probe and supervisor ran alongside it. The source revision, combined backend source digest, host architecture, actual workload hashes, settings and event timestamps are in the evidence. Shared-host load and the polling interval can shift timings on repetition.

With Go, Python 3.10+, `initdb`, `pg_ctl` and `toxiproxy-server` on PATH, use two new directories. The launcher creates its own password-protected PostgreSQL cluster and loopback proxies, manages its child processes, and stops its cluster on exit. Scratch contains local database credentials. Only sanitized exports belong in a public repository.

```sh
python3 scripts/reliability_v2.py \
  --scratch .local/reliability-trial-01 \
  --output .local/reliability-evidence-01
python3 -m unittest discover -s tests/v2 -p 'test_*.py' -v
```

Each featured replay lives in `experiments/v2-*.json`. The remaining snapshots live under `benchmarks/reliability-v2/` as gzip-compressed JSON. The manifest names each file and its digest. The archive tests independently verify all accepted IDs, terminal states, one result per success, attempt counts, recorded fault application and observed worker generations. [Harness](../scripts/reliability_v2.py) · [Regression checks](../tests/v2/test_reliability.py)

Supervisor exit observations carry the exact role and observed boot identity. The raw PostgreSQL event stream and deadlines stay on the database clock. The final stale-completion audit occurred after the experiment's successful-settlement marker. A crashed worker can lose unexported telemetry even as the job and attempt history survives. This study covers local process, application and link failures on one database primary. Physical database loss and multi-host failover remain outside it.
