"""Installed by the administrator outside the application release tree."""
import fcntl
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import posixpath
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

ROOT = Path("/opt/arg")
LIVE = ROOT / "current"
PREV = ROOT / "previous"
PENDING = ROOT / "pending"
RELEASES = ROOT / "releases"
ISSUER = "https://token.actions.githubusercontent.com"
RELEASE_CONFIG = Path(os.environ.get("ARG_RELEASE_CONFIG", str(ROOT / "release-config.json")))
SITE_CONFIG = Path(os.environ.get("ARG_SITE_CONFIG_FILE", str(ROOT / "site-config.json")))
SITE_FILING = re.compile(
    r"^(?:京|沪|津|渝|冀|豫|云|辽|黑|湘|皖|鲁|新|苏|浙|赣|鄂|桂|甘|晋|蒙|陕|吉|闽|贵|粤|青|藏|川|宁|琼)"
    r"ICP备\d{4,12}号(?:-\d{1,4})?$"
)
ICP_PATTERN = re.compile(
    r"(?:京|沪|津|渝|冀|豫|云|辽|黑|湘|皖|鲁|新|苏|浙|赣|鄂|桂|甘|晋|蒙|陕|吉|闽|贵|粤|青|藏|川|宁|琼)"
    r"ICP备\d{4,12}号(?:-\d{1,4})?"
)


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


