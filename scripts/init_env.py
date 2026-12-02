"""Create a private local Compose configuration, once per checkout."""
import os
from pathlib import Path
import secrets
import subprocess

root = Path(__file__).resolve().parents[1]
path = root / ".env"
try:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
except FileExistsError:
    print("Existing .env retained.")
else:
    revision = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=root,
                              capture_output=True, text=True).stdout.strip() or "source-archive"
    with os.fdopen(fd, "w") as file:
        file.write(f"POSTGRES_PASSWORD={secrets.token_hex(24)}\nOPERATOR_TOKEN={secrets.token_hex(24)}\nCODE_VERSION={revision}\n")
    print("Created .env. Copy OPERATOR_TOKEN from this file into the local control room when running experiments.")
