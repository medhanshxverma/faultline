"""Independently re-read the archived V2 experiment, attempt and result ledgers."""
import gzip
import hashlib
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "benchmarks/reliability-v2"
MANIFEST = json.loads((EVIDENCE / "manifest.json").read_text())


def recording(case):
    filename = MANIFEST["runs"][case]["file"]
    path = (ROOT / "experiments" if filename.endswith(".json") else EVIDENCE) / filename
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != MANIFEST["runs"][case]["sha256"]:
        raise ValueError("recording checksum mismatch: " + filename)
    return json.loads(gzip.decompress(raw) if path.suffix == ".gz" else raw)


class ReliabilityArchive(unittest.TestCase):
    def test_every_accepted_job_has_one_terminal_state(self):
        for case in MANIFEST["runs"]:
            with self.subTest(case=case):
                run = recording(case)
                state = {j["id"]: j["status"] for j in run["jobs"]}
                admitted = [e["job_id"] for e in run["events"] if e["kind"] == "queued"]
                successful = {i for i, s in state.items() if s == "succeeded"}
                results = [r["job_id"] for r in run["results"]]
                self.assertCountEqual(admitted, state.keys())
                self.assertCountEqual(results, successful)
                self.assertTrue(set(state.values()) <= {"succeeded", "dead_lettered", "cancelled"})
                self.assertTrue(all(a["finished_at"] for a in run["attempts"]))
                self.assertEqual(len(run["attempts"]), sum(j["attempt"] for j in run["jobs"]))
                self.assertEqual(len(admitted) + run["experiment"]["rejected"], run["experiment"]["cursor"])

    def test_post_execution_crash_and_fence(self):
        run = recording("precommit")
        receipt = run["supervisor"]["boundary"]
        self.assertEqual(receipt["result_rows_at_boundary"], 0)
        self.assertEqual(receipt["wait_event_type"], "Lock")
        self.assertEqual(receipt["blocked_statement"], "SELECT id FROM jobs WHERE id=$1 FOR UPDATE")
        self.assertEqual([a["generation"] for a in run["attempts"]], [1, 2])
        self.assertEqual(run["attempts"][0]["reason"], "lease expired")
        self.assertNotEqual(run["attempts"][0]["worker"], run["attempts"][1]["worker"])
        self.assertEqual(len(run["results"]), 1)
        stale = run["supervisor"]["stale_completion_after_terminal"]
        self.assertEqual(stale["before"], stale["after"])
        self.assertEqual(stale["after"], run["results"][0]["outcome"])
        kinds = [e["kind"] for e in run["events"]]
        sequence = ["precommit_observed", "process_exit", "retry_wait", "succeeded", "stale_completion"]
        self.assertEqual([k for k in kinds if k in sequence], sequence)

    def test_multiple_boots_and_affected_generations(self):
        overlap = recording("overlap")
        self.assertEqual(set(overlap["supervisor"]["overlapping_exit"]["boots"]), {"worker-a", "worker-b"})
        self.assertEqual(overlap["summary"]["lease_expirations"], 4)
        repeated = recording("repeated")
        first, second = repeated["supervisor"]["cycles"]
        self.assertNotEqual(first["exit"]["boots"]["worker-a"], first["replacement_boot"])
        self.assertEqual(first["replacement_boot"], second["exit"]["boots"]["worker-a"])
        self.assertNotEqual(second["exit"]["boots"]["worker-a"], second["replacement_boot"])
        for run in (repeated, overlap):
            for incident in run["observed_recovery"]:
                self.assertGreater(incident["first_affected_commit_ms"], 0)
                self.assertGreaterEqual(incident["last_affected_commit_ms"], incident["first_affected_commit_ms"])
                for job in incident["held_job_ids"]:
                    attempts = [a for a in run["attempts"] if a["job_id"] == job]
                    self.assertTrue(any(a["worker"] == incident["role"] and a["reason"] == "lease expired" for a in attempts))
                    self.assertEqual(attempts[-1]["reason"], "")

    def test_failed_fault_is_excluded_from_successful_faults(self):
        case = MANIFEST["negative_controls"]["unavailable_target"]
        raw = (EVIDENCE / case["file"]).read_bytes()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), case["sha256"])
        snap = json.loads(gzip.decompress(raw))
        self.assertIsNone(snap["faults"][0]["applied_at"])
        self.assertTrue(snap["faults"][0]["error"])
        self.assertTrue(any(e["kind"] == "fault_error" for e in snap["events"]))
        ids = [j["id"] for j in snap["jobs"]]
        self.assertCountEqual([r["job_id"] for r in snap["results"]], ids)
        self.assertEqual(len(ids), case["ledger_only"]["accepted"])

    def test_retry_costs_latency_and_duplicate_admission(self):
        latency = recording("latency")["supervisor"]
        self.assertGreater(min(latency["during"]["round_trip_ms"]), 100)
        for slug in ("retry-jitter", "retry-immediate"):
            run = recording(slug)
            self.assertEqual(run["summary"]["accepted"], run["summary"]["retries"])
        duplicate = MANIFEST["checks"]["api_duplicate_outage"]
        self.assertEqual(duplicate["disconnected_status"], 503)
        self.assertEqual(duplicate["conflict_status"], 409)
        self.assertEqual(duplicate["identical_submissions"], 24)
        self.assertEqual(duplicate["distinct_ids"], 1)
        self.assertEqual(duplicate["attempts"], 1)


if __name__ == "__main__":
    unittest.main()
