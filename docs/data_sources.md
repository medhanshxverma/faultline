# Workload provenance

The checked-in library contains 256 recorded invocation timings, 135 generated timings derived from measured aggregates, and eleven deterministic 128-job fixtures. The catalog below identifies the observation behind each source. A replayed timing job waits for a specified duration. Its locally measured execution includes dispatch and timer overhead.

## Rebuild and verify

Run from the repository root. Python 3.10+ and curl suffice for the generators, tests and 2019 archive. Rebuilding the 2021 archive also requires unrar or a libarchive build that supports its RAR5 dictionary. The Mac's system bsdtar rejected this archive's dictionary. The successful local run used RARLAB unrar 7.3.2. An alternative installation is the upstream source tarball, built with `make` and exposed on `PATH`. The archive SHA-256 for that source version is `f61a1160d6e2ebbda2ad353c8e82f62ab4312f97fde23c6c2c982d25e0014f99`. [RARLAB source distribution](https://www.rarlab.com/rar_add.htm)

```sh
python3 scripts/acquire_datasets.py --source azure-2021
python3 scripts/acquire_datasets.py --source azure-2019
python3 scripts/acquire_datasets.py --source alibaba-2018
python3 scripts/generate_workloads.py
python3 -m unittest discover -s tests -p 'test_data.py' -v
```

By default the acquisition tool caches only verified source bytes in ignored `data/raw/`. The two Azure inputs total 161,412,409 bytes compressed. The script verifies the pinned SHA-256 before reading a cached file or replacing a cache entry. Each output file is replaced individually after successful transformation. A failed source emits an error and a nonzero final exit, and independent sources continue when `--source all` is selected. To rebuild elsewhere, pass `--cache /path/to/cache --output /path/to/data`. Checksums cover the actual serialized JSON bytes, including their final newline. For custom synthetic workloads, use a separate output directory to preserve the reference fixtures.

## Normalized record

| Field | Meaning |
| --- | --- |
| source_dataset, workload_id | Publisher dataset and local sample name |
| source_record_id | One-based raw record number for 2021, day/row/minute/generated slot for 2019, fixture sequence for synthetic data |
| application_id, function_id | Source hashes or fixture labels. Function identity includes its application |
| relative_arrival_ms | Time from first selected or generated arrival in integer milliseconds |
| expected_duration_ms | Duration used by the replay task before runtime scaling |
| cpu_requirement, memory_requirement | Nullable. Both Azure samples lack per-invocation requirements |
| priority | Neutral scheduling input 0 for Azure. The priority fixture varies between 0 and 3 |
| workload_type, synthetic | `invocation-trace/false`, `aggregate-derived/true`, or `synthetic-duration/true` |
| preprocessing_version | Version of this normalization schema |
| fail_attempts, submission_copies | Optional synthetic fixture hints for the replay engine |

## Azure Functions 2021

The release describes invocations during two weeks beginning January 31, 2021. The repository overview labels end time and duration in milliseconds. The dedicated data dictionary specifies seconds for both. Faultline checked all 1,980,951 data rows in the publisher's archive. Its largest end timestamp is 1,209,599.6944639683. In seconds this spans almost exactly fourteen days. Interpreting the same value as milliseconds yields about twenty minutes. The first raw row contains a completion at 0.07949090003967285 and a duration of 0.078, producing an arrival at 0.00149090003967285 seconds and a 78 ms task. Microsoft's example records also express durations as fractions of a second. The publisher modified timestamps from their original production values. [Overview](https://github.com/Azure/AzurePublicDataset/blob/77ed9f007086c68a9780a2091a1259523fef508d/README.md) · [Dedicated schema and records](https://github.com/Azure/AzurePublicDataset/blob/77ed9f007086c68a9780a2091a1259523fef508d/AzureFunctionsInvocationTrace2021.md)

The normalizer computes `arrival = end_timestamp - duration` in decimal seconds, selects the ten-minute window starting at 604,800 seconds (the start of day eight), sorts by arrival and source record number, and keeps the first 256 of 326 eligible records. Subtract the first selected arrival before converting to milliseconds and rounding half up. Zero-duration measurements remain zero. Original hashed application/function IDs are preserved. The extract spans 449,246 ms. The contiguous window preserves arrival bursts, but its timing and service mix describe a single slice of the release. [Source and processed digests](../data/processed/azure-2021.json)

Arrival speed and duration scale are independent experiment settings. For a compact local run, an arrival speed of 100 and duration scale of 0.02 compress the full selected arrival window to about 4.49 seconds and the longest task to about 1.30 seconds. These are input transformations. The local run's completion time also depends on available worker capacity.

## Azure Functions 2019

The archive provides per-minute **completion** counts and weighted percentiles of 30-second interval mean execution times. Day-one data joins on the hashed owner, application and function. Read functions in source order. Select the first matched function with a valid nondecreasing daily duration profile, a positive highest percentile, a first-four-minute total of 80–256 and a largest minute count at least twice the larger of 1 and the smallest minute count. This deliberately selects a short burst. The chosen event-trigger function has counts **0, 11, 62, 62**. [Publisher's schema](https://github.com/Azure/AzurePublicDataset/blob/77ed9f007086c68a9780a2091a1259523fef508d/AzureFunctionsDataset2019.md) · [Joined rows and profile](../data/processed/azure-2019.json)

Treat each minute's measured count as the arrival count for a generated schedule. Place arrivals at the midpoints of equal subdivisions in that minute, then subtract the first generated offset. For each generated duration, linearly interpolate between the source's seven weighted mean duration quantiles. The 135 deterministic quantile ranks sample the midpoints of 135 equal strata. A coprime stride permutes the ranks, spreading duration classes across the window. This approximates variation in interval means. Individual invocation durations, true within-minute arrivals, and per-job resource requirements are unavailable. Data are marked `synthetic: true` and `workload_type: aggregate-derived`.

## Deterministic fixtures

| Slug | Model |
| --- | --- |
| constant | 90 ms of work every 25 ms |
| burst | Sixteen 90 ms jobs per 500 ms wave |
| heavy-tail | Seeded, truncated Pareto durational model, shape 1.3, 35–3,000 ms |
| short, long | Seeded uniform draws of 3–12 ms or 750–1,500 ms |
| priority | Four interleaved priority classes at equal offered rate |
| duplicate | Two submissions sharing one logical key per source row |
| transient, permanent | First attempt fails, or every allowed attempt fails |
| crash | 700 ms tasks provide an interval in which to interrupt an independent worker |
| saturation | All arrivals at zero with 220 ms tasks |

The shipped fixtures use seed 42. Retaining a seed makes inputs reproducible. Operating-system scheduling and database contention can still change an outcome. Worker termination requires selecting a fault scenario.

## LANL historical failure evidence

Los Alamos National Laboratory catalogs 23,741 historical failure and interruption records under LA-UR-05-7318. The publisher's provided URL redirected to an HTTP 404 during acquisition. The USENIX data page referred back to the unavailable LANL host. We could verify the publisher's attribution request and research-use description from its indexed catalog, but could not inspect the archive-specific release terms. No raw LANL records are redistributed. [LANL catalog](https://usrc.lanl.gov/data/failure-data.php) · [USENIX release description](https://www.usenix.org/lanl-data)

Schroeder and Gibson found wide variation in failure frequency across systems, around 20–1,000 failures per year. Their Table 2 reports a network-repair median of 70 minutes. Faultline's optional `data/scenarios/lanl-network-median.json` compresses that historical median by 1,000 to a 4,200 ms interruption of the worker database proxy. The local experiment's onset, workload and choice of affected link are synthetic. Submit that JSON through the authenticated local experiment API when the proxy is enabled. The file is an experiment recipe and carries no measured result until executed. Historical administrator-repaired HPC outages describe a different operational setting from a modern cloud service. [Paper and Table 2](https://www.pdl.cmu.edu/ftp/associated/dsn06.pdf) · [Optional local recipe](../data/scenarios/lanl-network-median.json)

## Cluster scheduling extensions

**Google Borg 2019.** Google's release covers eight cells in May 2019 and about 2.4 TiB compressed. The publisher offers it through BigQuery. Faultline ran no queries and used no account or billing project. A future resource-aware policy could use a bounded authorized export. The publisher licenses both data and documentation under CC BY 4.0. [Official release](https://github.com/google/cluster-data/blob/master/ClusterData2019.md)

**Alibaba 2018.** The release covers approximately 4,000 machines over eight days. Its documentation permits access without the optional survey, and the repository describes research/study use. Faultline retrieved a 65,536-byte range from the official batch-task archive and inspected the first 128 complete CSV rows. They include 37 distinct job identifiers and 93 predecessor references in structured task names. A byte-range sample can split a DAG at its boundary. Building complete per-job DAGs requires grouping all related rows. Only the aggregate study results are bundled because we could not establish broad public redistribution terms for raw rows. The manifest distinguishes our prefix checksum from the publisher's full-archive checksum. [Release and download instructions](https://github.com/alibaba/clusterdata/blob/master/cluster-trace-v2018/trace_2018.md) · [Project usage terms](https://github.com/alibaba/clusterdata) · [Inspection result](../data/processed/alibaba-2018.json)
