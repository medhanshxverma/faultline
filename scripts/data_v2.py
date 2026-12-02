#!/usr/bin/env python3
"""Reproduce additional small trace extracts using the pinned publisher archives."""
import argparse
from collections import Counter, defaultdict
import csv
from decimal import Decimal
import gzip
import io
import json
from pathlib import Path
import re
import shutil
import statistics
import subprocess
import tarfile
import tempfile
import zlib

from acquire_datasets import DAY, INPUTS, KEY, RAR_MEMBER, acquire, millis, sha
from generate_workloads import ROOT, atomic_write, record, write_rows

GOOGLE_REV = "48b12446464b0422abcc18e0ec5b0b13e2f3a90c"
ALIBABA_REV = "3858992ca41bf92082e6d6522ddf0bebd14e838b"
GOOGLE_BUCKET = "https://storage.googleapis.com/clusterdata-2011-2/"
AZ21 = "v2-azure-2021-day11"
AZ19 = "v2-azure-2019-day02"
BORG = "v2-borg-2011"
BORG_SCHEMA = ["time", "missing info", "job ID", "task index", "machine ID", "event type",
               "user", "scheduling class", "priority", "CPU request", "memory request",
               "disk space request", "different machines restriction"]
CITATION_PDF = "https://www.pdl.cmu.edu/ftp/associated/dsn06.pdf"
ADDITIONAL = {
    "borg-shard": ("borg-task-events-00001.csv.gz",
                   GOOGLE_BUCKET + "task_events/part-00001-of-00500.csv.gz?generation=1416266797421000",
                   924634, "c122f250cf1f9817dc722a5b7457eb5caf122619accfada078de66d40f311501"),
    "borg-schema": ("borg-schema.csv", GOOGLE_BUCKET + "schema.csv?generation=1416303544498000",
                    3963, "b3490ab5ad8806ef30eb5bdf432b662bc4e280abdec549bb3c3edb4b1ab6baeb"),
    "lanl-paper": ("lanl-paper.pdf", CITATION_PDF, 469280,
                   "63e80dcdbfc569c19851d2c5109c73589beffe37d0e0c96fa5fcb702d7cfe799"),
}


def fetch(source, cache):
    if source in INPUTS:
        return acquire(source, cache)
    name, url, size, expected = ADDITIONAL[source]
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / name
    if path.exists() and path.stat().st_size == size and sha(path) == expected:
        return path
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        tmp = Path(temp) / "download"
        subprocess.run(["curl", "-fsSL", "--proto", "=https", "--proto-redir", "=https", "--retry", "2",
                        "--connect-timeout", "15", "--max-time", "120", "--max-filesize", str(size),
                        "-o", str(tmp), url], check=True)
        if tmp.stat().st_size != size or sha(tmp) != expected:
            raise ValueError(f"source changed: {name}")
        tmp.replace(path)
    return path


def selected_2021(stream):
    window_start = 10 * DAY
    rows = []
    reader = csv.reader(stream)
    if next(reader) != ["app", "func", "end_timestamp", "duration"]:
        raise ValueError("unexpected Azure 2021 schema")
    total = 0
    for total, (app, func, end_text, duration_text) in enumerate(reader, 1):
        end, duration = Decimal(end_text), Decimal(duration_text)
        if not duration.is_finite() or not end.is_finite() or duration < 0 or duration > end:
            raise ValueError(f"invalid 2021 timing on row {total}")
        start = end - duration
        if window_start <= start < window_start + 3600:
            rows.append((start, total, duration, app, func))
    if len(rows) < 512:
        raise ValueError("insufficient complete invocations in selected hour")
    rows.sort()
    origin = rows[0][0]
    sample = [record("microsoft-azure-functions-2021", AZ21, idx, app, func, millis(start-origin),
                     millis(duration), False, "invocation-trace")
              for start, idx, duration, app, func in rows[:512]]
    return sample, {"member": RAR_MEMBER, "source_rows_checked": total, "window_start_s": window_start,
                    "window_end_exclusive_s": window_start + 3600, "eligible_rows": len(rows),
                    "arrival_origin_s": str(origin), "rows": len(sample)}


def azure2021(archive):
    if shutil.which("unrar"):
        command = ["unrar", "p", "-inul", str(archive), RAR_MEMBER]
    elif shutil.which("bsdtar"):
        command = ["bsdtar", "-xOf", str(archive), RAR_MEMBER]
    else:
        raise ValueError("Azure 2021 needs unrar or RAR5-capable bsdtar")
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True, encoding="ascii") as proc:
        try:
            result = selected_2021(proc.stdout)
        finally:
            proc.stdout.close()
        if proc.wait() != 0:
            raise ValueError("Azure RAR extraction failed; use unrar for RAR5 dictionary support")
    return result


