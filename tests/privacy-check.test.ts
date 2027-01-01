import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

const SCANNER = resolve("scripts/privacy-check.mjs");
const dirs: string[] = [];
const restoreModes: string[] = [];

function tempDir(prefix = "arg-privacy-", base = tmpdir()) {
  const dir = mkdtempSync(join(base, `${prefix}-`));
  dirs.push(dir);
  return dir;
}

function sha256(data: Buffer | string) {
  return createHash("sha256").update(data).digest("hex");
}

const fakeGithubToken = () => ["ghp_", "A".repeat(36)].join("");
const fakePrivateKey = () =>
  ["-----BEGIN ", "RSA PRIVATE KEY", "-----"].join("");
const fakeIcp = () => ["藏", "ICP备", "12345678", "号"].join("");
const fakePhone = () => ["138", "0013", "8000"].join("");
const fakeAppId = () => ["wx", "0".repeat(15), "1"].join("");
const fakeCredentialUrl = () =>
  ["postgres://user:", "syntheticPass", "@db.invalid/app"].join("");
const fakePersonalPath = () =>
  ["/Us", "ers/", "synthetic-user", "/file.txt"].join("");
const syntheticMarker = () => ["SYNTHETIC-", "A".repeat(10)].join("");
const rotatedMarker = () => ["ROTATED-", "B".repeat(10)].join("");

function runScanner(args: string[], options: { env?: NodeJS.ProcessEnv } = {}) {
  const result = spawnSync(process.execPath, [SCANNER, ...args], {
    encoding: "utf8",
    env: options.env ?? process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  let json: {
    ok: boolean;
    summary: Record<string, unknown>;
    findings: Array<Record<string, string | number>>;
    reviewNotes: Array<Record<string, string | number>>;
  } | null = null;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    /* Non-JSON output is expected for CLI failures. */
  }
  return { ...result, json };
}

function runGit(cwd: string, ...args: string[]) {
  const result = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
  });
  expect(
    result.status,
    `${args.join(" ")}\n${result.stdout}${result.stderr}`,
  ).toBe(0);
  return result.stdout;
}

function initRepo(parent = tempDir()) {
  const repo = join(parent, "repo");
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, "package.json"), '{"private":true}\n');
  writeFileSync(join(repo, "README.md"), "# synthetic clean fixture\n");
  writeFileSync(join(repo, ".gitignore"), "ignored/\n");
  runGit(repo, "init", "-q", "-b", "main");
  runGit(repo, "config", "user.name", "Synthetic Tester");
  runGit(repo, "config", "user.email", "synthetic@example.invalid");
  runGit(repo, "add", ".gitignore", "package.json", "README.md");
  runGit(repo, "commit", "-q", "-m", "chore: initialize synthetic fixture");
  return repo;
}

function commitAll(repo: string, message: string) {
  runGit(repo, "add", "-A");
  runGit(repo, "commit", "-q", "-m", message);
}

