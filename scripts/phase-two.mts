// Isolated integration lab. Never mount this launcher in the deployed server.
import assert from "node:assert/strict";
import { Pool } from "pg";
import { createApp } from "../apps/server/src/app.ts";
import { migrate, requireThat } from "../apps/server/src/db.ts";
import { fixture, requireTestDatabase } from "./server-fixture.mts";
import { scenarios } from "./client-scenarios.mts";
import sample from "../packages/contracts/examples/labor.json" with { type: "json" };

import { recovery } from "./recovery.mts";

export function localApi(url: string) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  return async (actor: string, path: string, body?: unknown, status = 200) => {
    const response = await fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: "Bearer " + actor,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
    });
    const value = await response.json();
    assert.equal(response.status, status, path + " " + (value.code ?? ""));
    return value;
  };
}

async function seed(pool: Pool, url: string) {
  await scenarios(pool, url);
  const call = localApi(url);
  // Link only the two synthetic fixture identities in a new local database.
  await pool.query("insert into wechat_issuer(app) values('lab')");
  await pool.query(
    "update people set wechat='lab:'||id where id in ('demo-student','other')",
  );
  const create = (actor: string, duty: string) => ({ actor, duty });
  const task = await call("teacher", "/tasks", {
    title: "劳务案 · 恢复核对",
    materials: [{ from: { document: sample } }],
    targets: [
      create("demo-student", "annotator"),
      create("reviewer", "reviewer"),
      create("reviewer2", "reviewer"),
    ],
  });
  const copies: string[] = [];
  for (const link of task.invitations) {
    const accepted = await call(
      link.actor,
      "/invitations/" + link.id + "/accept",
      {},
    );
    copies.push(accepted.assignments[0].id);
  }
  const copy = "/assignments/" + copies[0];
  const eight = await call("demo-student", copy + "/versions", {
    operationId: "phase-save-8",
    document: sample,
  });
  const receipt = await call("demo-student", copy + "/submissions", {
    operationId: "phase-submit-8",
    versionId: eight.document.versionId,
  });
  await call("demo-student", copy + "/versions", {
    operationId: "phase-save-9",
    document: eight.document,
  });
  const review = "/assignments/" + copies[1];
  const draft = await call("reviewer", review + "/versions", {
    operationId: "phase-review",
    document: sample,
  });
  const schedule = "/items/" + task.items[0] + "/schedule";
  await call("teacher", schedule, { action: "close", epoch: 0 });
  await call("reviewer", review + "/decisions", {
    epoch: 1,
    targets: [receipt.id],
    expectedFinal: null,
    version: draft.document.versionId,
    reason: "独立恢复演练",
  });
  await call("teacher", schedule, { action: "reopen", epoch: 2 });
  // A fresh pending task allows either client to start without replaying the completed cases.
  await call("teacher", "/tasks", {
    title: "劳务案 · 手机接收",
    materials: [{ from: { document: sample } }],
    targets: [
      create("demo-student", "annotator"),
      { duty: "annotator" },
      { duty: "annotator", restricted: true },
    ],
  });
}

async function verify(pool: Pool, url: string) {
  const call = localApi(url);
  const before = async () =>
    (
      await pool.query(`select
    (select count(*)::int from revisions) versions,
    (select count(*)::int from submissions) submissions,
    (select count(*)::int from decisions) decisions,
    (select count(*)::int from grades) grades,
    (select count(*)::int from operations) receipts,
    (select count(*)::int from notices) notices`)
    ).rows[0];
  const counts = await before();
  const receipt = await call("demo-student", "/operations/phase-submit-8");
  const path = "/assignments/" + receipt.assignmentId;
  const workspace = await call("demo-student", path);
  const saved = await call("demo-student", "/operations/phase-save-9");
  assert.equal(workspace.document.versionId, saved.document.versionId);
  assert.notEqual(workspace.document.versionId, receipt.versionId);
  assert.equal(workspace.assignment.submittedVersionId, receipt.versionId);
  assert.deepEqual(
    await call("demo-student", path + "/submissions", {
      operationId: "phase-submit-8",
      versionId: receipt.versionId,
    }),
    receipt,
  );
  await call("unrelated", path, undefined, 403);
  const row = (
    await pool.query(
      `select c.epoch,d.id,d.reviewed,d.result->>'versionId' as version
    from cases c join decisions d on d.id=c.current_final and d.item=c.id
    join assignments a on a.item=c.id join submissions s on s.copy=a.id and s.id=any(d.reviewed)
    join revisions r on r.id=s.version and r.copy=a.id
    where a.id=$1 and s.id=$2 and s.version=$3`,
      [receipt.assignmentId, receipt.id, receipt.versionId],
    )
  ).rows[0];
  assert.equal(row.epoch, 3);
  assert.deepEqual(row.reviewed, [receipt.id]);
  const practice = await call("other", "/operations/practice");
  const grade = (
    await pool.query(
      `select l.answer_ref,g.id from grades g join submissions s on s.id=g.submission
    join assignments a on a.id=s.copy join lessons l on l.item=a.item
    where s.id=$1 and g.report->>'answerRef'=l.answer_ref::text and g.report->>'workVersion'=s.version`,
      [practice.id],
    )
  ).rows[0];
  assert.ok(grade);
  assert.deepEqual(await before(), counts);
  const shares = await call("teacher", "/tasks/t1/invitations");
  console.log(
    JSON.stringify({
      counts,
      task: workspace.assignment.taskId,
      copy: receipt.assignmentId,
      operation: "phase-submit-8",
      v8: receipt.versionId,
      v9: workspace.document.versionId,
      final: row,
      grade,
      shares: shares.map((s: { id: string }) => s.id),
    }),
  );
}

const mode = process.argv[2];
const seedMode = mode === "--seed" || mode === "--seed-final";
assert.ok(
  ["--seed", "--verify", "--serve", "--seed-final", "--verify-final"].includes(
    mode ?? "",
  ),
  "Use --seed, --verify, --serve, --seed-final or --verify-final",
);
const pool = new Pool();
try {
  await requireTestDatabase(pool);
  assert.ok(
    !process.env.WECHAT_APP_SECRET &&
      !process.env.WECHAT_ACCESS_TOKEN &&
      !process.env.AI_API_KEY,
    "Remove all external credentials from the lab",
  );
  process.env.AI_ENABLED = "false";
  process.env.WECHAT_DEVICE_LOGIN = "isolated";
  if (seedMode) await fixture(pool);
  else {
    await migrate(pool);
    const lab = await pool.query("select 1 from wechat_issuer where app='lab'");
    assert.equal(
      lab.rowCount,
      1,
      "Start with --seed in a fresh local arg_test database",
    );
  }
  const app = await createApp(pool, {
    wechat: async (code) => {
      requireThat(
        code === "demo-code" || code === "other-code",
        401,
        "UNAUTHENTICATED",
      );
      return {
        app: "lab",
        openid: code === "demo-code" ? "demo-student" : "other",
      };
    },
  });
  try {
    await app.listen(mode === "--serve" ? 4311 : 0, "127.0.0.1");
    const url = await app.getUrl();
    if (mode === "--serve") {
      console.log("Isolated ARG fixture at " + url);
      await new Promise<void>((resolve) =>
        process.once("SIGINT", () => resolve()),
      );
    } else {
      if (seedMode) await seed(pool, url);
      if (mode === "--seed-final" || mode === "--verify-final")
        await recovery(pool, localApi(url), mode === "--seed-final");
      await verify(pool, url);
    }
  } finally {
    await app.close();
  }
} finally {
  await pool.end();
}