def azure2019(path):
    profiles = {}
    cohorts = []
    rows = []
    minutes = list(range(721, 727))
    dfile = "function_durations_percentiles.anon.d02.csv"
    ifile = "invocations_per_function_md.anon.d02.csv"
    with tarfile.open(path, "r|xz") as archive:
        for member in archive:
            if member.name not in (dfile, ifile):
                continue
            reader = csv.DictReader(line.decode("ascii") for line in archive.extractfile(member))
            fields = ["percentile_Average_50"] if member.name == dfile else ["Trigger", *map(str, minutes)]
            if not set((*KEY, *fields)) <= set(reader.fieldnames or []):
                raise ValueError(f"unexpected schema for {member.name}")
            for rownum, row in enumerate(reader, 1):
                key = tuple(row[k] for k in KEY)
                if member.name == dfile:
                    value = row["percentile_Average_50"]
                    if value and Decimal(value).is_finite() and 1 <= Decimal(value) <= 10000:
                        profiles[key] = (rownum, int(Decimal(value).to_integral_value()))
                    continue
                counts = [int(row[str(m)]) for m in minutes]
                if key not in profiles or not 12 <= sum(counts) <= 64 or sum(c > 0 for c in counts) < 2:
                    continue
                if min(counts) < 0 or any(key[1] == c["app"] for c in cohorts):
                    continue
                duration_row, model_duration = profiles[key]
                cohorts.append({"app": key[1], "function": key[2], "invocation_row": rownum,
                                "duration_row": duration_row, "trigger": row["Trigger"], "counts": counts,
                                "median_interval_mean_ms": model_duration})
                for index, count in enumerate(counts):
                    for slot in range(count):
                        raw = index*60000 + (2*slot+1)*60000//(2*count)
                        rid = f"d02:r{rownum}:m{minutes[index]}:slot{slot+1}"
                        rows.append(record("microsoft-azure-functions-2019", AZ19, rid, key[1], key[2],
                                           raw, model_duration, True, "aggregate-derived"))
                if len(cohorts) == 4:
                    rows.sort(key=lambda r: (r["relative_arrival_ms"], r["source_record_id"]))
                    origin = rows[0]["relative_arrival_ms"]
                    for r in rows:
                        r["relative_arrival_ms"] -= origin
                    return rows, {"invocations_member": ifile, "durations_member": dfile, "minutes": minutes,
                                  "generated_origin_ms": origin, "cohorts": cohorts, "rows": len(rows)}
    raise ValueError("could not reproduce the four day-two function cohorts")


