import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

type Manifest = {
  name: string;
  private: boolean;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const projects = ["apps", "packages"].flatMap((root) =>
  readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map(({ name }) => {
      const file = join(root, name, "package.json");
      const manifest: Manifest = JSON.parse(readFileSync(file, "utf8"));
      return { file, name, root, manifest };
    }),
);

test("workspace names are unique", () => {
  expect(new Set(projects.map((p) => p.manifest.name)).size).toBe(
    projects.length,
  );
});

for (const { file, name, manifest } of projects) {
  test(file, () => {
    expect(manifest.name).toBe(`@arg/${name}`);
    expect(manifest.private).toBe(true);
    for (const deps of [manifest.dependencies, manifest.devDependencies]) {
      for (const [dep, version] of Object.entries(deps ?? {})) {
        if (!dep.startsWith("@arg/")) continue;
        const target = projects.find((p) => p.manifest.name === dep);
        const edge = `${file} → ${dep}`;
        expect(target?.root, edge).toBe("packages");
        expect(dep, edge).not.toBe(manifest.name);
        expect(version, edge).toMatch(/^workspace:/);
      }
    }
  });
}
