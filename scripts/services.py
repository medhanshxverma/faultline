"""Run Faultline child processes against an already initialized local PostgreSQL database."""
import argparse
import os
import signal
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, choices=range(1, 9), default=2)
    parser.add_argument("--binary", default=str(ROOT / "bin/faultline"))
    args = parser.parse_args()
    base = dict(os.environ)
    for name in ("DATABASE_URL", "OPERATOR_TOKEN"):
        if not base.get(name):
            parser.error(f"set {name}")
    subprocess.run([args.binary, "migrate"], cwd=ROOT, env=base, check=True)
    stopping = False
    def stop(*_):
        nonlocal stopping
        stopping = True
    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    children = {}
    roles = ["api", "scheduler"] + [f"worker-{c}" for c in "abcdefgh"[:args.workers]]
    try:
        while not stopping:
            for role in roles:
                if role in children and children[role].poll() is None:
                    continue
                if role in children and role in ("scheduler", "api"):
                    raise RuntimeError(f"{role} exited with {children[role].returncode}; inspect its error above")
                env = base.copy()
                command = role
                if role.startswith("worker-"):
                    command = "worker"
                    env.update(WORKER_ID=role, DATABASE_URL=base.get("WORKER_DATABASE_URL", base["DATABASE_URL"]))
                children[role] = subprocess.Popen([args.binary, command], cwd=ROOT, env=env)
            time.sleep(0.15)
    finally:
        for child in children.values():
            if child.poll() is None:
                child.terminate()
        for child in children.values():
            try:
                child.wait(timeout=18)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()

if __name__ == "__main__":
    main()
