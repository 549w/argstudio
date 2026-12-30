// Local integration data only. The CLI creates an isolated loopback Nest listener;
// test callers use the same routine against a fresh, guarded fixture schema.
import { strict as assert } from "node:assert";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { fixture, requireTestDatabase } from "./server-fixture.mts";
import { createApp } from "../apps/server/src/app.ts";
import { transaction } from "../apps/server/src/db.ts";
import sample from "../packages/contracts/examples/labor.json" with { type: "json" };

async function addTasks(pool: Pool, url: string) {
  await requireTestDatabase(pool);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  await transaction(pool, async (db) => {
    // Stable invitation paths match the Mock. No pre-created submissions or assignments.
    await db.query(`insert into tasks(id,title,owner_id,workflow,teaching,notation)
      select x,title,owner_id,workflow,teaching,notation from tasks cross join unnest(array['t2','t3','t4']) x where id='t1';
      insert into cases(id,task,question,stage,closed)
      select x,y,question,stage,y='t4' from cases cross join
        (values ('td2','t2'),('part0','t3'),('part1','t3'),('td4','t4')) more(x,y) where id='td1';
      insert into invitations(id,item,task,actor,sender,duty,expires,restricted)
      select x,y,t,case when x='restricted' then null else 'demo-student' end,
        'teacher','annotator',now()+interval '1 day',x='restricted' from
       (values ('group',null,'t2'),('multi',null,'t3'),('closed','td4','t4'),('restricted','td1','t1')) links(x,y,t)`);
  });
}

function record(url: string) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const trace: Record<
    string,
    {
      actor: string;
      path: string;
      method: string;
      body?: unknown;
      status: number;
      response: unknown;
    }
  > = {};
  const student = "demo-student";
  async function call(
    key: string,
    actor: string,
    path: string,
    body?: unknown,
    status = 200,
  ) {
    const method = body === undefined ? "GET" : "POST";
    const res = await fetch(url + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + actor,
      },
      body: JSON.stringify(body),
      redirect: "error",
    });
    const response = await res.json();
    assert.equal(res.status, status, key + " " + path + " " + response?.code);
    if (key) trace[key] = { actor, path, method, body, status, response };
    return response;
  }
  return { call, trace, student };
}

// A fresh task avoids the server's intentional reuse of an existing targeted
// invitation. Never reset a previous acceptance or downgrade a restricted link.
export async function pendingInvitation(
  pool: Pool,
  url: string,
  restricted = false,
) {
  await requireTestDatabase(pool);
  const { call, student, trace } = record(url);
  await call("", student, "/me");
  const created = await call("", "teacher", "/tasks", {
    title: restricted ? "首页待接受（受限）" : "首页待接受",
    materials: [{ from: { document: sample } }],
    targets: [{ actor: student, duty: "annotator", restricted }],
  });
  const id = created.invitations[0].id;
  const rows = await call("", student, "/invitations");
  const entry = rows.find((row: { id: string }) => row.id === id);
  assert.equal(entry?.task, created.id);
  assert.equal(entry?.restricted, restricted);
  await call("preview", student, "/invitations/" + id);
  return {
    entry,
    preview: trace.preview!.response,
    revoke: {
      actor: "teacher",
      method: "POST",
      path: "/invitations/" + id + "/revoke",
      body: {},
    },
  };
}

