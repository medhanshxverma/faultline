# Faultline engineering case study

A worker ran a job to completion and died in the gap before its database commit. The caller had already received an acknowledgment. Could the system still identify the job, give it to a second worker and reject the first worker if it later tried to write? Faultline records the answer at each transaction boundary. This release also examines what happens when the same mechanism handles 50,000 short jobs on a single machine.

![Recorded lease expiration in the V2 replay](media/v2/incident-replay.png)

## What persists when a process disappears

The original design uses an API, a scheduler and independently supervised Go workers. The API commits each acceptance to PostgreSQL. A durable cursor lets the scheduler resume an experiment's workload after a restart. Workers claim eligible rows directly. During network experiments Toxiproxy changes only the worker-to-database link. The API and scheduler can still record events through independent connections. The browser follows committed history through snapshot reads and SSE notifications. A recorded demonstration uses exports of the same history. [Architecture diagram and table ownership](architecture.md) · [Initial 25 experiments](test_report.md)

| Boundary | Enforced invariant | Failure it addresses |
|---|---|---|
| Admission | One key and canonical input identify one logical submission. Conflicting input returns HTTP 409. The response follows commit. | A caller retries after losing a response. |
| Claim | Each claim locks one eligible row, increments its generation, writes the owner and deadline and opens an attempt. Execution follows transaction release. | Concurrent workers competing for the same job. |
| Renewal and completion | The stored generation, state and lease clock must still authorize the proposed mutation after the row lock is acquired. | A paused or disconnected worker returns late. |
| Result | The authoritative outcome, closed attempt and terminal state commit together. The result primary key is the job ID. | A process leaves inconsistent accounting by dying during a write. |
| Reclamation | Expired leases release work for retry or dead-lettering according to the attempt budget. Retry eligibility uses the configured delay. | A lost worker never receives or reports its own failure. |

```mermaid
stateDiagram-v2
    [*] --> queued: admitted
    queued --> running: claim generation
    retry_wait --> running: eligible again
    running --> retry_wait: recoverable error or lease loss
    running --> dead_lettered: exhausted budget
    running --> succeeded: result transaction
    queued --> cancelled: stop
    retry_wait --> cancelled: stop
    running --> cancelled: stop
```

Two slots per worker bound concurrent tasks. Row locking with SKIP LOCKED lets other workers claim different rows. Database time prevents divergent worker clocks from deciding which lease is current. A unique local result and atomic transaction protect the database sink. Calling a payment service or sending a notification inside the task would require a separate contract with that external system. [Store transactions](../internal/lab/store.go) · [Migrations](../migrations/) · [Guarantees and limits](reliability_model.md)

## An incident with a known commit boundary

In the original Job 34 recording, worker A lost its lease and worker B completed the job. In V2, an independent observer first locked the already-claimed row for Job 1. PostgreSQL showed worker A waiting inside its result transaction and zero committed results for that job. The supervisor then killed its own worker process. The scheduler expired the lease, B acquired generation 2 and committed 1.583 seconds after the observed exit. A late generation-1 completion was explicitly attempted and rejected. The final audit event follows the experiment's settlement marker, so the replay cursor includes both.

The supervisor confirmed two simultaneous exits in another trial, and used separate boot UUIDs to verify two successive exits of the same worker in a third. Across ten measured conditions, all 297 accepted jobs reconciled to 287 successes and ten intentionally exhausted jobs. Another 56 jobs were turned away at saturation. An unavailable-target control completed its work on healthy workers but recorded that fault application failed. These populations stay separate in the report. [Incident clock, conditions and recovery windows](failure_v2.md) · [Raw event history](../experiments/v2-precommit.json)

## Finding capacity that already existed

Instrumenting the normal HTTP-to-result path exposed the 70 ms wait for V1 workers to reconsider free slots. A completion wake-up let a worker refill immediately. Four-process, eight-slot occupancy moved from roughly 13% to 69% across the matched V1 and V2 trials. A second issue emerged only after accumulating completed history. The admission capacity check scanned 50,000 settled rows while holding a lock shared by submitters. A partial index restricted the scan to outstanding work. At 50k, the indexed run sustained 592.7 jobs/s, compared with 369.0 jobs/s for refill alone. Under the same submission policy the faster path also increased post-admission queue wait. The performance study reports that regression alongside the gain.

Three repetitions per worker count give an eight-worker median of 928.7 jobs/s, or 5.08 times the one-worker rate. Removing the synthetic delay or reducing submitter count changed different parts of the latency distribution. A delivery broker would add synchronization and outage cases while leaving the measured admission lock in PostgreSQL. Valkey remains an evaluated extension. [Methods, chart and all three configurations](performance_v2.md)

## Workload evidence and verification

The large scale trials use deterministic, uniquely identified inputs so all recorded digests can be checked. Three further replays use a new Azure Functions 2021 window, a modeled Azure 2019 aggregate, and observed Google Borg 2011 lifecycle times. Each attaches a genuine local outcome to its traced or generated timing. Alibaba contributes dependency statistics. Historical LANL repair medians come from the primary research paper after raw download attempts failed. These inputs represent different source populations and are explicitly labeled in the Studio and provenance manifest. [Selection rules, limits, checksums and licenses](data_v2.md)

Single-machine process and link faults can test stale generations and lost acknowledgments. They leave storage corruption, loss of the database primary, regional outages, independently clocked nodes and external side effects unresolved. The 128-job closed-loop waves also leave open-loop saturation at these rates unmeasured. A useful next experiment would introduce an independent offered-arrival clock and measure client-side waiting, admission rejection and durable completion together. [Verification](v2_test_report.md) · [Scope and operational constraints](limitations.md)

## Authorship

The portfolio owner supplied the product direction and specified the test conditions, integrity requirements, dataset priorities, visual references, publication limits and the evidence needed to justify an extra queue. Codex implemented the code and interface, executed the measurements and tests, prepared the recordings and wrote the technical material. There is no independent owner-run replication recorded in this release. The interview guide ties each claim to a reproducible exercise. [Interview guide](interview_guide.md) · [Résumé wording](resume.md)
