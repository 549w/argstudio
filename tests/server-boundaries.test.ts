import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";
import ts from "typescript";

// Explicit repository capabilities. Joining a table never grants write access.
const write: Record<string, string> = {
  db: "migrations",
  identity: "sessions spaces members join_codes",
  documents: "library revisions notations library_writes",
  access: "cases notices",
  tasks: "tasks cases invitations assignments lessons",
  assignments:
    "assignments submissions operations notices subscriptions revisions",
  review: "decisions cases reviews revisions assignments",
  teaching: "grades lessons events",
  exchange: "downloads exports",
  notifications: "cases notices subscriptions",
  uploads: "uploads",
};
const read: Record<string, string> = {
  identity: "people",
  documents: "members",
  access: "spaces tasks people invitations assignments submissions",
  assignments: "tasks people members cases invitations",
  tasks: "people members decisions spaces",
  review: "submissions",
  ai: "lessons",
  teaching: "assignments submissions revisions cases",
  exchange: "assignments decisions notations",
  notifications: "people tasks assignments cases members",
};
function check(name: string, sql: string) {
  const allowed = (write[name] ?? "").split(" ");
  const readers = [...allowed, ...(read[name] ?? "").split(" ")];
  for (const m of sql
    .toLowerCase()
    .replace(/\bis\s+(?:not\s+)?distinct\s+from\b/g, "!=")
    .matchAll(
      /\b(delete\s+from|insert\s+into|update|from|join|alter\s+table|truncate)\s+([a-z_]\w*(?:\.\w+)?)/g,
    )) {
    const [, verb, table] = m;
    if (
      (verb === "update" && ["of", "set", "skip"].includes(table!)) ||
      table === "lateral"
    )
      continue;
    if (
      !(verb === "from" || verb === "join" ? readers : allowed).includes(table!)
    )
      throw Error(name + " cannot " + verb + " " + table);
  }
}
test("repository and raw SQL boundaries reject unregistered writes and cross-module reads", () => {
  expect(() => check("documents", "select * from lessons")).toThrow();
  expect(() =>
    check("review", "delete from submissions where id=$1"),
  ).toThrow();
  expect(() => check("assignments", "update people set display=$1")).toThrow();
  expect(() => check("documents", "select * from revisions")).not.toThrow();
  for (const file of readdirSync(
    new URL("../apps/server/src/", import.meta.url),
  ).filter((x) => x.endsWith(".ts"))) {
    const name = file.slice(0, -3);
    const tree = ts.createSourceFile(
      file,
      readFileSync(
        new URL("../apps/server/src/" + file, import.meta.url),
        "utf8",
      ),
      ts.ScriptTarget.Latest,
      true,
    );
    function inspect(n: ts.Node) {
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
        const target = n.moduleSpecifier.text;
        if (name === "documents")
          expect(target).not.toMatch(/teaching|assignments|tasks|review/);
        if (target.includes("/repository"))
          throw Error("Use module API: " + target);
      }
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        n.expression.name.text === "query"
      ) {
        const sql = n.arguments[0]!;
        if (ts.isStringLiteralLike(sql)) check(name, sql.text);
        else if (name !== "db" && name !== "identity")
          throw Error("Review dynamic SQL in " + file);
      }
      ts.forEachChild(n, inspect);
    }
    inspect(tree);
  }
});
