# One expired lease, one committed result

The incident recording uses the same 28-job timing workload as the healthy baseline. It starts with two independent workers and two execution slots per process. At 0.476 seconds the targeted process acknowledged the crash request and exited. The process supervisor restarted its service, and the worker observed the fault hold until the controller cleared it.

Job 34 had already acquired a lease on worker-a. At 1.908 seconds the scheduler recorded an expired lease and moved the job into retry wait. Another generation acquired the job. Its result committed once. The event stream retains both attempts and the result inspector exposes the commit timestamp. The fault ended at 2.298 seconds. The first retried success occurred about 3.117 seconds after the onset.

The first baseline finished in 2.516 seconds, with 28 attempts and an end-to-end p95 of 1,874 ms. The crash run finished in 3.618 seconds, with 29 attempts and a p95 of 2,785 ms. Both reconciled 28 accepted jobs to 28 successful results, with zero outstanding jobs or duplicate committed results. Two additional crash runs produced one and two retries. The number of occupied slots at process exit changed across runs.

## What the other experiments revealed

- The worker database interruption produced four lease expirations and eventually 28 results. The independent API-path test got HTTP 503 while disconnected, then succeeded after reconnection.
- A burst of 64 arrivals with admission capacity 12 admitted 12 and rejected 52. With capacity 1,000, it admitted all 64. Comparing latency alone would conceal those rejected arrivals.
- Permanent errors consumed three attempts per job. All eight jobs reached dead letter and committed no successful result.
- In the mixed-priority fixture, median first wait for priority 3 fell from 1,173 ms under FIFO to 183 ms under strict priority. Priority 0 rose from 1,170 ms to 2,240 ms. Aggregate throughput differed by less than one job per second in this pair. Queue discipline changed who waited.
- The 64-row Azure 2021 replay completed at about 31 jobs/s under both policies. It used original arrival relationships accelerated by 100 and duration scale 0.012.

## Revisit the evidence

Open the recorded console, select **Worker loss & lease recovery**, filter the stream to **Faults & retries**, and open job 34. Seek before its first attempt finishes and then to the end. The worker node, queue chart, state counters and inspector use the same cursor. Open Comparison and select the baseline and crash runs to inspect the inputs behind each measurement.

[Crash recording](../experiments/worker-crash.json) · [Healthy recording](../experiments/baseline.json) · [Measurement code](../scripts/measure.py)
