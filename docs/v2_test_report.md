# V2 verification

Executed on December 2, 2026 with a local PostgreSQL 17.12 database. The native application and test database used separate configurations. Browser automation ran in headless Chromium. The recorded and live tests exercise different entry points.

| Check | Executed outcome |
|---|---|
| Go 1.27.4, race detection against PostgreSQL | Six tests passed with a fresh run. Covers task validation, parallel claims and idempotency, stale and superseded completion, capacity and dead letters, fencing after a lock wait, and slot refill between control ticks. |
| Go static analysis | `go vet ./...` exited successfully. |
| Python archive and dataset validation | 23 tests passed. They check normalized data, recorded state transitions, counts, SHA-256 fingerprints, matched scale series, evidence manifests and the unavailable-fault control. |
| API and scheduler interruption checks | Pause held the durable cursor, resume advanced it, and cancellation closed open attempts. Breaking a separate API's private database link returned HTTP 503. Restoring it allowed the same key to resolve to one committed result. |
| Ten supervised failure conditions | 297 accepted and reconciled. Two further controls exercised an unavailable target and duplicate API submissions across an interruption. [Full evidence](failure_v2.md) |
| Worker scaling and stress | 19 primary trials, ten intermediate trials and three diagnostic trials. Every accepted ID matched a durable row and each stored digest matched its submitted payload. [Results](performance_v2.md) |
| TypeScript and production client build | TypeScript compilation and Vite bundling passed. |
| Headless Chromium, live service | Eight browser tests passed, including real job submission, workload launch, token rejection, comparison, Job 34 and post-settlement fencing. |
| Headless Chromium, static file server | Six recorded-mode scenarios passed. Two live-service tests were intentionally skipped. |
| Standalone HTML | With networking disabled, followed Job 34 through lease expiry and opened the 50k trial without an HTTP request or page exception. |
| Linux arm64 Docker Compose | Built the application and started API, scheduler, workers, PostgreSQL, proxy and all four telemetry services. A submitted job reached successful state with the expected SHA-256. |

The public GitHub Actions run also passed on an Ubuntu x86-64 runner with a PostgreSQL service. It ran Go vet, the race suite, Python checks, production builds, two live experiment recordings and all eight headless browser tests. The preserved V1 verification report describes its earlier local-only run. [Executed Linux CI run](https://github.com/medhanshxverma/faultline/actions/runs/46986270121)

GitHub Pages served the recorded-only build over HTTPS. Its deployed HTML matched the local artifact byte for byte. Before publishing, the release audit inspected reachable Git objects, including the static branch and decompressed incident JSON, for private paths and credential patterns, and required noreply Git identities. The original local development history remains available. [Revision mapping](revisions.md) · [Audit checks](../scripts/audit_public.py)

## Reproduction

```sh
go test -count=1 -race -v ./...
go vet ./...
python3 -m unittest discover -s tests -p 'test_*.py' -v
make build web
```

Set TEST_DATABASE_URL before running the Go tests so database tests execute. For interactive-service tests, set DATABASE_URL, LISTEN and OPERATOR_TOKEN to the local lab and put toxiproxy-server on PATH. Run `python3 tests/reliability.py` with the live services running. It starts an extra private proxy and API and exercises the acknowledgment boundary. To execute browser tests set LAB_URL to the loopback API origin, export the local operator token, then run the following commands.

```sh
cd frontend
npx playwright install chromium --only-shell
npm test
```

The GitHub workflow provisions a separate ephemeral PostgreSQL and uses test-only credentials. The hosted replay contains only recorded data and embeds a policy disabling network connections. [CI definition](../.github/workflows/validate.yml) · [Headless tests](../frontend/tests/) · [Archive tests](../tests/)

## Problems encountered and limits

Starting the new Compose build against a preserved V1 volume using a newly generated database password failed PostgreSQL authentication before the migration. The V2 verification used a fresh Compose project name and left the old volume intact. Reuse the matching original .env when restarting an existing local data volume. A database migration cannot reset a forgotten database password.

A fixed-port benchmark attempt failed before accepting any work. A negative-control fault request failed to reach an unavailable worker while all its jobs completed. Both observations are documented in the corresponding studies. The Linux smoke test verifies the application path. It does not repeat the entire macOS performance series on Linux. Multi-host failover, external result sinks and Valkey remain untested. [V1 historical report](test_report.md)
