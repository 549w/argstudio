// Run only through the guarded phase-two launcher. No scheduler or real providers.
import assert from "node:assert/strict";
import type { Pool } from "pg";
import type { localApi } from "./phase-two.mts";
import { deadlines, deliver } from "../apps/server/src/notifications.ts";
import sample from "../packages/contracts/examples/labor.json" with { type: "json" };

type Call = ReturnType<typeof localApi>;
const student = "demo-student",
  peer = "other",
  judge = "reviewer",
  teacher = "teacher";
const work = (copy: string) => "/assignments/" + copy;
const from = { document: sample };

async function open(call: Call, actor: string, invitation: string) {
  const accepted = await call(
    actor,
    "/invitations/" + invitation + "/accept",
    {},
  );
  return accepted.assignments[0].id as string;
}
async function prepare(call: Call, pool: Pool) {
  const task = await call(teacher, "/tasks", {
    title: "恢复 · 双人裁定",
    materials: [{ from }],
    targets: [student, peer, judge].map((actor) => ({
      actor,
      duty: actor === judge ? "reviewer" : "annotator",
    })),
  });
  const targets: string[] = [];
  for (const actor of [student, peer]) {
    const ticket = task.invitations.find(
      (i: { actor: string }) => i.actor === actor,
    );
    const path = work(await open(call, actor, ticket.id));
    const saved = await call(actor, path + "/versions", {
      operationId: "chain-save",
      document: actor === peer ? { ...sample, layout: {} } : sample,
    });
    const receipt = await call(actor, path + "/submissions", {
      operationId: "chain-submit",
      versionId: saved.document.versionId,
    });
    targets.push(receipt.id);
    await call(actor, path + "/versions", {
      operationId: "chain-later",
      document: saved.document,
    });
  }
  const review = work(
    await open(
      call,
      judge,
      task.invitations.find((i: { actor: string }) => i.actor === judge).id,
    ),
  );
  const item = task.items[0];
  await call(teacher, "/items/" + item + "/schedule", {
    action: "close",
    epoch: 0,
  });
  const draft = await call(judge, review + "/versions", {
    operationId: "chain-review",
    document: sample,
  });
  const decide = (
    epoch: number,
    expectedFinal: string | null,
    version: string,
  ) =>
    call(judge, review + "/decisions", {
      epoch,
      targets,
      expectedFinal,
      version,
      reason: "合成复核",
    });
  const first = await decide(1, null, draft.document.versionId);
  const answer = { item, decision: first.id };
  const exercise = await call(teacher, "/tasks", {
    title: "恢复 · 固定答案",
    materials: [{ from, answer }],
    teaching: { mode: "practice", grading: "rules", feedback: "manual" },
    targets: [{ actor: student, duty: "student" }],
  });
  const lesson = "/items/" + exercise.items[0];
  const path = work(await open(call, student, exercise.invitations[0].id));
  const practice = await call(student, path + "/submissions", {
    operationId: "chain-practice",
    versionId: sample.versionId,
  });
  const body = { submission: practice.id };
  await call(teacher, lesson + "/grade", { ...body, review: "核对初稿" });
  await call(student, path + "/feedback", body, 403);
  await call(teacher, lesson + "/release", {});
  assert.equal(
    (await call(student, path + "/feedback", body)).report.review,
    "核对初稿",
  );
  const revised = await call(judge, review + "/versions", {
    operationId: "chain-revision",
    document: { ...draft.document, layout: {} },
  });
  const last = await decide(2, first.id, revised.document.versionId);
  const fixed = await call(teacher, lesson + "/answer");
  assert.equal(
    (await call(student, path + "/feedback", body)).report.answerVersion,
    first.result.versionId,
  );
  await call(teacher, lesson + "/answer", {
    expected: fixed.answerRef,
    answer: { item, decision: last.id },
  });
  await call(student, path + "/feedback", body, 403);
  assert.equal(
    (await call(teacher, lesson + "/grades/" + practice.id)).grades.length,
    2,
  );
  await call(teacher, lesson + "/grade", body);
  await call(teacher, lesson + "/release", {});
  for (const decision of [first, last]) {
    const job = await call(teacher, "/exports", {
      format: "json",
      entries: [{ name: "裁定", source: { item, decision: decision.id } }],
    });
    const base = "/exports/" + job.id;
    await call(teacher, base + "/build", {});
    const file = await call(teacher, base + "/download", {});
    assert.deepEqual(
      JSON.parse(Buffer.from(file.base64, "base64").toString()),
      decision.result,
    );
  }
  const deadline = new Date(Date.now() + 12 * 3600000).toISOString();
  for (const label of ["A", "B", "撤销"]) {
    const t = await call(teacher, "/tasks", {
      title: "恢复 · " + label,
      materials: [{ from, deadline }],
      targets: [{ actor: student, duty: "annotator" }],
    });
    const copy = await open(call, student, t.invitations[0].id);
    if (label === "A")
      await call(student, "/subscriptions", {
        allowed: true,
        deadline: { assignmentId: copy, epoch: 0, templateId: "fixture-id" },
      });
    if (label === "撤销")
      await call(teacher, "/items/" + t.items[0] + "/revoke", {
        actor: student,
      });
  }
  await deadlines(pool);
  let attempts = 0;
  assert.equal(
    await deliver(pool, async (msg) => {
      attempts++;
      return msg.title === "恢复 · A";
    }),
    true,
  );
  assert.equal(attempts, 1);
}

