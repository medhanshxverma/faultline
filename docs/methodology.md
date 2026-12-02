# Experiment methodology

The native benchmark series was measured on an Apple M5 with 10 logical CPUs and 16 GiB of unified memory, macOS 27.2.1 arm64. The baseline processes ran natively with PostgreSQL 17.12, Go 1.27.4 and Toxiproxy 2.13.0. Two additional Compose recordings ran on Linux arm64 in a VM with three vCPUs and 4 GiB of RAM. The measurement driver ran on the Mac. Worker capacity was two. The default pool had two independent processes. No CPU or memory reservation was applied. Hardware contention, Go scheduling, database timings and randomized retry jitter introduce run-to-run variation. See the code revision in each recording.

## Inputs and timing

The scheduler admits a bounded prefix of a normalized fixture. Divide relative arrival time by replay speed and multiply source duration by the duration scale. Both values are captured in each configuration. Source duration drives a cancellable timing task. SHA-256 and word counting execute actual application code. Fixture generation uses seed 42. Timing measurements use the PostgreSQL server clock. Trace samples preserve the publisher's altered timestamps.

The worker polls every 70 ms and the scheduler ticks every 30 ms. A claim includes a 1.5 s renewable lease. A heartbeat older than two seconds appears stale in the live worker registry. The browser refresh interval does not determine the stored event timestamps.

## What the numbers mean

- **Offered** counts source rows reached by the replay cursor. Accepted and rejected are distinct from offered. An idempotent duplicate is another submission of the same logical row.
- **Completion throughput** divides successful results by elapsed experiment wall time, including admission and cleanup. The replay instrument uses successful events in the trailing second. The Prometheus summary uses a ten-second trailing window.
- **Queue wait** starts at acceptance and ends at the first claim. **End-to-end latency** ends when success commits. Distributions use linear interpolation of sorted samples. Percentiles from 28 jobs describe those 28 jobs. They are sensitive to individual observations.
- **Recovery time** in the summary runs from fault application to the first successful retried job. Fault removal has its own timestamp. Recovery is undefined if the run has no retried successes.
- **Peak queue** reconstructs eligible and retry-wait states from the persisted events. **Utilization** in archived summaries measures time assigned to attempts divided by available worker slots and experiment duration. It includes expired leases. It is a lease-occupancy estimate. CPU usage was not sampled for these native runs.
- **Reconciliation** cross-checks admitted event IDs against authoritative rows, successful IDs against result IDs, attempt counts against the attempt table, and offered rows against accepted plus rejected. Exports capture the database in a repeatable-read transaction.

## Paired comparisons

Use the same source checksum, count, speed, duration scale, capacity, retry policy, hardware and worker count unless one of them is the independent variable. The comparison panel flags mismatched workload identity, arrival/duration transformations or host class. Inspect both configurations before interpreting differences. The 2021 trace has neutral priorities, so the Azure FIFO/priority pair serves as a negative control. The mixed-priority fixture exercises actual selection differences.

The crash workload was measured three times with and three times without worker loss. Other cases are single-run diagnostics. The one-, two- and four-process scaling runs use the same 28-job fixture with two slots per process. Small samples and a short test window limit generalization.

## Reproduction

Run the local stack and export its operator token into your shell. The runner expects `LISTEN` to be the API host and port and overwrites named recording files. Use a suffix to retain a separate trial.

```sh
python3 scripts/measure.py baseline worker-crash --suffix=-my-trial
python3 scripts/measure.py azure-fifo azure-priority mixed-fifo mixed-priority --suffix=-my-trial
```

The command-line harness waits for the database completion marker. A failed apply or missing cleanup acknowledgment invalidates its recording. The API connection-interruption test is separate because it needs to observe a request that could not be committed.

```sh
API_URL=http://127.0.0.1:8787 RUN_ID="$(uuidgen)" k6 run benchmarks/arrival.js
```

The k6 run targets 20 arrivals per second for ten seconds using four preallocated VUs with a ceiling of twelve. The committed archive contains 201 HTTP submissions, 201 accepted checks and zero admission rejections. k6 reported no dropped-iteration series. API acceptance p95 was 4.118 ms. Job completion latency belongs to the experiment event ledger and is measured separately. [Raw k6 summary](../benchmarks/k6-summary.json)