export async function scenarios(pool: Pool, url: string) {
  await addTasks(pool, url);
  const { call, student, trace } = record(url);
  const accept = (id: string) => "/invitations/" + id + "/accept";
  await call("expiredSession", "expired-session", "/me", undefined, 401);
  await call("me", student, "/me");
  await call("pending", student, "/invitations");
  await call("wrongActor", "other", accept("demo"), {}, 403);
  await call("expired", student, accept("expired"), {}, 410);
  await call("closed", student, accept("closed"), {}, 409);
  await call("restricted", student, "/invitations/restricted");
  await call("unavailable", student, accept("restricted"), {}, 503);
  const single = await call("single", student, accept("demo"), {});
  assert.deepEqual(await call("retry", student, accept("demo"), {}), single);
  assert.equal(single.assignments[0].id, "a1");
  await call("waiting", student, accept("group"), {});
  await call("beforeAllocation", student, accept("multi"), {});
  await call("allocate", "teacher", "/tasks/t3/allocations", {
    items: ["part0", "part1"],
    participants: [{ invitation: "multi", actor: student }],
  });
  const multiple = await call("multi", student, "/invitations/multi");
  assert.equal(multiple.assignments.length, 2);
  assert.deepEqual(
    await call("recover", student, accept("multi"), {}),
    multiple,
  );
  await call("tasks", student, "/tasks");
  await call("assignments", student, "/assignments");
  await call("newIdentity", "other", "/invitations/multi", undefined, 403);
  await call("wrongActorNamed", "other", accept("multi"), {}, 403);
  await call(
    "isolated",
    "other",
    "/assignments/" + multiple.assignments[0].id,
    undefined,
    403,
  );
  const doc = {
    ...sample,
    source: {
      revisionId: "text-01",
      text: "甲应还款。",
      reasoningSpan: [0, 5],
    },
    metadata: { kind: "练习" },
    annotations: [{ id: "p1", span: [0, 5], label: "SM" }],
    relations: [],
    layout: {},
  };
  const from = { document: doc };
  const task = await call("", "teacher", "/tasks", {
    title: "裁定联调",
    materials: [{ from }],
    targets: [
      { duty: "annotator", actor: "other" },
      { duty: "reviewer", actor: "reviewer" },
    ],
  });
  async function open(actor: string, invitation: string) {
    const result = await call("", actor, accept(invitation), {});
    return "/assignments/" + result.assignments[0].id;
  }
  const ticket = (actor: string) =>
    task.invitations.find((i: { actor: string }) => i.actor === actor).id;
  const work = await open("other", ticket("other"));
  const review = await open("reviewer", ticket("reviewer"));
  const saved = await call("", "other", work + "/versions", {
    operationId: "save",
    document: {
      ...doc,
      annotations: [{ id: "p1", span: [0, 5], label: "SF" }],
    },
  });
  const sub = await call("submission", "other", work + "/submissions", {
    operationId: "submit",
    versionId: saved.document.versionId,
  });
  const targets = [sub.id];
  await call("review", "reviewer", review + "/reviews", {
    targets,
    category: "label",
    reason: "内部复核",
    feedback: "请核对标签",
    outcome: "disputed",
    anchors: [{ submission: sub.id, element: "p1" }],
  });
  await call("source", "reviewer", review + "/review-sources/" + sub.id);
  await call(
    "denied",
    "other",
    review + "/review-sources/" + sub.id,
    undefined,
    403,
  );
  await call("workflow", "other", work + "/workflow");
  const lesson = await call("", "teacher", "/tasks", {
    title: "学情联调",
    teaching: { feedback: "manual", record: true },
    materials: [{ from }],
    targets: [{ actor: "other", duty: "annotator" }],
  });
  const exercise = await open("other", lesson.invitations[0].id);
  await call("practice", "other", exercise + "/submissions", {
    operationId: "practice",
    versionId: doc.versionId,
  });
  const query = { actor: "other", metadata: { kind: "练习" } };
  const path = "/tasks/" + lesson.id + "/learning/query";
  await call("learning", "teacher", path, query);
  await call("private", "other", path, query, 403);
  return trace;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const mode = process.argv[2];
  if (
    process.argv.length > 3 ||
    (mode !== undefined && mode !== "--pending" && mode !== "--restricted")
  )
    throw Error(
      "Usage: node scripts/client-scenarios.mts [--pending | --restricted]",
    );
  const pool = new Pool();
  try {
    if (!mode) await fixture(pool);
    else await requireTestDatabase(pool);
    const app = await createApp(pool);
    try {
      await app.listen(0, "127.0.0.1");
      const url = await app.getUrl();
      const result = mode
        ? await pendingInvitation(pool, url, mode === "--restricted")
        : await scenarios(pool, url);
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await app.close();
    }
  } finally {
    await pool.end();
  }
}