function makeZip(
  entries: Array<{
    name: string;
    data: string | Buffer;
    method?: number;
    external?: number;
  }>,
) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data);
    const method = entry.method ?? 0;
    const compressed = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(raw) >>> 0, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(raw) >>> 0, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(entry.external ?? 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, compressed);
    centrals.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function pngChunk(type: string, data: Buffer) {
  const typeBuffer = Buffer.from(type, "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])) >>> 0, 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function makePng(text?: string) {
  const base = Buffer.from(PNG_1X1, "base64");
  if (!text) return base;
  const textChunk = pngChunk("tEXt", Buffer.from(`Comment\0${text}`, "utf8"));
  const iend = base.lastIndexOf(Buffer.from("IEND", "latin1")) - 4;
  return Buffer.concat([
    base.subarray(0, iend),
    textChunk,
    base.subarray(iend),
  ]);
}

afterEach(() => {
  for (const path of restoreModes.splice(0)) {
    try {
      chmodSync(path, 0o600);
    } catch {
      /* Already removed. */
    }
  }
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("privacy check generic rules", () => {
  it("passes a clean repository and lists untracked and excluded entries separately", () => {
    const repo = initRepo();
    writeFileSync(join(repo, "new-note.md"), "# clean untracked\n");
    mkdirSync(join(repo, "ignored"), { recursive: true });
    writeFileSync(join(repo, "ignored", "secret.txt"), fakeGithubToken());
    const result = runScanner(["--repo", repo, "--json"]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.json?.summary.candidates).toBeGreaterThanOrEqual(4);
    expect(result.json?.summary.untrackedIncluded).toEqual(["new-note.md"]);
    expect(result.json?.summary.untrackedExcluded).toContain("ignored/");
    expect(result.json?.summary.excluded).toBe(1);
  });

  it("passes on a source directory without Git metadata", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "package.json"), '{"private":true}\n');
    writeFileSync(join(dir, ".env.example"), "VITE_API=\n");
    writeFileSync(join(dir, "README.md"), "# clean\n");
    const clean = runScanner(["--repo", dir]);
    expect(clean.status, clean.stdout + clean.stderr).toBe(0);

    writeFileSync(join(dir, "leak.txt"), `token ${fakeGithubToken()}\n`);
    const dirty = runScanner(["--repo", dir]);
    expect(dirty.status).not.toBe(0);
    expect(dirty.stdout).toContain("leak.txt");
    expect(dirty.stdout + dirty.stderr).not.toContain(fakeGithubToken());
  });

  it.each([
    ["icp filing", "filing.txt", fakeIcp(), "icp-filing"],
    ["private key", "key.txt", fakePrivateKey(), "private-key"],
    ["github token", "token.txt", fakeGithubToken(), "github-token"],
    ["credential url", "url.txt", fakeCredentialUrl(), "auth-url"],
    ["personal path", "path.txt", fakePersonalPath(), "personal-path"],
  ])(
    "blocks synthetic %s without echoing the value",
    (_name, file, sentinel, rule) => {
      const dir = tempDir();
      writeFileSync(join(dir, file), `value: ${sentinel}\n`);
      const result = runScanner(["--all", dir, "--json"]);
      expect(result.status).not.toBe(0);
      expect(result.stdout).not.toContain(sentinel);
      expect(result.stderr).not.toContain(sentinel);
      expect(
        result.json?.findings.some(
          (item) => item.rule === rule && String(item.path).includes(file),
        ),
      ).toBe(true);
    },
  );

  it("records phone numbers and AppIDs as review notes instead of automatic secrets", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "contact.txt"), `${fakePhone()}\n${fakeAppId()}\n`);
    const result = runScanner(["--all", dir, "--json"]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.json?.reviewNotes.map((item) => item.rule)).toEqual(
      expect.arrayContaining(["phone-cn", "wechat-appid"]),
    );
    expect(result.stdout).not.toContain(fakePhone());
    expect(result.stdout).not.toContain(fakeAppId());
  });

  it("blocks forbidden paths but allows explicit env examples", () => {
    const dir = tempDir();
    const files: Record<string, string> = {
      ".env": "SAFE_VALUE=1\n",
      "site-config.json": "{}\n",
      "release-config.json": "{}\n",
      "project.private.config.json": "{}\n",
      "server.pem": "placeholder\n",
      "data.db": "placeholder\n",
      "config.bak": "placeholder\n",
      "upload-key.txt": "placeholder\n",
      "secrets/token.txt": "placeholder\n",
      "logs/app.txt": "placeholder\n",
    };
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), content);
    }
    const blocked = runScanner(["--all", dir, "--json"]);
    expect(blocked.status).not.toBe(0);
    const rules = new Set(blocked.json?.findings.map((item) => item.rule));
    expect(rules.has("forbidden-env")).toBe(true);
    expect(rules.has("forbidden-release-config")).toBe(true);
    expect(rules.has("forbidden-user-config")).toBe(true);
    expect(rules.has("forbidden-secret-file")).toBe(true);
    expect(rules.has("forbidden-credential-file")).toBe(true);
    expect(rules.has("forbidden-path")).toBe(true);

    const clean = tempDir();
    writeFileSync(join(clean, "package.json"), '{"private":true}\n');
    writeFileSync(join(clean, ".env.example"), "PGPASSWORD=\n");
    writeFileSync(join(clean, ".env.production.example"), "VITE_API=\n");
    const allowed = runScanner(["--all", clean]);
    expect(allowed.status, allowed.stdout + allowed.stderr).toBe(0);
  });

  it("rejects unsafe workflow triggers, secrets and write tokens", () => {
    const dir = tempDir();
    mkdirSync(join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(
      join(dir, ".github/workflows/check.yml"),
      "on: pull_request_target\npermissions:\n  contents: write\njobs:\n  x:\n    steps:\n      - run: echo ${{ secrets.TOKEN }}\n",
    );
    const result = runScanner(["--all", dir, "--json"]);
    expect(result.status).not.toBe(0);
    const rules = new Set(result.json?.findings.map((item) => item.rule));
    expect(rules.has("workflow-secrets")).toBe(true);
    expect(rules.has("workflow-pull-request-target")).toBe(true);
    expect(rules.has("workflow-write-token")).toBe(true);

    const safe = tempDir();
    mkdirSync(join(safe, ".github/workflows"), { recursive: true });
    writeFileSync(
      join(safe, ".github/workflows/check.yml"),
      "on: [push, pull_request]\npermissions:\n  contents: read\njobs:\n  verify:\n    steps:\n      - run: echo ok\n",
    );
    const allowed = runScanner(["--all", safe]);
    expect(allowed.status, allowed.stdout + allowed.stderr).toBe(0);
  });

  it("scans the scanner and its test without hardcoded personal markers", () => {
    const dir = tempDir();
    cpSync(SCANNER, join(dir, "privacy-check.mjs"));
    cpSync(
      resolve("tests/privacy-check.test.ts"),
      join(dir, "privacy-check.test.ts"),
    );
    const result = runScanner(["--all", dir]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const script = readFileSync(SCANNER, "utf8");
    const test = readFileSync(resolve("tests/privacy-check.test.ts"), "utf8");
    const legacyPersonalNames = new RegExp(
      ["PERSONAL_", "(?:DOMAIN|HANDLE|NAME)|SCHOOL_", "NAME"].join(""),
    );
    for (const text of [script, test]) {
      expect(text).not.toMatch(legacyPersonalNames);
    }
  });
});

