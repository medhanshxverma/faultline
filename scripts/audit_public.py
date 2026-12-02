"""Inspect reachable public Git objects and filenames, without echoing matched values."""

import argparse
import gzip
from pathlib import Path
import re
import subprocess

PATTERNS = {
    "credential token": rb"(?:gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,}|AKIA[A-Z0-9]{16}|sk-(?:proj-)?[A-Za-z0-9_-]{32,})",
    "private key material": rb"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----",
    "personal local path": rb"/(?:Users|home)/[a-zA-Z][a-zA-Z0-9_.-]+/(?:Documents|Desktop|\.codex|\.ssh|Library)/",
}
EXCLUDED_PARTS = {
    ".env",
    ".local",
    ".ssh",
    "node_modules",
    "__pycache__",
    "pgdata",
    "postmaster.pid",
    "operator-token",
    "postgres-password",
}


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", type=Path)
    parser.add_argument(
        "--strict-identity",
        action="store_true",
        help="Require GitHub noreply author and committer identities.",
    )
    parser.add_argument(
        "--private-value-file",
        action="append",
        type=Path,
        default=[],
        help="Check for an additional private literal, read from a local file.",
    )
    a = parser.parse_args()
    checks = {label: re.compile(rx) for label, rx in PATTERNS.items()}
    private = [p.read_bytes().strip() for p in a.private_value_file]
    if any(len(x) < 6 for x in private):
        parser.error("private literal is too short")
    issues = set()
    rows = git(a.repository, "rev-list", "--objects", "--all").splitlines()
    seen = set()
    with subprocess.Popen(
        ["git", "-C", str(a.repository), "cat-file", "--batch"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    ) as cat:
        for row in rows:
            oid, _, raw_path = row.partition(b" ")
            path = raw_path.decode(errors="replace")
            if EXCLUDED_PARTS.intersection(Path(path).parts) or path.endswith(
                (".bundle", ".zip", ".pem", ".key")
            ):
                issues.add(("private or packaged path", path))
            if oid in seen:
                continue
            seen.add(oid)
            cat.stdin.write(oid + b"\n")
            cat.stdin.flush()
            _, kind, size = cat.stdout.readline().split()
            content = cat.stdout.read(int(size))
            cat.stdout.read(1)
            if kind not in (b"blob", b"commit", b"tag"):
                continue
            if kind == b"blob" and content.startswith(b"\x1f\x8b"):
                content = gzip.decompress(content)
            for label, pattern in checks.items():
                if pattern.search(content):
                    issues.add((label, oid[:12].decode()))
            if any(x in content for x in private):
                issues.add(("known private literal", oid[:12].decode()))
            if kind == b"commit" and a.strict_identity:
                for line in content.partition(b"\n\n")[0].splitlines():
                    if (
                        line.startswith((b"author ", b"committer "))
                        and b"@users.noreply.github.com>" not in line
                    ):
                        issues.add(("private Git identity", oid[:12].decode()))
        cat.stdin.close()
    for label, locator in sorted(issues):
        print(label, locator)
    if issues:
        raise SystemExit(f"Audit flagged {len(issues)} findings")
    print(
        f"Scanned {len(seen)} reachable objects. No configured secret, local-path, excluded-file or identity checks flagged."
    )


if __name__ == "__main__":
    main()
