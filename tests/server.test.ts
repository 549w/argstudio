import { deadlines, deliver } from "../apps/server/src/notifications.ts";
import Ajv from "ajv/dist/2020.js";
import api from "../packages/contracts/openapi.json";
import schema from "../packages/contracts/document.schema.json";
import { routes } from "../apps/server/src/routes.ts";
const contract = new Ajv({ strict: false, validateFormats: false })
  .addSchema(schema, "document.schema.json")
  .addSchema(api, "arg");
function assertPayload(
  path: string,
  verb: string,
  status: number,
  data: unknown,
) {
  const route = routes.find(
    (r) =>
      r.method === verb &&
      new RegExp("^" + r.path.replace(/:\w+/g, "[^/]+") + "$").test(path),
  );
  if (!route) throw Error(path);
  const key = route.path.replace(/:(\w+)/g, "{$1}").replaceAll("/", "~1");
  const ref =
    "arg#/paths/" +
    key +
    "/" +
    verb +
    "/responses/" +
    (status === 200 ? "200" : "default") +
    "/content/application~1json/schema";
  const check = contract.getSchema(ref) ?? contract.compile({ $ref: ref });
  expect(check(data), path + " " + JSON.stringify(check.errors)).toBe(true);
}
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { test, expect } from "vitest";
import { fixture } from "../scripts/server-fixture.mts";
import { createApp } from "../apps/server/src/app.ts";
import { handoff } from "./handoff.ts";
import sample from "../packages/contracts/examples/labor.json";
const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");
async function setup() {
  const schema = "arg_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  if (
    process.env.PGDATABASE !== "arg_test" ||
    (await pool.query("select current_database() db")).rows[0].db !== "arg_test"
  )
    throw Error("arg_test only");
  await pool.query("create schema " + schema);
  const app = await createApp(pool);
  await fixture(pool);
  await app.listen(0, "127.0.0.1");
  const url = await app.getUrl();
  const call = async (
    path: string,
    user = "teacher",
    body?: unknown,
    status: number | number[] = 200,
  ) => {
    const res = await fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: "Bearer " + user,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    assertPayload(path, body === undefined ? "get" : "post", res.status, data);
    if (Array.isArray(status)) {
      expect(status, path).toContain(res.status);
      return res.status;
    }
    expect(res.status, path + " " + JSON.stringify(data).slice(0, 200)).toBe(
      status,
    );
    return data;
  };
  return {
    call,
    pool,
    url,
    close: async () => {
      await app.close();
      await pool.query("drop schema " + schema + " cascade");
      await pool.end();
    },
  };
}
pg("same handoff contract on Nest + PostgreSQL", async ({ onTestFinished }) => {
  const { url, close } = await setup();
  onTestFinished(close);
  await handoff(url);
});
pg(
  "two connections race one save, sessions and receipts survive retries only for their actor",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const user = "demo-student";
    await call("/invitations/demo/accept", user, {});
    const write = (operationId: string) =>
      call(
        "/assignments/a1/versions",
        user,
        { operationId, document: sample },
        [200, 409],
      );
    expect((await Promise.all([write("one"), write("two")])).sort()).toEqual([
      200, 409,
    ]);
    expect(
      (await pool.query("select count(*)::int n from revisions")).rows[0].n,
    ).toBe(2);
    await call("/assignments/a1", "other", undefined, 403);
    await call("/sessions/logout", user, {});
    await call("/me", user, undefined, 401);
  },
);

