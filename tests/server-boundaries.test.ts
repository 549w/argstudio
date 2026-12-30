import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";
import ts from "typescript";

// Explicit repository capabilities. Joining a table never grants write access.
const write: Record<string, string> = {
  db: "migrations",
  rosters: "rosters",
  identity: "sessions people wechat_issuer",
  "device-login": "device_logins",
  documents:
    "library revisions notations library_writes notation_versions document_creates",
  access: "cases notices",
  tasks:
    "tasks cases invitations assignments lessons acceptances task_managers task_reviewers lesson_policy_history",
  invitations:
    "invitations task_reviewers acceptances allocations assignments private_activities share_codes",
  assignments:
    "assignments submissions operations notices subscriptions deadline_grants revisions",
  review: "decisions cases reviews revisions assignments",
  teaching: "grades lessons events lesson_policy_history",
  exchange: "downloads exports",
  notifications: "cases notices subscriptions",
  noticeModel: "notices",
  uploads: "uploads",
  autofinal: "decisions cases notices",
  profile: "people oauth_grants oauth_tokens oauth_codes agent_confirmations",
  oauth:
    "oauth_clients oauth_grants oauth_codes oauth_tokens agent_confirmations agent_previews",
  sensitiveActions: "agent_confirmations library",
  agentBatches: "agent_batches library assignments events",
  agentTools:
    "agent_batches agent_confirmations agent_operations agent_previews assignments document_creates events lessons library",
};
const read: Record<string, string> = {
  rosters: "tasks student_progress acceptances invitations",
  documents: "delegations",
  uploads: "delegations",
  invitations:
    "tasks people cases wechat_issuer share_codes task_managers task_reviewers",
  "private-message": "sessions private_activities",
  lessonProgress: "lessons cases assignments submissions grades",
  "device-login": "sessions people wechat_issuer",
  access:
    "tasks people invitations assignments submissions allocations task_reviewers",
  assignments: "tasks people cases invitations acceptances visible_notices",
  tasks: "people decisions",
  review: "submissions tasks",
  teaching:
    "assignments submissions revisions cases tasks invitations acceptances student_progress lesson_policy_history",
  exchange: "assignments decisions notations",
  notifications:
    "people tasks assignments cases invitations visible_notices deadline_grants submissions",
  autofinal: "cases tasks submissions assignments revisions decisions",
  profile: "people oauth_clients oauth_grants agent_confirmations",
  members:
    "tasks task_managers task_reviewers acceptances invitations assignments cases people submissions decisions reviews revisions accessible_tasks task_members activities visible_people latest",
  mcp: "oauth_clients",
  agentTools:
    "people library revisions acceptances assignments cases events invitations lessons notations tasks agent_previews agent_batches agent_confirmations agent_operations oauth_clients",
  effectiveSubmissions: "submissions assignments revisions people",
  noticeModel:
    "people tasks assignments cases submissions decisions reviews task_reviewers task_managers acceptances invitations visible_notices",
  sensitiveActions:
    "oauth_clients oauth_grants cases people lessons submissions assignments grades library agent_confirmations",
  agentBatches:
    "agent_batches oauth_clients revisions library assignments lessons events cases tasks lesson_policy_history",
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
    check("invitations", "insert into notices values(...)"),
  ).toThrow();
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
        else if (
          ts.isConditionalExpression(sql) &&
          ts.isStringLiteralLike(sql.whenTrue) &&
          ts.isStringLiteralLike(sql.whenFalse)
        ) {
          check(name, sql.whenTrue.text);
          check(name, sql.whenFalse.text);
        } else if (name !== "db" && name !== "identity")
          throw Error("Review dynamic SQL in " + file);
      }
      ts.forEachChild(n, inspect);
    }
    inspect(tree);
  }
});
