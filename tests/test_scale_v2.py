"""Validate preserved stress evidence independently of the service and benchmark driver."""

import hashlib
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "benchmarks"


class ScaleArchive(unittest.TestCase):
    def test_scale_and_replication(self):
        primary = {p.stem for p in (ROOT / "scale-v2").glob("*.json")}
        expected = {f"v2-1000-w{w}-t{t}" for w in (1, 2, 4, 8) for t in (1, 2, 3)}
        expected.update(f"v1-1000-w4-t{t}" for t in (1, 2, 3))
        expected.update(f"v2-{n}-w4-t1" for n in (5000, 10000, 25000, 50000))
        self.assertEqual(primary, expected)

    def test_ledgers_and_input_fingerprints(self):
        digests = {}
        schemas = set()
        files = [
            *(ROOT / "scale-v2").glob("*.json"),
            *(ROOT / "refill-only").glob("*.json"),
            *(ROOT / "probes-v2").glob("load-*.json"),
        ]
        for p in files:
            with self.subTest(p=p.name):
                r = json.loads(p.read_bytes())
                n = r["jobs"]
                delay = int(r["workload"].split()[0])
                if (n, delay) not in digests:
                    h = hashlib.sha256()
                    for i in range(n):
                        row = dict(
                            type="sha256",
                            text=f"faultline-scale-v2/{i}",
                            priority=0,
                            duration_ms=delay,
                            max_attempts=3,
                        )
                        h.update(
                            (json.dumps(row, separators=(",", ":")) + "\n").encode()
                        )
                    digests[n, delay] = h.hexdigest()
                self.assertEqual(r["workload_sha256"], digests[n, delay])
                self.assertNotIn(r["schema"], schemas)
                schemas.add(r["schema"])
                for k in (
                    "accepted",
                    "attempts",
                    "succeeded",
                    "committed_results",
                    "acceptance_events",
                ):
                    self.assertEqual(r[k], n)
                for k in (
                    "outstanding",
                    "duplicate_results",
                    "dead_lettered",
                    "cancelled",
                    "retries",
                ):
                    self.assertEqual(r[k], 0)
                for k in ("queue_ms", "latency_ms", "execution_ms", "acceptance_ms"):
                    q = r[k]
                    self.assertLessEqual(0, q["p50"])
                    self.assertLessEqual(q["p50"], q["p95"])
                    self.assertLessEqual(q["p95"], q["p99"])
                self.assertAlmostEqual(
                    r["throughput_jps"], n / r["duration_s"], delta=0.12
                )
                self.assertEqual(r["slots_per_worker"], 2)
                self.assertEqual(r["wave"], 128)
                self.assertGreater(r["sample_count"], 0)
                self.assertIsNone(r["recovery_ms"])

    def test_capacity_query_probe(self):
        p = json.loads((ROOT / "probes-v2" / "admission-plan.json").read_bytes())
        self.assertEqual(
            p["before"]["plan"]["Plans"][0]["Rows Removed by Filter"], 50000
        )
        self.assertEqual(
            p["after"]["plan"]["Plans"][0]["Index Name"], "jobs_outstanding_admission"
        )
        self.assertEqual(p["outstanding"], 0)
