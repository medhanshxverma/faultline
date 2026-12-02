#!/usr/bin/env python3
"""Generate bounded timing fixtures. Uses Python 3.10+ and the standard library."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import random
import tempfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = "1.0"
SEED = 42
SLUGS = ("constant", "burst", "heavy-tail", "short", "long", "priority", "duplicate",
         "transient", "permanent", "crash", "saturation")


def record(source, slug, row, app, func, arrival, duration, synthetic, kind, priority=0):
    if not isinstance(arrival, int) or not isinstance(duration, int) or min(arrival, duration) < 0:
        raise ValueError("arrival and duration must be nonnegative integer milliseconds")
    return dict(source_dataset=source, workload_id=slug, source_record_id=str(row),
                application_id=app, function_id=func, relative_arrival_ms=arrival,
                expected_duration_ms=duration, cpu_requirement=None, memory_requirement=None,
                priority=priority, workload_type=kind, synthetic=synthetic,
                preprocessing_version=VERSION)


def atomic_write(path, payload):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = f.name
        try:
            f.write(payload)
            f.flush()
            os.fchmod(f.fileno(), 0o644)
            os.replace(tmp, path)
        finally:
            Path(tmp).unlink(missing_ok=True)


def write_rows(path, rows):
    data = ("[\n" + ",\n".join("  " + json.dumps(row, separators=(",", ":")) for row in rows)
            + "\n]\n").encode()
    atomic_write(path, data)
    return hashlib.sha256(data).hexdigest()


def generate(slug, count=128, seed=SEED):
    if slug not in SLUGS or not 1 <= count <= 10_000:
        raise ValueError("unknown workload or count outside 1–10000")
    rng = random.Random(seed)
    rows = []
    for i in range(count):
        duration, arrival, priority = 90, i * 25, 0
        if slug == "burst":
            arrival = i // 16 * 500
        elif slug == "heavy-tail":
            duration = min(3000, int(35 * rng.paretovariate(1.3)))
        elif slug == "short":
            duration = rng.randint(3, 12)
        elif slug == "long":
            duration = rng.randint(750, 1500)
        elif slug == "priority":
            priority = i % 4
        elif slug == "crash":
            duration = 700
        elif slug == "saturation":
            arrival, duration = 0, 220
        row = record("faultline-synthetic", slug, i + 1, "fixture", slug, arrival,
                     duration, True, "synthetic-duration", priority)
        if slug in ("transient", "permanent"):
            row["fail_attempts"] = 1 if slug == "transient" else 99
        if slug == "duplicate":
            row["submission_copies"] = 2
        rows.append(row)
    return rows


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--count", type=int, default=128)
    p.add_argument("--seed", type=int, default=SEED)
    p.add_argument("--output", type=Path, default=ROOT / "data/workloads")
    p.add_argument("--workload", choices=SLUGS, help="default: all fixtures")
    args = p.parse_args()
    for slug in (args.workload,) if args.workload else SLUGS:
        rows = generate(slug, args.count, args.seed)
        digest = write_rows(args.output / (slug + ".json"), rows)
        print(f"{slug:<12} {len(rows):>5} jobs  {digest}")


if __name__ == "__main__":
    main()
