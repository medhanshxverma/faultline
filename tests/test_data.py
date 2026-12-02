import io
from collections import Counter
from decimal import Decimal
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import acquire_datasets as ingest
from generate_workloads import SLUGS, generate, record, write_rows


class WorkloadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = ROOT / "data"
        manifest = json.loads((cls.data / "source_manifest.json").read_text())
        cls.sources = {s["id"]: s for s in manifest["sources"]}

    def test_synthetic_inputs_match_source_and_checksums(self):
        fixtures = self.sources["faultline-synthetic"]
        for slug in SLUGS:
            with self.subTest(slug=slug), tempfile.TemporaryDirectory() as tmp:
                info = fixtures["workloads"][slug]
                file = self.data / "workloads" / (slug + ".json")
                rows = generate(slug, info["rows"], fixtures["seed"])
                self.assertEqual(write_rows(Path(tmp) / "rows.json", rows), info["processed_sha256"])
                self.assertEqual(ingest.sha(file), info["processed_sha256"])
                self.assertEqual(rows, json.loads(file.read_text()))

    def test_catalog_shape(self):
        for file in (self.data / "workloads").glob("*.json"):
            with self.subTest(file=file.name):
                rows = json.loads(file.read_text())
                arrivals = [r["relative_arrival_ms"] for r in rows]
                self.assertEqual(arrivals, sorted(arrivals))
                self.assertEqual(arrivals[0], 0)
                self.assertEqual(len(rows), len({r["source_record_id"] for r in rows}))
                for r in rows:
                    self.assertIs(type(r["relative_arrival_ms"]), int)
                    self.assertGreaterEqual(r["expected_duration_ms"], 0)
                    self.assertEqual(r["workload_id"], file.stem)
                    self.assertIsNone(r["cpu_requirement"])
                    self.assertIsNone(r["memory_requirement"])

    def test_publisher_sample_integrity(self):
        for slug in ("azure-2021", "azure-2019"):
            s = self.sources[slug]
            p = self.data / s["workload"]
            self.assertEqual(ingest.sha(p), s["processed_sha256"])
            self.assertEqual(len(json.loads(p.read_text())), s["sample_count"])

    def test_2021_relative_time_and_units(self):
        self.assertEqual(ingest.millis(Decimal("0.078")), 78)
        self.assertEqual(ingest.millis(Decimal("0.0005")), 1)
        rows = json.loads((self.data / "workloads/azure-2021.json").read_text())
        self.assertEqual(rows[0]["source_record_id"], "1044570")
        self.assertEqual(rows[0]["expected_duration_ms"], 3185)
        self.assertEqual(rows[-1]["relative_arrival_ms"], 449246)
        self.assertTrue(all(not r["synthetic"] for r in rows))
        self.assertEqual(sum(r["expected_duration_ms"] == 0 for r in rows), 4)

    def test_reject_changed_schema_and_bad_timings(self):
        with self.assertRaisesRegex(ValueError, "schema"):
            ingest.trace2021(io.StringIO("wrong,schema\n"))
        for times in ("2,3", "1,-2", "Infinity,1", "NaN,2"):
            with self.subTest(times=times), self.assertRaisesRegex(ValueError, "invalid timing"):
                ingest.trace2021(io.StringIO("app,func,end_timestamp,duration\na,f," + times + "\n"))

    def test_2019_generated_counts_recover_source_bins(self):
        rows = json.loads((self.data / "workloads/azure-2019.json").read_text())
        info = json.loads((self.data / "processed/azure-2019.json").read_text())
        self.assertTrue(all(r["synthetic"] and r["workload_type"] == "aggregate-derived" for r in rows))
        counts = Counter((r["relative_arrival_ms"] + info["origin_generated_ms"]) // 60000 for r in rows)
        self.assertEqual([counts[k] for k in range(4)], info["invocations"])

    def test_limits_and_failure_profiles(self):
        for count in (0, 10001):
            with self.assertRaises(ValueError):
                generate("constant", count)
        with self.assertRaises(ValueError):
            record("src", "slug", 1, "a", "f", -1, 0, True, "timing")
        self.assertEqual({r["priority"] for r in generate("priority")}, {0, 1, 2, 3})
        self.assertTrue(all(r["submission_copies"] == 2 for r in generate("duplicate")))
        self.assertTrue(all(r["fail_attempts"] == 1 for r in generate("transient")))
        self.assertTrue(all(r["fail_attempts"] >= 8 for r in generate("permanent")))
        self.assertTrue(all(r["relative_arrival_ms"] == 0 for r in generate("saturation")))


if __name__ == "__main__":
    unittest.main()
