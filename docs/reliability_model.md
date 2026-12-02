# Reliability model

A committed PostgreSQL job is the unit of responsibility. Workers may execute its task repeatedly. One transaction commits its terminal success, result and event history. The guarantee ends at the PostgreSQL result sink and depends on the durability of that database. The system assumes trusted Faultline processes with access to the database. [Store](../internal/lab/store.go) · [Schema](../migrations/001_lab.sql)

## State, ownership and acknowledgments

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: worker claims an eligible row
    running --> succeeded: result commits
    running --> retry_wait: failed attempt or expired lease, budget remains
    retry_wait --> running: eligibility time reached, fresh generation
    running --> dead_lettered: exhausted attempt budget
    queued --> cancelled
    retry_wait --> cancelled
    running --> cancelled
```

A trigger validates lifecycle updates and appends the corresponding event inside the modifying transaction. The job carries the current attempt generation. Each claim increments it and inserts one attempt keyed by job and generation. The lease becomes active at the transition to `running`. Timestamps derive from PostgreSQL's clock. Use `attempts` to find individual executions, `jobs` to count logical submissions, and `results` to count committed successes. [Schema and transition trigger](../migrations/001_lab.sql)

| Boundary | Transaction or observation | Consequence after an interruption |
| --- | --- | --- |
| API submission | Validate the typed payload, serialize admission, look up the key, insert the job, commit before returning success | A lost response leaves the client uncertain. Repeating the original key and payload discovers the committed ID or creates the job |
| Replay admission | Lock the run, insert its due jobs or count refusals, advance its cursor in the same transaction | A scheduler restart resumes from the durable cursor. A refused row consumes an offered-workload position |
| Worker claim | Lock an eligible row, increment the generation and insert the attempt, commit before local work begins | A process exit after commit leaves a running job whose lease can expire |
| Execution and renewal | Run outside the claim transaction. Update the expiry only for a current, unexpired generation | A failed renewal cancels local work. Committing a result still requires a separate fence check |
| Success | Lock the job, validate generation, state and expiry, insert its sole result, close the attempt and write terminal state and event | Rollback leaves no partial success. If the commit succeeded but its response was lost, the terminal state prevents a second commit |
| Failure or reclamation | Close the attempt, choose retry or dead letter, set the eligibility timestamp and persist the reason | The scheduler can reclaim expired jobs after it reconnects. A valid final-attempt failure leaves durable evidence for inspection |

Review the paths at their definitions. [Submission, claim and settlement](../internal/lab/store.go) · [Replay cursor and cancellation](../internal/lab/experiment.go) · [Worker execution](../internal/lab/worker.go)

### Why a timeout and a generation?

A slow worker can hold a stale claim after another worker has started. The generation distinguishes owners across reassignment. The expiry check also rejects the first worker's result during the interval *before* reassignment. Closing a lease in the database never revokes computation already performed. Result settlement is serialized by the job-row lock. The validity decision occurs while that lock is held, and a competing reaper or replacement claim must wait or skip the row. `TestExpiredAndSupersededCompletion` exercises expiry before reclaim, late completion after reclaim and redelivery of an already committed completion. [Integration tests](../internal/lab/store_test.go) · [PostgreSQL locking](https://www.postgresql.org/docs/current/explicit-locking.html)

### Liveness and recovery

The process heartbeat, worker boot ID and job lease answer different questions. The heartbeat is a recent database observation. A boot-ID change records a new process incarnation. A job lease grants a particular generation authority over one result. Reclamation depends on the lease clock. A paused or unreachable process can look identical to a terminated one from the database's perspective. [Worker pulse and renewal](../internal/lab/worker.go) · [Reaper and worker configuration](../cmd/faultline/main.go)

Eventual completion requires a reachable durable primary, a running scheduler for expired leases, available worker capacity, an eligible job and a task capable of success before its retry budget expires. Saturation, continuous high-priority arrivals and permanent failures can prevent successful completion. Losing the single PostgreSQL primary or its volume can remove the only authoritative copy. Data replication, backup recovery, storage-failure survival and high availability are outside the validated experiment boundary. [Claim ordering and limits](../internal/lab/store.go)

## Experiments and observability

A worker-crash command is handled by the named worker and causes that process to exit. Its supervisor can restart it. The worker's applied timestamp is committed before exit, so that timestamp indicates acceptance of the command. New process identity, missed renewals, attempt closure and later completion supply further evidence. A drain follows a different path. It stops claiming and waits for current goroutines to finish. [Worker and fault state](../internal/lab/worker.go) · [Native process supervisor](../scripts/services.py)

The fixed network target is the worker-to-PostgreSQL connection through Toxiproxy. Applying a downstream delay or disabling that proxy affects the workers that use it. The API and scheduler retain their direct PostgreSQL path in this experiment. The fault controller records requested, applied and ended states, and reconciles an uncertain proxy response by trying to remove the toxic or re-enable the connection. Cleanup needs the controller, its database and the proxy control interface to become reachable again. Observing a new attempt or a cleared backlog is stronger evidence of recovery than the scheduled end time. [Fault controller](../internal/lab/fault.go) · [Toxiproxy](https://github.com/Shopify/toxiproxy)

A repeatable-read export uses one snapshot for jobs, attempts, results, faults and events. The benchmark checks agreement between the queued event ledger, job IDs, admission cursor, rejections, terminal states, generations and successful result IDs. Repeatable read prevents an export from combining observations taken on opposite sides of a concurrent commit. An empty result set for a failed job can be correct. An unexplained **missing accepted job** would be a different outcome. Data age, test scale and fault type belong with any reliability claim. [Snapshot implementation](../internal/lab/http.go) · [Reconciliation checks](../scripts/measure.py) · [PostgreSQL isolation](https://www.postgresql.org/docs/current/transaction-iso.html)

## Design trade-offs

- **PostgreSQL as queue and result sink.** One authoritative transaction couples row ownership, result uniqueness and durable history. Queue polling, index maintenance, progress writes and metrics scans also share the primary. The eligibility and expiry partial indexes limit the rows considered in important paths. Inspect the actual plan with a representative backlog before changing them. [Migration](../migrations/001_lab.sql)
- **Skip locked claims.** Competing workers can make progress past locked candidates, with weaker ordering under contention. FIFO orders eligible jobs by availability and ID. Priority can repeatedly favor new high-priority work. Measure per-class wait distributions before claiming fairness, and test aging if long-lived low-priority jobs matter. [Claim query](../internal/lab/store.go) · [PostgreSQL SELECT](https://www.postgresql.org/docs/current/sql-select.html)
- **Admission, retries and overload.** A transaction-scoped advisory lock serializes duplicate detection and the capacity check. It simplifies correctness and can limit admission throughput. `retry_wait` and `running` count toward the bound. Capped exponential delay with randomized jitter spreads retry eligibility. Strong overload can still exhaust the attempt budget or delay new work. [Submission and retry policy](../internal/lab/store.go)
- **One active experiment.** A partial unique index keeps one laboratory experiment open at a time, and another limits open faults. The design makes run attribution easier. General-purpose multitenant admission, isolation and quotas would need a different resource model. [Schema](../migrations/001_lab.sql)
- **External side effects.** A hypothetical email send or payment can succeed just before a worker loses its lease. The local result primary key cannot undo it. That integration needs its own durable operation ID, receiver-side deduplication or a transactional receiver. A timeout leaves the remote outcome uncertain. [Result settlement](../internal/lab/store.go)

### Optional Valkey delivery design

The implemented system uses PostgreSQL alone for delivery. No measured bottleneck here establishes a need for a second queue. Valkey Streams could reduce polling by waking consumers when work arrives. Consumer groups track pending deliveries, and `XAUTOCLAIM` transfers idle pending entries. A consumer still needs PostgreSQL to establish a valid job generation and commit the result. [Valkey XAUTOCLAIM](https://valkey.io/commands/xautoclaim/) · [PostgreSQL authority](../internal/lab/store.go)

For a future implementation, insert an outbox row keyed by job ID in the same transaction as job creation. Have a relay publish an entry, then mark that outbox row delivered. A crash between publish and mark can yield two stream entries. Both should refer to the same logical job. A consumer acquires the authoritative lease and acknowledges the stream entry only after durable handling. Record how an already-running, expired or terminal job is handled on redelivery. Maintain a reconciliation path across a prolonged Valkey outage. Test failure before publish, failure after publish, failed acknowledgment, stream loss and eventual catch-up against the existing PostgreSQL-only workload and sink. These are design exercises for an extension. [Valkey consumer groups](https://valkey.io/commands/xreadgroup/) · [Acknowledgments](https://valkey.io/commands/xack/)
