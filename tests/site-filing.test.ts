import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  normalizeSiteFiling,
  SITE_FILING_URL,
} from "../apps/workbench/src/siteConfig";

const FIXTURE_FILING = ["藏", "ICP备", "12345678", "号"].join("");
const OTHER_FILING = ["粤", "ICP备", "87654321", "号"].join("");
const SCANNER = resolve("ops/site-config.mjs");
const BUILD_SCRIPT = resolve("ops/build-production.sh");
const dirs: string[] = [];

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "arg-site-"));
  dirs.push(dir);
  return dir;
}

function writeDist(
  root: string,
  options: {
    scripts?: string[];
    styles?: string[];
    body?: string;
    assets?: Record<string, string>;
  } = {},
) {
  const dist = join(root, "dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  const scripts = options.scripts ?? ["./assets/app.js"];
  const styles = options.styles ?? [];
  const scriptTags = scripts
    .map((src) => `<script type="module" crossorigin src="${src}"></script>`)
    .join("\n");
  const styleTags = styles
    .map((href) => `<link rel="stylesheet" href="${href}" />`)
    .join("\n");
  const body = options.body ?? '<div id="app"></div>';
  writeFileSync(
    join(dist, "index.html"),
    `<!doctype html><html><head>${styleTags}</head><body>${body}${scriptTags}</body></html>`,
  );
  for (const [name, content] of Object.entries(
    options.assets ?? { "assets/app.js": "console.log('clean');" },
  )) {
    const target = join(dist, name);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
  }
  return dist;
}

function run(args: string[]) {
  return spawnSync(process.execPath, [SCANNER, ...args], {
    encoding: "utf8",
  });
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("site filing validation", () => {
  it("accepts a fictional valid filing and trims surrounding whitespace", () => {
    expect(normalizeSiteFiling(`  ${FIXTURE_FILING}\n`)).toBe(FIXTURE_FILING);
    expect(SITE_FILING_URL).toBe("https://beian.miit.gov.cn/");
  });

  it.each([
    "",
    "   ",
    "plain text",
    ["京", "ICP备", "00000000", "号"].join(""),
    "<img src=x>",
    `${FIXTURE_FILING}-x`,
    ["ICP备", "12345678", "号"].join(""),
    "京icp备12345678号",
  ])("rejects invalid value %j", (value) => {
    expect(normalizeSiteFiling(value)).toBeNull();
  });
});

describe("ops/site-config.mjs", () => {
  it("loads a valid private config and rejects missing, blank, invalid, placeholder or extra fields", () => {
    const dir = tempDir();
    const good = join(dir, "good.json");
    writeFileSync(good, JSON.stringify({ icp: FIXTURE_FILING }));
    const ok = run([good]);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toBe(FIXTURE_FILING);

    const missing = run([join(dir, "missing.json")]);
    expect(missing.status).not.toBe(0);

    const cases: Record<string, string> = {
      blank: JSON.stringify({ icp: "  " }),
      invalid: JSON.stringify({ icp: "not-a-filing" }),
      placeholder: JSON.stringify({
        icp: ["京", "ICP备", "00000000", "号"].join(""),
      }),
      extra: JSON.stringify({ icp: FIXTURE_FILING, secret: "must-not-enter" }),
      broken: "{",
    };
    for (const [name, content] of Object.entries(cases)) {
      const file = join(dir, `${name}.json`);
      writeFileSync(file, content);
      const result = run([file]);
      expect(result.status, name).not.toBe(0);
      expect(result.stderr, name).not.toContain("must-not-enter");
    }
  });

  it("verifies only linked executable modules contain exactly the configured filing", () => {
    const dir = tempDir();
    const dist = writeDist(dir, {
      assets: {
        "assets/app.js": `const filing=${JSON.stringify(FIXTURE_FILING)};`,
      },
    });
    expect(run(["--verify-dist", dist, FIXTURE_FILING]).status).toBe(0);
    expect(run(["--verify-dist", dist, OTHER_FILING]).status).not.toBe(0);

    const regexDir = tempDir();
    const regexBuild = writeDist(regexDir, {
      assets: {
        "assets/app.js": `const quote=/["']/; // comment "unterminated\nconst filing=${JSON.stringify(FIXTURE_FILING)};`,
      },
    });
    expect(run(["--verify-dist", regexBuild, FIXTURE_FILING]).status).toBe(0);

    const nestedDir = tempDir();
    const nested = writeDist(nestedDir, {
      assets: {
        "assets/app.js": 'import("./chunk.js");',
        "assets/chunk.js": `export const filing=${JSON.stringify(FIXTURE_FILING)};`,
      },
    });
    expect(run(["--verify-dist", nested, FIXTURE_FILING]).status).toBe(0);

    const missingChunk = tempDir();
    const brokenNested = writeDist(missingChunk, {
      assets: { "assets/app.js": 'import("./missing.js");' },
    });
    expect(
      run(["--verify-dist", brokenNested, FIXTURE_FILING]).status,
    ).not.toBe(0);
  });

  it("blocks the blank-index, comment-only, unreferenced and mixed filing counterexamples", () => {
    const blankDir = tempDir();
    mkdirSync(blankDir, { recursive: true });
    writeFileSync(join(blankDir, "index.html"), "");
    writeFileSync(join(blankDir, "unused.js"), `// ${FIXTURE_FILING}\n`);
    expect(run(["--verify-dist", blankDir, FIXTURE_FILING]).status).not.toBe(0);

    const commentDir = tempDir();
    const commentOnly = writeDist(commentDir, {
      assets: { "assets/app.js": `// ${FIXTURE_FILING}\nconsole.log(1);` },
    });
    expect(run(["--verify-dist", commentOnly, FIXTURE_FILING]).status).not.toBe(
      0,
    );

    const unusedDir = tempDir();
    const unreferenced = writeDist(unusedDir, {
      assets: {
        "assets/app.js": "console.log('clean');",
        "assets/unused.js": `const filing=${JSON.stringify(FIXTURE_FILING)};`,
      },
    });
    expect(
      run(["--verify-dist", unreferenced, FIXTURE_FILING]).status,
    ).not.toBe(0);

    const mixedDir = tempDir();
    const mixed = writeDist(mixedDir, {
      assets: {
        "assets/app.js": `const a=${JSON.stringify(FIXTURE_FILING)};const b=${JSON.stringify(OTHER_FILING)};`,
      },
    });
    expect(run(["--verify-dist", mixed, FIXTURE_FILING]).status).not.toBe(0);

    const noRootDir = tempDir();
    const noRoot = writeDist(noRootDir, {
      body: "",
      assets: {
        "assets/app.js": `const filing=${JSON.stringify(FIXTURE_FILING)};`,
      },
    });
    expect(run(["--verify-dist", noRoot, FIXTURE_FILING]).status).not.toBe(0);

    const escapeDir = tempDir();
    writeFileSync(join(escapeDir, "outside.js"), "clean");
    mkdirSync(join(escapeDir, "dist", "assets"), { recursive: true });
    writeFileSync(
      join(escapeDir, "dist", "index.html"),
      '<html><body><div id="app"></div><script type="module" src="../outside.js"></script></body></html>',
    );
    expect(
      run(["--verify-dist", join(escapeDir, "dist"), FIXTURE_FILING]).status,
    ).not.toBe(0);
  });

  it("verifies the default build contains no filing in any text asset", () => {
    const dir = tempDir();
    const clean = writeDist(dir);
    expect(run(["--verify-absent", clean]).status).toBe(0);

    writeFileSync(
      join(clean, "assets", "comment.js"),
      `// ${FIXTURE_FILING}\n`,
    );
    expect(run(["--verify-absent", clean]).status).not.toBe(0);

    const empty = tempDir();
    writeFileSync(join(empty, "index.html"), "");
    expect(run(["--verify-absent", empty]).status).not.toBe(0);
  });

  it("rejects an invalid direct production build before writing output", () => {
    const outDir = join(tempDir(), "out");
    const result = spawnSync(
      "pnpm",
      [
        "--filter",
        "@arg/workbench",
        "exec",
        "vite",
        "build",
        "--outDir",
        outDir,
      ],
      {
        cwd: resolve("."),
        env: {
          ...process.env,
          ARG_RELEASE: "1",
          VITE_ARG_SITE_ICP: "not-a-filing",
        },
        encoding: "utf8",
      },
    );
    expect(result.status).not.toBe(0);
    expect(existsSync(outDir)).toBe(false);
  });

  it("blocks the production build before output when site config is missing, blank, invalid or placeholder", () => {
    const root = tempDir();
    const repo = join(root, "repo");
    mkdirSync(join(repo, "ops"), { recursive: true });
    copyFileSync(SCANNER, join(repo, "ops/site-config.mjs"));
    copyFileSync(BUILD_SCRIPT, join(repo, "ops/build-production.sh"));
    const configs: Array<string | null> = [
      null,
      JSON.stringify({ icp: "   " }),
      JSON.stringify({ icp: "not-a-filing" }),
      JSON.stringify({ icp: ["京", "ICP备", "00000000", "号"].join("") }),
      JSON.stringify({ icp: FIXTURE_FILING, secret: "must-not-enter" }),
    ];
    for (const [index, content] of configs.entries()) {
      const file = join(root, `config-${index}.json`);
      if (content !== null) writeFileSync(file, content);
      const result = spawnSync(
        "bash",
        [join(repo, "ops/build-production.sh")],
        {
          env: { ...process.env, ARG_SITE_CONFIG_FILE: file },
          encoding: "utf8",
        },
      );
      expect(result.status, `case ${index}`).not.toBe(0);
      expect(result.stderr, `case ${index}`).not.toContain("must-not-enter");
      expect(existsSync(join(root, "output")), `case ${index}`).toBe(false);
    }
  });
});