type Call = Awaited<ReturnType<typeof setup>>["call"];
async function publish(
  call: Call,
  options: Record<string, unknown> = {},
  actors = ["demo-student", "reviewer", "reviewer2"],
) {
  const result = await call("/tasks", "teacher", {
    title: "劳务案",
    materials: [
      {
        from: { document: sample },
        ...(options.teaching ? { answer: { document: sample } } : {}),
      },
    ],
    targets: actors.map((actor) => ({
      actor,
      duty: actor.startsWith("reviewer")
        ? "reviewer"
        : options.teaching
          ? "student"
          : "annotator",
    })),
    ...options,
  });
  const paths: string[] = [];
  for (const { id, actor } of result.invitations) {
    const a = await call("/invitations/" + id + "/accept", actor, {});
    paths.push("/assignments/" + a.id);
  }
  return { result, paths, item: "/items/" + result.items[0] };
}
pg(
  "two reviewers cannot both commit the same decision and a correction preserves the old one",
  async ({ onTestFinished }) => {
    const { call, pool, close } = await setup();
    onTestFinished(close);
    const { paths, item } = await publish(call);
    const [student, first, second] = paths;
    const submit = { operationId: "first", versionId: sample.versionId };
    const receipt = await call(
      student + "/submissions",
      "demo-student",
      submit,
    );
    const versions: string[] = [];
    for (const [path, user] of [
      [first, "reviewer"],
      [second, "reviewer2"],
    ] as const) {
      const saved = await call(path + "/versions", user, {
        operationId: "draft",
        document: sample,
      });
      versions.push(saved.document.versionId);
    }
    const schedule = item + "/schedule";
    await call(schedule, "teacher", { action: "close", epoch: 0 });
    expect(
      await call(student + "/submissions", "demo-student", submit),
    ).toEqual(receipt);
    await call(
      student + "/submissions",
      "demo-student",
      { ...submit, operationId: "late" },
      409,
    );
    const decide = {
      epoch: 1,
      targets: [receipt.id],
      expectedFinal: null,
      reason: "review",
    };
    const statuses = await Promise.all(
      [first, second].map((path, i) =>
        call(
          path + "/decisions",
          i ? "reviewer2" : "reviewer",
          { ...decide, version: versions[i] },
          [200, 409],
        ),
      ),
    );
    expect(statuses.sort()).toEqual([200, 409]);
    const state = await call(first + "/comparison", "reviewer");
    expect(state.decisions).toHaveLength(1);
    await call(first + "/decisions", "reviewer", {
      ...decide,
      epoch: 2,
      expectedFinal: state.current,
      version: versions[0],
    });
    expect(
      (await pool.query("select count(*)::int n from decisions")).rows[0].n,
    ).toBe(2);
    await call(schedule, "teacher", { action: "reopen", epoch: 3 });
    await call(schedule, "teacher", { action: "close", epoch: 1 }, 409);
  },
);
pg(
  "revocation and delivery serialize; replay cannot bypass permission",
  async ({ onTestFinished }) => {
    const { call, pool, close } = await setup();
    onTestFinished(close);
    const { paths, item, result } = await publish(call, {}, ["other"]);
    const b = { operationId: "race", versionId: sample.versionId };
    const path = paths[0] + "/submissions";
    const [status] = await Promise.all([
      call(path, "other", b, [200, 403]),
      call(item + "/revoke", "teacher", { actor: "other" }),
    ]);
    expect(
      (await pool.query("select count(*)::int n from submissions")).rows[0].n,
    ).toBe(status === 200 ? 1 : 0);
    await call(path, "other", b, 403);
    await call(
      "/invitations/" + result.invitations[0].id + "/accept",
      "other",
      {},
      410,
    );
  },
);
pg(
  "cut alignment starts fresh; an old cut version is not an annotation submission",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const { paths, item } = await publish(call, { workflow: true }, [
      "demo-student",
      "other",
      "reviewer",
    ]);
    for (const [i, u] of ["demo-student", "other", "reviewer"].entries()) {
      const d = await call(paths[i] + "/versions", u, {
        operationId: "draft",
        document: sample,
      });
      if (i < 2)
        await call(paths[i] + "/submissions", u, {
          operationId: "cut",
          versionId: d.document.versionId,
        });
    }
    await call(item + "/schedule", "teacher", { epoch: 0, action: "close" });
    const state = await call(paths[2] + "/comparison", "reviewer");
    expect(state.agreement[0].ratio).toBe(1);
    await call(paths[2] + "/decisions", "reviewer", {
      version: (await call(paths[2]!, "reviewer")).document.versionId,
      epoch: 1,
      expectedFinal: null,
      targets: state.rows.map((x: { id: string }) => x.id),
      reason: "align",
    });
    const next = await call(paths[0]!, "demo-student");
    expect(next.document.relations).toEqual([]);
    expect(next.document.annotations[0].label).toBeNull();
    await call(
      paths[0] + "/submissions",
      "demo-student",
      { operationId: "new", versionId: sample.versionId },
      409,
    );
  },
);

