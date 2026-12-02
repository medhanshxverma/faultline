# Faultline

**Break it. Understand it. Rebuild it.**

Faultline is a local distributed job-processing lab. Submit a real Go task, terminate a worker during execution, then follow its job from an expired lease to a fenced result commit in PostgreSQL. The control room uses the same event history for live observation and recorded replay.

![Control room paused at a recovered job’s lease expiration](docs/media/control-room.png)

**Explore the incident** in the [36-second walkthrough](docs/media/faultline-walkthrough.webm) or open the standalone `Faultline-Replay.html` supplied with the project download. In the replay, open job 34, seek through its two attempts and compare the run with the healthy baseline. The ZIP also includes a Git bundle. To restore the development history, run `git clone faultline-history.bundle faultline-history` from the extracted project root. The offline HTML contains its recordings and software notices. It works without a database, network connection or account.

## Start the live lab

Run commands from this repository. Startup scripts print the local URL and the location of the private operator token. Enter that token in the control room to run workloads or apply a predefined fault. No startup command opens a browser.

### Apple Silicon Mac

With Python 3.10+, Git, Node.js and npm on PATH, run:

```sh
python3 scripts/start_mac.py
```

The launcher installs checksum-verified Go 1.27.4, PostgreSQL 17.12 and Toxiproxy 2.13.0 under `.local/tools`, builds the application, initializes a private database and starts two worker processes. Node 26.13.1 was used for verification. Open **http://127.0.0.1:18787/?live=1** and use the token in `.local/operator-token`. Ctrl-C stops the child processes and database. Restarting preserves the data. Set `--workers 1`, `--workers 2` or `--workers 4` to reproduce pool-size comparisons.

### Docker Compose on macOS or Linux

A running Docker Engine with Compose and Python 3 are required. The following invocation was exercised in an isolated Linux arm64 VM. The port override avoids a different service using the default port on the test Mac.

```sh
python3 scripts/init_env.py
LAB_API_PORT=18789 docker compose up --build -d
```

Open **http://127.0.0.1:18789/?live=1**. The operator token is in `.env`. Without a port override, `make up` uses 8787. PostgreSQL data persists in the project volume. The migration service runs before the API, scheduler and workers. The proxy control API and PostgreSQL have no published ports.

To add the verified telemetry stack:

```sh
LAB_API_PORT=18789 OTEL_EXPORTER_OTLP_ENDPOINT=http://collector:4318 docker compose --profile observe up --build -d
```

Grafana is on loopback port 3000. Sign in as `admin` using `OPERATOR_TOKEN` and open **Faultline / queue & recovery**. Jaeger uses 16686 and Prometheus uses 9090. Stop either profile while retaining its records with `docker compose --profile observe down`.

Linux developers with Go, Node/npm, PostgreSQL tools and optional Toxiproxy already installed can also run `python3 scripts/native.py`. The same launcher was verified natively on macOS. Its default port is 8787. Set `LAB_API_PORT`, `LAB_DB_PORT`, `LAB_PROXY_PORT` or `LAB_PROXY_CONTROL_PORT` to choose unused local ports.

## Try a failure

1. In **Control room**, open **Job submission & worker status**. Submit a string and inspect the committed SHA-256 digest.
2. In **Failure lab**, choose **crash**, target **worker-a**, and start the default 28-job crash workload. The worker acknowledges its command, exits, and restarts under supervision. The recovery loop reclaims any expired leases.
3. In **Incident replay**, select the completed local run, seek to a retry and inspect its job. A running experiment also exposes pause, resume and emergency stop in the control room.
4. In **Workload studio**, select `azure-2021` to inspect the observed arrivals. Arrival speed and task duration have independent controls. Compare completed trials in **Comparison**, or export their JSON.

Faults include worker exit, graceful drain, slowed tasks, fixed worker-to-database latency and temporary disconnection. Application-error and burst fixtures exercise retry and admission policies. The worker path uses a dedicated named Toxiproxy proxy. A separate integration test isolates the API's database connection.

## Measured results

The archive contains **25 completed experiments**. Across them, 926 accepted jobs reconcile to 918 successes and eight expected dead letters. The recorded runs contain zero outstanding jobs, unexplained missing jobs or duplicate committed results. The API load test and correctness tests are separate populations.

| Native trial | Accepted | Successes | Attempts | Successful jobs/s | Completion p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Healthy, two workers | 28 | 28 | 28 | 11.13 | 1,874 ms |
| Worker-a crash, two workers | 28 | 28 | 29 | 7.74 | 2,785 ms |
| Worker database link interrupted | 28 | 28 | 32 | 5.89 | 4,518 ms |
| Same healthy workload, one worker | 28 | 28 | 28 | 4.76 | 4,946 ms |
| Same healthy workload, four workers | 28 | 28 | 28 | 18.58 | 817 ms |

