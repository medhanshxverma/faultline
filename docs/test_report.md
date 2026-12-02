# Verification report

Executed locally on December 2, 2026. A real PostgreSQL instance backed the queue throughout integration testing. The native test host was an Apple M5 with 16 GiB RAM, running macOS 27.2.1 on arm64. The Linux Compose check used an Ubuntu 26.04 arm64 VM with three vCPUs and 4 GiB RAM, Docker Engine 29.10.1 and Compose 5.8.1.

## Backend, data and browser

- **Go:** Five tests passed under `go test -count=1 -race -v ./...` with `TEST_DATABASE_URL` set. They exercised bounded task inputs and retry jitter, concurrent duplicate submissions, eight parallel claimers, strict priority, capacity rejection, dead-letter finalization, invalid transitions, expiry and superseded result rejection. A lock-wait regression held a job row past its deadline and confirmed the original worker could not commit. `go vet ./...` passed.
- **Python:** Nine tests passed under `python3 -m unittest discover -s tests -p 'test_*.py' -v`. Seven validate integrity, source units, modeled aggregate counts, fixture generation and invalid input. Two recalculate ledger invariants and selected failure effects from all archived records.
- **Browser:** Four Playwright tests passed with the headless Chromium shell. Tests exercised the recorded clock, service selection, job drill-down, filtered streams, run/config exports, 390-pixel layout, data documentation, matched comparisons, authenticated job submission, experiment launch, updates from the running backend and authorization errors. The latest native run also compared a newly completed local experiment. The final lightweight Compose run also passed the local comparison check with the optional monitoring containers stopped.
- **API interruption:** A separate owned Toxiproxy process severed only the test API's database route. A submission returned HTTP 503. After restoration, repeating the same key returned the same durable job ID and an independent worker completed it.
- **Pause and cancellation:** A running long-job fixture held its admission cursor while paused, advanced after resume, and recorded terminal states and closed attempts after cancellation.
- **Static distribution:** The self-contained HTML was checked in a headless file-origin session with external HTTP requests observed. Its initial incident, inspector, recorded comparison and library render alongside embedded attribution.
- **Media:** Two screenshots and a 36.04-second captioned VP9 walkthrough were captured from the production UI. The recorder selected the recovered job from the event data. Representative video frames were decoded and inspected.

[Captured test output](../benchmarks/validation.txt)

## Execution and recovery evidence

Each of the 25 saved run snapshots passed reconciliation. Across the archive there were 926 accepted jobs, eight deliberate dead letters and 918 successful results. The matched native crash series used one or two extra attempts per run. Different slot occupancy at crash time accounts for variation in the number of affected jobs.

The Linux Compose run brought up PostgreSQL, migrations, API, scheduler, two worker containers and Toxiproxy. The optional profile also started the collector, Jaeger, Prometheus and Grafana. A worker crash and worker-link interruption both reconciled all 28 accepted jobs in each experiment. The reports record Linux arm64 and the code revision. Prometheus reported two active workers. Grafana served the provisioned six-panel dashboard. Jaeger's query API returned scheduling, worker and commit spans from the same propagated trace. [Monitoring evidence](../benchmarks/compose-observability.json) · [Native cross-process trace](../benchmarks/word-count-trace.json)

k6 2.4.0 completed its fixed-arrival-rate test with 201 successful submission checks. No request was rejected. The generator reported zero dropped iterations by absence of the dropped-iterations metric. [Raw summary](../benchmarks/k6-summary.json)

## Run the checks

```sh
# Real integration database. Tests create and drop only their own disposable schema.
go test -count=1 -race -v ./...
go vet ./...
python3 -m unittest discover -s tests -p 'test_*.py' -v

# With the local lab running and its operator token exported.
cd frontend
npm ci
npm run build
npx playwright install chromium --only-shell
LAB_URL=http://127.0.0.1:18787 npm test
```

For the API-interruption harness, use the repository root, expose `toxiproxy-server` on PATH, build `bin/faultline`, and set `DATABASE_URL` to the dedicated native lab database using a loopback host and explicit port. Set `LISTEN` and `OPERATOR_TOKEN` for the running stack. Run `python3 tests/reliability.py`. The test reserves three loopback ports and terminates its own child processes.

## Issues found during verification

The first UI test could not resolve a workload selector by its precise accessible label. An explicit control label fixed the lookup and the suite passed on rerun. Default API port 8787 was occupied on the Mac, so the Apple Silicon launcher uses 18787. The earlier startup attempt led to a preflight check that reports a busy port before starting PostgreSQL.

A query for the first job's full trace during a hard worker exit found only the persisted scheduler spans. A process can exit before its SDK batch exports. A later job from the same run had both worker and scheduler spans. The durable job ledger preserves committed state independently of trace delivery.

The repository includes a GitHub Actions validation workflow. No remote CI run or deployment has been performed. Linux amd64, multi-host failover and Valkey delivery have no executed test results here.