pg(
  "manual release protects the answer across reads, retries and replay; collection can be stopped",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const teaching = { mode: "practice", feedback: "manual", grading: "rules" };
    const student = "other";
    const { paths, item, result } = await publish(call, { teaching }, [
      student,
    ]);
    const path = paths[0]!;
    const work = await call(path, student);
    expect(work.document.annotations).toEqual([]);
    const submit = await call(path + "/submissions", student, {
      operationId: "op",
      versionId: sample.versionId,
    });
    const request = { submission: submit.id };
    for (const url of [
      path,
      path + "/history",
      path + "/policy",
      "/operations/op",
      "/assignments",
      "/notifications",
      "/documents",
      "/tasks",
    ])
      expect(JSON.stringify(await call(url, student))).not.toContain("r201");
    await call(path + "/feedback", student, request, 403);
    await call(item + "/grades/" + submit.id, student, undefined, 403);
    await call("/tasks/" + result.id + "/learning", student, undefined, 403);
    await call(path + "/suggestions", student, {}, 403);
    const events = [
      {
        seq: 2,
        atMs: 4,
        action: { kind: "edit", version: sample.versionId, changes: {} },
      },
    ];
    await call(path + "/events", student, { events });
    const replay = item + "/replay/" + work.assignment.id;
    await call(replay, student, undefined, 403);
    expect((await call(replay)).gaps).toEqual([[1, 1]]);
    await call(item + "/policy", "teacher", { ...teaching, record: false });
    await call(path + "/events", student, { events }, 403);
    expect(
      (await pool.query("select count(*)::int n from events")).rows[0].n,
    ).toBe(1);
    await call(item + "/grade", "teacher", {
      ...request,
      review: "please check anchors",
    });
    expect((await call(item + "/grades/" + submit.id)).grades).toHaveLength(2);
    await call(item + "/release", "teacher", {});
    const feedback = await call(path + "/feedback", student, request);
    expect(feedback.answer).toEqual(sample);
    expect(feedback.report.review).toBe("please check anchors");
    await call(item + "/answer", "teacher", {
      expected: sample.versionId,
      answer: { document: { ...sample, versionId: "next" } },
    });
    await call(item + "/release", "teacher", {});
    expect(
      (await call(path + "/feedback", student, request)).answer.versionId,
    ).toBe(sample.versionId);
    await call(item + "/grade", "teacher", request);
    expect(
      (await call(path + "/feedback", student, request)).answer.versionId,
    ).toBe("next");
    expect((await call("/tasks/" + result.id + "/learning"))[0].graded).toBe(1);
  },
);
pg(
  "live and submitted policies remain independent of paused AI",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const env = process.env.AI_ENABLED;
    process.env.AI_ENABLED = "false";
    onTestFinished(() => {
      if (env) process.env.AI_ENABLED = env;
      else delete process.env.AI_ENABLED;
    });
    const t = {
      mode: "practice",
      feedback: "live",
      grading: "rules",
      studentAI: true,
    };
    const { paths, item } = await publish(call, { teaching: t }, ["other"]);
    const path = paths[0]!;
    expect((await call(path + "/feedback", "other", {})).answer).toEqual(
      sample,
    );
    await call(item + "/policy", "teacher", { ...t, feedback: "submitted" });
    await call(path + "/feedback", "other", {}, 403);
    await call(path + "/suggestions", "other", {}, 503);
    const save = await call(path + "/versions", "other", {
      operationId: "s",
      document: sample,
    });
    const sub = await call(path + "/submissions", "other", {
      operationId: "submit",
      versionId: save.document.versionId,
    });
    const { report } = await call(path + "/feedback", "other", {
      submission: sub.id,
    });
    expect(report.differences.relations.matched).toHaveLength(
      sample.relations.length,
    );
  },
);
pg(
  "membership revocation blocks cloud access while retained copies survive",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const org = await call("/spaces", "teacher", { title: "Org" });
    const space = "/spaces/" + org.id;
    const inv = await call(space + "/invites", "teacher", { actor: "other" });
    await call("/joins/" + inv.code, "other", {});
    const { paths } = await publish(call, { space: org.id }, ["other"]);
    const own = await call(paths[0] + "/save-as", "other", {
      version: sample.versionId,
    });
    const rights = { invite: false, edit: false, create: false };
    const actor = space + "/members/other";
    await call(actor, "teacher", { rights, active: true, admin: false });
    await call("/documents", "other", { space: org.id, document: sample }, 403);
    await call(actor, "teacher", { rights, active: false, admin: false });
    await call(paths[0]!, "other", undefined, 403);
    expect(await call("/assignments", "other")).toEqual([]);
    expect(
      (await call("/documents/" + own.documentId, "other")).document,
    ).toEqual(own);
  },
);

