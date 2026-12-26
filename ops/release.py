"""Installed by the administrator outside the application release tree."""
import fcntl
import hashlib
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

import jwt

ROOT = Path("/opt/arg")
LIVE = ROOT / "current"
PREV = ROOT / "previous"
PENDING = ROOT / "pending"
RELEASES = ROOT / "releases"
ISSUER = "https://token.actions.githubusercontent.com"
REPO = "549w/argstudio"
REF = "refs/heads/main"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(*args, **kw):
    subprocess.run(args, check=True, timeout=90, **kw)


def switch(link, target):
    temp = link.with_suffix(".next")
    temp.unlink(missing_ok=True)
    temp.symlink_to(target)
    temp.replace(link)


def authenticate(token, digest):
    key = jwt.PyJWKClient(ISSUER + "/.well-known/jwks").get_signing_key_from_jwt(token)
    claims = jwt.decode(token, key.key, algorithms=["RS256"], issuer=ISSUER,
                        audience="arg-" + digest, options={"require": ["exp", "iat", "nbf"]})
    expected = dict(repository=REPO, repository_id="1494800347", ref=REF,
                    workflow_ref=REPO + "/.github/workflows/check.yml@" + REF,
                    event_name="push")
    require(all(claims.get(k) == v for k, v in expected.items()), "Wrong workflow")
    require(re.fullmatch("[0-9a-f]{40}", claims["sha"]), "Invalid revision")
    return claims["sha"], int(claims["run_number"])


def probe(target):
    def fetch(path, expected=200):
        result = subprocess.check_output(
            ["curl", "-sS", "--max-time", "4", "--resolve", "arg.imjhy.com:443:127.0.0.1",
             "-w", "%{http_code}", "https://arg.imjhy.com" + path])
        require(result[-3:] == str(expected).encode(), "HTTP probe failed")
        return result[:-3]

    require(Path("/proc/" + subprocess.check_output(
        ["systemctl", "show", "arg-api", "-p", "MainPID", "--value"], text=True
    ).strip() + "/cwd").resolve() == target, "Unexpected API version")
    for path in ("me", "notifications", "subscriptions/config"):
        fetch("/api/" + path, 401)
    index = fetch("/")
    require(index == (target / "web/index.html").read_bytes(), "Unexpected Vue version")
    assets = re.findall(r'(?:src|href)="\.?/(assets/[\w.-]+)"', index.decode())
    require(any(a.endswith(".js") for a in assets), "Missing entry script")
    for asset in assets:
        require(fetch("/" + asset) == (target / "web" / asset).read_bytes(), "Bad asset")


def restart(target):
    run("systemctl", "restart", "arg-api")
    for attempt in range(10):
        time.sleep(2)
        try:
            probe(target)
            time.sleep(2)
            probe(target)
            return
        except Exception:
            if attempt == 9:
                raise


def recover():
    if PENDING.is_symlink():
        old = PENDING.resolve(strict=True)
        switch(LIVE, old)
        restart(old)
        PENDING.unlink()
        print("Restored", old.name)


def activate(target):
    old = LIVE.resolve(strict=True)
    switch(PENDING, old)
    try:
        switch(LIVE, target)
        restart(target)
        switch(PREV, old)
        PENDING.unlink()
    except BaseException:
        recover()
        raise


def migrations(folder):
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in (folder / "apps/server/migrations").glob("*.sql")}


def unpack(archive, target):
    # Run extraction without privileges. Only internal relative links are allowed.
    total = 0
    with tarfile.open(archive) as bundle:
        for i, entry in enumerate(bundle):
            total += entry.size
            require(i < 70000 and total < 400 * 1024**2, "Oversized bundle")
            require(entry.name.split("/")[0] in {"apps", "packages", "web", "node_modules"}
                    and ".." not in Path(entry.name).parts, "Bad path")
            require(entry.isdir() or entry.isfile() or entry.issym(), "Bad entry")
            if entry.issym():
                require("node_modules" in Path(entry.name).parts, "Bad link")
            bundle.extract(entry, target, filter="data")


