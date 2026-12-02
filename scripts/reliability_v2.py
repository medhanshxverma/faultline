"""Exercise Faultline worker and transaction boundaries inside a fresh private cluster.

Requires Go, PostgreSQL initdb/pg_ctl and toxiproxy-server on PATH. Pass two new
directories for private scratch state and sanitized exports. No existing service
or database is targeted. All processes addressed by signals are direct children.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import datetime, timezone
import gzip
import hashlib
import json
import os
from pathlib import Path
import platform
import secrets
import signal
import socket
import subprocess
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
import uuid

from measure import analyze, config, stamp

ROOT = Path(__file__).resolve().parents[1]
NAMES = ["worker-a", "worker-b", "worker-c"]


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def source_digest():
    files = sorted((ROOT / "cmd").rglob("*.go")) + sorted((ROOT / "internal").rglob("*.go"))
    files += sorted((ROOT / "migrations").glob("*.sql")) + [ROOT / "go.mod", ROOT / "go.sum"]
    hasher = hashlib.sha256()
    for file in files:
        hasher.update(file.relative_to(ROOT).as_posix().encode() + b"\0" + file.read_bytes() + b"\0")
    return hasher.hexdigest()


def wait(fn, why, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = fn()
        if result:
            return result
        time.sleep(.025)
    raise TimeoutError(why)


def http(url, data=None, token=None, key=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers.update(Authorization="Bearer " + token, **{"Idempotency-Key": key or str(uuid.uuid4())})
    req = Request(url, headers=headers, data=None if data is None else json.dumps(data).encode())
    with urlopen(req, timeout=8) as response:
        return json.load(response)


def wait_http(url):
    def ready():
        try:
            return http(url) is not None
        except (URLError, ConnectionError):
            return False
    wait(ready, "service readiness: " + url)


def free_ports(count):
    with ExitStack() as stack:
        sockets = [stack.enter_context(socket.socket()) for _ in range(count)]
        for sock in sockets:
            sock.bind(("127.0.0.1", 0))
        return [sock.getsockname()[1] for sock in sockets]


def stop(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(10)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(5)


class PrivateLab:
    def __init__(self, scratch, stack, report):
        self.path = scratch
        self.stack = stack
        self.report = report
        self.roles = {}
        pg, proxy, control, server, api_db, api_server = free_ports(6)
        self.proxy_port = proxy
        self.control = f"http://127.0.0.1:{control}"
        self.api_url = f"http://127.0.0.1:{server}/api"
        self.probe_api = f"http://127.0.0.1:{api_server}/api"
        password = secrets.token_hex(24)
        self.token = secrets.token_hex(24)
        self.cluster = "faultline_v2_trial_" + secrets.token_hex(5)
        pgpass = scratch / "pg-password"
        pgpass.write_text(password + "\n")
        pgpass.chmod(0o600)
        common = dict(os.environ)
        for k in ("OTEL_EXPORTER_OTLP_ENDPOINT","PGOPTIONS","PGSERVICE","PGSERVICEFILE"):
            common.pop(k,None)
        self.env = dict(common, DATABASE_URL=f"postgres://faultline:{password}@127.0.0.1:{pg}/postgres?sslmode=disable",
                        OPERATOR_TOKEN=self.token, CODE_VERSION=report["revision"]+"+"+report["backend_source_sha256"][:12],
                        LAB_HOST="v2 private native reliability lab", TOXIPROXY_URL=self.control,
                        LISTEN=f"127.0.0.1:{server}", FAULTLINE_TRIAL_CLUSTER=self.cluster)
        for binary, package in (("faultline","./cmd/faultline"),("probe","./tests/v2/probe")):
            subprocess.run(["go","build","-trimpath","-buildvcs=false","-o",str(scratch/binary),package],cwd=ROOT,check=True)
        assert source_digest() == report["backend_source_sha256"], "backend source changed during build; rerun"
        with (scratch / "initdb.log").open("w") as log:
            subprocess.run(["initdb","-D",str(scratch/"pg"),"-U","faultline","--auth=scram-sha-256",
                            "--pwfile="+str(pgpass)],stdout=log,stderr=log,check=True)
        subprocess.run(["pg_ctl","-D",str(scratch/"pg"),"-l",str(scratch/"postgres.log"),"-o",
                        f"-h 127.0.0.1 -p {pg} -c unix_socket_directories='' -c cluster_name={self.cluster}",
                        "start"],check=True,stdout=subprocess.DEVNULL)
        stack.callback(subprocess.run,["pg_ctl","-D",str(scratch/"pg"),"-m","fast","stop"], stdout=subprocess.DEVNULL, check=True)
        self.launch("proxy",["toxiproxy-server","-host","127.0.0.1","-port",str(control)],self.env)
        wait_http(self.control+"/proxies")
        for name,port in (("worker-db",proxy),("api-db",api_db)):
            http(self.control+"/proxies",{"name":name,"listen":f"127.0.0.1:{port}","upstream":f"127.0.0.1:{pg}"})
        subprocess.run([str(scratch/"faultline"),"migrate"],env=self.env,cwd=ROOT,check=True)
        self.launch("api",[str(scratch/"faultline"),"api"],self.env)
        self.launch("scheduler",[str(scratch/"faultline"),"scheduler"],self.env)
        probeenv=dict(self.env,LISTEN=f"127.0.0.1:{api_server}",DATABASE_URL=self.env["DATABASE_URL"].replace(f":{pg}/",f":{api_db}/"))
        self.launch("outage-api",[str(scratch/"faultline"),"api"],probeenv)
        self.worker_dsn=self.env["DATABASE_URL"].replace(f":{pg}/",f":{proxy}/")
        wait_http(self.api_url+"/readyz")
        wait_http(self.probe_api+"/readyz")
        for role in NAMES:
            self.worker(role)
        wait(lambda:len(self.registry())==len(NAMES),"three independent workers did not register")

    def launch(self,role,cmd,env):
        log=self.stack.enter_context((self.path/(role+".log")).open("a"))
        p=subprocess.Popen(cmd,env=env,cwd=ROOT,stdout=log,stderr=log)
        self.stack.callback(stop,p)
        self.roles[role]=p
        return p

    def worker(self,role):
        assert role in NAMES
        assert role not in self.roles or self.roles[role].poll() is not None
        env=dict(self.env,WORKER_ID=role,WORKER_CAPACITY="2",DATABASE_URL=self.worker_dsn+"&application_name=faultline-trial-"+role)
        return self.launch(role,[str(self.path/"faultline"),"worker"],env)

    def registry(self):
        return {w["id"]:w["boot"] for w in http(self.api_url+"/workers") if w["healthy"]}

    def api(self,path,data=None,key=None):
        return http(self.api_url+path,data,self.token if data is not None else None,key)

    def snapshot(self,run):
        return self.api("/experiments/"+run)

    def start(self,cfg):
        return self.api("/experiments",cfg)["id"]

    def complete(self,run):
        def check():
            snapshot=self.snapshot(run)
            if snapshot["experiment"]["status"]=="completed":
                return snapshot
            for role in ("api","scheduler","proxy"):
                if self.roles[role].poll() is not None:
                    raise RuntimeError(role+" unexpectedly exited")
        return wait(check,"experiment did not complete",timeout=45)

    def probe(self,*args):
        out=subprocess.check_output([str(self.path/"probe"),*args],env=self.env,cwd=ROOT,timeout=18)
        return json.loads(out)

    def mark(self,run,kind,role,detail):
        return self.probe("mark",run,kind,role,detail)

    def restart(self,run,role,old_boot):
        self.worker(role)
        def boot_changed():
            new=self.registry().get(role)
            return new if new and new!=old_boot else None
        boot=wait(boot_changed,role+" did not re-register with a new boot id")
        self.mark(run,"process_registered",role,"supervisor observed new boot UUID "+boot)
        return boot


def active(snapshot,role):
    return [a for a in snapshot["attempts"] if a["worker"]==role and a["finished_at"] is None]


def in_flight(lab,run,roles):
    def inspect():
        snap=lab.snapshot(run)
        leases={role:active(snap,role) for role in roles}
        if all(leases.values()):return leases
    return wait(inspect,"expected active leases on "+",".join(roles))


def abrupt(lab,run,roles):
    registry={w["id"]:w for w in lab.api("/workers") if w["healthy"]}
    def current_boot_leases():
        snap=lab.snapshot(run)
        claims={r:[a for a in active(snap,r)
                   if stamp(a["started_at"])>=stamp(registry[r]["registered_at"])] for r in roles}
        return claims if all(claims.values()) else None
    leases=wait(current_boot_leases,"expected unfinished work acquired by the current boots")
    before={r:registry[r]["boot"] for r in roles}
    dispatched=[]
    for role in roles:
        dispatched.append(time.monotonic_ns())
        lab.roles[role].kill()
    for role in roles:
        assert lab.roles[role].wait(5)==-signal.SIGKILL
        lab.mark(run,"process_exit",role,"supervisor reaped SIGKILL, boot "+before[role])
    return dict(boots={r:before[r] for r in roles},held_jobs={r:[a["job_id"] for a in leases[r]] for r in roles},
                dispatch_skew_ms=round((dispatched[-1]-dispatched[0])/1e6,3))


def overlap(lab):
    run=lab.start(config("Two workers exit during execution","crash",count=30,duration_scale=1.0))
    dead=abrupt(lab,run,NAMES[:2])
    affected={i for ids in dead["held_jobs"].values() for i in ids}
    wait(lambda:affected<=set(a["job_id"] for a in lab.snapshot(run)["attempts"] if a["reason"]=="lease expired"),
         "captured leases did not expire")
    boots={r:lab.restart(run,r,dead["boots"][r]) for r in NAMES[:2]}
    return run,dict(signal="SIGKILL",overlapping_exit=dead,replacement_boots=boots)


def repeated(lab):
    run=lab.start(config("Repeated loss of worker-a","crash",count=48,duration_scale=.85))
    cycles=[]
    for _ in range(2):
        dead=abrupt(lab,run,["worker-a"])
        replacement=lab.restart(run,"worker-a",dead["boots"]["worker-a"])
        cycles.append(dict(exit=dead,replacement_boot=replacement))
        # Wait for an unfinished attempt started by this boot. The old boot's
        # expired-in-the-future leases still appear active under the same role.
        old_ids=set(dead["held_jobs"]["worker-a"])
        wait(lambda:any(a["job_id"] not in old_ids for a in active(lab.snapshot(run),"worker-a")),
             "restarted worker did not acquire fresh work")
    return run,dict(signal="SIGKILL",cycles=cycles)


def precommit(lab):
    run=lab.start(config("Worker exits at the result boundary","crash",count=1,duration_scale=.48))
    lock=subprocess.Popen([str(lab.path/"probe"),"precommit",run],env=lab.env,cwd=ROOT,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
    try:
        line=lock.stdout.readline()
        if not line:raise RuntimeError("probe did not observe the result boundary")
        receipt=json.loads(line)
        role=receipt["worker"]
        lab.mark(run,"precommit_observed",role,"job "+str(receipt["job_id"])+" blocked at result fence after task execution")
        old_boot=lab.registry()[role]
        lab.roles[role].kill()
        assert lab.roles[role].wait(5)==-signal.SIGKILL
        lab.mark(run,"process_exit",role,"supervisor reaped SIGKILL before releasing the job row")
        lock.stdin.close()
        assert lock.wait(5)==0
    finally:
        stop(lock)
        lock.stdout.close()
        if not lock.stdin.closed:lock.stdin.close()
    snap=lab.complete(run)
    jid=receipt["job_id"]
    attempts=[a for a in snap["attempts"] if a["job_id"]==jid]
    assert [a["generation"] for a in attempts]==[1,2] and attempts[0]["reason"]=="lease expired"
    assert attempts[1]["worker"]!=role and len(snap["results"])==1
    stale=lab.probe("stale",run,str(jid))
    boot=lab.restart(run,role,old_boot)
    return run,dict(boundary=receipt,stale_completion_after_terminal=stale,replacement_boot=boot)


def graceful(lab):
    run=lab.start(config("Graceful exit with in-flight work","crash",count=32,duration_scale=.75))
    role="worker-a"
    leases=in_flight(lab,run,[role])[role]
    old=lab.registry()[role]
    lab.roles[role].terminate()
    assert lab.roles[role].wait(5)==0
    lab.mark(run,"process_exit",role,"supervisor reaped graceful exit after SIGTERM, boot "+old)
    ids={a["job_id"] for a in leases}
    snap=lab.snapshot(run)
    assert ids<=set(r["job_id"] for r in snap["results"])
    assert all(a["generation"]==1 and a["reason"]=="" for a in snap["attempts"] if a["job_id"] in ids)
    boot=lab.restart(run,role,old)
    return run,dict(signal="SIGTERM",completed_before_exit=sorted(ids),original_boot=old,replacement_boot=boot)


def measured_latency(lab):
    env=dict(lab.env,DATABASE_URL=lab.worker_dsn)
    def sample():
        raw=subprocess.check_output([str(lab.path/"probe"),"rtt","worker-db"],env=env,timeout=12)
        return json.loads(raw)
    before=sample()
    run=lab.start(config("Measured latency on the worker DB route","constant",count=64,
                          fault="latency",target="worker-db",fault_ms=3000,onset_ms=100))
    wait(lambda:any(f["applied_at"] and not f["ended_at"] for f in lab.snapshot(run)["faults"]),"latency apply")
    during=sample()
    record=lab.complete(run)
    after=sample()
    fault=record["faults"][0]
    assert stamp(fault["applied_at"])<=stamp(during["started_at"])<=stamp(during["finished_at"])<=stamp(fault["ended_at"])
    assert min(during["round_trip_ms"])>=100, "worker route did not exhibit configured packet delay"
    return run,dict(probe="three sequential SELECT 1 requests per phase over worker-db",
                    before=before,during=during,after=after)


def absent_target(lab,dest):
    role="worker-b"
    boot=lab.registry()[role]
    lab.roles[role].terminate()
    assert lab.roles[role].wait(5)==0
    wait(lambda:role not in lab.registry(),"worker heartbeat did not go stale")
    run=lab.start(config("Unavailable fault target: negative control","short",count=12,
                         fault="crash",target=role,onset_ms=0,fault_ms=450))
    record=lab.complete(run)
    fault=record["faults"][0]
    assert fault["applied_at"] is None and fault["error"] and fault["ended_at"]
    assert any(e["kind"]=="fault_error" for e in record["events"])
    # analyze() intentionally rejects an unapplied fault. Preserve the complete
    # raw snapshot, and run only the accepted-job checks on a separate view.
    try:
        analyze(record)
    except ValueError as err:
        assert "fault was not observed" in str(err)
    else:
        raise AssertionError("failed apply qualified as a successful fault")
    ledger=analyze(dict(record,faults=[]))
    assert ledger["accepted"]==ledger["succeeded"]==12 and ledger["attempts"]==12
    target=dest/"unavailable-target.json.gz"
    target.write_bytes(gzip.compress(json.dumps(record,separators=(",",":")).encode(),mtime=0))
    lab.restart(run,role,boot)
    return dict(fault_accepted=False,reason=fault["error"],file=target.name,sha256=digest(target),
                ledger_only=ledger)


def external_recovery(snapshot,slug):
    # Attribute a recovery to jobs held by the exited boot, not to an
    # unrelated retried job or a different boot with the same role name.
    proof=snapshot["supervisor"]
    exits=[e for e in snapshot["events"] if e["kind"]=="process_exit"]
    if slug=="precommit":
        boundary=proof["boundary"]
        held=[(boundary["worker"],[boundary["job_id"]])]
    elif slug=="overlap":
        held=list(proof["overlapping_exit"]["held_jobs"].items())
    elif slug=="repeated":
        held=[("worker-a",cycle["exit"]["held_jobs"]["worker-a"]) for cycle in proof["cycles"]]
    else:
        return []
    results={r["job_id"]:r for r in snapshot["results"]}
    effect=[]
    for (role,ids),exited in zip(held,exits,strict=True):
        assert role==exited["worker"]
        elapsed=[(stamp(results[i]["committed_at"])-stamp(exited["at"]))*1000 for i in ids]
        assert elapsed and min(elapsed)>=0
        assert all(any(a["job_id"]==i and a["worker"]==role and a["reason"]=="lease expired"
                       for a in snapshot["attempts"]) for i in ids)
        effect.append(dict(role=role,held_job_ids=ids,exit_observed_at=exited["at"],
                           first_affected_commit_ms=round(min(elapsed),2),last_affected_commit_ms=round(max(elapsed),2)))
    return effect


def ordinary(lab,cfg):
    return lab.start(cfg),{}


def duplicate_outage(lab):
    """Disconnect only a second test API; never interrupt the control database."""
    key=uuid.uuid4().hex
    body=dict(type="sha256",text="verify-one-result",priority=0,max_attempts=3)
    def post():
        return http(lab.probe_api+"/jobs",body,lab.token,key)["id"]
    http(lab.control+"/proxies/api-db",{"enabled":False})
    try:
        try:post()
        except HTTPError as err:
            assert err.code==503
            refusal=err.code
        else:raise AssertionError("disconnected API acknowledged a submission")
    finally:
        http(lab.control+"/proxies/api-db",{"enabled":True})
    wait_http(lab.probe_api+"/readyz")
    with ThreadPoolExecutor(max_workers=12) as pool:
        ids=list(pool.map(lambda _:post(),range(24)))
    assert len(set(ids))==1
    job=str(ids[0])
    wait(lambda:lab.api("/jobs/"+job)[0]["status"]=="succeeded","duplicate job completion")
    try:
        http(lab.probe_api+"/jobs",dict(body,text="different"),lab.token,key)
    except HTTPError as err:
        assert err.code==409
        conflict=err.code
    else:raise AssertionError("conflicting idempotency key accepted")
    attempts=lab.api("/jobs/"+job+"/attempts")
    state=lab.api("/jobs/"+job)[0]
    assert len(attempts)==1 and state["outcome"]==hashlib.sha256(body["text"].encode()).hexdigest()
    return dict(disconnected_status=refusal,identical_submissions=len(ids),distinct_ids=len(set(ids)),
                conflict_status=conflict,attempts=len(attempts),result=state["outcome"],job_id=ids[0],
                accepted=1,succeeded=1,dead_lettered=0,outstanding=0,duplicate_results=0)


CASES=[
    ("precommit",precommit),
    ("overlap",overlap),
    ("repeated",repeated),
    ("graceful",graceful),
    ("disconnect",lambda lab:ordinary(lab,config("Worker DB route interruption","crash",count=24,duration_scale=.5,
          fault="disconnect",target="worker-db",fault_ms=2200,onset_ms=200))),
    ("latency",measured_latency),
    ("saturation",lambda lab:ordinary(lab,config("Bounded admission under a burst","saturation",count=64,capacity=8))),
    ("retry-jitter",lambda lab:ordinary(lab,config("Transient errors with bounded jitter","transient",count=40))),
    ("retry-immediate",lambda lab:ordinary(lab,config("Transient errors with immediate retry","transient",count=40,immediate_retry=True))),
    ("permanent",lambda lab:ordinary(lab,config("Exhausted attempt budget","permanent",count=10))),
]
FEATURED={"precommit","overlap","repeated"}


def check_case(slug,record):
    s=record["summary"]
    if slug in ("precommit","overlap","repeated","disconnect"):
        assert s["lease_expirations"]>0 and s["succeeded"]==s["accepted"]
    if slug=="saturation":
        assert s["rejected"]>0 and s["succeeded"]==s["accepted"]
    if slug=="latency":
        assert record["faults"][0]["kind"]=="latency" and s["succeeded"]==s["accepted"]
    if slug.startswith("retry-"):
        assert s["retries"]==s["accepted"] and s["succeeded"]==s["accepted"]
    if slug=="permanent":
        assert s["dead_lettered"]==s["accepted"] and s["attempts"]==3*s["accepted"]
    if slug=="graceful":
        assert s["retries"]==0 and s["succeeded"]==s["accepted"]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch",required=True,type=Path,help="new, disposable directory for private cluster state")
    parser.add_argument("--output",required=True,type=Path,help="new directory for recordings and manifest")
    args=parser.parse_args()
    scratch=args.scratch.resolve()
    dest=args.output.resolve()
    scratch.mkdir(mode=0o700,parents=True,exist_ok=False)
    dest.mkdir(parents=True,exist_ok=False)
    revision=subprocess.check_output(["git","rev-parse","--short=12","HEAD"],cwd=ROOT,text=True).strip()
    report=dict(schema_version=1,revision=revision,backend_source_sha256=source_digest(),
                started_at=datetime.now(timezone.utc).isoformat(),worker_capacity=2,worker_processes=3,
                host=dict(os=platform.system(),release=platform.release(),arch=platform.machine(),logical_cpus=os.cpu_count()),
                runs={},checks={})
    try:
        with ExitStack() as stack:
            lab=PrivateLab(scratch,stack,report)
            for slug,trial in CASES:
                print("Running "+slug,flush=True)
                run,proof=trial(lab)
                snapshot=lab.complete(run)
                snapshot["summary"]=analyze(snapshot)
                snapshot["supervisor"]=proof
                snapshot["observed_recovery"]=external_recovery(snapshot,slug)
                check_case(slug,snapshot)
                if slug in FEATURED:
                    target=dest/("v2-"+slug+".json")
                    target.write_text(json.dumps(snapshot,separators=(",",":"))+"\n")
                else:
                    target=dest/(slug+".json.gz")
                    target.write_bytes(gzip.compress(json.dumps(snapshot,separators=(",",":")).encode(),mtime=0))
                report["runs"][slug]=dict(id=run,file=target.name,sha256=digest(target),summary=snapshot["summary"])
                write_json(dest/"manifest.json",report)
            report["checks"]["api_duplicate_outage"]=duplicate_outage(lab)
            print("Running unavailable-target negative control",flush=True)
            report["negative_controls"]={"unavailable_target":absent_target(lab,dest)}
    except Exception as err:
        report["failure"]=dict(type=type(err).__name__,detail=str(err))
        raise
    finally:
        report["finished_at"]=datetime.now(timezone.utc).isoformat()
        write_json(dest/"manifest.json",report)
    print("All trials reconciled.",flush=True)


if __name__=="__main__":
    main()