pg(
  "JSON and ZIP round trips preserve nested links; draft holes and revoked downloads fail",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const before = process.env.GUIDE_DIR;
    const dir = await mkdtemp(join(tmpdir(), "arg-guide-"));
    onTestFinished(async () => {
      if (before) process.env.GUIDE_DIR = before;
      else delete process.env.GUIDE_DIR;
      await rm(dir, { recursive: true, force: true });
    });
    process.env.GUIDE_DIR = dir;
    await writeFile(join(dir, "1.2.json"), JSON.stringify(sample.notation));
    await writeFile(join(dir, "1.2.docx"), "test-only guide fixture");
    const { paths, item } = await publish(call, {}, ["other"]);
    const path = paths[0]!;
    const uploaded = await call(path + "/versions", "other", {
      operationId: "edit",
      document: sample,
    });
    const source = {
      assignment: uploaded.assignment.id,
      version: uploaded.document.versionId,
    };
    const entries = [{ name: "劳务", source }];
    for (const format of ["json", "zip"]) {
      const job = await call("/exports", "other", { format, entries });
      const link = "/exports/" + job.id;
      await call(link + "/build", "other", {});
      await call(link + "/download", "teacher", {}, 403);
      const result = await call(link + "/download", "other", {});
      const body =
        format === "json"
          ? {
              document: JSON.parse(
                Buffer.from(result.base64, "base64").toString(),
              ),
            }
          : { zip: result.base64 };
      const [copy] = await call("/imports", "other", body);
      expect(copy).toEqual({
        ...uploaded.document,
        documentId: copy.documentId,
        versionId: copy.versionId,
      });
      expect(copy.documentId).not.toBe(sample.documentId);
      expect((await call(link, "other")).downloads).toHaveLength(1);
      if (format === "zip") {
        await call(item + "/revoke", "teacher", { actor: "other" });
        await call(link + "/download", "other", {}, 403);
      }
    }
    const broken = structuredClone(sample);
    broken.relations[0]!.args.length = 1;
    const bad = await call("/documents", "teacher", { document: broken });
    await call(
      "/exports",
      "teacher",
      {
        format: "json",
        entries: [
          {
            name: "bad",
            source: { library: bad.documentId, version: bad.versionId },
          },
        ],
      },
      422,
    );
    await call("/imports", "teacher", { zip: "YWJj" }, 400);
  },
  15000,
);