describe("privacy check Git states and history", () => {
  it("detects tracked unstaged, staged-only and opposite-direction sensitive versions", () => {
    const repo = initRepo();
    const readme = join(repo, "README.md");
    const token = fakeGithubToken();

    writeFileSync(readme, `# dirty\n${token}\n`);
    const unstaged = runScanner(["--repo", repo, "--json"]);
    expect(unstaged.status).not.toBe(0);
    expect(
      unstaged.json?.findings.some(
        (item) => item.path === "worktree:README.md",
      ),
    ).toBe(true);

    runGit(repo, "add", "README.md");
    writeFileSync(readme, "# synthetic clean fixture\n");
    const staged = runScanner(["--repo", repo, "--json"]);
    expect(staged.status).not.toBe(0);
    expect(
      staged.json?.findings.some((item) => item.path === "index:README.md"),
    ).toBe(true);
    expect(
      staged.json?.findings.some((item) => item.path === "worktree:README.md"),
    ).toBe(false);

    runGit(repo, "reset", "-q", "HEAD", "--", "README.md");
    writeFileSync(readme, `# dirty again\n${token}\n`);
    const opposite = runScanner(["--repo", repo, "--json"]);
    expect(opposite.status).not.toBe(0);
    expect(
      opposite.json?.findings.some(
        (item) => item.path === "worktree:README.md",
      ),
    ).toBe(true);
  });

  it("includes untracked release files, catches force-added ignored files and handles Chinese paths", () => {
    const repo = initRepo();
    writeFileSync(join(repo, "未跟踪泄露.txt"), fakeGithubToken());
    const untracked = runScanner(["--repo", repo, "--json"]);
    expect(untracked.status).not.toBe(0);
    expect(
      untracked.json?.findings.some((item) =>
        String(item.path).includes("未跟踪泄露.txt"),
      ),
    ).toBe(true);
    expect(untracked.stdout + untracked.stderr).not.toContain(
      fakeGithubToken(),
    );

    rmSync(join(repo, "未跟踪泄露.txt"));
    mkdirSync(join(repo, "ignored"), { recursive: true });
    writeFileSync(join(repo, "ignored", ".env"), "SAFE_VALUE=1\n");
    const ignored = runScanner(["--repo", repo, "--json"]);
    expect(ignored.status, ignored.stdout + ignored.stderr).toBe(0);
    expect(ignored.json?.summary.untrackedExcluded).toContain("ignored/");

    runGit(repo, "add", "-f", "ignored/.env");
    const forced = runScanner(["--repo", repo, "--json"]);
    expect(forced.status).not.toBe(0);
    expect(
      forced.json?.findings.some((item) => item.rule === "forbidden-env"),
    ).toBe(true);

    rmSync(join(repo, "ignored"), { recursive: true, force: true });
    writeFileSync(join(repo, "旧名称.txt"), fakeGithubToken());
    runGit(repo, "add", "旧名称.txt");
    runGit(repo, "commit", "-q", "-m", "test: add synthetic old file");
    runGit(repo, "mv", "旧名称.txt", "新名称.txt");
    writeFileSync(join(repo, "新名称.txt"), "clean content\n");
    commitAll(repo, "test: rename and clean synthetic file");
    const clean = runScanner(["--repo", repo, "--json"]);
    expect(clean.status, clean.stdout + clean.stderr).toBe(0);
    const history = runScanner(["--repo", repo, "--history", "--json"]);
    expect(history.status).not.toBe(0);
    expect(
      history.json?.findings.some((item) =>
        String(item.path).startsWith("history:"),
      ),
    ).toBe(true);
  });

  it("detects deleted files in reachable history while HEAD and git archive stay separate", () => {
    const repo = initRepo();
    writeFileSync(join(repo, "history-leak.md"), fakeGithubToken());
    runGit(repo, "add", "history-leak.md");
    runGit(repo, "commit", "-q", "-m", "test: add synthetic historical file");
    runGit(repo, "rm", "-q", "history-leak.md");
    runGit(
      repo,
      "commit",
      "-q",
      "-m",
      "test: delete synthetic historical file",
    );

    const current = runScanner(["--repo", repo, "--json"]);
    expect(current.status, current.stdout + current.stderr).toBe(0);
    const archive = runScanner(["--git-archive", repo, "--json"]);
    expect(archive.status, archive.stdout + archive.stderr).toBe(0);
    const history = runScanner(["--repo", repo, "--history", "--json"]);
    expect(history.status).not.toBe(0);
    expect(
      history.json?.findings.some((item) =>
        String(item.path).includes("history-leak.md"),
      ),
    ).toBe(true);
    expect(history.stdout + history.stderr).not.toContain(fakeGithubToken());
  });

  it("checks git archive HEAD separately from dirty worktree changes", () => {
    const repo = initRepo();
    writeFileSync(join(repo, "README.md"), `dirty ${fakeGithubToken()}\n`);
    const repoScan = runScanner(["--repo", repo, "--json"]);
    expect(repoScan.status).not.toBe(0);
    const archive = runScanner(["--git-archive", repo, "--json"]);
    expect(archive.status, archive.stdout + archive.stderr).toBe(0);
  });

  it("scans linked worktrees and treats /tmp and /private/tmp consistently", () => {
    const parent = tempDir();
    const repo = initRepo(parent);
    const worktree = join(parent, "linked-wt");
    runGit(repo, "worktree", "add", "-q", "-b", "linked-branch", worktree);
    expect(runScanner(["--repo", worktree]).status).toBe(0);
    writeFileSync(join(worktree, "linked-leak.txt"), fakeGithubToken());
    const linked = runScanner(["--repo", worktree, "--json"]);
    expect(linked.status).not.toBe(0);
    expect(
      linked.json?.findings.some((item) =>
        String(item.path).includes("linked-leak.txt"),
      ),
    ).toBe(true);

    if (existsSync("/private/tmp") && existsSync("/tmp")) {
      const viaTmp = tempDir("arg-tmp-check", "/tmp");
      writeFileSync(join(viaTmp, "leak.txt"), fakeGithubToken());
      const privatePath = join("/private/tmp", viaTmp.slice("/tmp".length + 1));
      const fromTmp = runScanner(["--all", viaTmp, "--json"]);
      const fromPrivate = runScanner(["--all", privatePath, "--json"]);
      expect(realpathSync(viaTmp)).toBe(realpathSync(privatePath));
      expect(fromTmp.status).not.toBe(0);
      expect(fromPrivate.status).not.toBe(0);
      expect(fromTmp.json?.findings.map((item) => item.rule)).toEqual(
        fromPrivate.json?.findings.map((item) => item.rule),
      );
    }
  });
});

