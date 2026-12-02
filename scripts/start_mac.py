"""Bootstrap pinned Apple Silicon tools inside this checkout, then run the native lab."""
import base64
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

ROOT=Path(__file__).resolve().parents[1]
TOOLS=ROOT/".local/tools"
GO="https://dl.google.com/go/go1.27.4.darwin-arm64.tar.gz"
PG="https://registry.npmjs.org/@embedded-postgres/darwin-arm64/-/darwin-arm64-17.12.0-beta.19.tgz"
PROXY="https://github.com/Shopify/toxiproxy/releases/download/v2.13.0/toxiproxy-server-darwin-arm64"

def install(name,url,algorithm,expected,archive_dir=None):
    dest=TOOLS/name
    if dest.exists():return
    with tempfile.TemporaryDirectory(dir=TOOLS) as scratch:
        directory=Path(scratch)
        raw=directory/"download"
        subprocess.run(["curl","-fsSL","--retry","2","--max-time","300","--proto","=https",url,"-o",str(raw)],check=True)
        digest=hashlib.new(algorithm,raw.read_bytes()).digest()
        if digest!=expected:raise ValueError("tool integrity check failed: "+name)
        if archive_dir:
            subprocess.run(["tar","-xzf",str(raw),"-C",str(directory)],check=True)
            source=directory/archive_dir
            if name=="postgres-17.12":
                subprocess.run(["node","scripts/hydrate-symlinks.js"],cwd=source,check=True)
        else:
            source=raw;source.chmod(0o755)
        source.rename(dest)
    print("Installed "+name,flush=True)

def main():
    if (platform.system(),platform.machine())!=("Darwin","arm64"):
        sys.exit("Use Docker Compose or scripts/native.py on this architecture.")
    if not shutil.which("npm") or not shutil.which("node"):sys.exit("Install Node.js with npm first. Tested with Node 26.13.1.")
    TOOLS.mkdir(parents=True,exist_ok=True,mode=0o700)
    import fcntl
    with (TOOLS/".bootstrap.lock").open("w") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        install("go-1.27.4",GO,"sha256",bytes.fromhex("91a44a2b8a716600ad94a4f143e156116620db8828086a6e3602291be9bd0bb4"),"go")
        install("postgres-17.12",PG,"sha512",base64.b64decode("9JObUQ/ocZG31vGTi6dRppA98Y5SaYFs2xfyEtioMTs2V79aO+kb5l2U7ElnVNcmKr+/uXLzsVkAiNEwD81BMw=="),"package")
        install("toxiproxy-server",PROXY,"sha256",bytes.fromhex("21e5d0cbfc4af6e9967f617ee7a1645fa26181220fee3961630311a8de14705c"))
    env=dict(os.environ)
    env["PATH"]=os.pathsep.join(map(str,[TOOLS/"go-1.27.4/bin",TOOLS/"postgres-17.12/native/bin",TOOLS,env["PATH"]]))
    env.setdefault("LAB_API_PORT","18787")
    os.execve(sys.executable,[sys.executable,str(ROOT/"scripts/native.py"),*sys.argv[1:]],env)
if __name__=="__main__":main()
