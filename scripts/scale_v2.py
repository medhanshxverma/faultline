"""Measure the HTTP admission → PostgreSQL → independent worker path in a private local cluster.

Each invocation owns a new schema and its service children. Keeps the schema for audit.
Run on an otherwise idle, dedicated PostgreSQL instance for database-wide counter deltas.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
import os
from pathlib import Path
import platform
import secrets
import socket
import subprocess
import threading
import time
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
import uuid

import psutil
import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parents[1]
WAVE = 128
CLIENTS = 8
SAMPLE_PERIOD = 0.2
STAT = """select xact_commit,xact_rollback,deadlocks,blks_read,blks_hit,
          blk_read_time,blk_write_time,temp_bytes from pg_stat_database where datname=current_database()"""


def dbrow(db, query, args=()):
    return db.execute(query, args).fetchone()


def spec(i, delay):
    return {
        "type": "sha256",
        "text": "faultline-scale-v2/" + str(i),
        "priority": 0,
        "duration_ms": delay,
        "max_attempts": 3,
    }


def encoded(i, delay):
    return json.dumps(spec(i, delay), separators=(",", ":")).encode()


def percentiles(samples):
    s = sorted(samples)

    def p(q):
        x = (len(s) - 1) * q
        j = int(x)
        return round(s[j] + (s[min(j + 1, len(s) - 1)] - s[j]) * (x - j), 3)

    return dict(zip(("p50", "p95", "p99"), map(p, (0.5, 0.95, 0.99))))


def qtiles(db, expression, relation):
    row = dbrow(
        db,
        f"SELECT percentile_cont(array[.50,.95,.99]) WITHIN GROUP (ORDER BY {expression}) AS q FROM {relation}",
    )
    return {k: round(v, 3) for k, v in zip(("p50", "p95", "p99"), row["q"])}


def cpu_seconds(proc):
    t = proc.cpu_times()
    return t.user + t.system


class Sampler(threading.Thread):
    def __init__(self, dsn, app, processes):
        super().__init__()
        self.dsn, self.app, self.procs = (
            dsn,
            app,
            [psutil.Process(p.pid) for p in processes],
        )
        self.halt = threading.Event()
        self.samples = []
        self.failure = None

    def run(self):
        try:
            with psycopg.connect(self.dsn, autocommit=True, row_factory=dict_row) as db:
                while not self.halt.is_set():
                    counts = dbrow(
                        db,
                        """select count(*) filter(where state='active') active,
                      count(*) filter(where state='active' and wait_event_type='Lock') locked,
                      count(*) filter(where state='active' and wait_event_type='LWLock') lwlock,
                      count(*) filter(where state='active' and wait_event_type='IO') io,
                      count(*) filter(where state='active' and wait_event='advisory' and query ilike 'SELECT pg_advisory_xact_lock%%') admission_lock
                      from pg_stat_activity where application_name=%s""",
                        (self.app,),
                    )
                    counts["rss_bytes"] = sum(p.memory_info().rss for p in self.procs)
                    counts["at_unix"] = round(time.time(), 3)
                    self.samples.append(counts)
                    self.halt.wait(SAMPLE_PERIOD)
        except Exception as exc:
            self.failure = exc


def trial(args):
    source = urlsplit(os.environ["DATABASE_URL"])
    if source.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("A dedicated loopback Faultline database is required")
    with socket.socket() as guard:
        guard.bind(("127.0.0.1", args.port))
        args.port = guard.getsockname()[1]
    schema = "scale_" + uuid.uuid4().hex
    params = dict(parse_qsl(source.query))
    params.update(options="-csearch_path=" + schema, application_name=schema)
    dsn = urlunsplit(source._replace(query=urlencode(params)))
    stats_dsn = urlunsplit(
        source._replace(
            query=urlencode(dict(params, application_name="scale_observer"))
        )
    )
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as admin:
        admin.execute("CREATE SCHEMA " + schema)
    token = secrets.token_hex(24)
    env = dict(
        os.environ,
        DATABASE_URL=dsn,
        LISTEN=f"127.0.0.1:{args.port}",
        OPERATOR_TOKEN=token,
        WORKER_CAPACITY="2",
        OTEL_EXPORTER_OTLP_ENDPOINT="",
    )
    db = psycopg.connect(stats_dsn, autocommit=True, row_factory=dict_row)
    children = []
    observer = None
    local = threading.local()
    clients = []

    def submit(i):
        if not hasattr(local, "connection"):
            local.connection = http.client.HTTPConnection(
                "127.0.0.1", args.port, timeout=12
            )
            clients.append(local.connection)
        start = time.perf_counter()
        local.connection.request(
            "POST",
            "/api/jobs",
            encoded(i, args.task_ms),
            headers={
                "Content-Type": "application/json",
                "Authorization": "Bearer " + token,
                "Idempotency-Key": f"scale-{i}",
            },
        )
        r = local.connection.getresponse()
        body = r.read()
        if r.status != 200:
            raise RuntimeError(f"submission {i}: HTTP {r.status}")
        return json.loads(body)["id"], 1000 * (time.perf_counter() - start)

    try:
        with open(args.log, "ab") as log:
            subprocess.run(
                [args.binary, "migrate"],
                cwd=args.source,
                env=env,
                stdout=log,
                stderr=log,
                check=True,
            )
            for name in [
                "api",
                "scheduler",
                *["worker-" + chr(97 + i) for i in range(args.workers)],
            ]:
                role = "worker" if name.startswith("worker-") else name
                children.append(
                    subprocess.Popen(
                        [args.binary, role],
                        cwd=args.source,
                        env=dict(env, WORKER_ID=name),
                        stdout=log,
                        stderr=log,
                    )
                )
        for _ in range(160):
            if any(p.poll() is not None for p in children):
                raise RuntimeError("lab child exited during startup")
            if dbrow(db, "select count(*) n from workers")["n"] == args.workers:
                break
            time.sleep(0.05)
        else:
            raise TimeoutError("worker registration")
        observer = Sampler(stats_dsn, schema, children)
        procs = observer.procs
        cpu_start = sum(cpu_seconds(p) for p in procs)
        start_stats = dbrow(db, STAT)
        observer.start()
        wall = time.time()
        start = time.perf_counter()
        acknowledged = set()
        acceptance = []
        with ThreadPoolExecutor(max_workers=args.clients) as pool:
            for offset in range(0, args.jobs, WAVE):
                batch = list(
                    pool.map(submit, range(offset, min(offset + WAVE, args.jobs)))
                )
                acknowledged.update(x[0] for x in batch)
                acceptance.extend(x[1] for x in batch)
                boundary = min(x[0] for x in batch)
                deadline = time.monotonic() + 90
                while dbrow(
                    db,
                    "SELECT EXISTS(SELECT 1 FROM jobs WHERE id>=%s AND status IN ('queued','running','retry_wait')) pending",
                    (boundary,),
                )["pending"]:
                    if time.monotonic() > deadline:
                        raise TimeoutError("wave did not settle")
                    time.sleep(0.01)
        elapsed = time.perf_counter() - start
        cpu = sum(cpu_seconds(p) for p in procs) - cpu_start
        observer.halt.set()
        observer.join()
        if observer.failure:
            raise observer.failure
        # Flush service backend statistics at exit before measuring database-wide deltas.
        for child in children:
            child.terminate()
        for child in children:
            child.wait(timeout=20)
        end_stats = dbrow(db, STAT)
        deltas = {k: round(end_stats[k] - start_stats[k], 3) for k in start_stats}
        ledger = dbrow(
            db,
            """SELECT count(*) accepted, count(*) FILTER(WHERE status='succeeded') succeeded,
             count(*) FILTER(WHERE status='dead_lettered') dead_lettered,count(*) FILTER(WHERE status='cancelled') cancelled,
             count(*) FILTER(WHERE status IN ('queued','running','retry_wait')) outstanding,
             coalesce(sum(attempt-1),0)::int retries, (SELECT count(*) FROM results) committed_results,
             (SELECT count(*)-count(distinct job_id) FROM results) duplicate_results,
             (SELECT count(*) FROM attempts) attempts,
             (SELECT count(*) FROM events WHERE kind='queued') acceptance_events FROM jobs""",
        )
        records = db.execute(
            "SELECT j.id,j.key,r.outcome FROM jobs j LEFT JOIN results r ON r.job_id=j.id"
        ).fetchall()
        if acknowledged != {r["id"] for r in records} or len(acknowledged) != args.jobs:
            raise AssertionError("HTTP acknowledgments disagree with durable IDs")
        for r in records:
            expected = hashlib.sha256(
                spec(int(r["key"].split("-")[1]), args.task_ms)["text"].encode()
            ).hexdigest()
            if expected != r["outcome"]:
                raise AssertionError("incorrect committed digest")
        if not (
            ledger["accepted"]
            == ledger["succeeded"]
            == ledger["acceptance_events"]
            == ledger["committed_results"]
            == args.jobs
            and not ledger["outstanding"]
            and not ledger["duplicate_results"]
        ):
            raise AssertionError(ledger)
        active = sum(r["active"] for r in observer.samples)
        locks = sum(r["locked"] for r in observer.samples)
        service_ms = qtiles(
            db, "extract(epoch FROM finished_at-started_at)*1000", "attempts"
        )
        busy = dbrow(
            db,
            "select sum(extract(epoch from finished_at-started_at))::float8 busy from attempts",
        )["busy"]
        checksum = hashlib.sha256()
        for i in range(args.jobs):
            checksum.update(encoded(i, args.task_ms) + b"\n")
        result = dict(
            version=args.version,
            revision=args.revision,
            jobs=args.jobs,
            workers=args.workers,
            workload=f"{args.task_ms} ms delayed SHA-256, sequence-generated text",
            workload_sha256=checksum.hexdigest(),
            wave=WAVE,
            submitters=args.clients,
            slots_per_worker=2,
            schema=schema,
            start_unix=round(wall, 3),
            duration_s=round(elapsed, 4),
            throughput_jps=round(args.jobs / elapsed, 3),
            **ledger,
            acceptance_ms=percentiles(acceptance),
            queue_ms=qtiles(
                db,
                "extract(epoch FROM a.started_at-j.created_at)*1000",
                "attempts a JOIN jobs j ON j.id=a.job_id WHERE a.generation=1",
            ),
            latency_ms=qtiles(
                db, "extract(epoch FROM updated_at-created_at)*1000", "jobs"
            ),
            execution_ms=service_ms,
            lease_occupancy_pct=round(100 * busy / (elapsed * args.workers * 2), 2),
            lock_sample_pct=round(100 * locks / active, 3) if active else None,
            db_wait_observations={
                k: sum(r[k] for r in observer.samples)
                for k in ("active", "locked", "lwlock", "io", "admission_lock")
            },
            sample_count=len(observer.samples),
            poll_interval_s=SAMPLE_PERIOD,
            peak_rss_mib=round(
                max(r["rss_bytes"] for r in observer.samples) / 2**20, 2
            ),
            go_cpu_seconds=round(cpu, 3),
            database_counters=deltas,
            recovery_ms=None,
            host={
                "system": platform.system(),
                "os_release": platform.release(),
                "arch": platform.machine(),
                "logical_cpus": os.cpu_count(),
                "memory_bytes": psutil.virtual_memory().total,
                "postgres": dbrow(db, "show server_version")["server_version"],
            },
        )
        args.output.parent.mkdir(exist_ok=True, parents=True)
        temp = args.output.with_suffix(".tmp")
        temp.write_text(json.dumps(result, indent=2) + "\n")
        temp.replace(args.output)
        print(
            args.output.name,
            result["throughput_jps"],
            "jobs/s, p95",
            result["latency_ms"]["p95"],
            "ms",
            flush=True,
        )
    finally:
        if observer and observer.is_alive():
            observer.halt.set()
            observer.join()
        for conn in clients:
            conn.close()
        for child in children:
            if child.poll() is None:
                child.terminate()
        for child in children:
            try:
                child.wait(timeout=18)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        db.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source", type=Path, default=ROOT)
    p.add_argument("--binary", type=lambda x: str(Path(x).resolve()), required=True)
    p.add_argument("--revision", required=True)
    p.add_argument("--version", choices=["v1", "v2"], required=True)
    p.add_argument(
        "--jobs", type=int, choices=(1000, 5000, 10000, 25000, 50000), required=True
    )
    p.add_argument("--workers", type=int, choices=(1, 2, 4, 8), required=True)
    p.add_argument("--clients", type=int, choices=(1, 8), default=CLIENTS)
    p.add_argument("--task-ms", type=int, choices=(0, 8), default=8)
    p.add_argument("--port", type=int, default=0)
    p.add_argument("--log", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    trial(p.parse_args())
