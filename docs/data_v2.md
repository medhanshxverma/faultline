# Workload provenance for V2

V2 adds 699 replay rows. Two inputs preserve timing from recorded events. One generates timings from published aggregates. Every local worker executes Faultline’s timing task for a scaled duration. Benchmarks therefore measure Faultline’s delivery, scheduling and persistence under those inputs. The original applications, machine sizes and storage systems are outside the experiment. [Original library and units](data_sources.md) · [Machine-readable V2 manifest](../data/v2/manifest.json)

| Studio workload | Input rows | Arrival span | Longest task before scaling |
| --- | ---: | ---: | ---: |
| `v2-azure-2021-day11` | 512 recorded invocations | 188.934 s | 85.202 s |
| `v2-azure-2019-day02` | 59 generated invocations | 347.500 s | 3.226 s |
| `v2-borg-2011` | 128 recorded task lifecycles | 158.937 s | 1,016.234 s |

An arrival speed of 100 and a duration scale of 0.001 compress the Borg input to about 1.59 seconds of arrivals, with its longest simulated task lasting about 1.02 seconds. Worker count, backlog and database contention determine how long the run actually takes.

## Azure Functions

**2021 invocation trace.** The day-eleven window starts at 864,000 seconds and ends just before 867,600. For each row, subtract duration from completion time using decimal seconds. Of 1,980,951 raw records, 17,694 start inside that hour. Take the first 512 by calculated start time, breaking ties by one-based CSV data row. Subtract the earliest selected arrival and round to the nearest millisecond, with halves rounded up. Preserve the publisher's hashed app/function, observed duration and row locator. This selection captures a short contiguous burst and shares no records with V1’s day-eight window. It cannot estimate traffic across the full two weeks. [Microsoft data dictionary](https://github.com/Azure/AzurePublicDataset/blob/77ed9f007086c68a9780a2091a1259523fef508d/AzureFunctionsInvocationTrace2021.md) · [Selection metadata](../data/v2/v2-azure-2021-day11.json)

