"""Start a private PostgreSQL cluster and two or more worker processes on macOS or Linux."""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / ".local"
def run(args, **kwargs):
    subprocess.run(args, cwd=ROOT, check=True, **kwargs)

def secret(name):
    path = LOCAL / name
    if not path.exists():
        with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as out:
            out.write(secrets.token_hex(24)+"\n")
    return path.read_text().strip()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, choices=range(1,5), default=2)
    args = parser.parse_args()
    for tool in ("initdb", "pg_ctl", "go", "npm"):
        if not shutil.which(tool):
            parser.error(f"{tool} is required on PATH. See README prerequisites.")
    LOCAL.mkdir(mode=0o700, exist_ok=True)
    import fcntl
    lock = (LOCAL / "instance.lock").open("w")
    try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError: parser.error("another native Faultline lab owns this directory")
    pg = LOCAL / "postgres"
    pw = secret("postgres-password")
    token = secret("operator-token")
    if not (pg / "PG_VERSION").is_file():
        run(["initdb", "-D", str(pg), "-U", "faultline", "--auth=scram-sha-256", "--pwfile="+str(LOCAL/"postgres-password")],stdout=subprocess.DEVNULL)
    run(["go", "build", "-o", "bin/faultline", "./cmd/faultline"])
    run(["npm", "--prefix", "frontend", "ci"])
    run(["npm", "--prefix", "frontend", "run", "build"])
    dbport=int(os.environ.get("LAB_DB_PORT","55432"))
    proxyport=int(os.environ.get("LAB_PROXY_PORT","55433"))
    controlport=int(os.environ.get("LAB_PROXY_CONTROL_PORT","58473"))
    listenport=int(os.environ.get("LAB_API_PORT","8787"))
    ports=(dbport,proxyport,controlport,listenport)
    if len(set(ports))!=4 or any(p<1024 or p>65535 for p in ports): parser.error("invalid or conflicting local ports")
    for port in ports:
        try:
            with socket.socket() as probe:probe.bind(("127.0.0.1",port))
        except OSError:parser.error(f"port {port} is in use; set another LAB_*_PORT")
    run(["pg_ctl", "-D", str(pg), "-l", str(LOCAL/"postgres.log"), "-o", f"-h 127.0.0.1 -p {dbport} -c unix_socket_directories=''", "start"])
    children = []
    def stop(*_):raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,stop)
    try:
        env=dict(os.environ)
        env.update(DATABASE_URL=f"postgres://faultline:{pw}@127.0.0.1:{dbport}/postgres?sslmode=disable",
                   OPERATOR_TOKEN=token, LISTEN=f"127.0.0.1:{listenport}",LAB_HOST="native")
        env.pop("WORKER_DATABASE_URL",None);env.pop("TOXIPROXY_URL",None)
        env["CODE_VERSION"]=subprocess.run(["git","rev-parse","--short","HEAD"],cwd=ROOT,text=True,capture_output=True).stdout.strip() or "source-archive"
        if shutil.which("toxiproxy-server"):
            conf = LOCAL/"proxies.json"
            conf.write_text(json.dumps([{"name":"worker-db","listen":f"127.0.0.1:{proxyport}","upstream":f"127.0.0.1:{dbport}","enabled":True}]))
            proxy=subprocess.Popen(["toxiproxy-server","-host","127.0.0.1","-port",str(controlport),"-config",str(conf)],stdout=(LOCAL/"proxy.log").open("w"),stderr=subprocess.STDOUT)
            children.append(proxy)
            for _ in range(40):
                if proxy.poll() is not None: raise RuntimeError("Toxiproxy exited. See .local/proxy.log")
                try:
                    with urlopen(f"http://127.0.0.1:{controlport}/proxies/worker-db",timeout=.25) as response:
                        if response.status==200:break
                except OSError:time.sleep(.1)
            else: raise RuntimeError("Toxiproxy failed readiness")
            env.update(WORKER_DATABASE_URL=env["DATABASE_URL"].replace(f":{dbport}/",f":{proxyport}/"),TOXIPROXY_URL=f"http://127.0.0.1:{controlport}")
        print(f"Local control room: http://127.0.0.1:{listenport}/?live=1\nOperator token: .local/operator-token",flush=True)
        service=subprocess.Popen([sys.executable,"scripts/services.py","--workers",str(args.workers)],cwd=ROOT,env=env)
        children.append(service)
        service.wait()
    except KeyboardInterrupt:
        pass
    finally:
        for proc in reversed(children):
            if proc.poll() is None:proc.terminate()
            try:proc.wait(timeout=20)
            except subprocess.TimeoutExpired:proc.kill();proc.wait()
        run(["pg_ctl","-D",str(pg),"-m","fast","stop"])
if __name__=="__main__":main()
