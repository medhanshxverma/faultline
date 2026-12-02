import json
from pathlib import Path
import sys
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
from measure import analyze

class Recordings(unittest.TestCase):
    def test_every_archive_reconciles_from_original_events(self):
        for path in sorted((ROOT/"experiments").glob("*.json")):
            with self.subTest(path=path.name):
                record=json.loads(path.read_text())
                self.assertEqual(analyze(record),record["summary"])
                previous={}
                allowed={None:{"queued"},"queued":{"running","cancelled"},
                         "retry_wait":{"running","cancelled"},
                         "running":{"succeeded","dead_lettered","retry_wait","cancelled"}}
                for event in record["events"]:
                    jid=event["job_id"]
                    if jid is None or event["kind"]=="stale_completion":continue
                    self.assertIn(event["kind"],allowed.get(previous.get(jid),set()))
                    previous[jid]=event["kind"]
                self.assertEqual(previous,{j["id"]:j["status"] for j in record["jobs"]})

    def test_fault_examples_show_the_promised_effect(self):
        def summary(name):return json.loads((ROOT/f"experiments/{name}.json").read_text())["summary"]
        self.assertGreater(summary("worker-crash")["lease_expirations"],0)
        self.assertGreater(summary("db-interruption")["lease_expirations"],0)
        self.assertGreater(summary("burst-limited")["rejected"],0)
        self.assertEqual(summary("permanent")["dead_lettered"],8)
        self.assertEqual(summary("duplicate")["accepted"],18)

if __name__=="__main__":unittest.main()
