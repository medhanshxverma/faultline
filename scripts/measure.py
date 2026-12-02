"""Execute fixed local scenarios, reconcile outcomes, and export portable recordings."""
import argparse
import hashlib
import json
import os
import platform
import statistics
import time
import uuid
from datetime import datetime
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "experiments"
BASE = "http://" + os.environ.get("LISTEN", "127.0.0.1:8787") + "/api"

def api(path, payload=None, key=None):
    headers = {}
    if payload is not None:
        headers = {"Content-Type":"application/json","Authorization":"Bearer "+os.environ["OPERATOR_TOKEN"],
                   "Idempotency-Key":key or str(uuid.uuid4())}
    request = Request(BASE + path, data=None if payload is None else json.dumps(payload).encode(), headers=headers)
    with urlopen(request, timeout=10) as res:
        return json.load(res)

def config(name, workload="constant", **changes):
    return dict(dict(name=name, workload=workload, count=36, speed=1, duration_scale=1,
                policy="fifo", max_attempts=3, immediate_retry=False, capacity=1000,
                fault="none", target="worker-a", fault_ms=1800, onset_ms=400), **changes)

CASES = {
    "baseline":config("Healthy baseline","crash",count=28,duration_scale=0.45),
    "worker-crash":config("Worker loss & lease recovery","crash",count=28,duration_scale=0.45,fault="crash"),
    "duplicate":config("Duplicate submission","duplicate",count=18),
    "slow":config("Slow worker","crash",count=28,duration_scale=0.45,fault="slow"),
    "db-interruption":config("Worker database interruption","crash",count=28,duration_scale=0.45,fault="disconnect",target="worker-db"),
    "network-delay":config("Database link latency","constant",fault="latency",target="worker-db",fault_ms=1200),
    "drain":config("Graceful drain","crash",count=28,duration_scale=0.45,fault="drain"),
    "backoff":config("Transient errors · jitter","transient"),
    "immediate":config("Transient errors · immediate","transient",immediate_retry=True),
    "burst-open":config("Burst · full admission","saturation",count=64),
    "burst-limited":config("Burst · bounded admission","saturation",count=64,capacity=12),
    "permanent":config("Permanent application failure","permanent",count=8),
    "azure-fifo":config("Azure invocations · FIFO","azure-2021",count=64,speed=100,duration_scale=0.012),
    "azure-priority":config("Azure invocations · priority","azure-2021",count=64,speed=100,duration_scale=0.012,policy="priority"),
    "mixed-fifo":config("Mixed priority · FIFO","priority",count=80,speed=5),
    "mixed-priority":config("Mixed priority · priority","priority",count=80,speed=5,policy="priority"),
    "azure-2019":config("Azure minute profile","azure-2019",count=64,speed=300,duration_scale=0.05),
}
def stamp(s):
    return datetime.fromisoformat(s.replace("Z","+00:00")).timestamp()
def percentile(values, fraction):
    if not values:
        return None
    a=sorted(values); i=(len(a)-1)*fraction; k=int(i)
    return round(a[k]+(a[min(k+1,len(a)-1)]-a[k])*(i-k),2)

def analyze(run):
    exp=run["experiment"]; jobs=run["jobs"]; events=run["events"]; attempts=run["attempts"]
    states={s:sum(j["status"]==s for j in jobs) for s in ("succeeded","dead_lettered","cancelled")}
    accepted={e["job_id"] for e in events if e["kind"]=="queued"}
    result_ids=[r["job_id"] for r in run["results"]]
    outstanding=len(jobs)-sum(states.values()); missing=len(accepted.symmetric_difference({j["id"] for j in jobs}))
    duplicate_results=len(result_ids)-len(set(result_ids))
    if missing or duplicate_results or outstanding or set(result_ids)!={j["id"] for j in jobs if j["status"]=="succeeded"}:
        raise ValueError("recording failed job reconciliation")
    if len(accepted)+exp["rejected"]!=exp["cursor"] or len(attempts)!=sum(j["attempt"] for j in jobs):
        raise ValueError("admission or attempt ledgers disagree")
    for f in run["faults"]:
        if f.get("error") or not f["applied_at"] or not f["ended_at"]:
            raise ValueError(f"fault was not observed: {f}")
    seconds=stamp(exp["completed_at"])-stamp(exp["started_at"])
    lat=[(stamp(j["updated_at"])-stamp(j["created_at"]))*1000 for j in jobs if j["status"]=="succeeded"]
    by_id={j["id"]:j for j in jobs}
    waits=[(stamp(a["started_at"])-stamp(by_id[a["job_id"]]["created_at"]))*1000 for a in attempts if a["generation"]==1]
    recovered=[stamp(e["at"]) for e in events if e["kind"]=="succeeded" and e.get("attempt",0)>1]
    onset=[stamp(f["applied_at"]) for f in run["faults"]]
    first_recovery=next((t for t in sorted(recovered) if onset and t>=onset[0]),None)
    queue=peak=0
    for e in events:
        if e["kind"] in ("queued","retry_wait"):queue+=1
        if e["kind"]=="running":queue-=1
        peak=max(peak,queue)
    return dict(accepted=len(accepted),offered=exp["cursor"],rejected=exp["rejected"],**states,
        outstanding=outstanding,unexplained=missing,duplicate_results=duplicate_results,
        attempts=len(attempts),retries=sum(max(0,j["attempt"]-1) for j in jobs),lease_expirations=sum(a["reason"]=="lease expired" for a in attempts),
        workers=len(exp["participants"]),duration_s=round(seconds,3),throughput=round(states["succeeded"]/seconds,2),
        p50_ms=percentile(lat,.5),p95_ms=percentile(lat,.95),p99_ms=percentile(lat,.99),
        wait_p95_ms=percentile(waits,.95),wait_max_ms=round(max(waits,default=0),2),queue_peak=peak,
        recovery_ms=round((first_recovery-onset[0])*1000,2) if first_recovery else None,
        utilization={w:round(sum(stamp(a["finished_at"])-stamp(a["started_at"]) for a in attempts if a["worker"]==w)/(seconds*2),3) for w in exp["participants"]},
        wait_by_priority={str(p):percentile([(stamp(a["started_at"])-stamp(by_id[a["job_id"]]["created_at"]))*1000 for a in attempts if a["generation"]==1 and by_id[a["job_id"]]["priority"]==p],.5) for p in sorted({j["priority"] for j in jobs})})

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cases",nargs="*",default=list(CASES))
    parser.add_argument("--suffix",default="")
    args=parser.parse_args()
    DEST.mkdir(exist_ok=True)
    for slug in args.cases:
        cfg=CASES[slug]
        run_id=api("/experiments",cfg)["id"]
        for _ in range(600):
            run=api("/experiments/"+run_id)
            if run["experiment"]["status"]=="completed":break
            time.sleep(.25)
        else:raise RuntimeError("experiment did not finish: "+run_id)
        run["summary"]=analyze(run)
        run["measurement_host"]={"system":platform.system(),"release":platform.release(),"arch":platform.machine(),"logical_cpus":os.cpu_count()}
        path=DEST/(slug+args.suffix+".json")
        path.write_text(json.dumps(run,separators=(",",":"))+"\n")
        print(slug,run["summary"],flush=True)
        time.sleep(.4)
if __name__=="__main__":
    main()
