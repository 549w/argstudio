import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { expect, test } from "vitest";

test("source graph detects transitive violations and allows use of contracts", () => {
  const cwd = mkdtempSync(join(tmpdir(), "arg-deps-"));
  const put = (file: string, code: string) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), code);
  };
  try {
    put("tsconfig.json", "{}");
    put("apps/server/src/teaching/index.ts", "export const x=1");
    put("apps/server/src/documents/index.ts", 'import "../helper"');
    put("apps/server/src/helper.ts", 'import "./teaching/index"');
    put("apps/server/src/documents.ts", 'import "./bridge.ts"');
    put("apps/server/src/bridge.ts", 'import "./teaching.ts"');
    put("apps/server/src/teaching.ts", "export const x=1");
    put("apps/workbench/index.ts", 'import "./bridge"');
    put("apps/workbench/bridge.ts", 'import "../server/src/helper"');
    put(
      "apps/workbench/View.vue",
      '<script setup lang="ts">import { x } from "../server/src/teaching/index"; console.log(x);</script><template><p>{{ x }}</p></template>',
    );
    put("packages/domain/index.ts", 'import "@antv/x6"');
    put("packages/contracts/index.ts", "export type Id=string");
    put(
      "apps/miniprogram/index.ts",
      'import type {Id} from "../../packages/contracts/index"; export type Task=Id',
    );
    const result = execFileSync(
      process.execPath,
      [
        resolve("node_modules/dependency-cruiser/bin/dependency-cruise.mjs"),
        "-c",
        resolve("scripts/boundaries.mjs"),
        "-T",
        "json",
        "apps",
        "packages",
      ],
      { cwd, encoding: "utf8" },
    );
    const violations = JSON.parse(result).summary.violations as {
      rule: { name: string };
      from: string;
      to: string;
    }[];
    for (const rule of [
      "client-to-server",
      "domain-to-renderer",
      "document-to-teaching",
    ])
      expect(
        violations.map((v) => v.rule.name),
        result.slice(-600),
      ).toContain(rule);
    expect(violations).toContainEqual(
      expect.objectContaining({
        from: "apps/server/src/documents.ts",
        to: "apps/server/src/teaching.ts",
        rule: expect.objectContaining({ name: "document-to-teaching" }),
      }),
    );
    expect(violations.some((v) => v.from.includes("miniprogram"))).toBe(false);
    expect(
      violations.some(
        (v) =>
          v.from === "apps/workbench/View.vue" &&
          v.rule.name === "client-to-server",
      ),
    ).toBe(true);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
