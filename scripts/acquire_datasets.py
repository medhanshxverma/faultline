#!/usr/bin/env python3
"""Rebuild bounded samples from fixed publisher archives, checking SHA-256 first."""
import argparse
import csv
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import io
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zlib

from generate_workloads import ROOT, atomic_write, record, write_rows

REV = "77ed9f007086c68a9780a2091a1259523fef508d"
INPUTS = {
    "azure-2021": ("azure-2021.rar",
                   f"https://raw.githubusercontent.com/Azure/AzurePublicDataset/{REV}/data/AzureFunctionsInvocationTraceForTwoWeeksJan2021.rar",
                   18_444_269, "8bb5d1c82e89e467062b6582996232df24edfebadbaf3287a8c985ca178ba92d"),
    "azure-2019": ("azure-2019.tar.xz",
                   "https://github.com/Azure/AzurePublicDataset/releases/download/dataset-functions-2019/azurefunctions_dataset2019_azurefunctions-dataset2019.tar.xz",
                   142_968_140, "aff8b3ca7240a41a109e4ee598e0a96e45fcb92e7b8395ac19cb3748cd260d89"),
    "alibaba-2018": ("alibaba.prefix.gz",
                     "https://aliopentrace.oss-cn-beijing.aliyuncs.com/v2018Traces/batch_task.tar.gz",
                     65_536, "3e61cdcb59a344b4fbc10d2ac7889cdfc0c001718e86eaa4978a09d8fa17ffa3"),
}
RAR_MEMBER = "AzureFunctionsInvocationTraceForTwoWeeksJan2021.txt"
DAY = 86_400
SAMPLE = 256
KEY = ("HashOwner", "HashApp", "HashFunction")


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for buf in iter(lambda: f.read(1 << 20), b""):
            h.update(buf)
    return h.hexdigest()


def acquire(slug, cache):
    name, url, size, expected = INPUTS[slug]
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / name
    if path.is_file() and path.stat().st_size == size and sha(path) == expected:
        return path
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as f:
        tmp = Path(f.name)
    args = ["curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
            "--proto-redir", "=https", "--retry", "2", "--connect-timeout", "15",
            "--max-time", "360", "--max-filesize", str(size), "--output", str(tmp)]
    if slug == "alibaba-2018":
        args += ["--range", "0-65535"]
    try:
        subprocess.run([*args, url], check=True)
        if tmp.stat().st_size != size or sha(tmp) != expected:
            raise ValueError(f"pinned source size or digest mismatch for {slug}")
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)
    return path


def millis(seconds):
    return int((seconds * 1000).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def trace2021(stream):
    reader = csv.reader(stream)
    if next(reader) != ["app", "func", "end_timestamp", "duration"]:
        raise ValueError("unexpected 2021 schema")
    window_start = DAY * 7
    window = []
    maximum = Decimal(0)
    checked = 0
    for checked, (app, func, end_string, duration_string) in enumerate(reader, 1):
        end, duration = Decimal(end_string), Decimal(duration_string)
        if not end.is_finite() or not duration.is_finite() or duration < 0 or end < duration:
            raise ValueError(f"invalid timing on 2021 record {checked}")
        maximum = max(maximum, end)
        start = end - duration
        if window_start <= start < window_start + 600:
            window.append((start, checked, duration, app, func))
    if not (DAY * 13 <= maximum < DAY * 15) or len(window) < SAMPLE:
        raise ValueError("2021 trace time horizon or source window has changed")
    window.sort()
    origin = window[0][0]
    rows = [record("microsoft-azure-functions-2021", "azure-2021", n, app, func,
                   millis(start-origin), millis(duration), False, "invocation-trace")
            for start, n, duration, app, func in window[:SAMPLE]]
    return rows, {"csv_member": RAR_MEMBER, "validated_source_rows": checked,
                  "max_completion_seconds": str(maximum), "records_in_10_minute_window": len(window),
                  "window_start_seconds": window_start, "sample_origin_seconds": str(origin),
                  "method": "first 256 arrivals sorted by end_timestamp-duration, ties by one-based row"}


def azure2021(path):
    if shutil.which("unrar"):
        command = ["unrar", "p", "-inul", str(path), RAR_MEMBER]
    elif shutil.which("bsdtar"):
        command = ["bsdtar", "-xOf", str(path), RAR_MEMBER]
    else:
        raise ValueError("install unrar or RAR5-capable bsdtar")
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True, encoding="ascii") as proc:
        try:
            rows, info = trace2021(proc.stdout)
        except (StopIteration, UnicodeError) as e:
            raise ValueError("RAR5 extraction failed. Use unrar if bsdtar rejects its dictionary size.") from e
        finally:
            proc.stdout.close()
        if proc.wait():
            raise ValueError("RAR extraction or archive CRC check failed")
    return rows, info


def quantile_model(percentiles, rank):
    for (p1, x1), (p2, x2) in zip(percentiles, percentiles[1:]):
        if rank <= p2:
            return round(x1 + (x2 - x1) * ((rank - p1) / (p2 - p1)))
    return round(percentiles[-1][1])