def release_settings():
    try:
        data = json.loads(RELEASE_CONFIG.read_text())
    except Exception:
        raise RuntimeError("Release configuration is missing or unreadable")
    require(isinstance(data, dict), "Invalid release configuration")
    keys = {"repository", "repository_id", "ref", "workflow_path", "site_host"}
    require(set(data) == keys, "Invalid release configuration fields")
    for key in keys:
        require(isinstance(data[key], str) and data[key].strip() and "\n" not in data[key],
                "Invalid release configuration value")
    require(re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", data["repository"]), "Invalid repository")
    require(re.fullmatch(r"[0-9]+", data["repository_id"]), "Invalid repository id")
    require(re.fullmatch(r"refs/heads/[A-Za-z0-9_.-]+", data["ref"]), "Invalid ref")
    require(re.fullmatch(r"[A-Za-z0-9_./-]+", data["workflow_path"]), "Invalid workflow path")
    require(re.fullmatch(r"[A-Za-z0-9.-]+", data["site_host"]), "Invalid site host")
    return data


def site_filing():
    try:
        data = json.loads(SITE_CONFIG.read_text())
    except Exception:
        raise RuntimeError("Site configuration is missing or unreadable")
    require(isinstance(data, dict) and set(data) == {"icp"}, "Invalid site configuration fields")
    value = data["icp"]
    require(isinstance(value, str), "Invalid ICP filing")
    value = value.strip()
    require(SITE_FILING.fullmatch(value) is not None, "Invalid ICP filing")
    digits = value.split("ICP备", 1)[1].split("号", 1)[0]
    require(re.fullmatch(r"0+", digits) is None, "Placeholder ICP filing")
    return value


MAX_WEB_ASSET = 20 * 1024 * 1024
TEXT_ASSET = re.compile(r"\.(?:js|mjs|cjs|html|css)$", re.I)


REGEX_PREFIX_KEYWORDS = {
    "return", "throw", "case", "delete", "void", "typeof", "instanceof",
    "in", "of", "new", "yield", "await", "else", "do", "try", "finally",
}


def _ident_start(char):
    return bool(char) and (char.isalpha() or char in "_$")


def _ident_part(char):
    return bool(char) and (char.isalnum() or char in "_$")


def _skip_js_string(text, index):
    quote = text[index]
    cursor = index + 1
    while cursor < len(text):
        if text[cursor] == "\\":
            cursor += 2
            continue
        if text[cursor] == quote:
            return cursor + 1
        cursor += 1
    return cursor


def _skip_js_regex(text, index):
    cursor = index + 1
    in_class = False
    while cursor < len(text):
        char = text[cursor]
        if char == "\\":
            cursor += 2
            continue
        if char in "\n\r":
            return cursor
        if char == "[":
            in_class = True
        elif char == "]":
            in_class = False
        elif char == "/" and not in_class:
            cursor += 1
            while cursor < len(text) and text[cursor].isalpha():
                cursor += 1
            return cursor
        cursor += 1
    return cursor


def _skip_braced_expression(text, index):
    cursor = index
    depth = 1
    can_regex = True
    while cursor < len(text):
        char = text[cursor]
        if char == "/" and text[cursor:cursor + 2] == "//":
            end = text.find("\n", cursor + 2)
            cursor = len(text) if end < 0 else end
            continue
        if char == "/" and text[cursor:cursor + 2] == "/*":
            end = text.find("*/", cursor + 2)
            cursor = len(text) if end < 0 else end + 2
            continue
        if char in "\"'":
            cursor = _skip_js_string(text, cursor)
            can_regex = False
            continue
        if char == "`":
            cursor = _skip_js_template(text, cursor)
            can_regex = False
            continue
        if char == "/" and can_regex:
            cursor = _skip_js_regex(text, cursor)
            can_regex = False
            continue
        if _ident_start(char):
            end = cursor + 1
            while end < len(text) and _ident_part(text[end]):
                end += 1
            can_regex = text[cursor:end] in REGEX_PREFIX_KEYWORDS
            cursor = end
            continue
        if char.isdigit():
            end = cursor + 1
            while end < len(text) and (text[end].isalnum() or text[end] in "_."):
                end += 1
            cursor = end
            can_regex = False
            continue
        if char == "{":
            depth += 1
            cursor += 1
            can_regex = True
            continue
        if char == "}":
            depth -= 1
            cursor += 1
            if depth == 0:
                return cursor
            can_regex = True
            continue
        if char in ")]":
            cursor += 1
            can_regex = False
            continue
        if char.isspace():
            cursor += 1
            continue
        cursor += 1
        can_regex = char != "."
    return cursor


def _skip_js_template(text, index):
    cursor = index + 1
    while cursor < len(text):
        char = text[cursor]
        if char == "\\":
            cursor += 2
            continue
        if char == "`":
            return cursor + 1
        if char == "$" and text[cursor:cursor + 2] == "${":
            cursor = _skip_braced_expression(text, cursor + 2)
            continue
        cursor += 1
    return cursor


def strip_js_comments(text):
    out = []
    index = 0
    can_regex = True
    while index < len(text):
        char = text[index]
        if char == "/" and text[index:index + 2] == "//":
            end = text.find("\n", index + 2)
            index = len(text) if end < 0 else end
            continue
        if char == "/" and text[index:index + 2] == "/*":
            end = text.find("*/", index + 2)
            index = len(text) if end < 0 else end + 2
            continue
        if char in "\"'":
            end = _skip_js_string(text, index)
            out.append(text[index:end])
            index = end
            can_regex = False
            continue
        if char == "`":
            end = _skip_js_template(text, index)
            out.append(text[index:end])
            index = end
            can_regex = False
            continue
        if char == "/" and can_regex:
            end = _skip_js_regex(text, index)
            out.append(text[index:end])
            index = end
            can_regex = False
            continue
        if _ident_start(char):
            end = index + 1
            while end < len(text) and _ident_part(text[end]):
                end += 1
            word = text[index:end]
            out.append(word)
            can_regex = word in REGEX_PREFIX_KEYWORDS
            index = end
            continue
        if char.isdigit():
            end = index + 1
            while end < len(text) and (text[end].isalnum() or text[end] in "_."):
                end += 1
            out.append(text[index:end])
            index = end
            can_regex = False
            continue
        if char in "+-" and text[index:index + 2] == char + char:
            out.append(char + char)
            index += 2
            can_regex = False
            continue
        out.append(char)
        index += 1
        if char.isspace():
            continue
        if char in ")]}.":
            can_regex = False
        else:
            can_regex = True
    return "".join(out)


def strip_css_comments(text):
    out = []
    index = 0
    quote = None
    while index < len(text):
        char = text[index]
        if quote:
            out.append(char)
            if char == "\\" and index + 1 < len(text):
                out.append(text[index + 1])
                index += 2
                continue
            if char == quote:
                quote = None
            index += 1
            continue
        if char in "\"'":
            quote = char
            out.append(char)
            index += 1
            continue
        if char == "/" and text[index:index + 2] == "/*":
            end = text.find("*/", index + 2)
            index = len(text) if end < 0 else end + 2
            continue
        out.append(char)
        index += 1
    return "".join(out)


class IndexParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.entries = []
        self.has_entry_script = False
        self.has_root = False
        self.saw_html = False
        self.saw_body = False
        self.inline_code = False
        self._tag = None

    def handle_starttag(self, tag, attrs):
        attrs = {key.lower(): (value or "") for key, value in attrs}
        tag = tag.lower()
        if tag == "html":
            self.saw_html = True
        elif tag == "body":
            self.saw_body = True
        elif tag in {"div", "main", "section"} and attrs.get("id") in {"app", "root"}:
            self.has_root = True
        elif tag == "script":
            self._tag = "script"
            if attrs.get("src"):
                self.has_entry_script = True
                self.entries.append(("js", attrs["src"]))
            elif attrs.get("type", "").lower() != "module":
                self.inline_code = True
        elif tag == "style":
            self._tag = "style"
            self.inline_code = True
        elif tag == "link":
            rel = attrs.get("rel", "").lower().split()
            href = attrs.get("href", "")
            if "stylesheet" in rel and href:
                self.entries.append(("css", href))
            if "modulepreload" in rel and href:
                self.entries.append(("js", href))

    def handle_endtag(self, tag):
        if tag.lower() in {"script", "style"}:
            self._tag = None

    def handle_data(self, data):
        if self._tag and data.strip():
            self.inline_code = True


def parse_index(text):
    parser = IndexParser()
    parser.feed(text)
    parser.close()
    require(parser.saw_html and parser.saw_body, "Index is not a complete HTML document")
    require(parser.has_root, "Index has no application mount root")
    require(parser.has_entry_script, "Index has no executable entry script")
    require(not parser.inline_code, "Index contains inline executable code")
    return parser.entries


def resolve_web_asset(web, base_dir, ref):
    require(isinstance(ref, str) and ref, "Empty asset reference")
    require(not re.match(r"^[A-Za-z][A-Za-z0-9+.-]*:", ref) and not ref.startswith(("//", "\\")),
            "Non-local asset reference")
    require("\x00" not in ref, "Bad asset reference")
    clean = re.split(r"[?#]", ref, maxsplit=1)[0]
    require(clean, "Empty asset reference")
    candidate = (web / clean.lstrip("/")).resolve() if clean.startswith("/") else (base_dir / clean).resolve()
    real_web = web.resolve()
    require(candidate == real_web or real_web in candidate.parents, "Asset escapes web build")
    require(candidate.is_file() and not candidate.is_symlink(), "Referenced asset is missing")
    require(candidate.stat().st_size <= MAX_WEB_ASSET, "Oversized web asset")
    return candidate


def extract_js_imports(text):
    imports = set()
    patterns = (
        r"\b(?:import|export)\s+(?:[^\"'()]*?\s+from\s+)?[\"']([^\"']+)[\"']",
        r"\bimport\s*\(\s*[\"']([^\"']+)[\"']\s*\)",
        r"\bnew\s+URL\s*\(\s*[\"']([^\"']+)[\"']\s*,\s*import\.meta\.url\s*\)",
    )
    for pattern in patterns:
        for match in re.finditer(pattern, text):
            ref = re.split(r"[?#]", match.group(1), maxsplit=1)[0]
            if re.search(r"\.(?:js|mjs|cjs)$", ref, re.I):
                imports.add(match.group(1))
    return imports


def extract_css_imports(text):
    return {
        match.group(1)
        for match in re.finditer(r"@import\s+(?:url\(\s*)?[\"']([^\"']+)[\"']", text)
    }


def traverse_web(web):
    index = web / "index.html"
    require(index.is_file() and not index.is_symlink(), "Missing web index")
    require(index.stat().st_size <= MAX_WEB_ASSET, "Oversized web index")
    entries = parse_index(index.read_text("utf-8"))
    reachable = {}
    queue = []
    for kind, ref in entries:
        child = resolve_web_asset(web, index.parent, ref)
        clean = re.split(r"[?#]", ref, maxsplit=1)[0]
        url = "/" + clean.lstrip("./") if not clean.startswith("./") else "/" + clean[2:]
        queue.append((kind, child, url))
    while queue:
        kind, file, url = queue.pop(0)
        if file in reachable:
            continue
        raw = file.read_text("utf-8")
        executable = strip_js_comments(raw) if kind == "js" else strip_css_comments(raw)
        reachable[file] = {"type": kind, "raw": raw, "executable": executable, "url": url}
        refs = extract_js_imports(executable) if kind == "js" else extract_css_imports(executable)
        for ref in refs:
            child = resolve_web_asset(web, file.parent, ref)
            clean = re.split(r"[?#]", ref, maxsplit=1)[0]
            child_url = posixpath.normpath(posixpath.join(posixpath.dirname(url), clean))
            if not child_url.startswith("/"):
                child_url = "/" + child_url
            queue.append(("css" if child.suffix.lower() == ".css" else "js", child, child_url))
    return index, reachable


def iter_web_text(web):
    for path in sorted(web.rglob("*")):
        if path.is_symlink():
            continue
        if not path.is_file() or not TEXT_ASSET.search(path.name):
            continue
        require(path.stat().st_size <= MAX_WEB_ASSET, "Oversized web asset")
        yield path


def verify_web_filing(folder):
    filing = site_filing()
    web = folder / "web"
    require(web.is_dir(), "Missing web build")
    index, reachable = traverse_web(web)
    index_text = index.read_text("utf-8")
    require(not ICP_PATTERN.findall(index_text.split("<!--")[0]), "Static ICP in index")

    occurrences = 0
    for file, asset in reachable.items():
        matches = ICP_PATTERN.findall(asset["executable"])
        if asset["type"] == "js":
            require(all(value == filing for value in matches), "Unexpected ICP filing in web build")
            occurrences += len(matches)
        else:
            require(not matches, "Stylesheets must not contain an icp value")
        del file
    require(occurrences > 0, "Missing ICP filing in linked web scripts")

    for path in iter_web_text(web):
        text = path.read_text("utf-8", errors="replace")
        matches = ICP_PATTERN.findall(text)
        require(all(value == filing for value in matches), "Unexpected ICP filing in web build")
        if matches:
            require(path in reachable, "Unreferenced web asset contains an icp filing")


def authenticate(token, digest):
    import jwt

    key = jwt.PyJWKClient(ISSUER + "/.well-known/jwks").get_signing_key_from_jwt(token)
    claims = jwt.decode(token, key.key, algorithms=["RS256"], issuer=ISSUER,
                        audience="arg-" + digest, options={"require": ["exp", "iat", "nbf"]})
    settings = release_settings()
    expected = dict(repository=settings["repository"], repository_id=settings["repository_id"],
                    ref=settings["ref"],
                    workflow_ref=settings["repository"] + "/" + settings["workflow_path"] + "@" + settings["ref"],
                    event_name="push")
    require(all(claims.get(k) == v for k, v in expected.items()), "Wrong workflow")
    require(re.fullmatch("[0-9a-f]{40}", claims["sha"]), "Invalid revision")
    return claims["sha"], int(claims["run_number"])


def served_files(target, fetch, filing):
    web = target / "web"
    verify_web_filing(target)
    index_path, reachable = traverse_web(web)
    index_bytes = index_path.read_bytes()
    served_index = fetch("/")
    require(served_index == index_bytes, "Unexpected web version")
    script_bodies = []
    for file, asset in sorted(reachable.items(), key=lambda item: item[1]["url"]):
        body = fetch(asset["url"])
        require(body == file.read_bytes(), "Bad asset")
        executable = (
            strip_js_comments(body.decode("utf-8"))
            if asset["type"] == "js"
            else strip_css_comments(body.decode("utf-8"))
        )
        matches = ICP_PATTERN.findall(executable)
        require(all(value == filing for value in matches),
                "Unexpected ICP filing in served web assets")
        if asset["type"] == "js":
            script_bodies.append(executable)
        else:
            require(not matches, "Stylesheet contains an icp value")
    require(any(filing in body for body in script_bodies),
            "Missing ICP filing in served web assets")


def probe(target):
    settings = release_settings()
    host = settings["site_host"]
    filing = site_filing()

    def fetch(path, expected=200):
        result = subprocess.check_output(
            ["curl", "-sS", "--max-time", "4", "--resolve", host + ":443:127.0.0.1",
             "-w", "%{http_code}", "https://" + host + path])
        require(result[-3:] == str(expected).encode(), "HTTP probe failed")
        return result[:-3]

    require(Path("/proc/" + subprocess.check_output(
        ["systemctl", "show", "arg-api", "-p", "MainPID", "--value"], text=True
    ).strip() + "/cwd").resolve() == target, "Unexpected API version")
    for path in ("me", "notifications", "subscriptions/config"):
        fetch("/api/" + path, 401)
    served_files(target, fetch, filing)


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


def verify_rendered_filing(folder):
    # Administrator-installed runner, never a script supplied in the upload.
    run("runuser", "-u", "arg-build", "--", "/usr/bin/env", "-i",
        "PATH=/usr/bin:/bin", "HOME=/var/cache/arg-build",
        "/opt/arg/ad0f7da/node", "/usr/local/lib/arg/verify-filing.mjs",
        str(folder / "web"), site_filing())


def activate(target):
    verify_rendered_filing(target)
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
        "--setenv=ARG_SITE_CONFIG_FILE=" + str(SITE_CONFIG),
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


def approved_revision(sha):
    approved = ROOT / "approved-commit"
    try:
        value = approved.read_text().strip()
    except OSError:
        raise RuntimeError("Deployment requires an approved commit file")
    require(value == sha and re.fullmatch(r"[0-9a-f]{40}", value), "Commit is not approved")


def migrate_guard(before, after, sha):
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


def audit(event):
    with (ROOT / "deploy.log").open("a") as log:
        log.write(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()) + " " + event + "\n")