async function counts(pool: Pool) {
  return (
    await pool.query(`select (select count(*)::int from revisions) versions,
 (select count(*)::int from submissions) submissions,(select count(*)::int from operations) receipts,
 (select count(*)::int from decisions) decisions,(select count(*)::int from grades) grades,
 (select count(*)::int from exports) exports,(select count(*)::int from downloads) downloads,
 (select count(*)::int from notices) notices,(select count(*)::int from deadline_grants) grants`)
  ).rows[0];
}

export async function recovery(pool: Pool, call: Call, seed: boolean) {
  Object.assign(process.env, {
    WECHAT_APP_ID: "lab",
    WECHAT_TEMPLATE_ID: "fixture-id",
    WECHAT_TEMPLATE_FIELD: "thing1",
    WECHAT_ACCESS_TOKEN: "synthetic-only",
    WECHAT_TOKEN_AUTO: "off",
  });
  if (seed) await prepare(call, pool);
  const initial = await counts(pool);
  const receipts = [];
  const mobile = await call(student, "/sessions/wechat", { code: "demo-code" });
  const other = await call(peer, "/sessions/wechat", { code: "other-code" });
  assert.equal(mobile.id, student);
  assert.equal(other.id, peer);
  for (const { token } of [mobile, other]) {
    const receipt = await call(token, "/operations/chain-submit");
    const path = work(receipt.assignmentId);
    const latest = await call(token, path);
    const later = await call(token, "/operations/chain-later");
    assert.equal(latest.assignment.submittedVersionId, receipt.versionId);
    assert.equal(latest.document.versionId, later.document.versionId);
    assert.notEqual(receipt.versionId, latest.document.versionId);
    const submit = (versionId: string, status = 200) =>
      call(
        token,
        path + "/submissions",
        { operationId: "chain-submit", versionId },
        status,
      );
    assert.deepEqual(await submit(receipt.versionId), receipt);
    assert.equal(
      (await submit(latest.document.versionId, 409)).code,
      "OPERATION_CONFLICT",
    );
    receipts.push({ ...receipt, later: latest.document.versionId });
  }
  const review = await call(judge, "/operations/chain-review");
  const comparison = await call(
    judge,
    work(review.assignment.id) + "/comparison",
  );
  const [first, last] = comparison.decisions;
  assert.equal(comparison.decisions.length, 2);
  assert.equal(last.previous, first.id);
  assert.equal(comparison.current, last.id);
  const exports = [];
  for (const decision of comparison.decisions) {
    assert.deepEqual(
      [...decision.reviewed].sort(),
      receipts.map((r) => r.id).sort(),
    );
    const job = (
      await pool.query(
        "select id from exports where manifest->'entries'->0->'source'->>'decision'=$1 and state='ready'",
        [decision.id],
      )
    ).rows;
    assert.equal(job.length, 1);
    // Read persisted bytes without creating another download history entry.
    const file = (
      await pool.query("select payload from exports where id=$1", [job[0].id])
    ).rows[0];
    assert.deepEqual(JSON.parse(file.payload.toString()), decision.result);
    exports.push({
      job: job[0].id,
      decision: decision.id,
      version: decision.result.versionId,
    });
  }
  const sub = await call(mobile.token, "/operations/chain-practice");
  const practice = work(sub.assignmentId);
  const item = (await call(mobile.token, practice)).assignment.taskDocumentId;
  const grades = "/items/" + item + "/grades/" + sub.id;
  await call(mobile.token, grades, undefined, 403);
  await call(other.token, practice + "/feedback", { submission: sub.id }, 403);
  const history = await call(teacher, grades);
  const published = await call(mobile.token, practice + "/feedback", {
    submission: sub.id,
  });
  assert.deepEqual(published.answer, last.result);
  assert.deepEqual(
    history.grades.map(
      (g: { report: { answerVersion: string } }) => g.report.answerVersion,
    ),
    [first.result.versionId, first.result.versionId, last.result.versionId],
  );
  const [original, reviewed, regraded] = history.grades;
  assert.equal(reviewed.report.review, "核对初稿");
  assert.equal(original.report.answerRef, reviewed.report.answerRef);
  assert.notEqual(reviewed.report.answerRef, regraded.report.answerRef);
  assert.equal(published.report.answerRef, regraded.report.answerRef);
  const revoked = (
    await pool.query(
      "select a.id from assignments a join cases c on c.id=a.item join tasks t on t.id=c.task where not a.active and t.title='恢复 · 撤销'",
    )
  ).rows;
  assert.equal(revoked.length, 1);
  const old = work(revoked[0].id);
  await call(mobile.token, old, undefined, 403);
  await call(
    mobile.token,
    old + "/versions",
    { operationId: "denied-save", document: sample },
    403,
  );
  await call(
    mobile.token,
    old + "/submissions",
    { operationId: "denied-submit", versionId: sample.versionId },
    403,
  );
  const due = (
    await pool.query(`select t.title,n.copy,n.id,n.due_epoch,n.delivery,n.attempts,g.template,g.epoch
 from notices n join tasks t on t.id=n.task left join deadline_grants g on g.copy=n.copy and g.actor=n.actor
 join assignments a on a.id=n.copy join cases c on c.id=a.item
 where n.kind='due' and t.title in ('恢复 · A','恢复 · B') and c.deadline>now() order by t.title`)
  ).rows;
  assert.deepEqual(
    due.map((n) => [
      n.title,
      n.due_epoch,
      n.delivery,
      n.attempts,
      n.template,
      n.epoch,
    ]),
    [
      ["恢复 · A", 0, "sent", 1, "fixture-id", 0],
      ["恢复 · B", 0, "pending", 0, null, null],
    ],
  );
  for (const n of due)
    assert.equal(
      (await call(mobile.token, "/notifications/" + n.id)).assignmentId,
      n.copy,
    );
  let attempts = 0;
  assert.equal(
    await deliver(pool, async () => {
      attempts++;
      return true;
    }),
    false,
  );
  assert.equal(attempts, 0);
  assert.deepEqual(await counts(pool), initial);
  for (const { token } of [mobile, other])
    await call(token, "/sessions/logout", {});
  console.log(
    JSON.stringify({
      counts: initial,
      receipts,
      exports,
      submission: sub.id,
      grades: history.grades.map(
        (g: { id: string; report: { answerRef: string } }) => [
          g.id,
          g.report.answerRef,
        ],
      ),
      revoked: revoked[0].id,
      due,
    }),
  );
}