def build(temp):
    work = temp / "build"
    work.mkdir(mode=0o755)
    work.chmod(0o755)
    shutil.chown(work, "arg-build")
    run_env = "/opt/arg/ad0f7da:/opt/arg/toolchain/node_modules/.bin:/usr/bin:/bin"
    subprocess.run([
        "systemd-run", "--quiet", "--wait", "--pipe", "--collect",
        "--uid=arg-build", "--working-directory=" + str(work),
        "--setenv=PATH=" + run_env, "--setenv=HOME=/var/cache/arg-build",
        "--setenv=CI=true", "--setenv=NODE_OPTIONS=--max-old-space-size=768",
        "-p", "MemoryMax=1152M", "-p", "CPUQuota=150%", "-p", "Nice=15",
        "-p", "RuntimeMaxSec=850", "-p", "ProtectSystem=strict",
        "-p", "PrivateTmp=yes", "-p", "NoNewPrivileges=yes", "-p", "ProtectHome=yes",
        "-p", "ReadWritePaths=" + str(work) + " /var/cache/arg-build",
        "/bin/bash", "-ec", "mkdir source output && tar -xzf ../bundle.gz -C source "
        "&& bash source/ops/build-production.sh"
    ], stdin=subprocess.DEVNULL, check=True, timeout=890)
    output = work / "production.tar.gz"
    require(not output.is_symlink() and output.is_file(), "Missing build output")
    return output


def receive():
    signal.alarm(1200)
    stream = sys.stdin.buffer
    header = stream.readline(24000).decode().strip()
    digest, token = header.split()
    require(re.fullmatch("[0-9a-f]{64}", digest), "Bad digest")
    sha, number = authenticate(token, digest)
    counter = ROOT / "last-run"
    require(not counter.exists() or number >= int(counter.read_text()), "Stale run")
    require(shutil.disk_usage(ROOT).free > 2500 * 1024**2, "Insufficient disk")
    def interrupted(*_):
        raise TimeoutError()
    signal.signal(signal.SIGALRM, interrupted)
    with tempfile.TemporaryDirectory(dir=ROOT) as workspace:
        temp = Path(workspace)
        temp.chmod(0o755)
        archive = temp / "bundle.gz"
        with archive.open("wb") as out:
            while chunk := stream.read(65536):
                require(out.tell() + len(chunk) <= 80 * 1024**2, "Bundle too large")
                out.write(chunk)
        require(hashlib.file_digest(archive.open("rb"), "sha256").hexdigest() == digest,
                "Digest mismatch")
        archive.chmod(0o644)
        archive = build(temp)
        folder = temp / "release"
        folder.mkdir()
        shutil.chown(folder, "arg-upload")
        run("runuser", "-u", "arg-upload", "--", "/usr/bin/python3", "-I",
            __file__, "unpack", str(archive), str(folder))
        run("chown", "-hR", "root:root", str(folder))
        run("chmod", "-R", "a+rX,go-w", str(folder))
        (folder / "node").symlink_to(ROOT / "ad0f7da/node")
        before, after = migrations(LIVE), migrations(folder)
        require(before and before.items() <= after.items(), "Migration history changed")
        if before != after:
            approval = ROOT / "approved-migrations"
            require(approval.exists() and approval.read_text().strip() == sha,
                    "New migrations require compatibility review for " + sha)
            with (ROOT / ("backup-" + sha + ".dump")).open("wb") as backup:
                run("docker", "exec", "arg-pg16", "pg_dump", "-U", "postgres", "-Fc", "arg",
                    stdout=backup)
            with open(backup.name, "rb") as source:
                run("docker", "exec", "-i", "arg-pg16", "pg_restore", "-l",
                    stdin=source, stdout=subprocess.DEVNULL)
        signal.alarm(0)
        target = RELEASES / sha
        if target.exists():
            require(target == LIVE.resolve(), "Already deployed revision")
            probe(target)
            return
        folder.rename(target)
        counter.write_text(str(number))
        try:
            activate(target)
        except BaseException:
            if LIVE.resolve() != target and not PENDING.is_symlink():
                shutil.rmtree(target)
            raise
        print("Published", sha)
        for old in RELEASES.iterdir():
            if (re.fullmatch("[0-9a-f]{40}", old.name) and old.is_dir()
                    and old not in (LIVE.resolve(), PREV.resolve())):
                shutil.rmtree(old)


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1:] and sys.argv[1] == "unpack":
        unpack(*sys.argv[2:])
    else:
        with (ROOT / "deploy.lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if PENDING.is_symlink():
                recover()
            if sys.argv[1:] == ["rollback"]:
                activate(PREV.resolve(strict=True))
            elif sys.argv[1:] == ["check"]:
                probe(LIVE.resolve(strict=True))
            elif not sys.argv[1:]:
                try:
                    receive()
                except Exception as error:
                    print(type(error).__name__, str(error) if isinstance(error, RuntimeError)
                          else "deployment failed", file=sys.stderr)
                    sys.exit(1)
            else:
                require(sys.argv[1:] == ["recover"], "Invalid action")