def project_borg(stream):
    tasks = defaultdict(list)
    count = 0
    for count, row in enumerate(csv.reader(stream), 1):
        if len(row) != len(BORG_SCHEMA) or int(row[0]) < 0:
            raise ValueError(f"invalid task event on line {count}")
        tasks[tuple(row[2:4])].append((count, row))
    candidates = []
    for history in tasks.values():
        if [r[5] for _, r in history] != ["0", "1", "4"]:
            continue
        (submit_id, submit), (dispatch_id, dispatch), (finish_id, finish) = history
        if any(r[1] for _, r in history) or not submit[9] or not submit[10]:
            continue
        time, scheduled, finished = (int(r[0]) for _, r in history)
        if time <= 0 or not time <= scheduled <= finished:
            continue
        candidates.append((time, submit_id, dispatch_id, finish_id, submit, scheduled, finished))
    candidates.sort(key=lambda c: (c[0], c[1]))
    if len(candidates) < 128:
        raise ValueError("insufficient full task lifecycles in the shard")
    origin = candidates[0][0]
    result, metadata = [], []
    for time, si, di, fi, row, scheduled, finished in candidates[:128]:
        priority = int(row[8])
        cpu, mem = Decimal(row[9]), Decimal(row[10])
        if not 0 <= priority <= 11 or not all(v.is_finite() and 0 <= v <= 1 for v in (cpu, mem)):
            raise ValueError("invalid normalized resource or priority")
        ident = f"part00001:submit{si}:schedule{di}:finish{fi}"
        result.append(record("google-borg-2011-v2.1", BORG, ident, row[2], row[3], (time-origin+500)//1000,
                             (finished-scheduled+500)//1000, False, "task-event-trace", min(9, priority)))
        metadata.append({"source_record_id": ident, "submitted_us": time, "scheduled_us": scheduled,
                         "finished_us": finished, "source_priority": priority,
                         "normalized_cpu_request": str(cpu), "normalized_memory_request": str(mem)})
    return result, {"shard_rows": count, "eligible_lifecycles": len(candidates),
                    "origin_us": origin, "rows": len(result), "observations": metadata}


def borg(path, schema):
    with schema.open(newline="") as f:
        fields = [r["content"] for r in csv.DictReader(f) if r["file pattern"].startswith("task_events/")]
    if fields != BORG_SCHEMA:
        raise ValueError("unexpected published task-event field ordering")
    with gzip.open(path, "rt", encoding="ascii", newline="") as f:
        return project_borg(f)


def alibaba(path):
    plain = zlib.decompressobj(31).decompress(path.read_bytes(), 2 << 20)
    with tarfile.open(fileobj=io.BytesIO(plain), mode="r:") as tar:
        header = tar.next()
        if not header.isfile() or header.name != "batch_task.csv":
            raise ValueError("unexpected tar member")
        complete = plain[header.offset_data:].split(b"\n")[:-1]
    selected = list(csv.reader(line.decode("ascii") for line in complete[128:4224]))
    if len(selected) != 4096 or any(len(row) != 9 for row in selected):
        raise ValueError("unexpected bounded Alibaba task schema")
    nodes, dependencies = set(), []
    durations = []
    states = Counter()
    for name, _, job, _, state, start, end, _, _ in selected:
        states[state] += 1
        if int(start) > 0 and int(end) >= int(start) and state == "Terminated":
            durations.append(int(end) - int(start))
        node = re.fullmatch(r"[a-zA-Z]+(\d+)((?:_\d+)*)", name)
        if node:
            nodes.add((job, node[1]))
            dependencies.extend((job, predecessor) for predecessor in node[2].split("_") if predecessor)
    return {"inspected_rows": len(selected), "first_row": 129, "last_row": 4224,
            "distinct_jobs": len({row[2] for row in selected}), "worker_reported_task_states": dict(sorted(states.items())),
            "valid_terminated_durations": len(durations), "median_task_duration_s": statistics.median(durations),
            "structured_task_nodes": len(nodes), "predecessor_mentions": len(dependencies),
            "predecessor_mentions_found_in_slice": sum(parent in nodes for parent in dependencies)}


def output_json(path, data):
    atomic_write(path, (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode())
    return sha(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT/"data/raw")
    parser.add_argument("--output", type=Path, default=ROOT/"data")
    args = parser.parse_args()
    sources = {slug: fetch(slug, args.cache) for slug in [*INPUTS, *ADDITIONAL]}
    info = {"preprocessing_version": "2.0", "sources": {}, "samples": {}}
    for key, spec in {**INPUTS, **ADDITIONAL}.items():
        info["sources"][key] = {"url": spec[1], "bytes": spec[2], "sha256": spec[3]}
    info["sources"]["alibaba-2018"]["range"] = "bytes=0-65535"
    root = args.output / "v2"
    root.mkdir(parents=True, exist_ok=True)
    (args.output / "workloads").mkdir(parents=True, exist_ok=True)
    samples = ((AZ21, ["azure-2021"], azure2021(sources["azure-2021"])),
               (AZ19, ["azure-2019"], azure2019(sources["azure-2019"])),
               (BORG, ["borg-shard", "borg-schema"], borg(sources["borg-shard"], sources["borg-schema"])))
    for slug, source_keys, (rows, meta) in samples:
        for row in rows:
            row["preprocessing_version"] = "2.0"
        name = f"workloads/{slug}.json"
        ref = f"v2/{slug}.json"
        info["samples"][slug] = {"workload": name, "sha256": write_rows(args.output/name, rows), "rows": len(rows),
                                  "metadata": ref, "metadata_sha256": output_json(args.output/ref, meta),
                                  "source_keys": source_keys, "license": "CC BY 4.0",
                                  "license_url": "https://creativecommons.org/licenses/by/4.0/"}
    for slug, source_key, details in (
        ("alibaba-2018-prefix", "alibaba-2018", alibaba(sources["alibaba-2018"])),
        ("lanl-repair", "lanl-paper", {"source": "Schroeder and Gibson, DSN 2006, Table 2, printed page 8",
                                       "unit": "minutes", "median_repair": {"software": 33, "hardware": 64,
                                       "network": 70, "all_causes": 54}, "type": "published aggregate",
                                       "raw_trace": "unavailable from official release at verification"}),
    ):
        meta = f"v2/{slug}.json"
        info["samples"][slug] = {"metadata": meta, "metadata_sha256": output_json(args.output/meta, details),
                                 "source_keys": [source_key], "distribution": "aggregate research findings only"}
    info["attribution"] = {"azure": {"publisher": "Microsoft", "license": "CC BY 4.0",
                                     "references": "docs/data_sources.md"},
                            "borg": {"publisher": "Google", "authors": "John Wilkes and Charles Reiss",
                                     "documentation": f"https://github.com/google/cluster-data/blob/{GOOGLE_REV}/ClusterData2011_2.md"},
                            "alibaba": {"publisher": "Alibaba Group", "use": "research and study",
                                       "documentation": f"https://github.com/alibaba/clusterdata/tree/{ALIBABA_REV}/cluster-trace-v2018"},
                            "lanl": {"publisher": "Los Alamos National Laboratory", "release": "LA-UR-05-7318",
                                     "catalog": "https://usrc.lanl.gov/data/failure-data.php",
                                     "paper": CITATION_PDF}}
    output_json(root/"manifest.json", info)
    print("Wrote", len(info["samples"]), "V2 extracts and their integrity manifest.")


if __name__ == "__main__":
    main()