**2019 aggregate trace.** Join the day-two invocation and duration tables by the owner, application and function hashes. In invocation-table order, select the first four eligible functions in distinct apps for minute columns 721 through 726 inclusive. Require 12–64 completions per selected function across those bins, two or more nonempty bins, and a daily weighted median of interval-mean durations between 1 and 10,000 ms. The resulting queue, queue, queue and HTTP functions have 18, 15, 12 and 14 modeled invocations respectively. Their daily duration values are 31, 9, 3,226 and 43 ms. [Microsoft schema](https://github.com/Azure/AzurePublicDataset/blob/77ed9f007086c68a9780a2091a1259523fef508d/AzureFunctionsDataset2019.md) · [Joined rows, counts and duration values](../data/v2/v2-azure-2019-day02.json)

Treat each completion count as an arrival count. Place events at equally spaced midpoints within each minute, subtract the earliest generated offset, and give each event its function’s daily duration value. Source IDs identify the day, input row, minute and generated slot. The `synthetic` field is true. The selection favors moderately active functions across multiple bins. Within-minute burstiness and individual duration variation are lost. Microsoft publishes the source traces under CC BY 4.0. The notices credit the original researchers and describe the transformations. [Azure license](https://github.com/Azure/AzurePublicDataset/blob/77ed9f007086c68a9780a2091a1259523fef508d/LICENSE) · [Attribution](../THIRD_PARTY_NOTICES.md)

## Google Borg

Google distributes the approximately 2.4 TiB 2019 trace through BigQuery. The 2011 v2.1 trace offers anonymous HTTPS access to individual shards. Faultline used the published schema and one 924,634-byte compressed task-event shard from the 2011 release. Together the downloads total 928,597 bytes. No cloud account or query is required. [2019 release](https://github.com/google/cluster-data/blob/48b12446464b0422abcc18e0ec5b0b13e2f3a90c/ClusterData2019.md) · [2011 v2.1 release, format document and license](https://github.com/google/cluster-data/blob/48b12446464b0422abcc18e0ec5b0b13e2f3a90c/ClusterData2011_2.md)

Group the 77,776 rows in shard 00001 by job ID and task index. Keep the tasks whose events in this shard consist of one submit, one schedule and one finish, in that order, with complete timing, an empty missing-information field, and CPU and memory requests on submit. Of 10,689 eligible lifecycles, use the earliest 128 by submit time, breaking ties by input row. Relative arrival comes from submit time. Simulated duration comes from finish minus schedule, rounded from microseconds to milliseconds. Queueing time in Borg is separately recoverable from the original timestamps. The subset favors tasks that completed within one shard and excludes observed evictions, retries and long-running services. [Input schema](https://storage.googleapis.com/clusterdata-2011-2/schema.csv?generation=1416303544498000) · [Selected task observations](../data/v2/v2-borg-2011.json)

Each source ID encodes all three one-based shard row numbers. Job ID and task index occupy the normalized record's application and function fields. Map source priority 0–11 to the local scheduler range 0–9 by saturating at 9. The observation file retains the original priority and normalized CPU and memory requests. These are dimensionless relative quantities. The worker does not allocate cores or bytes from them. Google, John Wilkes and Charles Reiss are credited for the original trace and release documentation. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [Source and output digests](../data/v2/manifest.json)

## Additional failure and dependency evidence

**Alibaba 2018.** Read the first 65,536 compressed bytes of the official batch-task archive, discard the incomplete trailing line and study complete CSV rows 129–4,224. V1 inspected rows 1–128. The V2 slice contains 4,096 rows across 1,166 jobs. Of 4,029 terminated tasks with valid timestamps, median elapsed time was 8 seconds. In task names encoding node and predecessor indices, 2,711 of 2,713 predecessor mentions could be matched to a node in the same job in this slice. Boundary truncation can drop predecessors. The research/study permission is documented upstream. The shipped artifact contains aggregate findings. [Alibaba trace access and schema](https://github.com/alibaba/clusterdata/blob/3858992ca41bf92082e6d6522ddf0bebd14e838b/cluster-trace-v2018/trace_2018.md) · [Usage terms](https://github.com/alibaba/clusterdata/blob/3858992ca41bf92082e6d6522ddf0bebd14e838b/README.md) · [Inspection result](../data/v2/alibaba-2018-prefix.json)

**LANL 1996–2005.** The official download for release LA-UR-05-7318 and the legacy USENIX pointer led to an HTTP 404 at verification. An academic failure-trace archive returned HTTP 403 for its raw package. Faultline instead checked the original DSN paper against its pinned SHA-256 and transcribed four facts from Table 2 on PDF page 8. Median repair times were 33 minutes for software, 64 for hardware, 70 for network and 54 across all causes. These are historical study-level measurements. They support scenario duration choices but provide no per-incident timeline or cloud recovery target. The paper and raw outage records are excluded from the shipped samples. Credit for collecting and releasing the data goes to Gary Grider, Laura Davey, James Nunez and LANL’s Computing, Communications, and Networking Division. [LANL catalog](https://usrc.lanl.gov/data/failure-data.php) · [USENIX record and acknowledgement](https://www.usenix.org/lanl-data) · [Schroeder and Gibson, DSN 2006](https://www.pdl.cmu.edu/ftp/associated/dsn06.pdf) · [Transcribed statistics](../data/v2/lanl-repair.json)

## Reproduce and inspect

From the project root, use Python 3.10+, curl and either unrar or a bsdtar that supports this archive’s RAR5 dictionary. The default command writes into `data/`. The example below rebuilds into a separate temporary directory and compares every V2 file byte for byte. All six inputs together total 162,875,822 bytes. Cached downloads are reused only after size and SHA-256 verification. These inputs live in ignored `data/raw/`. [Rebuild script](../scripts/data_v2.py) · [Pinned source URLs, byte limits and checksums](../data/v2/manifest.json)

```sh
rebuild_dir="$(mktemp -d)"
python3 scripts/data_v2.py --cache data/raw --output "$rebuild_dir"
diff -r data/v2 "$rebuild_dir/v2"
for file in "$rebuild_dir"/workloads/*.json; do
  cmp "$file" "data/workloads/$(basename "$file")" || exit 1
done
python3 -m unittest discover -s tests -p 'test_data*.py' -v
```

The offline tests check every shipped output digest, Azure window separation, reconstructed minute counts, Borg timing and resource units, incomplete lifecycles and the scope of aggregate-only outputs. The manifest records the byte range for the Alibaba prefix and object generations for Google’s shard and schema. [Tests](../tests/test_data_v2.py)
