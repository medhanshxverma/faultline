# Faultline

A distributed job-processing lab for studying what survives a worker crash. Run Go workers against PostgreSQL, interrupt one at the result-commit boundary, then replay the job's lease expiration, reassignment and fenced completion.

![Faultline control room showing a recorded worker-loss experiment](docs/media/v2/control-room.png)

**[Open the recorded Control Room](https://medhanshxverma.github.io/faultline/)** or open the standalone HTML supplied with the project ZIP. Choose **Trace job 34** and step from worker A’s first lease to worker B’s committed result. In Incident replay, select the V2 precommit experiment to see a stale write rejected after Job 1 settled. The cursor drives the topology, metrics and job inspector from the same event stream. The recorded build works offline and disables API traffic. [Project downloads](https://github.com/medhanshxverma/faultline/releases) · [36-second walkthrough](docs/media/v2/faultline-walkthrough.webm) · [Engineering case study](docs/v2_case_study.md)

## What the lab measured

| Question | Observed result |
|---|---|
| Can a second worker recover a task whose first worker died at commit? | The replacement committed 1.583 s after the observed exit. A deliberate late completion from generation 1 was rejected. |
| Do the failure trials reconcile? | Across ten scenarios, 297 accepted jobs became 287 successes and ten expected dead letters. Zero outstanding jobs or duplicate committed results. |
| Where did short tasks wait? | Refill and an admission index raised the four-worker median from 114.5 to 610.9 jobs/s on matched 1,000-job trials. Completion p95 fell from 1,015.5 to 157.2 ms. |
| What happened at 50,000 jobs? | Four workers completed all jobs at 592.7 jobs/s. Admission p95 was 4.5 ms, versus 37.9 ms before indexing outstanding work. |
| How far did worker scaling go? | On one Apple M5, eight workers delivered 5.08× the one-worker throughput, with two slots per worker and bounded waves of 128. |

The 25 original recordings remain available. Their 926 accepted jobs comprise 918 successes and eight expected dead letters. Rates from those mixed workloads use a different denominator from the controlled scale trials. [Benchmark methodology, individual trials and chart](docs/performance_v2.md) · [Failure matrix and negative control](docs/failure_v2.md) · [Verification report](docs/v2_test_report.md)

## Architecture

```mermaid
flowchart LR
    Operator[Control room] -->|HTTP / SSE| API[Go API]
    API --> DB[(PostgreSQL)]
    Inputs[Azure, Borg and synthetic workloads] --> Scheduler[Go scheduler]
    Scheduler --> DB
    Scheduler -. bounded network fault .-> Proxy[Toxiproxy]
    Workers[Independent Go workers] --> Proxy --> DB
    DB -->|jobs, attempts, results, events| API
    API -. metrics .-> Prometheus --> Grafana
    Workers -. spans .-> OTel[OTel collector] --> Jaeger
```

The result sink enforces one committed local outcome per job. Execution can repeat when a worker loses its lease. A unique submission key protects admission retries. Each result transaction checks the current generation and lease under a row lock. PostgreSQL remains the single authority. The performance study explains why this release retains a PostgreSQL-only queue. [Database design](docs/architecture.md) · [Job state machine](docs/v2_case_study.md) · [Reliability model](docs/reliability_model.md)

## Start the live lab

Run commands from this repository. Startup scripts print the local URL and the location of the private operator token. Enter that token in the control room to run workloads or apply a predefined fault. No startup command opens a browser.

### Apple Silicon Mac

With Python 3.10+, Git, Node.js and npm on PATH, run:

```sh
python3 scripts/start_mac.py
```

The launcher installs checksum-verified Go 1.27.4, PostgreSQL 17.12 and Toxiproxy 2.13.0 under `.local/tools`, builds the application, initializes a private database and starts two worker processes. Node 26.13.1 was used for verification. Open **http://127.0.0.1:18787/?live=1** and use the token in `.local/operator-token`. Ctrl-C stops the child processes and database. Restarting preserves the data. Pass `--workers 1`, `2`, `4` or `8` to reproduce pool-size comparisons.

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

## Reproduce the evidence

| Task | Entry point |
|---|---|
| Run the race detector and archive checks | Set `TEST_DATABASE_URL` to a dedicated local database, then run `make test` and `go vet ./...`. |
| Repeat the scale trials | Use [the stress driver and reproduction commands](docs/performance_v2.md). Its optional Python environment is separate from the application. |
| Reproduce controlled process and database failures | Start a fresh local cluster with [the supervised failure harness](docs/failure_v2.md). |
| Verify a dataset | Follow the [V2 source and checksum guide](docs/data_v2.md). Azure 2021 and Borg 2011 supply observed timings. Azure 2019 uses modeled arrivals. Alibaba and LANL contribute attributed research summaries. |
| Build the offline demonstration | Run `make web`, then `python3 scripts/package_demo.py Faultline-Replay.html`. |
| Run the browser tests | Use the local live stack and the commands in [the test report](docs/v2_test_report.md). |
| Restore history from the ZIP | From the extracted directory run `git clone faultline-history.bundle faultline-history`. GitHub noreply identities protect contributor privacy. |

See the [interview exercises](docs/interview_guide.md), [résumé options](docs/resume.md), [API contract](docs/openapi.json), [limitations and ownership](docs/limitations.md) and [original verification report](docs/test_report.md). The owner defined the requirements and evidence standard. Codex implemented and tested the system and prepared the portfolio materials.

Original code is MIT licensed. Microsoft and Google workload derivatives carry CC BY 4.0 credits. The data manifest records selections, transformations and checksums. [Project license](LICENSE) · [Software and dataset notices](THIRD_PARTY_NOTICES.md)