describe("privacy check truncation and encoding counterexamples", () => {
  it("finds synthetic sentinels beyond character 4000 on one line", () => {
    const dir = tempDir();
    const token = fakeGithubToken();
    writeFileSync(join(dir, "long-line.txt"), `${"x".repeat(4100)} ${token}\n`);
    const result = runScanner(["--all", dir, "--json"]);
    expect(result.status).not.toBe(0);
    expect(
      result.json?.findings.some((item) => item.rule === "github-token"),
    ).toBe(true);
    expect(result.stdout).not.toContain(token);
  });

  it("finds synthetic sentinels at the end of a file larger than 2 MiB and across chunk boundaries", () => {
    const dir = tempDir();
    const token = fakeGithubToken();
    writeFileSync(
      join(dir, "large.txt"),
      Buffer.concat([
        Buffer.alloc(2 * 1024 * 1024 + 128, "x"),
        Buffer.from(token),
      ]),
    );
    const large = runScanner(["--all", dir, "--json"]);
    expect(large.status).not.toBe(0);
    expect(
      large.json?.findings.some((item) => item.rule === "github-token"),
    ).toBe(true);
    expect(large.stdout).not.toContain(token);

    rmSync(join(dir, "large.txt"));
    writeFileSync(
      join(dir, "boundary.txt"),
      `${"y".repeat(65530)}${fakeGithubToken()}`,
    );
    const boundary = runScanner(["--all", dir, "--json"]);
    expect(boundary.status).not.toBe(0);
    expect(
      boundary.json?.findings.some((item) => item.rule === "github-token"),
    ).toBe(true);
  });

  it("finds split, base64, hex, percent-encoded and unicode-escaped sentinels", () => {
    const token = fakeGithubToken();
    const variants: Array<[string, string]> = [
      ["newline.txt", `${"ghp_"}\n${"A".repeat(36)}\n`],
      ["base64.txt", Buffer.from(token, "utf8").toString("base64")],
      ["hex.txt", Buffer.from(token, "utf8").toString("hex")],
      [
        "percent.txt",
        [...token]
          .map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`)
          .join(""),
      ],
      ["unicode.txt", `\\u0067${token.slice(1)}`],
    ];
    for (const [name, content] of variants) {
      const dir = tempDir();
      writeFileSync(join(dir, name), content);
      const result = runScanner(["--all", dir, "--json"]);
      expect(
        result.status,
        `${name}: ${result.stdout}${result.stderr}`,
      ).not.toBe(0);
      expect(
        result.json?.findings.some((item) => item.rule === "github-token"),
      ).toBe(true);
      expect(result.stdout + result.stderr).not.toContain(token);
    }
  });
});

describe("privacy check media, archives and failures", () => {
  it("requires hash-bound manual review for images and binaries, and scans embedded metadata", () => {
    const dir = tempDir();
    const png = makePng();
    writeFileSync(join(dir, "icon.png"), png);
    const pending = runScanner(["--all", dir, "--json"]);
    expect(pending.status).not.toBe(0);
    expect(pending.json?.findings[0]?.rule).toBe("manual-review-required");
    expect(pending.json?.findings[0]?.hash).toBe(sha256(png));

    const parentManifest = join(tempDir(), "review.json");
    writeFileSync(
      parentManifest,
      JSON.stringify({
        version: 1,
        items: {
          [sha256(png)]: {
            kind: "image",
            status: "reviewed",
            reason: "synthetic fixture",
          },
        },
      }),
    );
    const reviewed = runScanner([
      "--all",
      dir,
      "--review-manifest",
      parentManifest,
      "--json",
    ]);
    expect(reviewed.status, reviewed.stdout + reviewed.stderr).toBe(0);
    expect(reviewed.json?.summary.manualReviewed).toBe(1);

    writeFileSync(
      parentManifest,
      JSON.stringify({
        version: 1,
        items: {
          [sha256(png)]: {
            kind: "image",
            status: "pending",
            reason: "unchecked",
          },
        },
      }),
    );
    expect(
      runScanner(["--all", dir, "--review-manifest", parentManifest]).status,
    ).not.toBe(0);

    const secretPng = makePng(fakeGithubToken());
    writeFileSync(join(dir, "commented.png"), secretPng);
    writeFileSync(
      parentManifest,
      JSON.stringify({
        version: 1,
        items: {
          [sha256(png)]: {
            kind: "image",
            status: "reviewed",
            reason: "synthetic fixture",
          },
          [sha256(secretPng)]: {
            kind: "image",
            status: "reviewed",
            reason: "metadata still must be scanned",
          },
        },
      }),
    );
    const embedded = runScanner([
      "--all",
      dir,
      "--review-manifest",
      parentManifest,
      "--json",
    ]);
    expect(embedded.status).not.toBe(0);
    expect(
      embedded.json?.findings.some((item) => item.rule === "github-token"),
    ).toBe(true);

    rmSync(join(dir, "icon.png"));
    rmSync(join(dir, "commented.png"));
    writeFileSync(join(dir, "sample.bin"), Buffer.from([0, 1, 2, 3, 4, 5]));
    expect(runScanner(["--all", dir]).status).not.toBe(0);
  });

  it("safely scans nested archives, rejects traversal and scans office/source-map payloads", () => {
    const dir = tempDir();
    const inner = makeZip([{ name: "inside.txt", data: fakeGithubToken() }]);
    const nested = makeZip([{ name: "inner.zip", data: inner, method: 8 }]);
    writeFileSync(join(dir, "nested.zip"), nested);
    const nestedResult = runScanner(["--all", dir, "--json"]);
    expect(nestedResult.status).not.toBe(0);
    expect(
      nestedResult.json?.findings.some(
        (item) =>
          item.rule === "github-token" &&
          String(item.path).includes("inner.zip!inside.txt"),
      ),
    ).toBe(true);
    expect(existsSync(join(dir, "..", "inside.txt"))).toBe(false);

    rmSync(join(dir, "nested.zip"));
    writeFileSync(
      join(dir, "traversal.zip"),
      makeZip([{ name: "../escape.txt", data: "clean" }]),
    );
    const traversal = runScanner(["--all", dir, "--json"]);
    expect(traversal.status).not.toBe(0);
    expect(
      traversal.json?.findings.some((item) => item.rule === "archive-invalid"),
    ).toBe(true);
    expect(existsSync(join(dir, "..", "escape.txt"))).toBe(false);

    rmSync(join(dir, "traversal.zip"));
    const office = makeZip([
      { name: "[Content_Types].xml", data: "<Types/>" },
      {
        name: "docProps/core.xml",
        data: `<cp:keywords>${fakeGithubToken()}</cp:keywords>`,
      },
    ]);
    writeFileSync(join(dir, "document.docx"), office);
    const officeResult = runScanner(["--all", dir, "--json"]);
    expect(officeResult.status).not.toBe(0);
    expect(
      officeResult.json?.findings.some((item) => item.rule === "github-token"),
    ).toBe(true);

    rmSync(join(dir, "document.docx"));
    const sourceMap = {
      version: 3,
      sources: ["a.ts"],
      sourcesContent: [Buffer.from(fakeGithubToken()).toString("base64")],
    };
    writeFileSync(join(dir, "app.js.map"), JSON.stringify(sourceMap));
    const mapResult = runScanner(["--all", dir, "--json"]);
    expect(mapResult.status).not.toBe(0);
    expect(
      mapResult.json?.findings.some((item) => item.rule === "github-token"),
    ).toBe(true);
  });

  it("scans tar.gz archives without extraction", () => {
    const parent = tempDir();
    const src = join(parent, "payload");
    mkdirSync(src);
    writeFileSync(join(src, "leak.txt"), fakeGithubToken());
    const archive = join(parent, "bundle.tar.gz");
    const created = spawnSync(
      "tar",
      ["-czf", archive, "-C", parent, "payload"],
      {
        encoding: "utf8",
      },
    );
    expect(created.status, created.stderr).toBe(0);
    const result = runScanner(["--archive", archive, "--json"]);
    expect(result.status).not.toBe(0);
    expect(
      result.json?.findings.some((item) => item.rule === "github-token"),
    ).toBe(true);
  });

  it("validates internal tar links without following them and rejects escaping links", () => {
    const parent = tempDir();
    const src = join(parent, "payload");
    mkdirSync(src);
    writeFileSync(join(src, "leak.txt"), fakeGithubToken());
    symlinkSync("leak.txt", join(src, "internal-link.txt"));
    const archive = join(parent, "bundle.tar.gz");
    const created = spawnSync(
      "tar",
      ["-czf", archive, "-C", parent, "payload"],
      { encoding: "utf8" },
    );
    expect(created.status, created.stderr).toBe(0);
    const result = runScanner(["--archive", archive, "--json"]);
    expect(result.status).not.toBe(0);
    expect(
      result.json?.findings.some((item) => item.rule === "github-token"),
    ).toBe(true);
    expect(
      result.json?.findings.some((item) => item.rule === "archive-invalid"),
    ).toBe(false);

    const badParent = tempDir();
    const badSrc = join(badParent, "payload");
    mkdirSync(badSrc);
    symlinkSync("../../outside.txt", join(badSrc, "escape.txt"));
    const badArchive = join(badParent, "bad.tar.gz");
    const badCreated = spawnSync(
      "tar",
      ["-czf", badArchive, "-C", badParent, "payload"],
      { encoding: "utf8" },
    );
    expect(badCreated.status, badCreated.stderr).toBe(0);
    const badResult = runScanner(["--archive", badArchive, "--json"]);
    expect(badResult.status).not.toBe(0);
    expect(
      badResult.json?.findings.some((item) => item.rule === "archive-invalid"),
    ).toBe(true);
  });

  it("fails closed on unreadable input, timeouts, unsupported archives and non-private packages", () => {
    const missing = join(tempDir(), "does-not-exist");
    expect(runScanner(["--repo", missing]).status).not.toBe(0);

    const clean = tempDir();
    writeFileSync(join(clean, "README.md"), "# clean\n");
    const timeout = runScanner(["--all", clean, "--timeout-ms", "0"]);
    expect(timeout.status).not.toBe(0);
    expect(timeout.stderr).toContain("scan-timeout");

    const unsupported = tempDir();
    writeFileSync(
      join(unsupported, "data.7z"),
      Buffer.from([0x37, 0x7a, 0xbc, 0xaf]),
    );
    const unsupportedResult = runScanner(["--all", unsupported, "--json"]);
    expect(unsupportedResult.status).not.toBe(0);
    expect(
      unsupportedResult.json?.findings.some(
        (item) =>
          item.rule === "unsupported-archive" ||
          item.rule === "manual-review-required",
      ),
    ).toBe(true);

    const publicPkg = tempDir();
    writeFileSync(join(publicPkg, "package.json"), '{"private":false}\n');
    const pkg = runScanner(["--repo", publicPkg, "--json"]);
    expect(pkg.status).not.toBe(0);
    expect(
      pkg.json?.findings.some((item) => item.rule === "package-not-private"),
    ).toBe(true);

    if (process.getuid?.() !== 0) {
      const locked = tempDir();
      const unreadable = join(locked, "locked.txt");
      writeFileSync(unreadable, "clean\n");
      chmodSync(unreadable, 0o000);
      restoreModes.push(unreadable);
      const denied = runScanner(["--all", locked, "--json"]);
      expect(denied.status).not.toBe(0);
      expect(
        denied.json?.findings.some((item) => item.rule === "scan-error"),
      ).toBe(true);
    }
  });
});

describe("privacy check local rules", () => {
  it("loads an owner-only external rules file and blocks missing or unsafe configurations", () => {
    const parent = tempDir();
    const repo = initRepo(parent);
    const marker = syntheticMarker();
    writeFileSync(join(repo, "sample.txt"), `${marker}\n`);

    const generic = runScanner(["--repo", repo, "--json"]);
    expect(generic.status, generic.stdout + generic.stderr).toBe(0);

    const rulesFile = join(parent, "local-rules.json");
    const writeRules = (pattern: string) => {
      writeFileSync(
        rulesFile,
        JSON.stringify({
          version: 1,
          rules: [{ id: "synthetic-marker", pattern }],
        }),
      );
      chmodSync(rulesFile, 0o600);
    };
    writeRules("SYNTHETIC-[A-Z0-9]{8,}");

    const envWithRules = { ...process.env, ARG_PRIVACY_LOCAL_RULES: rulesFile };
    const ignoredByPublic = runScanner(["--repo", repo], { env: envWithRules });
    expect(ignoredByPublic.status).toBe(0);

    const explicit = runScanner(
      ["--repo", repo, "--local-rules", rulesFile, "--json"],
      { env: envWithRules },
    );
    expect(explicit.status).not.toBe(0);
    expect(
      explicit.json?.findings.some(
        (item) => item.rule === "local:synthetic-marker",
      ),
    ).toBe(true);
    expect(explicit.stdout + explicit.stderr).not.toContain(marker);

    const envWithout = { ...process.env };
    delete envWithout.ARG_PRIVACY_LOCAL_RULES;
    const missing = runScanner(["--repo", repo, "--require-local-rules"], {
      env: envWithout,
    });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("local-rules-missing");

    const requiredWithEnv = runScanner(
      ["--repo", repo, "--require-local-rules", "--json"],
      { env: envWithRules },
    );
    expect(requiredWithEnv.status).not.toBe(0);
    expect(
      requiredWithEnv.json,
      requiredWithEnv.stdout + requiredWithEnv.stderr,
    ).not.toBeNull();
    expect(requiredWithEnv.json?.summary.localRules).toBe(1);

    chmodSync(rulesFile, 0o644);
    const open = runScanner(["--repo", repo, "--local-rules", rulesFile], {
      env: envWithRules,
    });
    expect(open.status).not.toBe(0);
    expect(open.stderr).toContain("local-rules-permissions-too-open");

    chmodSync(rulesFile, 0o600);
    rmSync(rulesFile);
    const missingExplicit = runScanner(
      ["--repo", repo, "--local-rules", rulesFile],
      { env: envWithRules },
    );
    expect(missingExplicit.status).not.toBe(0);
    expect(missingExplicit.stderr).toContain("local-rules-missing");

    const insideRepo = join(repo, "local-rules.json");
    writeFileSync(
      insideRepo,
      JSON.stringify({
        version: 1,
        rules: [{ id: "synthetic-marker", pattern: "NEVERMATCH" }],
      }),
    );
    chmodSync(insideRepo, 0o600);
    const inside = runScanner(["--repo", repo, "--local-rules", insideRepo]);
    expect(inside.status).not.toBe(0);
    expect(inside.stderr).toContain("local-rules-inside-repository");
    rmSync(insideRepo);

    writeRules("(");
    const malformed = runScanner(["--repo", repo, "--local-rules", rulesFile]);
    expect(malformed.status).not.toBe(0);
    expect(malformed.stderr).toContain("local-rules-invalid-pattern");

    writeRules("ROTATED-[A-Z0-9]{8,}");
    const afterRotation = runScanner([
      "--repo",
      repo,
      "--local-rules",
      rulesFile,
    ]);
    expect(
      afterRotation.status,
      afterRotation.stdout + afterRotation.stderr,
    ).toBe(0);
    writeFileSync(join(repo, "rotated.txt"), `${rotatedMarker()}\n`);
    const rotated = runScanner([
      "--repo",
      repo,
      "--local-rules",
      rulesFile,
      "--json",
    ]);
    expect(rotated.status).not.toBe(0);
    expect(
      rotated.json?.findings.some(
        (item) => item.rule === "local:synthetic-marker",
      ),
    ).toBe(true);
  });
});

describe("release gate regressions", () => {
  it("requires actual history and nonempty private rules", () => {
    const root = tempDir();
    const repo = join(root, "repo");
    mkdirSync(repo);
    const file = join(root, "private.json");
    writeFileSync(file, JSON.stringify({ version: 1, rules: [] }), {
      mode: 0o600,
    });
    expect(
      runScanner([
        "--repo",
        repo,
        "--require-local-rules",
        "--local-rules",
        file,
      ]).status,
    ).toBe(1);
    expect(runScanner(["--repo", repo, "--history"]).status).toBe(1);
    runGit(repo, "init", "-q");
    expect(runScanner(["--repo", repo, "--history"]).status).toBe(1);
  });
  it("blocks a staged symlink without inspecting its target", () => {
    const base = tempDir();
    const repo = join(base, "repo");
    mkdirSync(repo);
    runGit(repo, "init", "-q");
    writeFileSync(join(base, "sentinel"), fakeGithubToken());
    symlinkSync("../sentinel", join(repo, "link"));
    runGit(repo, "add", "link");
    const result = runScanner(["--repo", repo, "--json"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("symlink-in-release");
    expect(result.stdout).not.toContain("github-token");
  });
  it("excludes installed dependencies only in a source directory", () => {
    const root = tempDir();
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules", "sample.txt"), fakeGithubToken());
    expect(runScanner(["--repo", root]).status).toBe(0);
    expect(runScanner(["--all", root]).status).toBe(1);
  });
});

it(
  "checks new commits including deleted secrets and phone emails without printing them",
  { timeout: 20000 },
  () => {
    const repo = initRepo();
    const base = runGit(repo, "rev-parse", "HEAD").trim();
    const check = (sha: string) =>
      runScanner(["--repo", repo, "--since", sha, "--json"]);
    expect(check(base).status).toBe(0);
    expect(check("f".repeat(40)).status).not.toBe(0);
    const email = ["138", "00000000", "@example.invalid"].join("");
    runGit(repo, "config", "user.email", email);
    writeFileSync(join(repo, "past.txt"), fakeGithubToken());
    runGit(repo, "add", "past.txt");
    runGit(repo, "commit", "-qm", "test: transient");
    runGit(repo, "rm", "past.txt");
    runGit(repo, "commit", "-qm", "test: remove");
    const result = check(base);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("phone-email");
    expect(result.stdout).toContain("past.txt");
    expect(result.stdout + result.stderr).not.toContain(email);
    expect(result.stdout + result.stderr).not.toContain(fakeGithubToken());
    expect(check(runGit(repo, "rev-parse", "HEAD").trim()).status).toBe(0);
  },
);

it(
  "only treats unchanged legacy filing values in intermediate revisions as review notes",
  { timeout: 20000 },
  () => {
    const repo = initRepo();
    const file = join(repo, "footer.txt");
    writeFileSync(file, fakeIcp());
    commitAll(repo, "test: old");
    const base = runGit(repo, "rev-parse", "HEAD").trim();
    const check = () => runScanner(["--repo", repo, "--since", base, "--json"]);
    writeFileSync(file, "old " + fakeIcp());
    commitAll(repo, "test: interim");
    expect(check().status).toBe(1);
    rmSync(file);
    commitAll(repo, "test: remove");
    expect(check().status).toBe(0);
    expect(runScanner(["--repo", repo, "--history"]).status).toBe(1);
    writeFileSync(file, fakeIcp().replace("1234", "4321"));
    commitAll(repo, "test: changed");
    rmSync(file);
    commitAll(repo, "test: remove again");
    expect(check().status).toBe(1);
  },
);