def publish(sha, number, expected_digest, bundle_path=None, stream=None):
    approved_revision(sha)
    counter = ROOT / "last-run"
    require(not counter.exists() or number > int(counter.read_text()), "Stale run")
    require(shutil.disk_usage(ROOT).free > 2500 * 1024**2, "Insufficient disk")
    def interrupted(*_):
        raise TimeoutError()
    signal.signal(signal.SIGALRM, interrupted)
    signal.alarm(1200)
    site_filing()
    release_settings()
    with tempfile.TemporaryDirectory(dir=ROOT) as workspace:
        temp = Path(workspace)
        temp.chmod(0o755)
        archive = temp / "bundle.gz"
        if stream is not None:
            with archive.open("wb") as out:
                while chunk := stream.read(65536):
                    require(out.tell() + len(chunk) <= 80 * 1024**2, "Bundle too large")
                    out.write(chunk)
        else:
            source = Path(bundle_path)
            require(source.is_file() and not source.is_symlink(), "Missing bundle")
            require(source.stat().st_size <= 80 * 1024**2, "Bundle too large")
            shutil.copyfile(source, archive)
        checksum = hashlib.sha256()
        with archive.open("rb") as source_file:
            while chunk := source_file.read(65536):
                checksum.update(chunk)
        digest = checksum.hexdigest()
        require(digest == expected_digest, "Digest mismatch")
        archive.chmod(0o644)
        output = build(temp)
        folder = temp / "release"
        folder.mkdir()
        shutil.chown(folder, "arg-upload")
        run("runuser", "-u", "arg-upload", "--", "/usr/bin/python3", "-I",
            __file__, "unpack", str(output), str(folder))
        run("chown", "-hR", "root:root", str(folder))
        run("chmod", "-R", "a+rX,go-w", str(folder))
        (folder / "node").symlink_to(ROOT / "ad0f7da/node")
        before, after = migrations(LIVE), migrations(folder)
        migrate_guard(before, after, sha)
        verify_web_filing(folder)
        signal.alarm(0)
        target = RELEASES / sha
        if target.exists():
            require(target == LIVE.resolve(), "Already deployed revision")
            probe(target)
            audit("noop sha=" + sha)
            return
        folder.rename(target)
        counter.write_text(str(number))
        try:
            activate(target)
        except BaseException:
            if LIVE.resolve() != target and not PENDING.is_symlink():
                shutil.rmtree(target)
            raise
        audit("published sha=" + sha + " digest=" + digest + " run=" + str(number))
        print("Published", sha)
        for old in RELEASES.iterdir():
            if (re.fullmatch("[0-9a-f]{40}", old.name) and old.is_dir()
                    and old not in (LIVE.resolve(), PREV.resolve())):
                shutil.rmtree(old)


