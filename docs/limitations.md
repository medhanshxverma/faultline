# Operating limits

Faultline is a single-host laboratory with one PostgreSQL primary. Disk failure, network partitions between physical machines, multi-region failover, untrusted public operators, arbitrary code execution and external side effects fall outside the tested model. Store local secrets in the generated private configuration. Live write endpoints require the operator bearer token. Bind the stack to loopback and keep the proxy control API on the private service network.

## Work and scheduling

A job may execute again after a lost acknowledgment. The primary-keyed local database sink and fenced finalization constrain committed results. Strict priority can starve low-priority work under continuous arrival. An advisory lock serializes admission for a precise capacity bound and idempotency decision. This choice can cap submission throughput. No multi-host saturation benchmark has been run.

One active experiment owns the replay clock and at most one named fault. Admission pause stops future arrivals. Existing work drains normally. Emergency stop cancels outstanding logical jobs, closes attempts and requests cleanup. A worker verifies its generation before committing and notices cancellation at renewal. If the controller or control database stops, the fault cleanup loop resumes after restart. The operator can remove a local stack to end a test session.

The runner limits runs to 1,000 jobs, five minutes of arrivals and ten seconds per requested timing task. Bundled source samples are smaller. Workload Studio configures job count within the selected sample. Process count is set at startup. The optional Valkey outbox, DAG scheduling and resource-aware placement are design extensions. The LANL recipe uses a scaled published statistic. Its raw failure archive was unavailable from the documented source.

## Measurements and replay

The static site embeds fixed recordings. Live mode requires a loopback API. A snapshot reconstructs logical node observations from persisted events. The live registry exposes recent heartbeat times and process IDs via boot UUIDs. The archived diagram does not have continuous per-process CPU samples or subsecond heartbeat histories. Browser times have millisecond display resolution, while PostgreSQL retains finer timestamps. Named network and crash events mark controller or worker acknowledgments. The independent lease and job events provide observed consequences.

Retention uses the explicit `faultline prune` maintenance command for finished runs or terminal standalone jobs older than 30 days. Export JSON before pruning. Jaeger's in-memory backend has an independent bounded lifetime. The first archived incident recordings precede the addition of scheduler trace context. The later word-count trace is included in the benchmarks directory.

## Development and ownership

Codex generated and tested the implementation, acquired the permitted data, executed local experiments, authored the interface and captured the demonstration. The interview guide gives the portfolio owner exercises for independently reproducing runs, changing policies and explaining trade-offs. Personal engineering claims should reflect the work actually performed.

The V2 stress driver bypasses the bounded Studio workload generator by submitting individually authenticated jobs. Its largest run reconciled 50,000 distinct jobs, offered in waves of up to 128. It does not establish that 50,000 jobs can be pending simultaneously. Valkey has no implemented or measured delivery path in V2. Source provenance and hardware limits appear in the [dataset study](data_v2.md) and [performance study](performance_v2.md).