def azure2019(path):
    durations = {}
    levels = (0, 1, 25, 50, 75, 99, 100)
    duration_member = "function_durations_percentiles.anon.d01.csv"
    invocation_member = "invocations_per_function_md.anon.d01.csv"
    with tarfile.open(path, "r|xz") as archive:
        for member in archive:
            if member.name not in (duration_member, invocation_member) or not member.isfile():
                continue
            lines = (b.decode("ascii") for b in archive.extractfile(member))
            table = csv.DictReader(lines)
            headers = ([f"percentile_Average_{p}" for p in levels] if member.name == duration_member
                       else ["Trigger", *map(str, range(1, 1441))])
            if not set((*KEY, *headers)) <= set(table.fieldnames or []):
                raise ValueError(f"schema mismatch in {member.name}")
            for rownum, row in enumerate(table, 1):
                key = tuple(row[k] for k in KEY)
                if member.name == duration_member:
                    if any(not row[h] for h in headers):
                        continue
                    values = [Decimal(row[h]) for h in headers]
                    if all(v.is_finite() and v >= 0 for v in values) and values == sorted(values):
                        durations[key] = (values, rownum)
                    continue
                counts = [int(row[str(m)]) for m in range(1, 5)]
                total = sum(counts)
                if key not in durations or not 80 <= total <= 256 or min(counts) < 0:
                    continue
                if max(counts) < 2 * max(1, min(counts)):
                    continue
                values, drow = durations[key]
                if values[-1] <= 0:
                    continue
                points = list(zip(levels, values))
                stride = max(1, (total * 5) // 8)
                while math.gcd(stride, total) != 1:
                    stride -= 1
                result, index = [], 0
                for minute, count in enumerate(counts):
                    for position in range(count):
                        # Permute ranks by a coprime stride to spread duration classes across a burst.
                        rank = (Decimal(index * stride % total) + Decimal("0.5")) * 100 / total
                        duration = quantile_model(points, rank)
                        arrival = minute * 60000 + ((2*position + 1) * 60000 // (2*count))
                        rid = f"d01:r{rownum}:m{minute + 1}:slot{position + 1}"
                        result.append(record("microsoft-azure-functions-2019", "azure-2019", rid,
                                             key[1], key[2], arrival, duration, True, "aggregate-derived"))
                        index += 1
                origin = result[0]["relative_arrival_ms"]
                for r in result:
                    r["relative_arrival_ms"] -= origin
                return result, {"invocation_member": invocation_member, "duration_member": duration_member,
                                "invocation_row": rownum, "duration_row": drow, "trigger": row["Trigger"],
                                "source_minutes": [1, 2, 3, 4], "invocations": counts, "owner": key[0],
                                "profile_weighted_mean_quantiles_ms": dict(zip(map(str, levels), map(str, values))),
                                "origin_generated_ms": origin,
                                "method": "first joined function matching documented burst filter; deterministic generated offsets and durations"}
    raise ValueError("no eligible joined 2019 function in pinned day 1 tables")


def alibaba(path):
    plain = zlib.decompressobj(31).decompress(path.read_bytes(), 2 << 20)
    with tarfile.open(fileobj=io.BytesIO(plain), mode="r:") as tar:
        item = tar.next()
        if item.name != "batch_task.csv" or not item.isfile():
            raise ValueError("expected batch_task.csv")
        complete_lines = plain[item.offset_data:].split(b"\n")[:-1]
    rows = list(csv.reader(x.decode("ascii") for x in complete_lines[:128]))
    if len(rows) != 128 or any(len(r) != 9 for r in rows):
        raise ValueError("unexpected batch-task prefix schema")
    edges = sum(max(0, len(r[0].split("_")) - 1) for r in rows
                if not r[0].startswith("task_"))
    return {"inspected_rows": len(rows), "distinct_jobs_in_prefix": len({r[2] for r in rows}),
            "predecessor_references_in_structured_names": edges,
            "method": "first 128 complete batch task rows within 65536 compressed bytes; excludes opaque task names from edge count"}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--cache", type=Path, default=ROOT / "data/raw")
    p.add_argument("--output", type=Path, default=ROOT / "data")
    p.add_argument("--source", choices=[*INPUTS, "all"], default="all")
    args = p.parse_args()
    failed = []
    for slug in INPUTS if args.source == "all" else [args.source]:
        try:
            archive = acquire(slug, args.cache)
            if slug == "alibaba-2018":
                metadata = alibaba(archive)
            else:
                rows, metadata = (azure2021 if slug == "azure-2021" else azure2019)(archive)
                metadata.update(rows=len(rows), processed_sha256=write_rows(args.output / "workloads" /
                                                                            (slug + ".json"), rows))
            metadata.update(source_sha256=INPUTS[slug][3], source_bytes=INPUTS[slug][2])
            atomic_write(args.output / "processed" / (slug + ".json"),
                         (json.dumps(metadata, indent=2) + "\n").encode())
            print(slug, metadata.get("processed_sha256", "aggregate research summary"))
        except (OSError, ValueError, subprocess.SubprocessError, tarfile.TarError) as e:
            failed.append(slug)
            print(f"{slug}: {e}", file=sys.stderr)
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