def approved_digest(sha):
    approval = ROOT / "approved-bundle"
    require(approval.is_file() and not approval.is_symlink(), "Missing bundle approval")
    fields = approval.read_text().split()
    require(len(fields) == 2 and fields[0] == sha and re.fullmatch(r"[0-9a-f]{64}", fields[1]),
            "Invalid bundle approval")
    return fields[1]


def receive():
    signal.alarm(1200)
    stream = sys.stdin.buffer
    header = stream.readline(24000).decode().strip()
    digest, token = header.split()
    require(re.fullmatch("[0-9a-f]{64}", digest), "Bad digest")
    sha, number = authenticate(token, digest)
    require(approved_digest(sha) == digest, "Upload does not match approved bundle")
    publish(sha, number, digest, stream=stream)


def deploy_local(bundle_path, sha):
    approved_revision(sha)
    require(re.fullmatch("[0-9a-f]{40}", sha), "Invalid revision")
    counter = ROOT / "last-run"
    number = int(counter.read_text()) + 1 if counter.exists() else 1
    publish(sha, number, approved_digest(sha), bundle_path=bundle_path)
    audit("local-deploy sha=" + sha + " run=" + str(number))


def fail_and_exit(error):
    message = str(error) if isinstance(error, RuntimeError) else "deployment failed"
    try:
        audit("failed " + type(error).__name__ + " " + message)
    except OSError:
        pass
    print(type(error).__name__, message, file=sys.stderr)
    sys.exit(1)


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1:] and sys.argv[1] == "unpack":
        unpack(*sys.argv[2:])
    else:
        with (ROOT / "deploy.lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if PENDING.is_symlink():
                recover()
            try:
                if sys.argv[1:] == ["rollback"]:
                    previous = PREV.resolve(strict=True)
                    activate(previous)
                    audit("rollback sha=" + previous.name)
                elif sys.argv[1:] == ["check"]:
                    probe(LIVE.resolve(strict=True))
                elif len(sys.argv) == 4 and sys.argv[1] == "deploy-local":
                    deploy_local(sys.argv[2], sys.argv[3])
                elif not sys.argv[1:]:
                    receive()
                else:
                    require(sys.argv[1:] == ["recover"], "Invalid action")
            except Exception as error:
                fail_and_exit(error)