![Three paired healthy and crash experiments. Horizontal marks denote arithmetic means.](docs/media/paired-trials.png)

The parallel workers ran on one Mac. Throughput above counts successful logical jobs over elapsed experiment time. The k6 fixed-arrival-rate API test observed 201 accepted requests and an acceptance p95 of 4.118 ms. [Measurements](experiments/) · [Methodology](docs/methodology.md) · [Failure case study](docs/case_study.md) · [Verification report](docs/test_report.md)

## Architecture and guarantees

```mermaid
flowchart LR
    UI[Control room] -->|REST / SSE| API[Go API]
    API --> DB[(PostgreSQL)]
    Samples[Normalized workload] --> Scheduler[Go scheduler]
    Scheduler --> DB
    Scheduler -->|bounded network fault| Proxy[Toxiproxy]
    A[Worker A] --> Proxy
    B[Worker B] --> Proxy
    Proxy --> DB
    API -. metrics .-> P[Prometheus]
    P -.-> G[Grafana]
    A -. spans .-> O[OTel collector]
    B -. spans .-> O
    API -. spans .-> O
    Scheduler -. spans .-> O
    O -.-> J[Jaeger]
```

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running
    retry_wait --> running
    running --> retry_wait
    running --> succeeded
    running --> dead_lettered
    queued --> cancelled
    running --> cancelled
    retry_wait --> cancelled
```

PostgreSQL is the authoritative queue and result sink. Workers claim through short `FOR UPDATE SKIP LOCKED` transactions. Each attempt increments a fencing generation. Renewals and result commits verify the current generation and database lease time. A unique result key protects local committed outcomes across retries. A job can execute multiple times. External effects need their own idempotency contract. One PostgreSQL primary remains a single point of failure.

The baseline supports FIFO and strict priority, bounded admission, exponential backoff with jitter, dead letters, graceful draining, durable replay cursors and event export. The optional Valkey delivery path is documented as a transactional-outbox extension. [Database design](docs/architecture.md) · [Migrations](migrations/) · [Reliability model](docs/reliability_model.md) · [Limits](docs/limitations.md)

## Reproduce and inspect

- **API.** The process serves the UI and API on one port. Reads use `/api`. Writes require a bearer token. Job and run submission also require an `Idempotency-Key`. The aggregate Prometheus endpoint is `/metrics`. [OpenAPI contract](docs/openapi.json)
- **Experiments.** Set `LISTEN` to the API host and port and export `OPERATOR_TOKEN` from your local configuration. Run `python3 scripts/measure.py baseline worker-crash --suffix=-my-trial`. Run JSON contains attempts, job records, fault acknowledgments, configuration, checksums and reconciliation. [Scenario definitions](scripts/measure.py)
- **Data.** Azure 2021 includes 256 observed invocations from a bounded window. Azure 2019 contributes 135 modeled arrivals derived from published aggregates. Eleven deterministic fixtures cover common and failure-case traffic. [Provenance manifest](data/source_manifest.json) · [Acquisition, licensing and unit checks](docs/data_sources.md)
- **Testing.** Integration tests use a fresh temporary schema on the supplied test database. Set `TEST_DATABASE_URL` to a dedicated lab PostgreSQL database and run `make test`. Run `go vet ./...` and `make web` for static checks and a production frontend build. Browser and interruption-test commands are in the verification report.
- **Recordings.** Run `python3 scripts/package_demo.py Faultline-Replay.html` after a frontend build to make the read-only single file. To serve a public static demo, use that file as `index.html`. The package includes no operator token.
- **Retention.** Export any required run before maintenance. `faultline prune` deletes records for settled experiments and terminal standalone jobs older than 30 days. Shutdown preserves local database state.
- **Engineering study.** The [interview guide](docs/interview_guide.md) ties explanations and exercises to specific implementation files. [AI-assisted development disclosure](docs/limitations.md)

Microsoft's Azure datasets are distributed under CC BY 4.0. The 2021 trace accompanies *Faster and Cheaper Serverless Computing on Harvested Resources* (SOSP 2021). The 2019 aggregate data accompanies *Serverless in the Wild* (USENIX ATC 2020). Original project code uses the MIT license. [Third-party credits and terms](THIRD_PARTY_NOTICES.md) · [Project license](LICENSE)