pg(
  "private uploads never grant library access; deadline polling and delivery are idempotent",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const old = process.env.WECHAT_APP_ID;
    process.env.WECHAT_APP_ID = "mock";
    onTestFinished(() => {
      if (old) process.env.WECHAT_APP_ID = old;
      else delete process.env.WECHAT_APP_ID;
    });
    const files = [
      { name: "案情.txt", base64: Buffer.from("示例").toString("base64") },
    ];
    const [key] = await call("/uploads", "teacher", { files });
    await call("/uploads/" + key.id, "other", undefined, 403);
    expect(await call("/uploads/" + key.id)).toEqual(files[0]);
    const { item, paths, result } = await publish(call, {}, ["other"]);
    const d = new Date(Date.now() + 60000).toISOString();
    await call(item + "/schedule", "teacher", {
      action: "reschedule",
      epoch: 0,
      deadline: d,
    });
    await deadlines(pool);
    await deadlines(pool);
    expect(
      (await pool.query("select id from notices where kind='due'")).rowCount,
    ).toBe(1);
    await pool.query("update people set wechat='mock:person' where id='other'");
    expect(await deliver(pool, async () => true)).toBe(false);
    await call("/subscriptions", "other", { allowed: true });
    const adapter = async () => false;
    expect(await deliver(pool, adapter)).toBe(true);
    expect(
      (await pool.query("select id from notices where attempts=1")).rowCount,
    ).toBe(1);
    await pool.query(
      "update cases set deadline=now()-interval '1 minute' where id=$1",
      [result.items[0]],
    );
    await deadlines(pool);
    await call(
      paths[0] + "/submissions",
      "other",
      { operationId: "late", versionId: sample.versionId },
      409,
    );
    expect((await call(paths[0]!, "other")).assignment.closed).toBe(true);
  },
);

pg(
  "space governance can change scheduling but never inherits teacher access",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const org = await call("/spaces", "other", { title: "Research" });
    const url = "/spaces/" + org.id;
    const invitation = await call(url + "/invites", "other", {
      actor: "teacher",
    });
    await call("/joins/" + invitation.code, "teacher", {});
    await call(url + "/defaults", "other", {
      edit: false,
      invite: true,
      create: true,
    });
    await call(
      "/documents",
      "teacher",
      { space: org.id, document: sample },
      403,
    );
    const teaching = { mode: "practice", grading: "rules", feedback: "manual" };
    const { item, result } = await publish(call, { space: org.id, teaching }, [
      "other",
    ]);
    await call(item + "/schedule", "other", { epoch: 0, action: "close" });
    await call("/tasks/" + result.id + "/owner", "other", { actor: "other" });
    await call(item + "/release", "other", {}, 403);
    await call(item + "/release", "teacher", {});
    await call("/tasks/" + result.id + "/learning", "other", undefined, 403);
  },
);

pg(
  "retrying a library save once offline keeps both branches without moving the cloud head",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const doc = await call("/documents", "teacher", { document: sample });
    const path = "/documents/" + doc.documentId;
    const save = (body: object, status = 200) =>
      call(path + "/versions", "teacher", body, status);
    const b = {
      document: doc,
      expectedHead: doc.versionId,
      operationId: "cloud",
    };
    const cloud = await save(b);
    expect(await save(b)).toEqual(cloud);
    const offline = {
      ...b,
      document: { ...doc, layout: {} },
      operationId: "local",
    };
    await save(offline, 409);
    const fork = await save({ ...offline, preserveBranch: true });
    expect((await call(path)).document).toEqual(cloud);
    expect((await call(path)).history).toHaveLength(3);
    expect(
      (
        await save({
          document: fork,
          expectedHead: cloud.versionId,
          operationId: "continue",
        })
      ).layout,
    ).toEqual({});
    await save({ ...b, document: fork }, 409);
  },
);
