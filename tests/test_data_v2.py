from collections import Counter
import io
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
sys.path.insert(0, str(ROOT / "scripts"))
import data_v2 as v2


def read(rel):
    return json.loads((DATA / rel).read_text())


class NewSamples(unittest.TestCase):
    def test_every_extract_has_a_verified_digest(self):
        manifest = read("v2/manifest.json")
        for slug, info in manifest["samples"].items():
            with self.subTest(sample=slug):
                self.assertEqual(v2.sha(DATA / info["metadata"]), info["metadata_sha256"])
                self.assertTrue(all(key in manifest["sources"] for key in info["source_keys"]))
                if "workload" in info:
                    self.assertEqual(v2.sha(DATA / info["workload"]), info["sha256"])
                    rows = read(info["workload"])
                    self.assertEqual(info["rows"], len(rows))
                    self.assertTrue(all(r["preprocessing_version"] == "2.0" and r["workload_id"] == slug for r in rows))

    def test_new_azure_window_is_disjoint_and_ordered(self):
        old = {r["source_record_id"] for r in read("workloads/azure-2021.json")}
        new = read(f"workloads/{v2.AZ21}.json")
        self.assertFalse(old.intersection(r["source_record_id"] for r in new))
        self.assertEqual(len(new), 512)
        arrivals = [r["relative_arrival_ms"] for r in new]
        self.assertEqual(arrivals, sorted(arrivals))
        self.assertEqual(arrivals[0], 0)
        self.assertEqual(len({r["source_record_id"] for r in new}), len(new))
        self.assertTrue(all(not r["synthetic"] and r["workload_type"] == "invocation-trace" for r in new))
        meta = read(f"v2/{v2.AZ21}.json")
        self.assertEqual(meta["source_rows_checked"], 1980951)
        self.assertEqual(meta["window_start_s"], 10 * 86400)
        self.assertLessEqual(new[-1]["relative_arrival_ms"], 3600000)

    def test_modeled_azure_rows_recover_each_source_count_and_duration(self):
        meta = read(f"v2/{v2.AZ19}.json")
        rows = read(f"workloads/{v2.AZ19}.json")
        self.assertEqual(len({c["app"] for c in meta["cohorts"]}), 4)
        self.assertTrue(all(r["synthetic"] and r["source_record_id"].startswith("d02:") for r in rows))
        for c in meta["cohorts"]:
            subset = [r for r in rows if r["application_id"] == c["app"] and r["function_id"] == c["function"]]
            counts = Counter((r["relative_arrival_ms"] + meta["generated_origin_ms"]) // 60000 for r in subset)
            self.assertEqual([counts[i] for i in range(6)], c["counts"])
            self.assertTrue(all(r["expected_duration_ms"] == c["median_interval_mean_ms"] for r in subset))

    def test_borg_lifecycles_and_reported_resource_units(self):
        meta = read(f"v2/{v2.BORG}.json")
        rows = read(f"workloads/{v2.BORG}.json")
        for job, obs in zip(rows, meta["observations"], strict=True):
            self.assertEqual(obs["source_record_id"], job["source_record_id"])
            self.assertEqual(job["relative_arrival_ms"], (obs["submitted_us"] - meta["origin_us"] + 500)//1000)
            self.assertEqual(job["expected_duration_ms"], (obs["finished_us"]-obs["scheduled_us"]+500)//1000)
            self.assertEqual(job["priority"], min(9, obs["source_priority"]))
            self.assertTrue(0 <= float(obs["normalized_cpu_request"]) <= 1)
            self.assertTrue(0 <= float(obs["normalized_memory_request"]) <= 1)
            self.assertFalse(job["synthetic"])
        self.assertEqual(len(rows), 128)
        self.assertGreater(meta["eligible_lifecycles"], len(rows))

    def test_bad_borg_schema_and_partial_tasks_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "invalid task event"):
            v2.project_borg(io.StringIO("1,2,3\n"))
        with self.assertRaisesRegex(ValueError, "insufficient full"):
            v2.project_borg(io.StringIO("1,,23,1,3,0,,1,2,0.1,0.01,,\n"))

    def test_analysis_only_sources_have_no_public_raw_records(self):
        meta = read("v2/alibaba-2018-prefix.json")
        self.assertEqual(meta["last_row"] - meta["first_row"] + 1, meta["inspected_rows"])
        self.assertEqual(sum(meta["worker_reported_task_states"].values()), meta["inspected_rows"])
        self.assertLessEqual(meta["predecessor_mentions_found_in_slice"], meta["predecessor_mentions"])
        self.assertEqual(read("v2/lanl-repair.json")["type"], "published aggregate")
        self.assertNotIn("workload", read("v2/manifest.json")["samples"]["lanl-repair"])


if __name__ == "__main__":
    unittest.main()
