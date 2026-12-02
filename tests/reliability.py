"""Local integration validation. Start the API, scheduler and workers before running this file."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit, urlunsplit
from urllib.request import Request, urlopen

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
from measure import api, config
def wait_for(fn, timeout=12):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        try:
            v=fn()
            if v:return v
        except (URLError,ConnectionError): pass
        time.sleep(.1)
    raise AssertionError("timed out waiting for "+str(fn))

def pause_and_cancel():
    cfg=config("Pause, resume and cancel","long",count=15,speed=.1,duration_scale=1)
    run=api("/experiments",cfg)["id"]
    path="/experiments/"+run
    wait_for(lambda:api(path)["attempts"])
    api(path+"/pause",{})
    cursor=api(path)["experiment"]["cursor"]
    time.sleep(.4)
    assert api(path)["experiment"]["cursor"]==cursor
    api(path+"/resume",{})
    wait_for(lambda:api(path)["experiment"]["cursor"]>cursor)
    api(path+"/cancel",{})
    snap=api(path)
    assert snap["experiment"]["status"]=="cancelled"
    assert all(j["status"] in ("cancelled","succeeded") for j in snap["jobs"])
    assert all(a["finished_at"] for a in snap["attempts"])
    print("PASS pause held durable cursor; resume advanced it; cancel closed active attempts.")

def proxy_boundary():
    # Private proxy with a single fixed local target. Only this test API uses it.
    db=urlsplit(os.environ["DATABASE_URL"])
    assert db.hostname in ("localhost","127.0.0.1") and db.port
    listen=58475; proxied=55441; apiport=58788
    ctl=f"http://127.0.0.1:{listen}"
    def control(path,body=None):
        req=Request(ctl+path,data=None if body is None else json.dumps(body).encode(),headers={"Content-Type":"application/json"})
        with urlopen(req,timeout=2) as res:return json.load(res)
    children=[]
    try:
        import socket
        for port in (listen,proxied,apiport):
            with socket.socket() as sock:sock.bind(("127.0.0.1",port))
        proxy=subprocess.Popen(["toxiproxy-server","-host","127.0.0.1","-port",str(listen)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        children.append(proxy)
        wait_for(lambda: control("/proxies") is not None)
        assert proxy.poll() is None
        control("/proxies",{"name":"test-api-db","listen":f"127.0.0.1:{proxied}","upstream":f"127.0.0.1:{db.port}"})
        env=dict(os.environ)
        env["DATABASE_URL"]=urlunsplit(db._replace(netloc=db.netloc.rsplit(":",1)[0]+":"+str(proxied)))
        env["LISTEN"]=f"127.0.0.1:{apiport}"
        proc=subprocess.Popen([str(ROOT/"bin/faultline"),"api"],env=env,cwd=ROOT,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        children.append(proc)
        url=f"http://127.0.0.1:{apiport}/api"
        def get(path):
            with urlopen(url+path,timeout=8) as res:return json.load(res)
        wait_for(lambda:get("/readyz"))
        assert proc.poll() is None
        key=str(uuid.uuid4())
        def submit():
            req=Request(url+"/jobs",data=b'{"type":"sha256","text":"outage","max_attempts":3,"priority":0}',
                        headers={"Content-Type":"application/json","Authorization":"Bearer "+env["OPERATOR_TOKEN"],"Idempotency-Key":key})
            with urlopen(req,timeout=10) as res:return json.load(res)["id"]
        control("/proxies/test-api-db",{"enabled":False})
        try:submit()
        except HTTPError as e:assert e.code==503
        else:raise AssertionError("database outage wrongly returned success")
        control("/proxies/test-api-db",{"enabled":True})
        wait_for(lambda:get("/readyz"))
        ident=submit()
        assert ident==submit()
        wait_for(lambda:api("/jobs/"+str(ident))[0]["status"]=="succeeded")
        print("PASS disconnected API returned HTTP 503; restored API reused the key and worker committed a result.")
    finally:
        for child in reversed(children):
            child.terminate()
            try:child.wait(timeout=5)
            except subprocess.TimeoutExpired:child.kill();child.wait()
if __name__=="__main__":
    pause_and_cancel()
    proxy_boundary()
