import { defaultNotation } from "../packages/annotation-engine/src/index.ts";
import {
  legacy,
  legacy010,
  legacy013,
  legacy016,
  verifyHistory,
} from "./legacy.ts";
import exportLog from "../packages/contracts/examples/export-status.json";
import examples from "../packages/contracts/examples/handoff.json";
import cases from "../packages/contracts/examples/diagnostics.json";
import { diagnostics } from "../apps/server/src/validation.ts";
import type { Doc } from "../apps/server/src/db.ts";
import { clearExpiredKeys } from "../apps/server/src/identity.ts";
import { deadlines, deliver } from "../apps/server/src/notifications.ts";
import Ajv from "ajv/dist/2020.js";
import api from "../packages/contracts/openapi.json";
import schema from "../packages/contracts/document.schema.json";
import { OutsideTransaction } from "../apps/server/src/http.ts";
import { Failure } from "../apps/server/src/db.ts";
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
import { assignmentApi } from "../apps/workbench/src/api.ts";
import { wechatFixture, phone } from "./wechat-handoff.ts";
import {
  acceptWithRecheck,
  declineInvitation,
  listAssignments,
  listMyTasks,
  listNotifications,
  listPendingInvitations,
  markNoticeRead,
  openAssignment,
  openNotice,
  previewInvitation,
  readSubscription,
  updateSubscription,
  wechatLogin,
} from "../apps/miniprogram/miniprogram/services/api";
import { putAssignmentIntoLibrary } from "../apps/miniprogram/miniprogram/services/library";
import {
  privateProof,
  requestReminder,
} from "../apps/miniprogram/miniprogram/services/wechat";
import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { test, expect, vi, onTestFinished } from "vitest";
import { digest, migrate } from "../apps/server/src/db.ts";
import { scenarios, pendingInvitation } from "../scripts/client-scenarios.mts";
import { fixture } from "../scripts/server-fixture.mts";
import { createApp } from "../apps/server/src/app.ts";
import { handoff, subscriptionCases } from "./handoff.ts";
import sample from "../packages/contracts/examples/labor.json";
import {
  zipSync,
  strToU8,
} from "../apps/server/node_modules/fflate/esm/index.mjs";
const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");
async function setup(
  providers: Parameters<typeof createApp>[1] = {},
  upgrade: boolean | "010" | "013" | "016" = false,
) {
  const schema = "arg_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  if (
    process.env.PGDATABASE !== "arg_test" ||
    (await pool.query("select current_database() db")).rows[0].db !== "arg_test"
  )
    throw Error("arg_test only");
  await pool.query("create schema " + schema);
  const app = await createApp(pool, providers);
  let oldArchive: Buffer | undefined;
  if (upgrade === "016") await legacy016(pool);
  else if (upgrade === "013") oldArchive = await legacy013(pool);
  else if (upgrade === "010") await legacy010(pool);
  else if (upgrade) await legacy(pool);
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
    oldArchive,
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
      },
    ],
    targets: actors.map((actor) => ({
      actor,
      duty: actor.startsWith("reviewer") ? "reviewer" : "annotator",
    })),
    ...options,
  });
  const paths: string[] = [];
  for (const { id, actor } of result.invitations) {
    const a = (await call("/invitations/" + id + "/accept", actor, {}))
      .assignments[0];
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
    const changed = await call(first + "/versions", "reviewer", {
      operationId: "revision",
      document: { ...sample, layout: {}, versionId: versions[0] },
    });
    await call(first + "/decisions", "reviewer", {
      ...decide,
      epoch: 2,
      expectedFinal: state.current,
      version: changed.document.versionId,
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
    const teaching = { feedback: "manual", record: true };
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
      expected: (await call(item + "/answer")).answerRef,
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
  "live and submitted feedback policies stay independent and do not require built-in models",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const t = { feedback: "live", record: true };
    const { paths, item } = await publish(call, { teaching: t }, ["other"]);
    const path = paths[0]!;
    expect((await call(path + "/feedback", "other", {})).answer).toEqual(
      sample,
    );
    await call(item + "/policy", "teacher", { ...t, feedback: "submitted" });
    await call(path + "/feedback", "other", {}, 403);
    const opened = (await call(path, "other")).document;
    const save = await call(path + "/versions", "other", {
      operationId: "s",
      document: {
        ...opened,
        annotations: sample.annotations,
        relations: sample.relations,
        layout: sample.layout,
      },
    });
    const sub = await call(path + "/submissions", "other", {
      operationId: "submit",
      versionId: save.document.versionId,
    });
    const { report } = await call(path + "/feedback", "other", {
      submission: sub.id,
    });
    expect(report.method).toBe("rules");
    expect(report.differences.relations.matched).toHaveLength(
      sample.relations.length,
    );
  },
);
pg(
  "revocation blocks cloud access while retained copies survive",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const { paths, item } = await publish(call, {}, ["other"]);
    const own = await call(paths[0] + "/save-as", "other", {
      version: sample.versionId,
    });
    await call(item + "/revoke", "teacher", { actor: "other" });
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
    const { call, close, url } = await setup();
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
    const diagram = {
      documentId: sample.documentId,
      versionId: source.version,
      png: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAF0lEQVR4AWP8z/D/P8N/BgYmhv8MYAAAQPUE/ymOX+IAAAAASUVORK5CYII=",
    };
    const attachment = (image: typeof diagram, format = "zip") => ({
      format,
      entries: [{ name: "劳务", source, diagram: image }],
    });
    await call(
      "/exports",
      "other",
      attachment({ ...diagram, versionId: "stale" }),
      409,
    );
    await call(
      "/exports",
      "other",
      attachment({ ...diagram, documentId: "foreign" }),
      409,
    );
    await call("/exports", "other", attachment(diagram, "json"), 400);
    await call(
      "/exports",
      "other",
      attachment({ ...diagram, png: "YWJj" }),
      400,
    );
    const huge = Buffer.from(diagram.png, "base64");
    huge.writeUInt32BE(8000, 16);
    huge.writeUInt32BE(8000, 20);
    await call(
      "/exports",
      "other",
      attachment({ ...diagram, png: huge.toString("base64") }),
      400,
    );
    const brokenPng = Buffer.from(diagram.png, "base64");
    brokenPng[30] = brokenPng[30]! ^ 1;
    const failed = await call(
      "/exports",
      "other",
      attachment({ ...diagram, png: brokenPng.toString("base64") }),
    );
    await call("/exports/" + failed.id + "/build", "other", {}, 400);
    expect(await call("/exports/" + failed.id, "other")).toEqual(
      exportLog.invalidStatus.response,
    );
    await call("/exports/" + failed.id + "/download", "other", {}, 409);
    const illustrated = await call("/exports", "other", attachment(diagram));
    const illustratedPath = "/exports/" + illustrated.id;
    await writeFile(
      join(dir, "1.2.json"),
      JSON.stringify({ ...sample.notation, labels: {} }),
    );
    await call(illustratedPath + "/build", "other", {}, 503);
    expect(await call(illustratedPath, "other")).toEqual(
      exportLog.retryable.response,
    );
    await writeFile(join(dir, "1.2.json"), JSON.stringify(sample.notation));
    await call(illustratedPath + "/build", "other", {});
    expect(await call(illustratedPath, "other")).toEqual(
      exportLog.ready.response,
    );
    const bundle = await call(illustratedPath + "/download", "other", {});
    expect(
      Buffer.from(bundle.base64, "base64").includes(
        Buffer.from("1-劳务/劳务.png"),
      ),
    ).toBe(true);
    const [restored] = await call("/imports", "other", { zip: bundle.base64 });
    expect(restored.relations).toEqual(sample.relations);
    expect(restored).not.toHaveProperty("diagram");
    // A non-compressible guide exercises the same Base64 envelope as a large diagram bundle.
    await writeFile(join(dir, "1.2.docx"), randomBytes(8 * 1024 * 1024));
    const large = await call("/exports", "other", attachment(diagram));
    const largePath = "/exports/" + large.id;
    await call(largePath + "/build", "other", {});
    const { base64: zip } = await call(largePath + "/download", "other", {});
    expect(zip.length).toBeGreaterThan(10 * 1024 * 1024);
    // The import exception must not increase the JSON parser limit on other routes.
    const oversized = await fetch(url + "/exports", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        authorization: "Bearer other",
      },
      body: JSON.stringify({ zip }),
    });
    await oversized.text();
    expect(oversized.status).toBe(413);
    const [largeDoc] = await call("/imports", "other", { zip });
    expect(largeDoc.relations).toEqual(sample.relations);
    await writeFile(join(dir, "1.2.docx"), "test-only guide fixture");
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
  "ZIP import ignores workbench manifest metadata but still rejects invalid document JSON",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const archive = (files: Record<string, unknown>) => {
      const entries: Record<string, Uint8Array> = {};
      for (const [name, value] of Object.entries(files))
        entries[name] = strToU8(
          typeof value === "string" ? value : JSON.stringify(value),
        );
      return Buffer.from(zipSync(entries)).toString("base64");
    };
    const manifest = {
      documents: [{ title: "劳务", path: "documents/1-劳务/劳务.json" }],
      notations: [sample.notation],
      guide: "本地导出元数据",
    };
    const [restored] = await call("/imports", "teacher", {
      zip: archive({
        "manifest.json": manifest,
        "documents/1-劳务/劳务.json": sample,
      }),
    });
    expect(restored.relations).toEqual(sample.relations);
    expect(restored.documentId).not.toBe(sample.documentId);
    await call(
      "/imports",
      "teacher",
      { zip: archive({ "manifest.json": manifest }) },
      400,
    );
    await call(
      "/imports",
      "teacher",
      {
        zip: archive({
          "manifest.json": manifest,
          "documents/bad.json": { notDocument: true },
        }),
      },
      400,
    );
  },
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
    vi.stubEnv("WECHAT_TEMPLATE_ID", "fixture-id");
    vi.stubEnv("WECHAT_TEMPLATE_FIELD", "thing1");
    vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const deadline = {
      assignmentId: paths[0]!.split("/").pop(),
      epoch: 1,
      templateId: "fixture-id",
    };
    await call("/subscriptions", "teacher", { allowed: true, deadline }, 403);
    await call(
      "/subscriptions",
      "other",
      { allowed: true, deadline: { ...deadline, epoch: 0 } },
      409,
    );
    const adapter = async () => false;
    expect(await deliver(pool, adapter)).toBe(false);
    await call("/subscriptions", "other", { allowed: true, deadline });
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
  "a participant never inherits teacher access",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const { item, result } = await publish(
      call,
      { teaching: { feedback: "manual", record: true } },
      ["other"],
    );
    await call(item + "/schedule", "other", { epoch: 0, action: "close" }, 403);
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
pg(
  "WeChat first use, concurrent login, unverified identity, logout and account isolation",
  async ({ onTestFinished }) => {
    const { call, pool, close } = await setup({
      wechat: async (code) =>
        code === "missing"
          ? {}
          : {
              app: code === "unverified" ? "unknown" : "mini",
              openid: code === "switch" ? "B" : "A",
            },
    });
    onTestFinished(close);
    const login = (code: string, status = 200) =>
      call("/sessions/wechat", "", { code }, status);
    expect(await login("missing", 503)).toEqual({
      code: "PROVIDER_UNAVAILABLE",
    });
    const [phone, desktop] = await Promise.all([
      login("first"),
      login("again"),
    ]);
    expect(desktop.id).toBe(phone.id);
    expect(phone.token).not.toBe(desktop.token);
    expect(await call("/assignments", phone.token)).toEqual([]);
    const [privateLink] = await call("/tasks/t1/invitations", "teacher", {
      targets: [{ duty: "annotator", restricted: true }],
    });
    const path = "/invitations/" + privateLink.id;
    expect(
      await call(path + "/accept", phone.token, { proof: "unverified" }, 503),
    ).toEqual(examples.wechat.unverified.body);
    expect((await call(path, phone.token)).status).toBe("pending");
    const task = await call("/tasks", "teacher", {
      title: "首次登录",
      materials: [{ from: { document: sample } }],
      targets: [{ actor: phone.id, duty: "annotator" }],
    });
    const invite = "/invitations/" + task.invitations[0].id;
    await login("unverified", 503);
    expect((await call(invite, phone.token)).status).toBe("pending");
    const a = (await call(invite + "/accept", phone.token, {})).assignments[0];
    expect(await call("/assignments", desktop.token)).toEqual([a]);
    const other = await login("switch");
    expect(other.id).not.toBe(phone.id);
    await call(invite, other.token, undefined, 403);
    await call("/assignments/" + a.id, other.token, undefined, 403);
    await call("/sessions/logout", phone.token, {});
    expect(await call("/me", phone.token, undefined, 401)).toEqual({
      code: "UNAUTHENTICATED",
    });
    await pool.query("update sessions set expires=now() where actor=$1", [
      desktop.id,
    ]);
    await call("/me", desktop.token, undefined, 401);
    expect(
      (await pool.query("select id from people where wechat is not null")).rows,
    ).toHaveLength(2);
  },
);
pg(
  "V03 V15 group retry, pending acceptance, exact multi-document recovery and revocation",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const material = { from: { document: sample } };
    const publish = () =>
      call("/tasks", "teacher", {
        title: "同名",
        materials: [material, material],
      });
    const t = await publish(),
      other = await publish();
    const url = "/tasks/" + t.id;
    const [i] = await call(url + "/invitations", "teacher", {
      targets: [{ duty: "annotator" }],
    });
    const path = "/invitations/" + i.id;
    const people = ["demo-student", "other"];
    const waiting = await Promise.all(
      [...people, "other"].map((actor) => call(path + "/accept", actor, {})),
    );
    expect(waiting[1]).toEqual(await call(path, "other"));
    expect(await call(path, "other")).toMatchObject({
      status: "accepted",
      allocation: "waiting",
      assignments: [],
    });
    expect(await call("/tasks", "other")).toMatchObject([
      { id: t.id, participating: true },
    ]);
    expect(await call(url + "/participants")).toHaveLength(2);
    const batch = {
      items: t.items,
      participants: people.map((actor) => ({
        actor,
        invitation: i.id,
        kind: sample.metadata.kind,
      })),
    };
    await call(url + "/allocations", "other", batch, 403);
    await call(
      url + "/allocations",
      "teacher",
      { ...batch, items: other.items },
      400,
    );
    const copies = await call(url + "/allocations", "teacher", batch);
    expect(copies).toHaveLength(4);
    expect(await call(url + "/allocations", "teacher", batch)).toEqual(copies);
    for (const actor of people) {
      const mine = await call("/assignments", actor);
      expect(mine).toHaveLength(2);
      expect((await call(path, actor)).assignments).toEqual(mine);
      expect(await call(path + "/accept", actor, {})).toEqual(
        await call(path, actor),
      );
      expect(
        new Set(mine.map((a: { taskDocumentId: string }) => a.taskDocumentId)),
      ).toEqual(new Set(t.items));
    }
    const a = (await call("/assignments", "other"))[0];
    const submit = await call(
      "/assignments/" + a.id + "/submissions",
      "other",
      { operationId: "accepted", versionId: a.versionId },
    );
    await call("/items/" + a.taskDocumentId + "/revoke", "teacher", {
      actor: "other",
    });
    await call("/assignments/" + a.id, "other", undefined, 403);
    await call("/operations/accepted", "other", undefined, 403);
    expect((await call(path, "other")).assignments).toHaveLength(1);
    expect(
      (
        await pool.query(
          "select a.actor,s.version from assignments a join submissions s on s.copy=a.id where s.id=$1",
          [submit.id],
        )
      ).rows,
    ).toEqual([{ actor: "other", version: a.versionId }]);
  },
);
pg(
  "restricted acceptance needs server proof once and never silently falls back",
  async ({ onTestFinished }) => {
    const { call, close } = await setup({
      eligible: async ({ proof, actor }) => proof === "ok" && actor === "other",
    });
    onTestFinished(close);
    const [inv] = await call("/tasks/t1/invitations", "teacher", {
      items: ["td1"],
      targets: [{ duty: "annotator", restricted: true }],
    });
    const path = "/invitations/" + inv.id + "/accept";
    await call(path, "other", {}, 403);
    await call(path, "reviewer", { proof: "ok" }, 403);
    const a = await call(path, "other", { proof: "ok" });
    await call("/invitations/" + inv.id + "/revoke", "teacher", {});
    expect(await call(path, "other", {})).toEqual(a);
    await call(path, "reviewer", {}, 410);
  },
);
pg(
  "V21 CLOSED only blocks first annotation and new submissions, reviewer appointments survive close",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const invite = async (actor: string) =>
      (
        await call("/tasks/t1/invitations", "teacher", {
          items: ["td1"],
          targets: [{ duty: "reviewer", actor }],
        })
      )[0];
    const before = await invite("reviewer");
    const closeItem = () =>
      call("/items/td1/schedule", "teacher", { action: "close", epoch: 0 });
    expect(await closeItem()).toEqual(await closeItem());
    expect(
      await call(
        "/invitations/demo/accept",
        "demo-student",
        {},
        examples.closed.status,
      ),
    ).toEqual(examples.closed.body);
    expect((await pool.query("select * from assignments")).rowCount).toBe(0);
    expect((await call("/invitations/demo", "demo-student")).canAccept).toBe(
      false,
    );
    for (const i of [before, await invite("teacher")]) {
      const a = (await call("/invitations/" + i.id + "/accept", i.actor, {}))
        .assignments[0];
      expect(a.actions).toMatchObject({ decide: true, submit: false });
    }
    await call("/items/td1/schedule", "teacher", {
      action: "reopen",
      epoch: 1,
    });
    await call(
      "/items/td1/schedule",
      "teacher",
      { action: "close", epoch: 0 },
      409,
    );
    const a = (await call("/invitations/demo/accept", "demo-student", {}))
      .assignments[0];
    expect(a.actions.submit).toBe(true);
  },
);
pg(
  "deadline auto-close records last_close so a same-epoch close retry stays idempotent",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const closedNotices = async (task: string) =>
      (
        await pool.query(
          "select count(*)::int n from notices where kind='closed' and task=$1",
          [task],
        )
      ).rows[0].n;
    const retry = { action: "close", epoch: 0 };

    const lazy = await publish(call, {}, ["demo-student"]);
    await pool.query(
      "update cases set deadline=now()-interval '1 minute' where id=$1",
      [lazy.result.items[0]],
    );
    expect(await call(lazy.item + "/schedule", "teacher", retry)).toEqual({
      epoch: 1,
    });
    expect(await call(lazy.item + "/schedule", "teacher", retry)).toEqual({
      epoch: 1,
    });
    expect(
      (
        await pool.query(
          "select closed,epoch,last_close from cases where id=$1",
          [lazy.result.items[0]],
        )
      ).rows[0],
    ).toEqual({ closed: true, epoch: 1, last_close: 0 });
    expect(await closedNotices(lazy.result.id)).toBe(1);

    const scheduled = await publish(call, {}, ["demo-student"]);
    await pool.query(
      "update cases set deadline=now()-interval '1 minute' where id=$1",
      [scheduled.result.items[0]],
    );
    await deadlines(pool);
    expect(
      (
        await pool.query(
          "select closed,epoch,last_close from cases where id=$1",
          [scheduled.result.items[0]],
        )
      ).rows[0],
    ).toEqual({ closed: true, epoch: 1, last_close: 0 });
    expect(await call(scheduled.item + "/schedule", "teacher", retry)).toEqual({
      epoch: 1,
    });
    expect(await closedNotices(scheduled.result.id)).toBe(1);
  },
);
pg(
  "V02 V07 notation identity, JSON roundtrip and opaque v:7",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const notation = { ...sample.notation, version: "fresh" };
    await call("/notations", "teacher", notation);
    const document = { ...sample, notation, versionId: "v:7" };
    const clash = {
      ...document,
      notation: {
        ...notation,
        labels: { ...notation.labels, SM: "different" },
      },
    };
    for (const path of ["/documents", "/imports"])
      await call(path, "teacher", { document: clash }, 400);
    const { paths } = await publish(
      call,
      { materials: [{ from: { document } }] },
      ["other"],
    );
    const a = (await call(paths[0]!, "other")).assignment;
    expect(a.versionId).toBe("v:7");
    await call(paths[0] + "/submissions", "other", {
      operationId: "submit",
      versionId: a.versionId,
    });
    const doc = await call("/documents", "teacher", { document });
    const json = await exported(call, {
      library: doc.documentId,
      version: doc.versionId,
    });
    expect(json).toEqual(doc);
    expect(await call("/imports", "teacher", { document: json })).toMatchObject(
      [{ notation }],
    );
  },
);
async function exported(call: Call, source: object) {
  const job = await call("/exports", "teacher", {
    format: "json",
    entries: [{ name: "case", source }],
  });
  const url = "/exports/" + job.id;
  await call(url + "/build", "teacher", {});
  const file = await call(url + "/download", "teacher", {});
  return JSON.parse(Buffer.from(file.base64, "base64").toString());
}
test("shared labor diagnostics preserve unclassified marks and locate reversed M, empty and nested endpoints", () => {
  for (const c of cases) {
    const d = structuredClone(sample) as unknown as Doc;
    if (c.args) d.relations.find((r) => r.id === c.target)!.args = c.args;
    else d.annotations.find((a) => a.id === c.target)!.label = null;
    expect(diagnostics(d)).toEqual(c.issues);
  }
});
pg(
  "reversed M stays editable and submittable but blocks import, export and finalization",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const { paths, item } = await publish(call, {}, ["other", "reviewer"]);
    const document = structuredClone(sample);
    document.relations[1]!.args = ["p108", "p122"];
    const error = { code: "INVALID_SYNTAX", issues: ["r206"] };
    expect(await call("/imports", "teacher", { document }, 422)).toEqual(error);
    const saved = await call(paths[0] + "/versions", "other", {
      operationId: "save",
      document,
    });
    const reviewed = await call(paths[1] + "/versions", "reviewer", {
      operationId: "save",
      document,
    });
    const receipt = await call(paths[0] + "/submissions", "other", {
      operationId: "submit",
      versionId: saved.document.versionId,
    });
    expect(
      await call(
        "/exports",
        "other",
        {
          format: "json",
          entries: [
            {
              name: "draft",
              source: {
                assignment: saved.assignment.id,
                version: saved.document.versionId,
              },
            },
          ],
        },
        422,
      ),
    ).toEqual(error);
    await call(item + "/schedule", "teacher", { action: "close", epoch: 0 });
    expect(
      await call(
        paths[1] + "/decisions",
        "reviewer",
        {
          epoch: 1,
          targets: [receipt.id],
          expectedFinal: null,
          version: reviewed.document.versionId,
          reason: "review",
        },
        422,
      ),
    ).toEqual(error);
    expect(
      (await call(paths[1] + "/comparison", "reviewer")).current,
    ).toBeNull();
  },
);
pg(
  "V22 V08 distinct V12 and V13 exports, pinned grades and independent new practice",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const { result, paths, item } = await publish(call, {}, [
      "other",
      "reviewer",
    ]);
    const [learner, review] = paths;
    const receipt = await call(learner + "/submissions", "other", {
      operationId: "first",
      versionId: sample.versionId,
    });
    await call(item + "/schedule", "teacher", { action: "close", epoch: 0 });
    const v12 = (
      await call(review + "/versions", "reviewer", {
        operationId: "v12",
        document: sample,
      })
    ).document;
    const decision = {
      epoch: 1,
      targets: [receipt.id],
      expectedFinal: null,
      version: v12.versionId,
      reason: "confirm",
    };
    const first = await call(review + "/decisions", "reviewer", decision);
    const source = { item: result.items[0] };
    expect(await exported(call, source)).toEqual(v12);
    const practice = async (op: string) => {
      const lesson = await publish(
        call,
        {
          materials: [{ from: { ...source, decision: first.id } }],
          teaching: { feedback: "manual", record: true },
        },
        ["other"],
      );
      const work = await call(lesson.paths[0]!, "other");
      expect(work.document.annotations).toHaveLength(0);
      const submit = await call(lesson.paths[0] + "/submissions", "other", {
        operationId: op,
        versionId: work.document.versionId,
      });
      return { ...lesson, submit };
    };
    const p = await practice("practice1"),
      again = await practice("practice2");
    expect(p.result.id).not.toBe(again.result.id);
    const compare = { actor: "other", tasks: [p.result.id, again.result.id] };
    const evidence = await call("/learning/comparison", "teacher", compare);
    expect(evidence).toHaveLength(2);
    expect(evidence).toMatchObject(
      [0, 1].map(() => ({
        participating: true,
        hasRecording: false,
        report: { answerVersion: v12.versionId },
      })),
    );
    await call("/learning/comparison", "other", compare, 403);
    await call(
      "/learning/comparison",
      "teacher",
      { ...compare, tasks: [...compare.tasks, result.id] },
      403,
    );
    expect(
      await call("/learning/comparison", "teacher", {
        ...compare,
        actor: "reviewer",
      }),
    ).toMatchObject(
      [0, 1].map(() => ({
        participating: false,
        submission: null,
        hasRecording: false,
      })),
    );
    expect(p.paths[0]).not.toBe(again.paths[0]);
    expect(p.submit.id).not.toBe(again.submit.id);
    expect((await pool.query("select * from grades")).rowCount).toBe(2);
    const next = { ...decision, epoch: 2, expectedFinal: first.id };
    await call(review + "/decisions", "reviewer", next, 409);
    const v13 = (
      await call(review + "/versions", "reviewer", {
        operationId: "v13",
        document: { ...v12, layout: {} },
      })
    ).document;
    expect(v12.layout).not.toEqual(v13.layout);
    expect(await exported(call, source)).toEqual(v12);
    const second = await call(review + "/decisions", "reviewer", {
      ...next,
      version: v13.versionId,
    });
    const [extra] = await call(
      "/tasks/" + result.id + "/invitations",
      "teacher",
      {
        items: result.items,
        targets: [{ actor: "teacher", duty: "reviewer" }],
      },
    );
    const late = (
      await call("/invitations/" + extra.id + "/accept", "teacher", {})
    ).assignments[0];
    expect(
      (await call("/assignments/" + late.id + "/comparison")).current,
    ).toBe(second.id);
    expect(await exported(call, source)).toEqual(v13);
    expect(await exported(call, { ...source, decision: first.id })).toEqual(
      v12,
    );
    const history = async () =>
      (await call(p.item + "/grades/" + p.submit.id)).grades.map(
        (x: { report: { answerVersion: string } }) => x.report.answerVersion,
      );
    await call(p.item + "/answer", "teacher", {
      expected: (await call(p.item + "/answer")).answerRef,
      answer: { ...source, decision: second.id },
    });
    expect(await history()).toEqual([v12.versionId]);
    await call(p.item + "/grade", "teacher", { submission: p.submit.id });
    expect(await history()).toEqual([v12.versionId, v13.versionId]);
  },
  15000,
);
pg(
  "upgrade from 005 preserves ownership, versions, signatures and final references without opening shared files",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup({}, true);
    onTestFinished(close);
    expect(await call("/documents", "old")).toMatchObject([
      { id: "personal", head: "ver-08" },
    ]);
    expect((await call("/documents/personal", "old")).history).toHaveLength(2);
    await call("/documents/joint", "old", undefined, 403);
    await call("/documents/personal", "other", undefined, 403);
    expect(
      (await call("/invitations/prior-link", "old")).assignments,
    ).toMatchObject([{ id: "work", submittedVersionId: "ver-07" }]);
    expect(
      (
        await pool.query(
          "select d.reviewer,s.version,r.author from decisions d join cases c on c.current_final=d.id join submissions s on s.id=any(d.reviewed) join revisions r on s.copy=r.copy and s.version=r.id",
        )
      ).rows,
    ).toEqual([{ reviewer: "judge", version: "ver-07", author: "old" }]);
    expect(
      (
        await pool.query(
          "select count(*)::int n from library where legacy_collection is not null",
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      (
        await pool.query(
          "select tablename from pg_tables where schemaname=current_schema() and tablename in ('spaces','members','join_codes')",
        )
      ).rows,
    ).toEqual([]);
  },
);
pg(
  "V24 task managers can invite managers and add documents without inheriting personal access",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    for (const teaching of [undefined, { feedback: "manual" }]) {
      const t = await call("/tasks", "teacher", {
        title: "空任务",
        creatorReviews: true,
        materials: [],
        teaching,
        targets: [
          { actor: "other", duty: "annotator" },
          { actor: "delegate", duty: "annotator" },
        ],
      });
      const path = "/tasks/" + t.id;
      const grant = { actor: "other", enabled: true };
      await call(path + "/managers", "teacher", grant, 403);
      for (const i of t.invitations)
        await call("/invitations/" + i.id + "/accept", i.actor, {});
      await call(path + "/managers", "other", grant, 403);
      await call(path + "/managers", "teacher", grant);
      await call(path + "/managers", "other", {
        actor: "delegate",
        enabled: true,
      });
      expect(await call(path + "/managers", "delegate")).toHaveLength(3);
      await call(
        path + "/managers",
        "delegate",
        { actor: "other", enabled: false },
        403,
      );
      await call(
        path + "/managers",
        "delegate",
        { actor: "teacher", enabled: false },
        403,
      );
      await call(path + "/participants/teacher/revoke", "delegate", {}, 403);
      const body = { from: { document: sample } };
      const { id: item } = await call(path + "/items", "delegate", body);
      const role = { actor: "other", item, duty: "annotator", enabled: true };
      await call(path + "/roles", "unrelated", role, 403);
      await call(
        path + "/roles",
        "delegate",
        { ...role, actor: "unrelated" },
        403,
      );
      await call(path + "/roles", "delegate", role);
      await call(path + "/roles", "delegate", role);
      await call(path + "/roles", "delegate", { ...role, duty: "reviewer" });
      const [row] = await call(path + "/progress", "teacher");
      expect(row.assigned).toBe(1);
      expect(row.reviewers).toBe(2);
      await call(path + "/roles", "delegate", {
        ...role,
        duty: "reviewer",
        enabled: false,
      });
      expect((await call(path + "/progress", "teacher"))[0].reviewers).toBe(1);
      if (teaching) {
        expect(
          (await call("/items/" + item + "/policy", "other")).policy,
        ).toMatchObject({ feedback: "manual", record: true });
      }
      expect(await call(path + "/progress", "teacher")).toHaveLength(1);
      const reviewer = { actor: "other", duty: "reviewer", enabled: true };
      await call(path + "/roles", "teacher", reviewer);
      await call(path + "/items", "delegate", body);
      const all = await call(path + "/progress", "teacher");
      expect(all.map((r: { reviewers: number }) => r.reviewers)).toEqual([
        2, 2,
      ]);
      await call(path + "/roles", "teacher", { ...reviewer, enabled: false });
      for (const action of ["close", "reopen"]) {
        const [first] = await call(path + "/progress", "teacher");
        await call("/items/" + first.id + "/schedule", "teacher", {
          action,
          epoch: first.epoch,
        });
        const progress = await call(path + "/progress", "teacher");
        for (const row of progress) {
          expect(row.closed).toBe(action === "close");
          expect(row.reviewers).toBe(1);
        }
      }
      await call(path + "/managers", "teacher", {
        actor: "delegate",
        enabled: false,
      });
      await call(path + "/items", "delegate", body, 403);
      await call(path + "/progress", "delegate", undefined, 403);
      await call("/tasks/t1/progress", "other", undefined, 403);
    }
    const files = [{ name: "个人材料.txt", base64: "YWJj" }];
    const [u] = await call("/uploads", "teacher", { files });
    await call("/uploads/" + u.id, "other", undefined, 403);
    await call("/uploads", "other", { files, onBehalfOf: "teacher" }, 400);
    await call(
      "/tasks",
      "other",
      { title: "代建", materials: [], onBehalfOf: "teacher" },
      400,
    );
  },
);
pg(
  "V14 V15 teacher roster checks never grant access, two submissions survive revocation and only one student retains a copy",
  async ({ onTestFinished }) => {
    const { call, pool, close } = await setup();
    onTestFinished(close);
    const entries = [
      { actor: "other", name: "甲", number: "1" },
      { actor: "demo-student", name: "乙", number: "2" },
      { actor: "reviewer", name: "丙", number: "3" },
      { name: "丁", number: "4" },
      { name: "丁", number: "4" },
    ];
    const roster = await call("/rosters", "teacher", {
      title: "班级",
      entries,
    });
    const t = await call("/tasks", "teacher", {
      title: "班级练习",
      teaching: { feedback: "manual", record: true },
      materials: [{ from: { document: sample } }],
      targets: [{ duty: "annotator" }],
    });
    const path = "/tasks/" + t.id,
      match = path + "/rosters/" + roster.id;
    const invite = "/invitations/" + t.invitations[0].id;
    expect(await call("/rosters", "other")).toEqual([]);
    await call(match, "other", undefined, 403);
    expect((await call(match)).rows[0].status).toBe("notAccepted");
    const a = (await call(invite + "/accept", "other", {})).assignments[0],
      b = (await call(invite + "/accept", "demo-student", {})).assignments[0];
    const submit = async (id: string, user: string) =>
      call("/assignments/" + id + "/submissions", user, {
        operationId: "work",
        versionId: sample.versionId,
      });
    await submit(a.id, "other");
    expect(
      (await call(match)).rows.map((r: { status: string }) => r.status),
    ).toEqual(["submitted", "accepted", "notAccepted", "check", "check"]);
    await submit(b.id, "demo-student");
    const own = await call("/assignments/" + a.id + "/save-as", "other", {
      version: a.versionId,
    });
    await call("/items/" + t.items[0] + "/schedule", "teacher", {
      action: "close",
      epoch: 0,
    });
    for (const actor of ["other", "demo-student"]) {
      await call(path + "/participants/" + actor + "/revoke", "teacher", {});
      await call(invite, actor, undefined, 410);
      expect(await call("/notifications", actor)).toEqual([]);
    }
    expect(await call("/documents", "demo-student")).toEqual([]);
    expect(await call("/documents", "other")).toMatchObject([
      { id: own.documentId },
    ]);
    expect(own.annotations).toEqual([]);
    await call("/documents/" + own.documentId + "/versions", "other", {
      expectedHead: own.versionId,
      operationId: "private",
      document: {
        ...own,
        source: { ...own.source, text: own.source.text + "!" },
      },
    });
    expect((await pool.query("select version from submissions")).rows).toEqual([
      { version: a.versionId },
      { version: b.versionId },
    ]);
  },
);
pg(
  "shared engine and exact historic labor projection coexist without accepting redefined labels",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    await call("/invitations/demo/accept", "demo-student", {});
    const document = { ...sample, notation: defaultNotation };
    await call("/documents", "teacher", { document });
    await call(
      "/documents",
      "teacher",
      {
        document: {
          ...document,
          notation: {
            ...defaultNotation,
            labels: { ...defaultNotation.labels, SM: "different" },
          },
        },
      },
      400,
    );
    const out = structuredClone(document);
    out.annotations[0]!.span = [0, 2];
    expect(
      (await call("/imports", "teacher", { document: out }, 422)).issues,
    ).toContain(out.annotations[0]!.id);
  },
);
pg(
  "V03 next assignment, three locked sources, progress and stale notice isolation",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const doc = await call("/documents", "teacher", { document: sample });
    const seed = (await call("/invitations/demo/accept", "demo-student", {}))
      .assignments[0];
    const t = await call("/tasks", "demo-student", {
      title: "同名案",
      materials: [
        { from: { document: sample } },
        { from: { assignment: seed.id, version: seed.versionId } },
      ],
      targets: [{ actor: "other", duty: "annotator" }],
    });
    const path = "/tasks/" + t.id;
    await call(
      path + "/items",
      "demo-student",
      { from: { library: doc.documentId, version: doc.versionId } },
      403,
    );
    const own = await call("/documents", "demo-student", { document: sample });
    const more = await call(path + "/items", "demo-student", {
      from: { library: own.documentId, version: own.versionId },
    });
    const latest = await call(
      "/documents/" + own.documentId + "/versions",
      "demo-student",
      {
        document: {
          ...own,
          source: { ...own.source, text: own.source.text + "!" },
        },
        operationId: "edit",
        expectedHead: own.versionId,
      },
    );
    const [extra] = await call(path + "/invitations", "demo-student", {
      items: [more.id],
      targets: [{ actor: "other", duty: "annotator" }],
    });
    for (const invite of [...t.invitations, extra])
      await call("/invitations/" + invite.id + "/accept", "other", {});
    const next = async () => (await call(path + "/next", "other")).assignment;
    await call(path + "/next", "teacher", undefined, 403);
    const ids = new Set();
    for (let i = 0; i < 3; i++) {
      const a = await next();
      ids.add(a.id);
      const base = "/assignments/" + a.id;
      const work = await call(base, "other");
      expect(work.document.source).toEqual(sample.source);
      await call(
        base + "/versions",
        "other",
        {
          operationId: "locked",
          document: { ...work.document, source: latest.source },
        },
        400,
      );
      await call(base + "/submissions", "other", {
        operationId: "s" + i,
        versionId: a.versionId,
      });
    }
    expect(ids.size).toBe(3);
    expect(await next()).toBeNull();
    const progress = await call(path + "/progress", "demo-student");
    expect(progress).toMatchObject(
      [1, 2, 3].map(() => ({ assigned: 1, submitted: 1, reviewers: 0 })),
    );
    const notice = (await call("/notifications", "other")).find(
      (n: { assignmentId: string }) => ids.has(n.assignmentId),
    );
    const link = "/notifications/" + notice.id;
    expect(await call(link, "other")).toEqual(notice);
    await call(link, "teacher", undefined, 403);
    await call(path + "/participants/other/revoke", "demo-student", {});
    await call(link, "other", undefined, 403);
    await call(link + "/read", "other", {}, 403);
    await call(path + "/next", "other", undefined, 403);
  },
);
pg(
  "V19 library receipt recovers a lost fork response without changing the current version",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const document = await call("/documents", "teacher", { document: sample });
    const path = "/documents/" + document.documentId;
    const b = {
      operationId: "online",
      expectedHead: document.versionId,
      document,
    };
    const head = await call(path + "/versions", "teacher", b);
    const fork = await call(path + "/versions", "teacher", {
      ...b,
      operationId: "offline",
      preserveBranch: true,
      document: { ...document, layout: {} },
    });
    const receipt = path + "/operations/offline";
    expect(await call(receipt)).toMatchObject({
      document: fork,
      head: head.versionId,
      preservedBranch: true,
    });
    await call(receipt, "other", undefined, 403);
    await call(path + "/operations/missing", "teacher", undefined, 404);
    const restored = await call(path + "/versions", "teacher", {
      operationId: "restore",
      expectedHead: head.versionId,
      document: fork,
    });
    expect((await call(receipt)).head).toBe(restored.versionId);
    expect((await call(path)).history).toHaveLength(4);
  },
);
pg(
  "targeted invitation retries, extension and shorter expiry govern the original link",
  async ({ onTestFinished }) => {
    const { call, pool, close } = await setup();
    onTestFinished(close);
    const send = async (actor: string, expires?: string) => {
      const [inv] = await call("/tasks/t1/invitations", "teacher", {
        items: ["td1"],
        targets: [{ actor, duty: "annotator" }],
        expires,
      });
      return "/invitations/" + inv.id;
    };
    const student = "demo-student",
      original = "/invitations/demo";
    const after = (ms: number) => new Date(Date.now() + ms).toISOString();
    const hour = after(3600000),
      day = after(86400000);
    for (const expires of [day, hour, hour, undefined]) {
      expect(await send(student, expires)).toBe(original);
      expect((await call(original, student)).expiresAt).toBe(expires ?? hour);
    }
    const other = await send("other", day);
    const short = after(60000);
    for (const [actor, path] of [
      [student, original],
      ["other", other],
    ] as const) {
      expect(await send(actor, short)).toBe(path);
      expect((await call(path, actor)).expiresAt).toBe(short);
    }
    const extended = await send("reviewer", short);
    expect(await send("reviewer", day)).toBe(extended);
    expect((await call(extended, "reviewer")).expiresAt).toBe(day);
    await call(other + "/accept", "other", {});
    // Expire just these two invitations without depending on app/DB clock skew.
    await pool.query(
      "update invitations set expires=timestamptz '2000-01-01 00:00:00+00' where id=any($1::text[])",
      [[original, other].map((path) => path.slice("/invitations/".length))],
    );
    await call(original, student, undefined, 410);
    expect(await call(original + "/accept", student, {}, 410)).toMatchObject({
      code: "UNAVAILABLE",
    });
    await call(extended + "/accept", "reviewer", {});
    expect((await call(other, "other")).assignments).toHaveLength(1);
    await call(other + "/accept", "other", {});
    expect(
      (await pool.query("select actor from assignments order by actor")).rows,
    ).toEqual([{ actor: "other" }, { actor: "reviewer" }]);
    expect((await pool.query("select id from invitations")).rowCount).toBe(3);
  },
  15000,
);
pg(
  "two teacher clients can switch same-number answers without ABA or automatic regrading",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const { paths, item } = await publish(
      call,
      {
        teaching: { feedback: "submitted", record: true },
      },
      ["other"],
    );
    const path = item + "/answer";
    await call(path, "other", undefined, 403);
    const [a, stale] = await Promise.all([call(path), call(path)]);
    expect(a.answer).toEqual(sample);
    const { id } = await call(paths[0] + "/submissions", "other", {
      operationId: "first",
      versionId: sample.versionId,
    });
    const cDoc = {
      ...sample,
      documentId: "another",
    };
    const change = (expected: string, document: unknown, status = 200) =>
      call(path, "teacher", { expected, answer: { document } }, status);
    await call(
      path,
      "other",
      { expected: a.answerRef, answer: { document: cDoc } },
      403,
    );
    const b = await change(a.answerRef, { ...sample, versionId: "v8" });
    const c = await change(b.answerRef, cDoc);
    expect(c.version).toEqual(a.answer.versionId);
    expect(c.answerRef).not.toBe(a.answerRef);
    expect(await change(stale.answerRef, sample, 409)).toEqual({
      code: "VERSION_CONFLICT",
    });
    expect(await call(path)).toEqual({ answerRef: c.answerRef, answer: cDoc });
    const history = await call(item + "/grades/" + id);
    expect(history.grades).toHaveLength(1);
    expect(history.grades[0].report).toMatchObject({
      answerRef: a.answerRef,
      reference: sample,
    });
    expect(
      (await call(paths[0] + "/feedback", "other", { submission: id })).answer,
    ).toEqual(sample);
    const restored = await change(c.answerRef, sample);
    expect(restored.answerRef).not.toBe(a.answerRef);
    await change(stale.answerRef, cDoc, 409);
    expect(await call(path)).toEqual({
      answerRef: restored.answerRef,
      answer: sample,
    });
    const race = await Promise.all(
      [sample, cDoc].map((document) =>
        call(
          path,
          "teacher",
          { expected: restored.answerRef, answer: { document } },
          [200, 409],
        ),
      ),
    );
    expect(race.sort()).toEqual([200, 409]);
  },
);
pg(
  "version paths and writes count Unicode code points and reject oversize IDs",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const tooLong = "𠮷".repeat(201);
    const material = (versionId: string) => ({
      materials: [{ from: { document: { ...sample, versionId } } }],
    });
    for (const invalid of [tooLong, ".", "..", "a\u0001", "\ud800"]) {
      await call(
        "/tasks",
        "teacher",
        { title: "invalid", ...material(invalid) },
        400,
      );
    }
    for (const versionId of ["v:7", "𠮷".repeat(101), "𠮷".repeat(200)]) {
      const { paths } = await publish(call, material(versionId), ["other"]);
      const path = paths[0]!;
      const body = {
        versionId,
        operationId: "submit-" + Array.from(versionId).length,
      };
      await call(path + "/submissions", "other", body);
      expect(
        await call(
          path + "/versions/" + encodeURIComponent(versionId),
          "other",
        ),
      ).toEqual((await call(path, "other")).document);
      await call(
        path + "/versions/" + encodeURIComponent(tooLong),
        "other",
        undefined,
        400,
      );
      await call(
        path + "/submissions",
        "other",
        { ...body, versionId: tooLong },
        400,
      );
    }
    const route = api.paths["/assignments/{id}/versions/{version}"].get;
    expect(route.parameters.find((p) => p.name === "version")?.schema).toEqual(
      schema.properties.versionId,
    );
    expect(
      api.paths["/assignments/{id}/submissions"].post.requestBody.content[
        "application/json"
      ].schema.properties.versionId,
    ).toEqual(schema.properties.versionId);
  },
);
pg(
  "lost single acceptance recovers by invitation and identity even with two copies in one task",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const from = { document: sample };
    const t = await call("/tasks", "teacher", {
      title: "同名案",
      materials: [{ from }, { from }],
      targets: [{ duty: "annotator" }],
    });
    const links = t.invitations.map(
      (i: { id: string }) => "/invitations/" + i.id,
    );
    for (const link of links) await call(link + "/accept", "other", {});
    const [first, second] = await call("/assignments", "other");
    const target = links.find(
      (_: string, index: number) =>
        t.invitations[index].item === second.taskDocumentId,
    );
    const recover = await call(target, "other");
    expect(recover.assignments).toEqual([second]);
    expect(second.id).not.toBe(first.id);
    expect(await call(target + "/accept", "other", {})).toEqual(recover);
    expect((await call(target, "demo-student")).assignments).toEqual([]);
    const mine = await call(target + "/accept", "demo-student", {});
    expect(mine.assignments[0].id).not.toBe(second.id);
    expect(await call(target, "demo-student")).toEqual(mine);
  },
);
pg(
  "V08 V15 current-stage learning and roster exclude past cuts and revoked copies",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const teaching = { feedback: "manual", record: true };
    const { result, paths, item } = await publish(
      call,
      { teaching, workflow: true },
      ["other", "demo-student", "reviewer"],
    );
    const task = "/tasks/" + result.id;
    const read = () => call(task + "/learning");
    const filter = task + "/learning/query";
    const roster = await call("/rosters", "teacher", {
      title: "test",
      entries: [{ actor: "other", name: "A", number: "01" }],
    });
    const status = async () =>
      (await call(task + "/rosters/" + roster.id)).rows[0].status;
    const learner = async () =>
      (
        await call("/learning/comparison", "teacher", {
          tasks: [result.id],
          actor: "other",
        })
      )[0];
    const cut = [];
    let version;
    for (const [i, user] of ["other", "demo-student", "reviewer"].entries()) {
      const opened = (await call(paths[i]!, user)).document;
      const draft = await call(paths[i] + "/versions", user, {
        document: {
          ...opened,
          annotations: sample.annotations,
          relations: sample.relations,
          layout: sample.layout,
        },
        operationId: "edit",
      });
      version = draft.document.versionId;
      if (i < 2)
        cut.push(
          await call(paths[i] + "/submissions", user, {
            operationId: "cut",
            versionId: version,
          }),
        );
    }
    expect(await read()).toMatchObject([
      { stage: "cut", graded: 2, submitted: 2 },
    ]);
    expect(await status()).toBe("submitted");
    await call(item + "/schedule", "teacher", { action: "close", epoch: 0 });
    const { result: unified } = await call(
      paths[2] + "/decisions",
      "reviewer",
      {
        epoch: 1,
        expectedFinal: null,
        version,
        targets: cut.map((c) => c.id),
        reason: "confirmed",
      },
    );
    expect(await read()).toMatchObject([
      { stage: "annotation", graded: 0, submitted: 0 },
    ]);
    expect(await learner()).toMatchObject({
      submission: null,
      stage: "annotation",
      report: null,
    });
    expect(await status()).toBe("accepted");
    const sub = await call(paths[0] + "/submissions", "other", {
      operationId: "annotate",
      versionId: unified.versionId,
    });
    const query = { metadata: { kind: sample.metadata.kind }, actor: "other" };
    const results = await call(filter, "teacher", query);
    expect(results).toMatchObject([
      {
        submitted: 1,
        graded: 1,
        students: [{ actor: "other", submission: sub.id }],
      },
    ]);
    expect(
      await call(filter, "teacher", { metadata: { kind: "absent" } }),
    ).toEqual([]);
    await call(filter, "other", query, 403);
    await call("/tasks/t1/learning", "teacher", undefined, 403);
    const lock = await pool.connect();
    try {
      await lock.query("begin");
      await lock.query("select id from cases where id=$1 for update", [
        result.items[0],
      ]);
      await Promise.race([
        read(),
        new Promise((_, reject) => {
          const t = setTimeout(
            () => reject(Error("class read waits on editor")),
            2000,
          );
          t.unref();
        }),
      ]);
    } finally {
      await lock.query("rollback");
      lock.release();
    }
    await call(item + "/revoke", "teacher", { actor: "other" });
    expect(await call(filter, "teacher", query)).toEqual([]);
    expect(await read()).toMatchObject([
      { submitted: 0, graded: 0, students: [{ actor: "demo-student" }] },
    ]);
    expect((await call(item + "/grades/" + sub.id)).grades).toHaveLength(1);
    expect(await status()).toBe("notAccepted");
  },
  15000,
);
pg(
  "V22 annotator compares only their submitted version against the current final",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const { paths, item } = await publish(call, {}, [
      "other",
      "reviewer",
      "demo-student",
    ]);
    const [mine, judge, peer] = paths;
    const report = mine + "/final";
    await call(report, "other", undefined, 404);
    await call(report, "demo-student", undefined, 403);
    const submitted = await call(mine + "/submissions", "other", {
      versionId: sample.versionId,
      operationId: "v7",
    });
    await call(mine + "/versions", "other", {
      document: sample,
      operationId: "save-v8",
    });
    const saved = await call(judge + "/versions", "reviewer", {
      document: sample,
      operationId: "review",
    });
    await call(item + "/schedule", "teacher", { epoch: 0, action: "close" });
    const decision = await call(judge + "/decisions", "reviewer", {
      reason: "private",
      expectedFinal: null,
      version: saved.document.versionId,
      targets: [submitted.id],
      epoch: 1,
    });
    const read = await call(report, "other");
    expect(read).toEqual({
      decision: decision.id,
      result: saved.document,
      submission: submitted.id,
      work: { ...sample, annotations: [], relations: [], layout: {} },
      differences: expect.any(Object),
    });
    expect(read.differences.boundaries.missing).toHaveLength(
      sample.annotations.length,
    );
    expect(await call(peer + "/final", "demo-student")).toEqual({
      decision: decision.id,
      result: saved.document,
      submission: null,
      work: null,
      differences: null,
    });
    await call(item + "/schedule", "teacher", { epoch: 2, action: "reopen" });
    await call(mine + "/submissions", "other", {
      operationId: "v8",
      versionId: (await call(mine!, "other")).document.versionId,
    });
    expect(await call(report, "other")).toEqual(read);
    await call(item + "/revoke", "teacher", { actor: "other" });
    await call(report, "other", undefined, 403);
    const lesson = await publish(
      call,
      { teaching: { feedback: "manual", record: true } },
      ["other"],
    );
    await call(lesson.paths[0] + "/final", "other", undefined, 403);
  },
);
pg(
  "V23 graph dispute, immutable evidence and concurrent expert resolution",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const { paths, item } = await publish(call);
    const [student, r1, r2] = paths;
    const draft = await call(student + "/versions", "demo-student", {
      document: sample,
      operationId: "edit",
    });
    const post = (operationId: string) =>
      call(student + "/submissions", "demo-student", {
        operationId,
        versionId: draft.document.versionId,
      });
    const first = await post("one");
    const anchor = { submission: first.id, element: "r211" };
    const dispute = {
      category: "graph",
      reason: "检查嵌套关系的图示",
      outcome: "disputed",
      targets: [first.id],
      anchors: [anchor],
    };
    const path = r1 + "/reviews";
    await call(student + "/reviews", "demo-student", dispute, 403);
    await call(
      path,
      "reviewer",
      { ...dispute, anchors: [{ ...anchor, element: "missing" }] },
      400,
    );
    await call(path, "reviewer", { ...dispute, category: "label" }, 400);
    await call(
      path,
      "reviewer",
      { ...dispute, targets: [first.id, first.id] },
      400,
    );
    const note = await call(path, "reviewer", dispute);
    const resolution = {
      ...dispute,
      category: "expert",
      reason: "讨论后保留原方向",
      outcome: "resolved",
      resolves: note.id,
    };
    const other = await publish(call);
    await call(other.paths[1] + "/reviews", "reviewer", resolution, 400);
    const source = "/review-sources/" + first.id;
    await call(other.paths[1] + source, "reviewer", undefined, 404);
    await call(student + source, "demo-student", undefined, 403);
    const race = await Promise.all(
      [r1, r2].map((path, i) =>
        call(
          path + "/reviews",
          i ? "reviewer2" : "reviewer",
          resolution,
          [200, 409],
        ),
      ),
    );
    expect(race.sort()).toEqual([200, 409]);
    const state = () => call(r1 + "/comparison", "reviewer");
    expect((await state()).notes).toMatchObject([
      { id: note.id, current: true, stage: "annotation", ...dispute },
      { current: true, ...resolution },
    ]);
    const second = await post("two");
    expect(second.id).not.toBe(first.id);
    expect((await state()).notes).toMatchObject([
      { current: false },
      { current: false },
    ]);
    expect(await call(r1 + source, "reviewer")).toMatchObject({
      id: first.id,
      body: draft.document,
    });
    await call(path, "reviewer", dispute, 409);
    await call(path, "reviewer", {
      category: "label",
      reason: "ok",
      targets: [second.id],
    });
    expect((await state()).notes[2]).toMatchObject({
      current: true,
      outcome: "comment",
      anchors: [],
    });
    await call(item + "/revoke", "teacher", { actor: "reviewer" });
    await call(r1 + source, "reviewer", undefined, 403);
  },
);
pg(
  "V03 research handoff warns at 80 percent, keeps prior drafts and partitions feedback",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const users = ["other", "demo-student", "reviewer"];
    const { paths, item } = await publish(call, { workflow: true }, users);
    const targets: string[] = [],
      versions: string[] = [];
    for (const [index, user] of users.entries()) {
      const document = {
        ...sample,
        annotations: sample.annotations.slice(0, 5),
        relations: [],
        layout: {},
      };
      if (index === 1) document.annotations[4] = sample.annotations[5]!;
      const d = await call(paths[index] + "/versions", user, {
        document,
        operationId: "draft",
      });
      versions.push(d.document.versionId);
      if (index < 2)
        targets.push(
          (
            await call(paths[index] + "/submissions", user, {
              operationId: "cut",
              versionId: d.document.versionId,
            })
          ).id,
        );
    }
    const workflow = paths[0] + "/workflow";
    expect(await call(workflow, "other")).toMatchObject({
      stage: "cut",
      warnings: ["EARLY_ANNOTATIONS"],
    });
    const feedback = "复核第一处边界";
    const anchor = {
      submission: targets[0],
      element: sample.annotations[0]!.id,
    };
    const note = {
      reason: "private",
      category: "cut",
      anchors: [anchor],
      outcome: "changes",
      feedback,
    };
    await call(paths[2] + "/reviews", "reviewer", { ...note, targets }, 400);
    const { id } = await call(paths[2] + "/reviews", "reviewer", {
      ...note,
      targets: targets.slice(0, 1),
    });
    const data = (await call(workflow, "other")).feedback;
    expect(data).toEqual([
      {
        id,
        feedback,
        category: "cut",
        created: expect.any(String),
        elements: [anchor.element],
        stage: "cut",
        submission: targets[0],
        version: versions[0],
      },
    ]);
    expect(
      (await call(paths[1] + "/workflow", "demo-student")).feedback,
    ).toEqual([]);
    expect(
      (await pool.query("select actor from notices where kind='review'")).rows,
    ).toEqual([{ actor: "other" }]);
    await call(item + "/schedule", "teacher", { epoch: 0, action: "close" });
    const review = paths[2] + "/comparison";
    const agreement = [{ ratio: 0.8, warn: true }];
    expect((await call(review, "reviewer")).agreement).toMatchObject(agreement);
    const confirmed = await call(paths[2] + "/decisions", "reviewer", {
      epoch: 1,
      expectedFinal: null,
      version: versions[2],
      targets,
      reason: "人工核对",
    });
    const state = await call(review, "reviewer");
    expect(state.decisions[0].agreement).toMatchObject(agreement);
    expect(state.notes[0].current).toBe(false);
    expect(
      (await pool.query("select id from notices where kind='aligned'"))
        .rowCount,
    ).toBe(3);
    const aligned = confirmed.result;
    expect(await call(workflow, "other")).toMatchObject({
      stage: "annotation",
      alignedVersion: aligned.versionId,
      warnings: [],
      feedback: data,
    });
    await call(paths[0] + "/versions", "other", {
      document: { ...aligned, annotations: aligned.annotations.slice(1) },
      operationId: "adjust",
    });
    expect((await call(workflow, "other")).warnings).toEqual([
      "BOUNDARIES_CHANGED",
    ]);
    expect((await call(paths[1]!, "demo-student")).document).toEqual(aligned);
    expect(
      (await call(paths[0] + "/versions/" + versions[0], "other"))
        .annotations[0].label,
    ).toBe(sample.annotations[0]!.label);
    await call(item + "/revoke", "teacher", { actor: "other" });
    await call(workflow, "other", undefined, 403);
  },
);
pg(
  "V03 V15 class of 60 receives three independent copies each with idempotent retries",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const actors = Array.from({ length: 60 }, (_, i) => "class-" + i);
    await pool.query(
      "insert into people(id,display) select unnest($1::text[]),unnest($1::text[])",
      [actors],
    );
    await pool.query(
      "insert into sessions select unnest($1::text[]),unnest($2::text[]),now()+interval '1 hour'",
      [actors.map(digest), actors],
    );
    const teaching = { feedback: "manual", record: true };
    const from = { document: sample };
    const task = await call("/tasks", "teacher", {
      title: "Class",
      materials: Array(3).fill({ from }),
      teaching,
    });
    const base = "/tasks/" + task.id;
    const [inv] = await call(base + "/invitations", "teacher", {
      targets: [{ duty: "annotator" }],
    });
    const link = "/invitations/" + inv.id;
    for (let i = 0; i < actors.length; i += 10)
      await Promise.all(
        actors
          .slice(i, i + 10)
          .map((actor) => call(link + "/accept", actor, {})),
      );
    const participants = actors.map((actor) => ({ invitation: inv.id, actor }));
    const allocate = (people: typeof participants) =>
      call(base + "/allocations", "teacher", {
        items: task.items,
        participants: people,
      });
    const start = performance.now();
    const copies = await allocate(participants);
    const allocated = performance.now();
    expect(new Set(copies.map((r: { id: string }) => r.id)).size).toBe(180);
    expect(await allocate(participants)).toEqual(copies);
    const retried = performance.now();
    const teachingRows = await call(base + "/learning");
    const read = performance.now();
    expect(teachingRows).toHaveLength(3);
    for (const item of teachingRows) expect(item.students).toHaveLength(60);
    expect(
      (
        await pool.query(
          "select count(*)::int n from notices where kind='assigned'",
        )
      ).rows[0].n,
    ).toBe(180);
    expect(
      (
        await pool.query(
          "select count(*)::int n from revisions r join assignments a on a.id=r.copy where r.author=a.actor",
        )
      ).rows[0].n,
    ).toBe(180);
    const mine = (await call(link, actors[17])).assignments;
    expect(mine).toHaveLength(3);
    const path = "/assignments/" + mine[0].id;
    await call(path, actors[18], undefined, 403);
    await call(path + "/submissions", actors[17], {
      operationId: "one",
      versionId: sample.versionId,
    });
    const rows = await call(base + "/learning/query", "teacher", {
      actor: actors[17],
    });
    expect(rows.filter((r: { graded: number }) => r.graded === 1)).toHaveLength(
      1,
    );
    expect(
      rows.every((r: { students: unknown[] }) => r.students.length === 1),
    ).toBe(true);
    if (process.env.ARG_REPORT_TIMING === "1")
      console.log({
        allocateMs: allocated - start,
        retryMs: retried - allocated,
        learningMs: read - retried,
      });
  },
  45000,
);

pg(
  "shared client scenarios expose the same assignment versions and isolate review evidence",
  async ({ onTestFinished }) => {
    const { pool, url, call, close } = await setup();
    onTestFinished(close);
    const log = await scenarios(pool, url);
    for (const entry of Object.values(log))
      assertPayload(
        entry.path,
        entry.method.toLowerCase(),
        entry.status,
        entry.response,
      );
    const me = "demo-student";
    expect(await call("/invitations", me)).toEqual([]);
    expect(await call("/invitations/restricted", me)).toMatchObject({
      status: "pending",
      restricted: true,
    });
    expect(await call("/invitations/multi", "other")).toMatchObject({
      status: "pending",
      assignments: [],
    });
    expect(await call("/invitations/group", me)).toMatchObject({
      allocation: "waiting",
      assignments: [],
    });
    const tasks = await call("/tasks", me);
    expect(tasks).toHaveLength(3);
    expect(new Set(tasks.map((t: { title: string }) => t.title)).size).toBe(1);
    const assigned = await call("/assignments", me);
    expect(assigned).toHaveLength(3);
    for (const item of assigned)
      expect((await call("/assignments/" + item.id, me)).assignment).toEqual(
        item,
      );
    expect(log.learning!.response).toMatchObject([
      { submitted: 1, students: [{ actor: "other" }] },
    ]);
    expect(JSON.stringify(log.workflow!.response)).not.toContain("内部复核");
  },
  20000,
);

pg(
  "upgrade 010 through 013 preserves review evidence and historical grade references",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup({}, "010");
    onTestFinished(close);
    await verifyHistory(pool);
    await migrate(pool);
    await verifyHistory(pool);
    expect((await call("/assignments/work/workflow", "old")).feedback).toEqual(
      [],
    );
    expect((await call("/assignments/work/final", "old")).submission).toBe(
      "sub",
    );
    await call("/documents/joint", "old", undefined, 403);
  },
);

pg(
  "restricted proof never bypasses revocation, provider failure or logout during verification",
  async ({ onTestFinished }) => {
    let during = async () => true;
    const { call, pool, close } = await setup({
      eligible: async () => during(),
    });
    onTestFinished(close);
    const create = async () =>
      (
        await call("/tasks/t1/invitations", "teacher", {
          items: ["td1"],
          targets: [{ duty: "annotator", restricted: true }],
        })
      )[0].id;
    const link = "/invitations/" + (await create());
    const attempt = (path: string, status: number) =>
      call(path + "/accept", "other", { proof: "test" }, status);
    during = async () => {
      throw Error("platform down");
    };
    await attempt(link, 503);
    during = async () => {
      await call(link + "/revoke", "teacher", {});
      return true;
    };
    await attempt(link, 410);
    const second = "/invitations/" + (await create());
    during = async () => {
      await call("/sessions/logout", "other", {});
      return true;
    };
    await attempt(second, 401);
    expect((await pool.query("select id from assignments")).rowCount).toBe(0);
    expect((await pool.query("select actor from acceptances")).rowCount).toBe(
      0,
    );
  },
  15000,
);

async function acceptDue(
  call: Call,
  login: { id: string; token: string },
  due: Date,
) {
  const result = await call("/tasks", "teacher", {
    title: "劳务案",
    deadline: due.toISOString(),
    materials: [{ from: { document: sample } }],
    targets: [{ actor: login.id, duty: "annotator" }],
  });
  return (
    await call(
      "/invitations/" + result.invitations[0].id + "/accept",
      login.token,
      {},
    )
  ).assignments[0].id as string;
}
pg(
  "rescheduling invalidates consent and submission suppresses an already queued reminder",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_TEMPLATE_ID", "fixture-id");
    vi.stubEnv("WECHAT_TEMPLATE_FIELD", "thing1");
    await pool.query("update people set wechat='mini:person' where id='other'");
    const { paths, item } = await publish(call, {}, ["other"]);
    const path = paths[0]!;
    const subscribe = (epoch: number) =>
      call("/subscriptions", "other", {
        allowed: true,
        deadline: {
          assignmentId: path.split("/").pop(),
          epoch,
          templateId: "fixture-id",
        },
      });
    const schedule = async (epoch: number) => {
      await call(item + "/schedule", "teacher", {
        action: "reschedule",
        epoch,
        deadline: new Date(Date.now() + 3600000 + epoch * 60000).toISOString(),
      });
      await deadlines(pool);
    };
    await schedule(0);
    await subscribe(1);
    await schedule(1);
    const send = vi.fn(async () => true);
    expect(await deliver(pool, send)).toBe(false);
    await subscribe(2);
    const save = await call(path + "/versions", "other", {
      operationId: "save",
      document: sample,
    });
    await call(path + "/submissions", "other", {
      operationId: "done",
      versionId: save.document.versionId,
    });
    expect(await deliver(pool, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(
      (await call("/notifications", "other")).filter(
        (n: { kind: string }) => n.kind === "due",
      ),
    ).toHaveLength(2);
  },
);
pg(
  "WeChat adapter exchanges a code and sends only an authorized notice link",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });
    for (const [name, value] of Object.entries({
      WECHAT_APP_ID: "mini",
      WECHAT_APP_SECRET: "local-only",
      WECHAT_ACCESS_TOKEN: "test-only",
      WECHAT_TEMPLATE_ID: "mock",
      WECHAT_TEMPLATE_FIELD: "thing1",
    }))
      vi.stubEnv(name, value);
    const original = globalThis.fetch;
    const messages: unknown[] = [];
    vi.stubGlobal("fetch", async (input: string, opts: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === "127.0.0.1") return original(input, opts);
      if (url.origin !== "https://api.weixin.qq.com")
        throw Error("unexpected external request");
      if (url.pathname === "/sns/jscode2session") {
        const code = url.searchParams.get("js_code");
        if (code === "invalid") return Response.json({ errcode: 40029 });
        if (code === "down") return Response.json({}, { status: 503 });
        return Response.json({ openid: "synthetic", session_key: "private" });
      }
      if (url.pathname !== "/cgi-bin/message/subscribe/send")
        throw Error("unknown adapter");
      messages.push(JSON.parse(String(opts.body)));
      return Response.json({ errcode: 0 });
    });
    await call("/sessions/wechat", "", { code: "invalid" }, 401);
    await call("/sessions/wechat", "", { code: "down" }, 503);
    const login = await call("/sessions/wechat", "", { code: "ok" });
    expect(Object.keys(login).sort()).toEqual(["id", "needsProfile", "token"]);
    expect(login.needsProfile).toBe(true);
    await call("/me/profile", login.token, { displayName: "林老师" });
    expect(
      (await call("/sessions/wechat", "", { code: "ok" })).needsProfile,
    ).toBe(false);
    expect(await call("/subscriptions/config", login.token)).toEqual({
      templateId: "mock",
      field: "thing1",
    });
    vi.stubEnv("WECHAT_ACCESS_TOKEN", "");
    expect(await call("/subscriptions/config", login.token)).toEqual({
      templateId: null,
      field: null,
    });
    vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
    const person = await call("/me", login.token);
    expect(person.id).toBe(login.id);
    await call("/tasks/t1/invitations", "teacher", {
      items: ["td1"],
      targets: [{ actor: login.id, duty: "annotator", restricted: true }],
    });
    const [pending] = await call("/invitations", login.token);
    expect(pending.restricted).toBe(true);
    await call("/invitations/" + pending.id + "/accept", login.token, {}, 503);
    const [notice] = await call("/notifications", login.token);
    expect(await deliver(pool)).toBe(false);
    await call("/subscriptions", login.token, { allowed: true });
    expect(await call("/subscriptions", "other")).toEqual({ allowed: false });
    expect(await deliver(pool)).toBe(false);
    expect(messages).toEqual([]);
    const due = new Date(Date.now() + 3600000);
    const assignmentId = await acceptDue(call, login, due);
    await acceptDue(call, login, due);
    await deadlines(pool);
    const deadline = {
      assignmentId,
      epoch: 0,
      templateId: "mock",
    };
    await call("/subscriptions", login.token, { allowed: true, deadline });
    await call("/subscriptions", login.token, { allowed: false });
    await call("/subscriptions", login.token, { allowed: true });
    expect(await deliver(pool)).toBe(false);
    await call("/subscriptions", login.token, { allowed: true, deadline });
    expect(await deliver(pool)).toBe(true);
    expect(await deliver(pool)).toBe(false);
    const dueId = (
      await pool.query("select id from notices where kind='due' and copy=$1", [
        assignmentId,
      ])
    ).rows[0].id;
    expect(messages).toEqual([
      {
        touser: "synthetic",
        template_id: "mock",
        page: "pages/index/index?notice=" + dueId,
        data: {
          thing1: { value: "劳务案" },
          time8: {
            value: new Date(+due + 28800000)
              .toISOString()
              .slice(0, 16)
              .replace("T", " "),
          },
          phrase12: { value: "待提交" },
          thing5: { value: "请及时前往电脑端完成标注" },
        },
      },
    ]);
    await call("/invitations/" + pending.id + "/revoke", "teacher", {});
    await call("/notifications/" + notice.id, login.token, undefined, 403);
    expect(await call("/invitations", login.token)).toEqual([]);
  },
);

async function testGuide() {
  const dir = await mkdtemp(join(tmpdir(), "arg-upgrade-"));
  vi.stubEnv("GUIDE_DIR", dir);
  await writeFile(join(dir, "1.2.docx"), "integration guide fixture only");
  return {
    install: () =>
      writeFile(join(dir, "1.2.json"), JSON.stringify(sample.notation)),
    close: async () => {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

pg(
  "013 to 014 keeps old ZIP bytes, download history and queued work across migration retries",
  async ({ onTestFinished }) => {
    const guide = await testGuide();
    onTestFinished(guide.close);
    await guide.install();
    const { pool, call, close, oldArchive } = await setup({}, "013");
    onTestFinished(close);
    const historic = "/exports/historic",
      pending = "/exports/pending";
    const check = async () => {
      expect(await call(historic, "old")).toEqual({
        state: "ready",
        progress: 100,
        failureCode: null,
        retryable: false,
        downloads: [{ actor: "old", created: "2026-01-02T03:04:05.000Z" }],
      });
      expect(await call(pending, "old")).toEqual({
        state: "queued",
        progress: 0,
        failureCode: null,
        retryable: false,
        downloads: [],
      });
    };
    await check();
    await migrate(pool);
    await check();
    expect(
      (await pool.query("select name from migrations where name='014.sql'"))
        .rowCount,
    ).toBe(1);
    await call(historic + "/download", "other", {}, 403);
    await call(pending + "/build", "other", {}, 403);
    await call(pending + "/download", "old", {}, 409);
    const old = await call(historic + "/download", "old", {});
    expect(old.base64).toBe(oldArchive!.toString("base64"));
    expect((await call(historic, "old")).downloads).toHaveLength(2);
    expect(
      (await call("/imports", "old", { zip: old.base64 }))[0].relations,
    ).toEqual(sample.relations);
    await call(pending + "/build", "old", {});
    expect(await call(pending, "old")).toMatchObject({
      state: "ready",
      failureCode: null,
      retryable: false,
    });
    await call(pending + "/download", "old", {});
    await call("/items/prior-item/revoke", "old", { actor: "old" });
    for (const path of [historic, pending])
      await call(path + "/download", "old", {}, 403);
  },
  15000,
);

pg(
  "late ZIP failure cannot replace a concurrent ready job",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const guide = await testGuide();
    onTestFinished(guide.close);
    await call("/invitations/demo/accept", "demo-student", {});
    const actor = "demo-student";
    const task = await call("/exports", actor, {
      format: "zip",
      entries: [
        { name: "竞态", source: { assignment: "a1", version: "ver-07" } },
      ],
    });
    const path = "/exports/" + task.id;
    const route = routes.find((r) => r.name === "buildExport")!;
    const run = route.run;
    // Keep the real HTTP, ZIP and transaction paths. Delay only delivery of
    // the first build's missing-guide failure, without depending on sleeps.
    let signal!: () => void, release!: () => void;
    const failed = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = vi
      .spyOn(route, "run")
      .mockImplementationOnce(async (ctx, input) => {
        const action = await run(ctx, input);
        if (!(action instanceof OutsideTransaction))
          throw Error("Expected queued job");
        return new OutsideTransaction(
          action.actor,
          async () => {
            const result = await action.perform();
            if (!(result instanceof Failure) || result.code !== "UNAVAILABLE")
              throw Error("Expected missing guide");
            signal();
            await resume;
            return result;
          },
          action.finish,
        );
      });
    const delayed = call(path + "/build", actor, {});
    try {
      await Promise.race([
        failed,
        delayed.then(() => {
          throw Error("Late build returned early");
        }),
      ]);
      await guide.install();
      expect(await call(path + "/build", actor, {})).toEqual({
        state: "ready",
        progress: 100,
      });
      const before = await call(path + "/download", actor, {});
      release();
      expect(await delayed).toEqual({ state: "ready", progress: 100 });
      expect(await call(path + "/download", actor, {})).toEqual(before);
      expect(await call(path, actor)).toMatchObject({
        state: "ready",
        failureCode: null,
        retryable: false,
      });
      expect(
        (
          await pool.query(
            "select failure_code,state from exports where id=$1",
            [task.id],
          )
        ).rows,
      ).toEqual([{ state: "ready", failure_code: null }]);
    } finally {
      release();
      spy.mockRestore();
      await Promise.allSettled([delayed]);
    }
  },
  15000,
);

pg(
  "repeatable pending invitations survive list reload and expire independently of accepted work",
  async ({ onTestFinished }) => {
    const { pool, url, call, close } = await setup();
    onTestFinished(close);
    const me = "demo-student";
    const original = await call("/invitations/demo/accept", me, {});
    const first = await pendingInvitation(pool, url);
    const second = await pendingInvitation(pool, url);
    const restricted = await pendingInvitation(pool, url, true);
    expect(first.entry.id).not.toEqual(second.entry.id);
    expect(first.preview).toMatchObject({
      status: "pending",
      canAccept: true,
      assignments: [],
    });
    expect(restricted.preview).toMatchObject({
      status: "pending",
      restricted: true,
    });
    expect(await call("/invitations", me)).toEqual(
      expect.arrayContaining([first.entry, second.entry, restricted.entry]),
    );
    expect(await call("/invitations", "other")).toEqual([]);
    await call(first.revoke.path, "teacher", {});
    const path = "/invitations/" + first.entry.id;
    await call(path, me, undefined, 410);
    await call(path + "/accept", me, {}, 410);
    await call("/invitations/" + restricted.entry.id + "/accept", me, {}, 503);
    const accepted = await call(
      "/invitations/" + second.entry.id + "/accept",
      me,
      {},
    );
    expect(accepted.assignments).toHaveLength(1);
    expect(await call("/invitations", me)).toEqual([restricted.entry]);
    expect(await call("/invitations/demo", me)).toEqual(original);
  },
);

pg(
  "recipients can decline pending invitations without gaining access and can be invited again",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const me = "demo-student";
    await call("/invitations/demo/decline", "other", {}, 403);
    expect(await call("/invitations", me)).toEqual([
      expect.objectContaining({ id: "demo" }),
    ]);
    expect(await call("/invitations/demo/decline", me, {})).toEqual({
      ok: true,
    });
    expect(await call("/invitations/demo/decline", me, {})).toEqual({
      ok: true,
    });
    expect(await call("/invitations", me)).toEqual([]);
    await call("/invitations/demo", me, undefined, 410);
    await call("/invitations/demo/accept", me, {}, 410);
    expect(await call("/tasks", me)).toEqual([]);
    expect(
      (
        await pool.query(
          "select revoked,declined from acceptances where invitation='demo' and actor=$1",
          [me],
        )
      ).rows,
    ).toEqual([{ revoked: true, declined: true }]);
    expect(
      (
        await pool.query(
          "select count(*)::int n from notices where kind='accepted' and task='t1'",
        )
      ).rows[0].n,
    ).toBe(0);

    const [group] = await call("/tasks/t1/invitations", "teacher", {
      items: ["td1"],
      targets: [{ duty: "annotator" }],
    });
    const groupPath = "/invitations/" + group.id;
    expect(await call("/invitations", me)).toEqual([]);
    await call(groupPath + "/decline", "other", {});
    expect(await call(groupPath, me)).toMatchObject({
      status: "pending",
      canAccept: true,
    });
    expect(await call(groupPath + "/accept", me, {})).toMatchObject({
      status: "accepted",
      allocation: "assigned",
    });

    const [reinvite] = await call("/tasks/t1/invitations", "teacher", {
      items: ["td1"],
      targets: [{ actor: "other", duty: "annotator" }],
    });
    await call("/invitations/" + reinvite.id + "/decline", "other", {});
    const [fresh] = await call("/tasks/t1/invitations", "teacher", {
      items: ["td1"],
      targets: [{ actor: "other", duty: "annotator" }],
    });
    expect(fresh.id).not.toBe(reinvite.id);
    await call("/invitations/" + fresh.id + "/accept", "other", {});
    await call("/invitations/" + fresh.id + "/decline", "other", {}, 409);
  },
);

pg(
  "private messages bind the invitation to the receiving WeChat session and verify only once",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const platform = wechatFixture(onTestFinished);
    const { hooks, proof } = platform;
    const first = await call("/sessions/wechat", "", { code: "first" });
    const second = await call("/sessions/wechat", "", { code: "second" });
    expect(first.id).toBe(second.id);
    const sealed = (
      await pool.query("select wechat_key from sessions where digest=$1", [
        digest(first.token),
      ])
    ).rows[0].wechat_key;
    expect(Buffer.isBuffer(sealed)).toBe(true);
    expect(sealed.includes(platform.key)).toBe(false);
    async function invite(restricted = true) {
      const [row] = await call("/tasks/t1/invitations", "teacher", {
        items: ["td1"],
        targets: [{ duty: "annotator", restricted }],
      });
      return "/invitations/" + row.id;
    }
    const path = await invite();
    const issue = path + "/private-activity";
    const accept = path + "/accept";
    await call(issue, first.token, {}, 403);
    await call((await invite(false)) + "/private-activity", "teacher", {}, 400);
    vi.stubEnv("WECHAT_ACCESS_TOKEN", "");
    await call(issue, "teacher", {}, 503);
    vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
    expect(platform.count).toBe(0);
    const [a, b] = await Promise.all([
      call(issue, "teacher", {}),
      call(issue, "teacher", {}),
    ]);
    expect(a).toEqual(b);
    const calls = platform.count;
    expect(await call(issue, "teacher", {})).toEqual(a);
    expect(platform.count).toBe(calls);
    expect(await call(path, first.token)).not.toHaveProperty("activityId");
    const body = proof(a.activityId);
    await call(
      accept,
      first.token,
      { valid: true, activityId: a.activityId },
      400,
    );
    await call(accept, first.token, { proof: a.activityId }, 403);
    await call(accept, first.token, { ...body, proof: "also" }, 400);
    await call(
      accept,
      first.token,
      { privateMessage: { iv: "?", encryptedData: "bad" } },
      403,
    );
    const serialized = { proof: JSON.stringify(body.privateMessage) };
    for (const value of [
      "{",
      "null",
      JSON.stringify({ valid: true, activityId: a.activityId }),
      JSON.stringify({ ...body.privateMessage, valid: true }),
    ]) {
      await call(accept, first.token, { proof: value }, 403);
    }
    await call(accept, second.token, serialized, 403);
    await call(accept, second.token, body, 403);
    await call(accept, first.token, proof(a.activityId, "other-app"), 403);
    const other = await invite();
    await call(other + "/private-activity", "teacher", {});
    await call(other + "/accept", first.token, serialized, 403);
    await call(other + "/accept", first.token, body, 403);
    await pool.query(
      "update private_activities set expires=now() where activity_id=$1",
      [a.activityId],
    );
    await call(accept, first.token, body, 403);
    await call(accept, first.token, serialized, 403);
    const replacement = await call(issue, "teacher", {});
    expect(replacement.activityId).not.toBe(a.activityId);
    await call(accept, first.token, body, 403);
    expect((await call(path, first.token)).status).toBe("pending");
    const accepted = await call(
      accept,
      first.token,
      proof(replacement.activityId),
    );
    expect(accepted.assignments).toHaveLength(1);
    await call("/sessions/logout", first.token, {});
    expect(await call(accept, second.token, {})).toEqual(accepted);
    await pool.query("update sessions set expires=now() where digest=$1", [
      digest(second.token),
    ]);
    await clearExpiredKeys(pool);
    expect(
      (
        await pool.query(
          "select digest from sessions where wechat_key is not null",
        )
      ).rowCount,
    ).toBe(0);
    await call(accept, second.token, {}, 401);
    const withdrawn = await invite();
    hooks.duringIssue = async () => {
      await call(withdrawn + "/revoke", "teacher", {});
    };
    await call(withdrawn + "/private-activity", "teacher", {}, 410);
    expect(
      (await pool.query("select count(*)::int n from private_activities"))
        .rows[0].n,
    ).toBe(2);
  },
);

pg(
  "miniprogram private card reaches Nest and recovers exactly one assignment after response loss",
  async ({ onTestFinished }) => {
    const { pool, call, url, close } = await setup();
    onTestFinished(close);
    const { proof } = wechatFixture(onTestFinished);
    const login = await call("/sessions/wechat", "", { code: "first" });
    const [invite] = await call("/tasks/t1/invitations", "teacher", {
      items: ["td1"],
      targets: [{ actor: login.id, duty: "annotator", restricted: true }],
    });
    const path = "/invitations/" + invite.id;
    const { activityId } = await call(
      path + "/private-activity",
      "teacher",
      {},
    );
    const evidence = proof(activityId).privateMessage;
    const { client, state } = phone(url, invite.id, evidence);
    state.token = login.token;
    const accept = () =>
      acceptWithRecheck(client, invite.id, undefined, undefined, () =>
        privateProof(invite.id),
      );
    state.loseNextAcceptance = true;
    const result = await accept();
    expect(result).toMatchObject({
      kind: "accepted",
      recovered: true,
      invitation: {
        status: "accepted",
        restricted: true,
        allocation: "assigned",
      },
    });
    if (result.kind !== "accepted") throw result.error;
    const retry = await acceptWithRecheck(client, invite.id);
    expect(retry).toEqual({ ...result, recovered: false });
    const copies = await listAssignments(client);
    expect(copies).toHaveLength(1);
    expect(copies[0]!.id).toBe(result.invitation.assignments[0]!.id);
    expect(
      (
        await pool.query(
          "select copy from allocations where invitation=$1 and actor=$2",
          [invite.id, login.id],
        )
      ).rows,
    ).toEqual([{ copy: copies[0]!.id }]);
  },
);

pg(
  "miniprogram subscription decisions control retries without losing the in-app notice",
  async ({ onTestFinished }) => {
    const { pool, call, close, url } = await setup();
    onTestFinished(close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_TEMPLATE_ID", "fixture-id");
    vi.stubEnv("WECHAT_TEMPLATE_FIELD", "thing1");
    const { client, state } = phone(url);
    const login = await wechatLogin(client, "first");
    state.token = login.token;
    const [invite] = await call("/tasks/t1/invitations", "teacher", {
      items: ["td1"],
      targets: [{ actor: login.id, duty: "annotator" }],
    });
    const { templateId } = await call("/subscriptions/config", login.token);
    expect(templateId).toBe("fixture-id");
    const choose = async (allowed: boolean) => {
      state.subscribe = allowed;
      await updateSubscription(client, await requestReminder(templateId));
      expect(await readSubscription(client)).toEqual({ allowed });
    };
    const send = vi.fn(async () => false);
    await choose(false);
    expect(await deliver(pool, send)).toBe(false);
    const [notice] = await listNotifications(client);
    expect(notice?.invitationId).toBe(invite.id);
    await choose(true);
    expect(await deliver(pool, send)).toBe(false);
    expect(await deliver(pool, send)).toBe(false);
    await pool.query("update notices set next_try=now() where id=$1", [
      notice!.id,
    ]);
    await choose(false);
    expect(await deliver(pool, send)).toBe(false);
    expect(await openNotice(client, notice!.id)).toEqual(notice);
    await choose(true);
    await call("/invitations/" + invite.id + "/revoke", "teacher", {});
    expect(await deliver(pool, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(await listNotifications(client)).toEqual([]);
    await expect(openNotice(client, notice!.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  },
);

pg.each([true, false])(
  "slow WeChat delivery allows marking read and ignores stale results when the newer send returns %s",
  async (newer) => {
    const { pool, call, close, url } = await setup();
    onTestFinished(close);
    wechatFixture(onTestFinished);
    const { client, state } = phone(url);
    const login = await wechatLogin(client, "first");
    state.token = login.token;
    vi.stubEnv("WECHAT_TEMPLATE_ID", "fixture-id");
    vi.stubEnv("WECHAT_TEMPLATE_FIELD", "thing1");
    const assignmentId = await acceptDue(
      call,
      login,
      new Date(Date.now() + 3600000),
    );
    await call("/subscriptions", login.token, {
      allowed: true,
      deadline: { assignmentId, epoch: 0, templateId: "fixture-id" },
    });
    await deadlines(pool);
    const id = (await listNotifications(client)).find(
      (n) => n.kind === "due",
    )!.id;
    let finish!: (ok: boolean) => void;
    const waiting = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const started = vi.fn(() => waiting);
    const pending = deliver(pool, started);
    try {
      await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));
      const retry = vi.fn(async () => newer);
      expect(await deliver(pool, retry)).toBe(false);
      // A separate connection should be able to mark the same notice read immediately.
      await pool.query("select id from notices where id=$1 for update nowait", [
        id,
      ]);
      await markNoticeRead(client, id);
      expect((await openNotice(client, id)).read).toBe(true);
      await pool.query("update notices set next_try=now() where id=$1", [id]);
      expect(await deliver(pool, retry)).toBe(true);
      expect(retry).toHaveBeenCalledTimes(1);
    } finally {
      finish(!newer);
      await pending;
    }
    expect(
      (
        await pool.query(
          "select delivery,seen,attempts from notices where id=$1",
          [id],
        )
      ).rows,
    ).toEqual([
      { delivery: newer ? "sent" : "pending", seen: true, attempts: 1 },
    ]);
    if (!newer) {
      const failure = vi.fn(async () => false);
      for (let i = 2; i <= 6; i++) {
        await pool.query("update notices set next_try=now() where id=$1", [id]);
        expect(await deliver(pool, failure)).toBe(i <= 5);
      }
      expect(
        (
          await pool.query(
            "select delivery,attempts from notices where id=$1",
            [id],
          )
        ).rows,
      ).toEqual([{ delivery: "failed", attempts: 5 }]);
      expect((await openNotice(client, id)).read).toBe(true);
    }
  },
);

pg(
  "device login requires live WeChat consent and consumes once under concurrent polling",
  async ({ onTestFinished }) => {
    const platform = wechatFixture(onTestFinished);
    const { call, close, pool } = await setup({
      wechat: async (code) => ({ app: "mini", openid: code }),
    });
    onTestFinished(close);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    const first = await call("/sessions/wechat", "", { code: "first" });
    const second = await call("/sessions/wechat", "", { code: "second" });
    const root = "/sessions/device";
    const start = () => call(root, "", { client: "electron" });
    const { requestId, pollToken, client, expiresAt, qrImage } = await start();
    expect(qrImage).toBe(
      "data:image/png;base64," + Buffer.from("mini-code").toString("base64"),
    );
    expect(platform.codes.at(-1)).toEqual({
      scene: requestId,
      page: "pages/device-login/index",
      envVersion: "release",
      checkPath: true,
    });
    const secret = { requestId, pollToken };
    const path = root + "/" + requestId;
    const decision = path + "/decision";
    const approve = { decision: "approve" };
    const poll = root + "/poll";
    await call(path, "", undefined, 401);
    await call(path, "teacher", undefined, 403);
    expect(await call(path, first.token)).toEqual({ client, expiresAt });
    expect(await call(poll, "", secret)).toEqual({ status: "pending" });
    await call(poll, "", { requestId, pollToken: "0".repeat(64) }, 410);
    await call(decision, first.token, { ...approve, actor: second.id }, 400);
    await call(decision, first.token, approve);
    await call(decision, second.token, approve, 410);
    expect(
      (
        await Promise.all([
          call(poll, "", secret, [200, 410]),
          call(poll, "", secret, [200, 410]),
        ])
      ).sort(),
    ).toEqual([200, 410]);
    expect(
      (
        await pool.query(
          "select actor,wechat_key from sessions where channel='device'",
        )
      ).rows,
    ).toEqual([{ actor: first.id, wechat_key: null }]);
    await call(poll, "", secret, 410);
    const expired = await start();
    await pool.query("update device_logins set expires=now() where id=$1", [
      expired.requestId,
    ]);
    await call(
      root + "/" + expired.requestId + "/decision",
      first.token,
      approve,
      410,
    );
    for (const action of ["cancel", "reject", "logout"]) {
      const { requestId, pollToken } = await start();
      const body = { requestId, pollToken };
      const url = root + "/" + requestId + "/decision";
      if (action === "cancel") await call(root + "/cancel", "", body);
      else if (action === "reject")
        await call(url, first.token, { decision: "reject" });
      else {
        await call(url, first.token, approve);
        await call("/sessions/logout", first.token, {});
      }
      await call(poll, "", body, 410);
    }
    vi.stubEnv("NODE_ENV", undefined);
    vi.stubEnv("ARG_TEST_PG", undefined);
    await call("/me", "teacher", undefined, 401);
    vi.stubEnv("ARG_TEST_PG", "1");
    vi.stubEnv("NODE_ENV", "production");
    await call(root, "", { client: "web" }, 503);
    await call("/me", "teacher", undefined, 401);
    vi.stubEnv("WECHAT_APP_ID", "unrelated-app");
    await call("/me", second.token, undefined, 401);
    vi.stubEnv("WECHAT_APP_ID", "mini");
    expect((await call("/me", second.token)).id).toBe(second.id);
    await pool.query("update wechat_issuer set app='lab'");
    await pool.query("update people set wechat='lab:second' where id=$1", [
      second.id,
    ]);
    vi.stubEnv("WECHAT_APP_ID", "lab");
    await call("/me", second.token, undefined, 401);
  },
);

pg(
  "production device login issues and verifies an independent device session",
  async ({ onTestFinished }) => {
    const platform = wechatFixture(onTestFinished);
    const { call, close, pool } = await setup();
    onTestFinished(close);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "on");
    const root = "/sessions/device";
    const phoneLogin = await call("/sessions/wechat", "", { code: "first" });
    const live = await call(root, "", { client: "web" });
    expect(live.qrImage.startsWith("data:image/png;base64,")).toBe(true);
    expect(platform.codes.at(-1)).toEqual({
      scene: live.requestId,
      page: "pages/device-login/index",
      envVersion: "release",
      checkPath: true,
    });
    expect(await call(root + "/" + live.requestId, phoneLogin.token)).toEqual({
      client: "web",
      expiresAt: live.expiresAt,
    });
    await call(root + "/" + live.requestId + "/decision", phoneLogin.token, {
      decision: "approve",
    });
    const polled = await call(root + "/poll", "", {
      requestId: live.requestId,
      pollToken: live.pollToken,
    });
    const device = polled.session;
    expect(device.id).toBe(phoneLogin.id);
    expect(device.token).not.toBe(phoneLogin.token);
    expect(
      (
        await pool.query("select channel from sessions where digest=$1", [
          digest(device.token),
        ])
      ).rows[0].channel,
    ).toBe("device");
    expect(await call("/me", device.token)).toEqual(
      await call("/me", phoneLogin.token),
    );
    expect(await call("/tasks", device.token)).toEqual([]);
    const second = await call(root, "", { client: "electron" });
    await call(
      root + "/" + second.requestId + "/decision",
      device.token,
      { decision: "approve" },
      403,
    );
    vi.stubEnv("WECHAT_APP_ID", "other-mini");
    await call("/me", device.token, undefined, 401);
    vi.stubEnv("WECHAT_APP_ID", "mini");
    expect((await call("/me", device.token)).id).toBe(phoneLogin.id);
    await call("/sessions/logout", phoneLogin.token, {});
    expect((await call("/me", device.token)).id).toBe(phoneLogin.id);
    await call("/sessions/logout", device.token, {});
    await call("/me", device.token, undefined, 401);

    platform.hooks.codeError = 85412;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const rowsBefore = (
      await pool.query("select count(*)::int n from device_logins")
    ).rows[0].n;
    await call(root, "", { client: "web" }, 503);
    expect(
      (await pool.query("select count(*)::int n from device_logins")).rows[0].n,
    ).toBe(rowsBefore);
    expect(JSON.stringify(warn.mock.calls)).toContain("85412");
    warn.mockRestore();
    delete platform.hooks.codeError;
    vi.stubEnv("WECHAT_ACCESS_TOKEN", "");
    await call(root, "", { client: "web" }, 503);
    vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
    vi.stubEnv("WECHAT_DEVICE_CODE_ENV", "trial");
    const trial = await call(root, "", { client: "web" });
    expect(platform.codes.at(-1)).toEqual({
      scene: trial.requestId,
      page: "pages/device-login/index",
      envVersion: "trial",
      checkPath: false,
    });
    vi.stubEnv("WECHAT_DEVICE_CODE_ENV", "release");

    const again = await call("/sessions/wechat", "", { code: "first" });
    const next = await call(root, "", { client: "electron" });
    await call(root + "/" + next.requestId + "/decision", again.token, {
      decision: "approve",
    });
    const secondDevice = (
      await call(root + "/poll", "", {
        requestId: next.requestId,
        pollToken: next.pollToken,
      })
    ).session;
    expect((await call("/me", secondDevice.token)).id).toBe(again.id);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "off");
    await call("/me", secondDevice.token, undefined, 401);
    await call(root, "", { client: "web" }, 503);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "on");
    expect((await call("/me", secondDevice.token)).id).toBe(again.id);
  },
);

pg(
  "management invitation list follows task management, scope, acceptance, deadlines and withdrawal",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const t = await call("/tasks", "teacher", {
      title: "同名",
      materials: [{ from: { document: sample } }],
      targets: [
        { duty: "annotator", actor: "other" },
        { duty: "annotator", restricted: true },
        { duty: "reviewer" },
      ],
    });
    const path = "/tasks/" + t.id + "/invitations";
    const [link] = await call(path, "teacher", {
      targets: [{ actor: "delegate", duty: "annotator" }],
    });
    await call("/invitations/" + link.id + "/accept", "delegate", {});
    const grant = (enabled: boolean) =>
      call("/tasks/" + t.id + "/managers", "teacher", {
        actor: "delegate",
        enabled,
      });
    await grant(true);
    const rows = await call(path, "delegate");
    expect(rows).toEqual(await call(path));
    expect(rows).toHaveLength(3);
    expect(
      rows.find((x: { restricted: boolean }) => x.restricted),
    ).toMatchObject({
      id: t.invitations[1].id,
      task: t.id,
      item: t.items[0],
      actor: null,
    });
    expect(JSON.stringify(rows)).not.toContain("activityId");
    await call(path, "other", undefined, 403);
    await call("/invitations/" + t.invitations[0].id + "/accept", "other", {});
    expect(await call(path)).toHaveLength(2);
    const [group] = await call(path, "delegate", {
      targets: [{ duty: "annotator" }],
    });
    await call("/invitations/" + group.id + "/accept", "other", {});
    expect(await call(path)).toHaveLength(3);
    await call("/invitations/" + group.id + "/revoke", "delegate", {});
    await grant(false);
    await call(path, "delegate", undefined, 403);
    await pool.query("update cases set deadline=now() where task=$1", [t.id]);
    expect(await call(path)).toMatchObject([{ role: "reviewer" }]);
    await pool.query("update invitations set expires=now() where task=$1", [
      t.id,
    ]);
    expect(await call(path)).toEqual([]);
  },
);

pg(
  "first acceptance notifies the task owner once and stays private",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const accepted = async (actor: string) =>
      (await call("/notifications", actor)).filter(
        (n: { kind: string }) => n.kind === "accepted",
      );
    expect(await accepted("teacher")).toEqual([]);
    await call("/invitations/demo/accept", "demo-student", {});
    const notices = await accepted("teacher");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: "accepted",
      taskId: "t1",
      assignmentId: null,
      invitationId: null,
      read: false,
    });
    await call("/invitations/demo/accept", "demo-student", {});
    expect(await accepted("teacher")).toHaveLength(1);
    await call("/notifications/" + notices[0].id, "other", undefined, 403);
    await call(
      "/notifications/" + notices[0].id + "/read",
      "demo-student",
      {},
      403,
    );
    await call("/notifications/" + notices[0].id + "/read", "teacher", {});
    expect(
      await call("/notifications/" + notices[0].id, "teacher"),
    ).toMatchObject({ read: true });
    const task = await call("/tasks", "teacher", {
      title: "群邀请接受通知",
      materials: [{ from: { document: sample } }],
      targets: [{ duty: "annotator" }],
    });
    await call(
      "/invitations/" + task.invitations[0].id + "/accept",
      "other",
      {},
    );
    expect(
      (await accepted("teacher")).filter(
        (n: { taskId: string }) => n.taskId === task.id,
      ),
    ).toHaveLength(1);
    expect(
      (
        await pool.query(
          "select count(*)::int n from notices where kind='accepted'",
        )
      ).rows[0].n,
    ).toBe(2);
  },
);

pg(
  "workbench creates a task from a cloud document and both ends share one assignment",
  async ({ onTestFinished }) => {
    const { pool, call, close, url } = await setup();
    onTestFinished(close);
    wechatFixture(onTestFinished);
    vi.stubEnv("VITE_ARG_API_BASE_URL", url);
    const { client, state } = phone(url);
    const login = await wechatLogin(client, "first");
    state.token = login.token;
    const api = assignmentApi(login.token);
    const created = await api.createDocument({
      operationId: "cloud-doc-1",
      document: sample as unknown as Doc,
    });
    expect(
      (await api.documents()).map(({ id, head }) => ({ id, head })),
    ).toContainEqual({ id: created.documentId, head: created.versionId });
    const read = await api.document(created.documentId);
    expect(read.document).toEqual(created);
    expect(read.history).toHaveLength(1);
    const task = await api.publishTask({
      title: "跨端云文书任务",
      materials: [
        { from: { library: created.documentId, version: created.versionId } },
      ],
    });
    const [invite] = await api.allocateInvitations(task.id, {
      items: task.items,
      targets: [{ actor: login.id, duty: "annotator" }],
    });
    if (!invite) throw new Error("missing invitation");
    expect(await api.shareableInvitations(task.id)).toEqual([
      expect.objectContaining({ id: invite.id, actor: login.id }),
    ]);
    const accepted = await acceptWithRecheck(client, invite.id);
    if (accepted.kind !== "accepted") throw accepted.error;
    const assignment = accepted.invitation.assignments[0]!;
    expect(await api.tasks()).toContainEqual(
      expect.objectContaining({
        id: task.id,
        created: true,
        participating: true,
        canManage: true,
      }),
    );
    expect(await api.list()).toMatchObject([{ id: assignment.id }]);
    const workspace = await api.open(assignment.id);
    expect(workspace.document.documentId).toBe(created.documentId);
    const saved = await api.save(assignment.id, {
      operationId: "workbench-save-1",
      document: workspace.document,
    });
    const receipt = await api.submit(assignment.id, {
      operationId: "workbench-submit-1",
      versionId: saved.document.versionId,
    });
    expect(receipt).toMatchObject({
      assignmentId: assignment.id,
      versionId: saved.document.versionId,
    });
    const mobile = await openAssignment(client, assignment.id);
    expect(mobile.assignment).toMatchObject({
      id: assignment.id,
      versionId: saved.document.versionId,
      submittedVersionId: saved.document.versionId,
    });
    const notices = await listNotifications(client);
    expect(notices.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining(["assigned", "accepted", "submitted"]),
    );
    const assigned = notices.find(({ kind }) => kind === "assigned")!;
    await markNoticeRead(client, assigned.id);
    expect((await openNotice(client, assigned.id)).read).toBe(true);
    await call("/assignments/" + assignment.id, "other", undefined, 403);
    await api.logout();
    await expect(api.myIdentity()).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
    });
    expect(
      (
        await pool.query(
          "select count(*)::int n from submissions where copy=$1",
          [assignment.id],
        )
      ).rows[0].n,
    ).toBe(1);
  },
);

pg(
  "cross-end personal library copy and soft deletion keep task copies, assignments and history intact",
  async ({ onTestFinished }) => {
    const { pool, call, close, url } = await setup();
    onTestFinished(close);
    wechatFixture(onTestFinished);
    vi.stubEnv("VITE_ARG_API_BASE_URL", url);
    const { client, state } = phone(url);
    const login = await wechatLogin(client, "first");
    state.token = login.token;
    const api = assignmentApi(login.token);
    const created = await api.createDocument({
      operationId: "cross-library-1",
      document: sample as unknown as Doc,
    });
    const edited = await api.saveDocument(created.documentId, {
      operationId: "cross-library-save-1",
      expectedHead: created.versionId,
      document: {
        ...created,
        metadata: { ...created.metadata, title: "跨端云文书" },
      },
    });
    expect(edited.versionId).not.toBe(created.versionId);
    expect((await api.document(created.documentId)).document).toEqual(edited);
    const task = await api.publishTask({
      title: "跨端文书库任务",
      materials: [
        { from: { library: created.documentId, version: edited.versionId } },
      ],
    });
    const [invite] = await api.allocateInvitations(task.id, {
      items: task.items,
      targets: [{ actor: login.id, duty: "annotator" }],
    });
    const accepted = await acceptWithRecheck(client, invite!.id);
    if (accepted.kind !== "accepted") throw accepted.error;
    const assignment = accepted.invitation.assignments[0]!;
    const workspace = await api.open(assignment.id);
    const saved = await api.save(assignment.id, {
      operationId: "cross-library-assignment-save",
      document: workspace.document,
    });
    const submitted = await api.submit(assignment.id, {
      operationId: "cross-library-assignment-submit",
      versionId: saved.document.versionId,
    });
    expect(submitted.versionId).toBe(saved.document.versionId);
    expect(
      await putAssignmentIntoLibrary(
        client,
        assignment.id,
        saved.document.versionId,
      ),
    ).toBe("added");
    expect(
      await putAssignmentIntoLibrary(
        client,
        assignment.id,
        saved.document.versionId,
      ),
    ).toBe("already");
    const listed = await api.documents();
    const retained = listed.find(
      (row) =>
        row.origin &&
        typeof row.origin === "object" &&
        (row.origin as Record<string, unknown>).assignment === assignment.id,
    );
    expect(retained).toBeDefined();
    expect(retained!.id).not.toBe(created.documentId);
    expect(retained!.origin).toMatchObject({
      task: task.id,
      assignment: assignment.id,
    });
    expect(listed.some((row) => row.id === created.documentId)).toBe(true);

    const personal = await api.document(retained!.id);
    const personalSaved = await api.saveDocument(retained!.id, {
      operationId: "cross-library-personal-save",
      expectedHead: personal.document.versionId,
      document: {
        ...personal.document,
        metadata: { ...personal.document.metadata, title: "个人保留副本" },
      },
    });
    expect(personalSaved.versionId).not.toBe(personal.document.versionId);
    expect((await api.open(assignment.id)).assignment.versionId).toBe(
      saved.document.versionId,
    );
    expect((await api.document(created.documentId)).document.versionId).toBe(
      edited.versionId,
    );

    const teacherDoc = await call("/documents", "teacher", {
      document: sample,
    });
    const remove = async (id: string, user: string) => {
      const res = await fetch(url + "/documents/" + id, {
        method: "DELETE",
        headers: {
          authorization: "Bearer " + user,
          "Content-Type": "application/json",
        },
      });
      const data = await res.json();
      assertPayload("/documents/" + id, "delete", res.status, data);
      return { status: res.status, data };
    };
    expect(await remove(teacherDoc.documentId, login.token)).toEqual({
      status: 403,
      data: { code: "FORBIDDEN" },
    });
    expect((await remove(retained!.id, login.token)).data).toEqual({
      ok: true,
    });
    expect((await api.documents()).some((row) => row.id === retained!.id)).toBe(
      false,
    );
    await expect(api.document(retained!.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await remove(created.documentId, login.token)).data).toEqual({
      ok: true,
    });
    expect((await api.documents()).map((row) => row.id)).not.toContain(
      created.documentId,
    );

    const reopened = await api.open(assignment.id);
    expect(reopened.assignment.versionId).toBe(saved.document.versionId);
    expect(reopened.assignment.submittedVersionId).toBe(
      saved.document.versionId,
    );
    expect(
      (await api.assignmentHistory(assignment.id)).versions.length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      (
        await pool.query(
          "select count(*)::int n from submissions where copy=$1",
          [assignment.id],
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      (
        await pool.query(
          "select count(*)::int n from revisions where copy=$1",
          [created.documentId],
        )
      ).rows[0].n,
    ).toBeGreaterThanOrEqual(2);
    expect(
      (await call("/documents", "teacher")).map(
        (row: { id: string }) => row.id,
      ),
    ).toContain(teacherDoc.documentId);
  },
);

pg(
  "miniprogram decline stays consistent with notifications and task participation",
  async ({ onTestFinished }) => {
    const { pool, call, close, url } = await setup();
    onTestFinished(close);
    wechatFixture(onTestFinished);
    const { client, state } = phone(url);
    const login = await wechatLogin(client, "first");
    state.token = login.token;
    const task = await call("/tasks", "teacher", {
      title: "拒绝邀请联调",
      materials: [{ from: { document: sample } }],
      targets: [{ actor: login.id, duty: "annotator" }],
    });
    const invitation = task.invitations[0];
    expect(await listPendingInvitations(client)).toEqual([
      expect.objectContaining({ id: invitation.id, title: "拒绝邀请联调" }),
    ]);
    expect(await listNotifications(client)).toEqual([
      expect.objectContaining({ kind: "invited", taskId: task.id }),
    ]);
    expect(await previewInvitation(client, invitation.id)).toMatchObject({
      status: "pending",
      canAccept: true,
      role: "annotator",
    });
    expect(await declineInvitation(client, invitation.id)).toEqual({
      ok: true,
    });
    expect(await declineInvitation(client, invitation.id)).toEqual({
      ok: true,
    });
    expect(await listPendingInvitations(client)).toEqual([]);
    await expect(
      previewInvitation(client, invitation.id),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(
      acceptWithRecheck(client, invitation.id),
    ).resolves.toMatchObject({
      kind: "rejected",
      error: { code: "UNAVAILABLE" },
    });
    expect(await listNotifications(client)).toEqual([]);
    expect(await listMyTasks(client)).toEqual([]);
    expect(
      await call("/tasks/" + task.id + "/participants", "teacher"),
    ).toEqual([]);
    expect(
      await call("/tasks/" + task.id + "/progress", "teacher"),
    ).toMatchObject([{ assigned: 0, submitted: 0 }]);

    const [reinforce] = await call(
      "/tasks/" + task.id + "/invitations",
      "teacher",
      {
        items: task.items,
        targets: [{ actor: login.id, duty: "annotator" }],
      },
    );
    expect(reinforce.id).not.toBe(invitation.id);
    expect(await listPendingInvitations(client)).toEqual([
      expect.objectContaining({ id: reinforce.id }),
    ]);
    expect(await listNotifications(client)).toEqual([
      expect.objectContaining({ kind: "invited", taskId: task.id }),
    ]);
    const accepted = await acceptWithRecheck(client, reinforce.id);
    if (accepted.kind !== "accepted") throw accepted.error;
    expect(await listPendingInvitations(client)).toEqual([]);
    expect(
      await call("/tasks/" + task.id + "/participants", "teacher"),
    ).toEqual([
      expect.objectContaining({ actor: login.id, invitation: reinforce.id }),
    ]);
    expect(
      await call("/tasks/" + task.id + "/progress", "teacher"),
    ).toMatchObject([{ assigned: 1, submitted: 0 }]);
    await expect(declineInvitation(client, reinforce.id)).rejects.toMatchObject(
      { code: "VERSION_CONFLICT" },
    );

    const expiredTask = await call("/tasks", "teacher", {
      title: "过期邀请联调",
      materials: [{ from: { document: sample } }],
      targets: [{ actor: login.id, duty: "annotator" }],
    });
    const expiredInvitation = expiredTask.invitations[0];
    await pool.query(
      "update invitations set expires=now() - interval '1 minute' where id=$1",
      [expiredInvitation.id],
    );
    await expect(
      declineInvitation(client, expiredInvitation.id),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });

    const revokedTask = await call("/tasks", "teacher", {
      title: "撤销邀请联调",
      materials: [{ from: { document: sample } }],
      targets: [{ actor: login.id, duty: "annotator" }],
    });
    const revokedInvitation = revokedTask.invitations[0];
    await call(
      "/invitations/" + revokedInvitation.id + "/revoke",
      "teacher",
      {},
    );
    await expect(
      declineInvitation(client, revokedInvitation.id),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
  },
);

pg(
  "E01 E02 E06 E07 same WeChat actor accepts on phone, submits V8 on desktop and sees V9 unsubmitted on phone",
  async ({ onTestFinished }) => {
    const { pool, call, close, url } = await setup();
    onTestFinished(close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    vi.stubEnv("VITE_ARG_API_BASE_URL", url);
    const { client, state } = phone(url);
    const mobile = await wechatLogin(client, "first");
    state.token = mobile.token;
    const root = "/sessions/device";
    const { requestId, pollToken } = await call(root, "", {
      client: "web",
    });
    const path = root + "/" + requestId;
    expect(await call(path, mobile.token)).toMatchObject({
      client: "web",
    });
    await call(path + "/decision", mobile.token, { decision: "approve" });
    const { session } = await call(root + "/poll", "", {
      requestId,
      pollToken,
    });
    expect(session.id).toBe(mobile.id);
    expect(session.token).not.toBe(mobile.token);
    expect(await call("/me", session.token)).toEqual(
      await call("/me", mobile.token),
    );
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "off");
    await call("/me", session.token, undefined, 401);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    const next = await call(root, "", { client: "web" });
    await call(
      root + "/" + next.requestId + "/decision",
      session.token,
      { decision: "approve" },
      403,
    );
    const task = await call("/tasks", "teacher", {
      title: "劳务案",
      materials: [{ from: { document: sample } }],
      targets: [{ duty: "annotator" }],
    });
    const [share] = await call("/tasks/" + task.id + "/invitations");
    const accepted = await acceptWithRecheck(client, share.id);
    if (accepted.kind !== "accepted") throw accepted.error;
    const id = accepted.invitation.assignments[0]!.id;
    const desktop = assignmentApi(session.token);
    const start = await desktop.open(id);
    expect(start.document.versionId).toBe(sample.versionId);
    const eight = await desktop.save(id, {
      operationId: "save-v8",
      document: sample as unknown as Doc,
    });
    const body = {
      operationId: "submit-v8",
      versionId: eight.document.versionId,
    };
    const receipt = await desktop.submit(id, body);
    const nine = await desktop.save(id, {
      operationId: "save-v9",
      document: eight.document,
    });
    expect(await listAssignments(client)).toMatchObject([
      {
        id,
        versionId: nine.document.versionId,
        submittedVersionId: eight.document.versionId,
      },
    ]);
    const schedule = "/items/" + task.items[0] + "/schedule";
    await call(schedule, "teacher", { action: "close", epoch: 0 });
    expect(await desktop.submit(id, body)).toEqual(receipt);
    expect(await call("/operations/submit-v8", session.token)).toEqual(receipt);
    await expect(
      desktop.submit(id, {
        operationId: "submit-new",
        versionId: nine.document.versionId,
      }),
    ).rejects.toMatchObject({ code: "CLOSED" });
    await call(schedule, "teacher", { action: "reopen", epoch: 1 });
    expect(
      (await pool.query("select version from submissions where copy=$1", [id]))
        .rows,
    ).toEqual([{ version: body.versionId }]);
    await call("/sessions/logout", session.token, {});
    await call("/me", session.token, undefined, 401);
    expect((await call("/me", mobile.token)).id).toBe(mobile.id);
  },
);

pg(
  "E10 E13 private answers stay out of history, retained documents, downloads and stale receipts",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const teaching = { feedback: "manual", record: true };
    const { paths, item } = await publish(call, { teaching }, [
      "demo-student",
      "other",
    ]);
    const actor = "demo-student";
    const path = paths[0]!;
    const version = sample.versionId;
    const receipt = await call(path + "/submissions", actor, {
      operationId: "private-work",
      versionId: version,
    });
    const own = await call(path, actor);
    const copy = own.assignment.id;
    const self = { assignment: copy, version };
    const job = await call("/exports", actor, {
      format: "json",
      entries: [{ name: "own", source: self }],
    });
    const url = "/exports/" + job.id;
    await call(url + "/build", actor, {});
    const file = await call(url + "/download", actor, {});
    const personal = await call(path + "/save-as", actor, { version });
    for (const d of [
      JSON.parse(Buffer.from(file.base64, "base64").toString()),
      personal,
      await call(path + "/versions/" + version, actor),
    ]) {
      expect(d.annotations).toEqual([]);
      expect(d.relations).toEqual([]);
      expect(d).not.toHaveProperty("answer");
    }
    await call(
      "/exports",
      "other",
      { format: "json", entries: [{ name: "foreign", source: self }] },
      403,
    );
    await call(
      paths[1] + "/feedback",
      "other",
      { submission: receipt.id },
      403,
    );
    await call(item + "/answer", actor, undefined, 403);
    await call(item + "/release", "teacher", {});
    await call(
      paths[1] + "/feedback",
      "other",
      { submission: receipt.id },
      403,
    );
    expect(
      (await call(path + "/feedback", actor, { submission: receipt.id }))
        .answer,
    ).toEqual(sample);
    const notice = (await call("/notifications", actor)).find(
      (n: { assignmentId: string }) => n.assignmentId === copy,
    );
    expect(notice).toBeDefined();
    const counts = async () =>
      (
        await pool.query(
          `select
     (select count(*)::int from revisions where copy=$1) versions,
     (select count(*)::int from operations where copy=$1) operations,
     (select count(*)::int from downloads where job=$2) downloads`,
          [copy, job.id],
        )
      ).rows[0];
    const prior = await counts();
    await call(item + "/revoke", "teacher", { actor });
    await call(
      path + "/versions",
      actor,
      { operationId: "revoked-save", document: own.document },
      403,
    );
    for (const endpoint of [
      path,
      path + "/history",
      "/notifications/" + notice.id,
      "/operations/private-work",
    ])
      await call(endpoint, actor, undefined, 403);
    await call(url + "/download", actor, {}, 403);
    await call(
      path + "/submissions",
      actor,
      { operationId: "after-removal", versionId: version },
      403,
    );
    expect(
      (
        await pool.query(
          "select count(*)::int n from submissions where copy=$1",
          [copy],
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      (await pool.query("select 1 from operations where id='after-removal'"))
        .rowCount,
    ).toBe(0);
    expect(await counts()).toEqual(prior);
    expect(
      (await call("/documents/" + personal.documentId, actor)).document,
    ).toEqual(personal);
  },
);

pg(
  "E07 E14 admission before a competing close retains one receipt, the reverse order admits no write",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    const actor = "demo-student";
    for (const closeFirst of [false, true]) {
      const { paths, item, result } = await publish(call, {}, [actor]);
      const submit = {
        operationId: "compete-" + closeFirst,
        versionId: sample.versionId,
      };
      const endpoint = paths[0] + "/submissions";
      const deliver = () =>
        call(endpoint, actor, submit, closeFirst ? 409 : 200);
      const stop = () =>
        call(item + "/schedule", "teacher", { action: "close", epoch: 0 });
      const blocker = await pool.connect();
      const running: Promise<unknown>[] = [];
      try {
        await blocker.query("begin");
        await blocker.query("select id from cases where id=$1 for update", [
          result.items[0],
        ]);
        const wait = async (n: number) => {
          await vi.waitFor(
            async () => {
              await blocker.query("select pg_stat_clear_snapshot()");
              const r = await blocker.query(
                "select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like '%from cases c join tasks t%' and pid<>pg_backend_pid()",
              );
              expect(r.rows[0].n).toBeGreaterThanOrEqual(n);
            },
            { timeout: 3000 },
          );
        };
        running.push(closeFirst ? stop() : deliver());
        await wait(1);
        running.push(closeFirst ? deliver() : stop());
        await wait(2);
      } finally {
        await blocker.query("rollback");
        blocker.release();
        await Promise.all(running);
      }
      const count = closeFirst ? 0 : 1;
      const state = await call(paths[0]!, actor);
      expect(state.assignment).toMatchObject({
        epoch: 1,
        closed: true,
        submittedVersionId: closeFirst ? null : sample.versionId,
      });
      if (!closeFirst)
        expect(await deliver()).toEqual(
          await call("/operations/" + submit.operationId, actor),
        );
      expect(
        (
          await pool.query(
            "select 1 from operations where actor=$1 and id=$2",
            [actor, submit.operationId],
          )
        ).rowCount,
      ).toBe(count);
      expect(
        (
          await pool.query("select 1 from submissions where copy=$1", [
            state.assignment.id,
          ])
        ).rowCount,
      ).toBe(count);
    }
  },
  20000,
);

pg(
  "E12 late acceptance keeps both in-app deadlines when only A is subscribed",
  async ({ onTestFinished }) => {
    const { pool, call, close, url } = await setup();
    onTestFinished(close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_TEMPLATE_ID", "fixture-id");
    vi.stubEnv("WECHAT_TEMPLATE_FIELD", "thing1");
    const { client, state } = phone(url);
    const login = await wechatLogin(client, "first");
    state.token = login.token;
    const due = new Date(Date.now() + 3600000).toISOString();
    const create = async (title: string) =>
      (
        await call("/tasks", "teacher", {
          title,
          deadline: due,
          materials: [{ from: { document: sample } }],
          targets: [{ actor: login.id, duty: "annotator" }],
        })
      ).invitations[0].id as string;
    const first = await create("劳务案 A");
    const second = await create("劳务案 B");
    // The scheduler may have scanned both cases before the phone opens either invitation.
    await deadlines(pool);
    async function accept(id: string) {
      const result = await acceptWithRecheck(client, id);
      if (result.kind !== "accepted") throw result.error;
      return result.invitation.assignments[0]!.id;
    }
    const a = await accept(first);
    const b = await accept(second);
    expect(await accept(second)).toBe(b);
    const { templateId } = await call("/subscriptions/config", login.token);
    const body = {
      allowed: true,
      deadline: { assignmentId: a, epoch: 0, templateId },
    };
    await call("/subscriptions", "other", body, 403);
    await call("/subscriptions", login.token, body);
    await deadlines(pool);
    const notices = (await listNotifications(client)).filter(
      (n) => n.kind === "due",
    );
    expect(notices.map((n) => n.assignmentId).sort()).toEqual([a, b].sort());
    const id = notices.find((n) => n.assignmentId === a)!.id;
    const attempt = vi.fn(async () => false);
    expect(await deliver(pool, attempt)).toBe(true);
    expect(await deliver(pool, attempt)).toBe(false);
    await markNoticeRead(client, id);
    expect((await openNotice(client, id)).read).toBe(true);
    await pool.query("update notices set next_try=now() where kind='due'");
    attempt.mockResolvedValue(true);
    expect(await deliver(pool, attempt)).toBe(true);
    expect(await deliver(pool, attempt)).toBe(false);
    expect(attempt.mock.calls).toEqual([
      [expect.objectContaining({ id })],
      [expect.objectContaining({ id })],
    ]);
    const rows = await pool.query(
      "select copy,seen,attempts,delivery from notices where kind='due' order by attempts desc",
    );
    expect(rows.rows).toEqual([
      { copy: a, seen: true, attempts: 2, delivery: "sent" },
      { copy: b, seen: false, attempts: 0, delivery: "pending" },
    ]);
    expect((await pool.query("select copy from deadline_grants")).rows).toEqual(
      [{ copy: a }],
    );
  },
);

pg(
  "E07 E12 E13 a pending reminder cannot survive reopening, withdrawal or expiry",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup();
    onTestFinished(close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_TEMPLATE_ID", "fixture-id");
    vi.stubEnv("WECHAT_TEMPLATE_FIELD", "thing1");
    const login = await call("/sessions/wechat", "", { code: "first" });
    const due = new Date(Date.now() + 3600000);
    const send = vi.fn(async () => true);
    const register = (assignmentId: string, epoch: number, status = 200) =>
      call(
        "/subscriptions",
        login.token,
        {
          allowed: true,
          deadline: { assignmentId, epoch, templateId: "fixture-id" },
        },
        status,
      );
    const queued = async () => {
      const copy = await acceptDue(call, login, due);
      await register(copy, 0);
      await deadlines(pool);
      const { assignment } = await call("/assignments/" + copy, login.token);
      return { copy, path: "/items/" + assignment.taskDocumentId };
    };
    const a = await queued();
    const schedule = a.path + "/schedule";
    await call(schedule, "teacher", { action: "close", epoch: 0 });
    await call(schedule, "teacher", {
      action: "reopen",
      epoch: 1,
      deadline: due.toISOString(),
    });
    await deadlines(pool);
    await register(a.copy, 0, 409);
    expect(await deliver(pool, send)).toBe(false);
    const { rows } = await pool.query(
      "select id,due_epoch from notices where kind='due' and copy=$1 order by due_epoch",
      [a.copy],
    );
    expect(rows.map((r) => r.due_epoch)).toEqual([0, 2]);
    await register(a.copy, 2);
    vi.stubEnv("WECHAT_TEMPLATE_ID", "other-template");
    expect(await deliver(pool, send)).toBe(false);
    vi.stubEnv("WECHAT_TEMPLATE_ID", "fixture-id");
    await call(a.path + "/revoke", "teacher", { actor: login.id });
    await call("/notifications/" + rows[1].id, login.token, undefined, 403);
    await register(a.copy, 2, 403);
    expect(await deliver(pool, send)).toBe(false);

    const b = await queued();
    await pool.query(
      "update cases set deadline=now()-interval '1 second' where id=(select item from assignments where id=$1)",
      [b.copy],
    );
    // Check the gap before the scheduler marks the case closed, then check again.
    expect(await deliver(pool, send)).toBe(false);
    await deadlines(pool);
    expect(await deliver(pool, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(
      (await pool.query("select 1 from notices where attempts>0")).rowCount,
    ).toBe(0);
    await call("/subscriptions", login.token, { allowed: false });
    expect((await pool.query("select 1 from deadline_grants")).rowCount).toBe(
      0,
    );
  },
);

pg(
  "subscription contract on Nest with late batch allocations and isolated grants",
  async ({ onTestFinished }) => {
    const { pool, url, call, close } = await setup();
    onTestFinished(close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_TEMPLATE_ID", "fixture-id");
    vi.stubEnv("WECHAT_TEMPLATE_FIELD", "thing1");
    const due = new Date(Date.now() + 3600000).toISOString();
    const task = await call("/tasks", "teacher", {
      title: "共享截止",
      materials: [{ from: { document: sample } }],
    });
    const base = "/tasks/" + task.id;
    const [link] = await call(base + "/invitations", "teacher", {
      targets: [{ duty: "annotator" }],
    });
    const participants = ["demo-student", "other"].map((actor) => ({
      actor,
      invitation: link.id,
    }));
    for (const { actor } of participants)
      await call("/invitations/" + link.id + "/accept", actor, {});
    await call("/items/" + task.items[0] + "/schedule", "teacher", {
      action: "reschedule",
      deadline: due,
      epoch: 0,
    });
    await deadlines(pool);
    const batch = () =>
      call(base + "/allocations", "teacher", {
        items: task.items,
        participants,
      });
    const copies = await batch();
    expect(await batch()).toEqual(copies);
    const id = (actor: string) =>
      copies.find((c: { actor: string }) => c.actor === actor).id;
    const timed = {
      deadline: due,
      materials: [{ from: { document: sample } }],
    };
    const closed = await publish(call, timed, ["demo-student"]);
    await call(closed.item + "/schedule", "teacher", {
      action: "close",
      epoch: 0,
    });
    const submitted = await publish(call, timed, ["demo-student", "reviewer"]);
    await call(submitted.paths[0] + "/submissions", "demo-student", {
      operationId: "registered",
      versionId: sample.versionId,
    });
    await call("/invitations/demo/accept", "demo-student", {});
    const ids = {
      mine: id("demo-student"),
      other: id("other"),
      epoch: 1,
      reviewer: submitted.paths[1]!.split("/").pop()!,
      submitted: submitted.paths[0]!.split("/").pop()!,
      closed: closed.paths[0]!.split("/").pop()!,
      undated: "a1",
    };
    const inspect = async (expected: string[]) => {
      expect(
        (
          await pool.query(
            "select copy,actor,epoch,template from deadline_grants order by copy",
          )
        ).rows,
      ).toEqual(
        [...expected].sort().map((copy) => ({
          copy,
          actor: copy === ids.mine ? "demo-student" : "other",
          epoch: 1,
          template: "fixture-id",
        })),
      );
      expect(
        (
          await pool.query(
            "select copy from notices where task=$1 and kind='due' order by copy",
            [task.id],
          )
        ).rows.map((r) => r.copy),
      ).toEqual([ids.mine, ids.other].sort());
    };
    vi.stubEnv("WECHAT_TEMPLATE_ID", "");
    const setDelivery = async (state: "sent" | "failed") => {
      const result = await pool.query(
        "update notices set delivery=$3 where copy=$1 and due_epoch=$2 and kind='due'",
        [ids.mine, ids.epoch, state],
      );
      expect(result.rowCount).toBe(1);
    };
    await subscriptionCases(url, ids, false, setDelivery, inspect);
    vi.stubEnv("WECHAT_TEMPLATE_ID", "fixture-id");
    await subscriptionCases(url, ids, true, setDelivery, inspect);
  },
);

const teachingMatrix = ["live", "submitted", "manual"].map((feedback) => ({
  feedback,
}));
pg.each(teachingMatrix)(
  "V08 feedback=$feedback deterministic rules respect release timing",
  async ({ feedback }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const who = "demo-student";
    const { paths, item } = await publish(
      call,
      { teaching: { feedback, record: true } },
      [who, "other"],
    );
    const path = paths[0]!,
      peer = paths[1]!;
    const checkCounts = async () =>
      (
        await pool.query(
          "select (select count(*)::int from grades) grades,(select count(*)::int from submissions) submissions,(select count(*)::int from revisions) revisions",
        )
      ).rows[0];
    const initial = await checkCounts();
    const preview = path + "/feedback";
    await call(preview, "other", {}, 403);
    expect(await checkCounts()).toEqual(initial);
    if (feedback === "live") {
      const shown = await call(preview, who, {});
      expect(shown.answer).toEqual(sample);
      expect(shown.report).toMatchObject({
        workVersion: sample.versionId,
        method: "rules",
        differences: expect.any(Object),
      });
      expect(
        shown.report.differences.metrics.assumptions.length,
      ).toBeGreaterThan(0);
    } else await call(preview, who, {}, 403);
    expect(await checkCounts()).toEqual(initial);
    const question = (await call(path, who)).document;
    const saved = await call(path + "/versions", who, {
      operationId: "v08-save",
      document: question,
    });
    const v8 = saved.document.versionId;
    const receipt = await call(path + "/submissions", who, {
      operationId: "v08-submit",
      versionId: v8,
    });
    const request = { submission: receipt.id };
    const v9 = await call(path + "/versions", who, {
      operationId: "v09-save",
      document: saved.document,
    });
    expect(v9.document.versionId).not.toBe(v8);
    const before = await checkCounts();
    expect(before).toMatchObject({ grades: 1, submissions: 1 });
    await call(peer + "/feedback", "other", request, 403);
    await call(preview, "other", request, 403);
    await call(item + "/grade", who, request, 403);
    await call(item + "/grades/" + receipt.id, "other", undefined, 403);
    expect(await checkCounts()).toEqual(before);
    if (feedback === "manual") await call(preview, who, request, 403);
    if (feedback !== "manual") {
      const released = await call(preview, who, request);
      expect(released.report.workVersion).toBe(v8);
    }
    await call(item + "/grade", "teacher", {
      ...request,
      review: "人工复核通过",
    });
    await call(item + "/schedule", "teacher", { action: "close", epoch: 0 });
    if (feedback === "manual") {
      await call(preview, who, request, 403);
      await call(preview, who, {}, 403);
      await call(item + "/answer", who, undefined, 403);
      const job = await call("/exports", who, {
        format: "json",
        entries: [
          {
            name: "本人作答",
            source: { assignment: receipt.assignmentId, version: v8 },
          },
        ],
      });
      await call("/exports/" + job.id + "/build", who, {});
      const file = await call("/exports/" + job.id + "/download", who, {});
      for (const obj of [
        await call(path, who),
        await call(path + "/history", who),
        await call(path + "/versions/" + v8, who),
        await call(path + "/save-as", who, { version: v8 }),
        JSON.parse(Buffer.from(file.base64, "base64").toString()),
      ]) {
        expect(JSON.stringify(obj)).not.toMatch(
          /r201|人工复核通过|"answer"|"report"/,
        );
      }
      await call(item + "/release", "teacher", {});
    }
    const result = await call(preview, who, request);
    expect(result.answer).toEqual(sample);
    expect(result.report).toMatchObject({
      review: "人工复核通过",
      workVersion: v8,
      method: "rules",
    });
    expect(result.report.differences.metrics.boundaries.sampleSize).toBe(
      sample.annotations.length,
    );
    expect(
      result.report.differences.metrics.assumptions.length,
    ).toBeGreaterThan(0);
    await call(peer + "/feedback", "other", request, 403);
    expect(await checkCounts()).toMatchObject({ submissions: 1, grades: 2 });
  },
  20000,
);

pg(
  "016 to 017 preserves records without converting preferences or old due notices into grants",
  async ({ onTestFinished }) => {
    const { pool, call, close } = await setup({}, "016");
    onTestFinished(close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_TEMPLATE_ID", "fixture-id");
    vi.stubEnv("WECHAT_TEMPLATE_FIELD", "thing1");
    const migrations = async () =>
      (await pool.query("select name,checksum from migrations order by name"))
        .rows;
    const first = await migrations();
    await migrate(pool);
    expect(await migrations()).toEqual(first);
    expect(first).toHaveLength(31);
    expect(first.at(-1)?.name).toBe("031.sql");
    await verifyHistory(pool);
    expect(
      (await pool.query("select policy from lessons where item='exercise'"))
        .rows[0].policy,
    ).toEqual({ feedback: "manual", record: true });
    expect(
      (await pool.query("select display from people where id='system'")).rows,
    ).toEqual([{ display: "系统" }]);
    expect(
      (
        await pool.query(
          "select invitation,actor,revoked,declined from acceptances where invitation='prior-link'",
        )
      ).rows,
    ).toEqual([
      {
        invitation: "prior-link",
        actor: "old",
        revoked: false,
        declined: false,
      },
    ]);
    expect(
      (await pool.query("select id,archived_at from library order by id")).rows,
    ).toEqual([
      { id: "joint", archived_at: null },
      { id: "personal", archived_at: null },
    ]);
    expect(await call("/subscriptions", "old")).toEqual({ allowed: true });
    expect(
      (await call("/assignments/old-copy", "old")).assignment,
    ).toMatchObject({ epoch: 0, submittedVersionId: null, closed: false });
    const sent = vi.fn(async () => true);
    await deadlines(pool);
    expect(
      (await pool.query("select copy from deadline_grants")).rowCount,
    ).toBe(0);
    expect(await deliver(pool, sent)).toBe(false);
    expect(sent).not.toHaveBeenCalled();
    const register = {
      allowed: true,
      deadline: {
        assignmentId: "old-copy",
        epoch: 0,
        templateId: "fixture-id",
      },
    };
    await call("/subscriptions", "old", register);
    await call("/subscriptions", "old", register);
    expect(await deliver(pool, sent)).toBe(true);
    expect(await deliver(pool, sent)).toBe(false);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(
      (
        await pool.query(
          "select id,due_epoch,attempts from notices where copy='old-copy' order by due_epoch nulls first",
        )
      ).rows,
    ).toEqual([
      { id: "old-due", due_epoch: null, attempts: 0 },
      { id: expect.not.stringMatching(/^old-due$/), due_epoch: 0, attempts: 1 },
    ]);
  },
);

pg(
  "teachers read the current policy and release state of an existing lesson",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const teaching = { feedback: "manual", record: true };
    const { item } = await publish(call, { teaching }, ["other"]);
    expect(await call(item + "/policy", "teacher")).toEqual({
      policy: teaching,
      released: false,
    });
    for (const user of ["other", "demo-student", "reviewer"])
      await call(item + "/policy", user, undefined, 403);
    await call(item + "/release", "teacher", {});
    expect(await call(item + "/policy", "teacher")).toEqual({
      policy: teaching,
      released: true,
    });
    await call(item + "/policy", "teacher", {
      ...teaching,
      feedback: "live",
      record: true,
    });
    expect(await call(item + "/policy", "teacher")).toEqual({
      policy: { ...teaching, feedback: "live", record: true },
      released: false,
    });
    const plain = await publish(call, {}, ["other"]);
    await call(plain.item + "/policy", "teacher", undefined, 403);
  },
);

pg(
  "students read only their own recording events and continue from the latest sequence",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const teaching = { feedback: "manual", record: true };
    await publish(call, { teaching }, ["other", "reviewer"]);
    const [own] = await call("/assignments", "other");
    const path = "/assignments/" + own.id;
    expect(await call(path + "/events", "other")).toEqual({
      events: [],
      nextSeq: 1,
    });
    const event = {
      seq: 2,
      atMs: 4,
      action: { kind: "checkpoint", version: sample.versionId, changes: {} },
    };
    await call(path + "/events", "other", { events: [event] });
    await call(path + "/events", "other", { events: [event] });
    expect(await call(path + "/events", "other")).toEqual({
      events: [event],
      nextSeq: 3,
    });
    await call(path + "/events", "demo-student", undefined, 403);
    await call(path + "/events", "teacher", undefined, 403);
    const [reviewer] = await call("/assignments", "reviewer");
    await call(
      "/assignments/" + reviewer.id + "/events",
      "reviewer",
      undefined,
      403,
    );
  },
);

pg(
  "createDocument replays one actor operation and rejects reused ids with different content",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const body = { operationId: "create-local-1", document: sample };
    const first = await call("/documents", "teacher", body);
    expect(first.documentId).not.toBe(sample.documentId);
    expect(await call("/documents", "teacher", body)).toEqual(first);
    const changed = structuredClone(sample);
    changed.annotations[0]!.label = "SM";
    await call(
      "/documents",
      "teacher",
      { operationId: "create-local-1", document: changed },
      409,
    );
    const [a, b] = await Promise.all([
      call("/documents", "other", {
        operationId: "create-race",
        document: sample,
      }),
      call("/documents", "other", {
        operationId: "create-race",
        document: sample,
      }),
    ]);
    expect(a).toEqual(b);
    const list = async (actor: string) => call("/documents", actor);
    const teacherDocs = await list("teacher");
    expect(teacherDocs).toHaveLength(1);
    expect(teacherDocs[0].id).toBe(first.documentId);
    const otherDocs = await list("other");
    expect(otherDocs).toHaveLength(1);
    expect(otherDocs[0].id).toBe(a.documentId);
    const otherActor = await call("/documents", "demo-student", body);
    expect(otherActor.documentId).not.toBe(first.documentId);
    const one = await call("/documents", "teacher", { document: sample });
    const two = await call("/documents", "teacher", { document: sample });
    expect(two.documentId).not.toBe(one.documentId);
    await call(
      "/documents",
      "teacher",
      { operationId: "bad/id", document: sample },
      400,
    );
  },
);

const tinyPng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

pg(
  "profile names and avatars update across clients with validation and permission checks",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    expect(await call("/me", "teacher")).toMatchObject({
      id: "teacher",
      displayName: "teacher",
      avatar: null,
    });
    expect(
      await call("/me/profile", "teacher", { displayName: "  王老师  " }),
    ).toMatchObject({ id: "teacher", displayName: "王老师", avatar: null });
    // Duplicate display names are allowed; identity never depends on the name.
    expect(
      await call("/me/profile", "other", { displayName: "王老师" }),
    ).toMatchObject({ id: "other", displayName: "王老师" });
    // Forged ids, phone-like strings and debug account names are rejected as names.
    await call("/me/profile", "other", { displayName: "other" }, 400);
    await call("/me/profile", "other", { displayName: "13800138000" }, 400);
    await call("/me/profile", "other", { displayName: "demo-student" }, 400);
    await call("/me/profile", "other", { displayName: "   " }, 400);
    // Avatar must be a small real PNG/JPEG/WebP data URL.
    const png = "data:image/png;base64," + tinyPng;
    expect(await call("/me/profile", "other", { avatar: png })).toMatchObject({
      avatar: png,
    });
    await call(
      "/me/profile",
      "other",
      { avatar: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" },
      400,
    );
    await call(
      "/me/profile",
      "other",
      {
        avatar:
          "data:image/png;base64," + Buffer.from("fake").toString("base64"),
      },
      400,
    );
    await call(
      "/me/profile",
      "other",
      {
        avatar:
          "data:image/png;base64," +
          Buffer.concat([
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            Buffer.alloc(256 * 1024),
          ]).toString("base64"),
      },
      400,
    );
    expect(await call("/me/profile", "other", { avatar: null })).toMatchObject({
      avatar: null,
    });
    await call("/me/profile", "other", {}, 400);
    expect(await call("/me", "other")).toMatchObject({
      displayName: "王老师",
      avatar: null,
    });
    // History members are grouped by visible tasks, deduplicated and authorized.
    await call("/invitations/demo/accept", "demo-student", {});
    const invite = await call("/tasks/t1/invitations", "teacher", {
      items: ["td1"],
      targets: [{ actor: "other", duty: "annotator" }],
    });
    await call("/invitations/" + invite[0].id + "/accept", "other", {});
    const second = await call("/tasks", "teacher", {
      title: "第二个任务",
      materials: [{ from: { document: sample } }],
    });
    const invite2 = await call(
      "/tasks/" + second.id + "/invitations",
      "teacher",
      {
        items: second.items,
        targets: [{ actor: "other", duty: "annotator" }],
      },
    );
    await call("/invitations/" + invite2[0].id + "/accept", "other", {});
    const members = await call("/history-members", "teacher");
    expect(members.tasks.map((row: { title: string }) => row.title)).toEqual(
      expect.arrayContaining(["劳务合同案练习", "第二个任务"]),
    );
    const otherEntry = members.people.find(
      (row: { actor: string }) => row.actor === "other",
    );
    expect(otherEntry).toMatchObject({ display: "王老师" });
    expect(otherEntry.tasks.length).toBe(2);
    expect(
      members.tasks.some((row: { members: { actor: string }[] }) =>
        row.members.some((member) => member.actor === "teacher"),
      ),
    ).toBe(false);
    const outsider = await call("/history-members", "unrelated");
    expect(outsider.tasks).toEqual([]);
    expect(outsider.people).toEqual([]);
    await call("/history-members", "", undefined, 401);
    // Both clients read the same profile.
    const memberView = await call("/history-members", "demo-student");
    expect(
      memberView.people.find((row: { actor: string }) => row.actor === "other"),
    ).toMatchObject({ display: "王老师" });
  },
);

pg(
  "copying a document remaps references or creates a clean copy with another notation",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const original = await call("/documents", "teacher", { document: sample });
    const annotated = await call(
      "/documents/" + original.documentId + "/copy",
      "teacher",
      { version: original.versionId, title: "副本甲" },
    );
    expect(annotated.documentId).not.toBe(original.documentId);
    expect(annotated.versionId).not.toBe(original.versionId);
    expect(annotated.metadata.title).toBe("副本甲");
    expect(annotated.annotations).toHaveLength(sample.annotations.length);
    expect(annotated.relations).toHaveLength(sample.relations.length);
    expect(annotated.layout.p101).toBeUndefined();
    const oldIds = new Set([
      ...sample.annotations.map((a) => a.id),
      ...sample.relations.map((r) => r.id),
    ]);
    expect(
      annotated.annotations.some((a: { id: string }) => oldIds.has(a.id)),
    ).toBe(false);
    const newIds = new Set([
      ...annotated.annotations.map((a: { id: string }) => a.id),
      ...annotated.relations.map((r: { id: string }) => r.id),
    ]);
    for (const relation of annotated.relations) {
      if (
        relation.kind === "I" ||
        relation.kind === "J" ||
        relation.kind === "S" ||
        relation.kind === "A" ||
        relation.kind === "M"
      )
        for (const arg of relation.args) expect(newIds.has(arg)).toBe(true);
    }
    for (const key of Object.keys(annotated.layout))
      expect(newIds.has(key)).toBe(true);
    const read = await call("/documents/" + annotated.documentId, "teacher");
    expect(read.history).toHaveLength(1);
    const cleanNotation = {
      ...sample.notation,
      version: "custom-1",
    };
    const clean = await call(
      "/documents/" + original.documentId + "/copy",
      "teacher",
      {
        version: original.versionId,
        title: "空白副本",
        includeAnnotations: false,
        notation: cleanNotation,
      },
    );
    expect(clean.annotations).toEqual([]);
    expect(clean.relations).toEqual([]);
    expect(clean.layout).toEqual({});
    expect(clean.notation.version).toBe("custom-1");
    expect(clean.source.text).toBe(sample.source.text);
    expect(clean.metadata.title).toBe("空白副本");
    const listed = await call("/documents", "teacher");
    expect(
      listed.find((row: { id: string }) => row.id === annotated.documentId)
        .origin,
    ).toEqual({ copy: original.documentId, version: original.versionId });
    expect(
      listed.find((row: { id: string }) => row.id === clean.documentId).origin,
    ).toEqual({ copy: original.documentId, version: original.versionId });
    // Independent histories: editing the copy leaves the source untouched.
    const edited = await call(
      "/documents/" + annotated.documentId + "/versions",
      "teacher",
      {
        operationId: "copy-edit-1",
        expectedHead: annotated.versionId,
        document: { ...annotated, layout: {} },
      },
    );
    expect(edited.versionId).not.toBe(annotated.versionId);
    expect(
      (await call("/documents/" + original.documentId, "teacher")).document
        .versionId,
    ).toBe(original.versionId);
  },
);

pg(
  "teaching uses the annotated reference, clean student copies and deterministic metrics without built-in models",
  async ({ onTestFinished }) => {
    const { call, close, url } = await setup();
    onTestFinished(close);
    const reference = await call("/documents", "teacher", { document: sample });
    const task = await call("/tasks", "teacher", {
      title: "教学练习",
      teaching: {},
      materials: [
        {
          from: {
            library: reference.documentId,
            version: reference.versionId,
          },
        },
      ],
    });
    expect(
      await call("/items/" + task.items[0] + "/policy", "teacher"),
    ).toMatchObject({
      policy: { feedback: "submitted", record: true },
      released: false,
    });
    const invite = await call("/tasks/" + task.id + "/invitations", "teacher", {
      items: task.items,
      targets: [{ actor: "other", duty: "annotator" }],
    });
    const accepted = await call(
      "/invitations/" + invite[0].id + "/accept",
      "other",
      {},
    );
    const copyId = accepted.assignments[0].id;
    const workspace = await call("/assignments/" + copyId, "other");
    expect(workspace.document.documentId).not.toBe(reference.documentId);
    expect(workspace.document.annotations).toEqual([]);
    expect(workspace.document.relations).toEqual([]);
    expect(workspace.document.layout).toEqual({});
    expect(workspace.document.source).toEqual(sample.source);
    expect(workspace.document.metadata).toEqual(sample.metadata);
    expect(workspace.document.notation).toEqual(sample.notation);
    // Source edits after publication do not change the fixed reference.
    await call("/documents/" + reference.documentId + "/versions", "teacher", {
      operationId: "source-edit",
      expectedHead: reference.versionId,
      document: {
        ...reference,
        annotations: [],
        relations: [],
        layout: {},
      },
    });
    const submit = await call(
      "/assignments/" + copyId + "/submissions",
      "other",
      { operationId: "first", versionId: workspace.document.versionId },
    );
    // Default feedback is immediate after submit; no manual release is required.
    const feedback = await call(
      "/assignments/" + copyId + "/feedback",
      "other",
      { submission: submit.id },
    );
    expect(feedback.answer.source).toEqual(sample.source);
    expect(feedback.answer.annotations).toEqual(sample.annotations);
    expect(feedback.answer.relations).toEqual(sample.relations);
    expect(feedback.report.method).toBe("rules");
    const differences = feedback.report.differences;
    expect(differences.metrics.boundaries).toMatchObject({
      rate: 0,
      matched: 0,
      answerCount: sample.annotations.length,
      workCount: 0,
      sampleSize: sample.annotations.length,
    });
    expect(differences.metrics.labels).toMatchObject({
      rate: null,
      matched: 0,
      sampleSize: 0,
    });
    expect(differences.metrics.relations).toMatchObject({
      rate: 0,
      matched: 0,
      answerCount: sample.relations.length,
      workCount: 0,
    });
    expect(differences.metrics.assumptions.length).toBeGreaterThan(0);
    expect(differences.assumptions).toEqual(differences.metrics.assumptions);
    expect(JSON.stringify(feedback)).not.toMatch(/score|accuracy|ranking/);
    // AI-only endpoints and fields are gone from the service and contract.
    for (const path of [
      "/assignments/" + copyId + "/suggestions",
      "/documents/" + reference.documentId + "/suggestions",
    ]) {
      const res = await fetch(url + path, {
        method: "POST",
        headers: {
          authorization: "Bearer teacher",
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      expect(res.status).toBe(404);
    }
    expect(JSON.stringify(api)).not.toMatch(/suggestAnnotation|AI_PAUSED/);
    expect(JSON.stringify(api.components.schemas.GradeReport)).not.toMatch(
      /"ai"|evaluation/,
    );
    // Closing a teaching case never produces an automatic agreement decision.
    await call("/items/" + task.items[0] + "/schedule", "teacher", {
      action: "close",
      epoch: 0,
    });
    await call(
      "/assignments/" + copyId + "/comparison",
      "other",
      undefined,
      403,
    );
  },
);

pg(
  "automatic finalization requires two active identical valid submissions and excludes cut and teaching",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const sampleDoc = sample as unknown as Doc;
    const identicalDoc = (
      opened: Doc,
      layout: Record<string, [number, number]> = {},
    ): Doc => ({
      ...opened,
      annotations: sampleDoc.annotations,
      relations: sampleDoc.relations,
      layout: sampleDoc.layout ?? layout,
    });
    let opSeq = 0;
    const makeTask = async (actors: string[], title: string) => {
      const task = await call("/tasks", "teacher", {
        title,
        materials: [{ from: { document: sample } }],
      });
      const invite = await call(
        "/tasks/" + task.id + "/invitations",
        "teacher",
        {
          items: task.items,
          targets: actors.map((actor) => ({
            actor,
            duty: "annotator" as const,
          })),
        },
      );
      const copies = new Map<string, string>();
      for (const row of invite) {
        const accepted = await call(
          "/invitations/" + row.id + "/accept",
          row.actor,
          {},
        );
        copies.set(row.actor, accepted.assignments[0].id);
      }
      return { task, item: task.items[0], copies };
    };
    // Two active annotators with identical valid results: automatic.
    const first = await makeTask(["demo-student", "other"], "一致任务");
    for (const actor of ["demo-student", "other"]) {
      const copy = first.copies.get(actor)!;
      const opened = (await call("/assignments/" + copy, actor)).document;
      const saved = await call("/assignments/" + copy + "/versions", actor, {
        operationId: "draft-" + ++opSeq,
        document: identicalDoc(opened),
      });
      await call("/assignments/" + copy + "/submissions", actor, {
        operationId: "submit-" + ++opSeq,
        versionId: saved.document.versionId,
      });
    }
    await call("/items/" + first.item + "/schedule", "teacher", {
      action: "close",
      epoch: 0,
    });
    const final = (
      await pool.query(
        "select method,reviewer,reason,reviewed from decisions where item=$1",
        [first.item],
      )
    ).rows[0];
    expect(final.method).toBe("automatic");
    expect(final.reviewer).toBe("system");
    expect(final.reason).toContain("完全一致 · 自动入库");
    expect(final.reviewed).toHaveLength(2);
    const studentView = await call(
      "/assignments/" + first.copies.get("demo-student") + "/final",
      "demo-student",
    );
    expect(studentView.result.annotations).toHaveLength(
      sample.annotations.length,
    );
    // Reopen and close again do not overwrite or duplicate the current final.
    await call("/items/" + first.item + "/schedule", "teacher", {
      action: "reopen",
      epoch: 1,
    });
    await call("/items/" + first.item + "/schedule", "teacher", {
      action: "close",
      epoch: 2,
    });
    expect(
      (
        await pool.query(
          "select count(*)::int n from decisions where item=$1",
          [first.item],
        )
      ).rows[0].n,
    ).toBe(1);

    // Different label or ordered direction requires manual confirmation.
    for (const variant of ["label", "direction"]) {
      const second = await makeTask(["demo-student", "other"], variant);
      let index = 0;
      for (const actor of ["demo-student", "other"]) {
        const copy = second.copies.get(actor)!;
        const opened = (await call("/assignments/" + copy, actor)).document;
        const doc = identicalDoc(opened);
        if (index === 1 && variant === "label")
          doc.annotations = doc.annotations.map((a, i) =>
            i === 0 ? { ...a, label: a.label === "SF" ? "GF" : "SF" } : a,
          );
        if (index === 1 && variant === "direction") {
          const relation = doc.relations.find((r) => r.kind === "S")!;
          doc.relations = doc.relations.map((r) =>
            r.id === relation.id ? { ...r, args: [r.args[1]!, r.args[0]!] } : r,
          );
        }
        const saved = await call("/assignments/" + copy + "/versions", actor, {
          operationId: "draft-" + ++opSeq,
          document: doc,
        });
        await call("/assignments/" + copy + "/submissions", actor, {
          operationId: "submit-" + ++opSeq,
          versionId: saved.document.versionId,
        });
        index += 1;
      }
      await call("/items/" + second.item + "/schedule", "teacher", {
        action: "close",
        epoch: 0,
      });
      expect(
        (
          await pool.query(
            "select count(*)::int n from decisions where item=$1",
            [second.item],
          )
        ).rows[0].n,
      ).toBe(0);
    }

    // Revoked assignments never participate, even if their result differs.
    const third = await makeTask(
      ["demo-student", "other", "reviewer"],
      "撤权任务",
    );
    for (const actor of ["demo-student", "other", "reviewer"]) {
      const copy = third.copies.get(actor)!;
      const opened = (await call("/assignments/" + copy, actor)).document;
      let doc = identicalDoc(opened);
      if (actor === "reviewer")
        doc = { ...doc, annotations: [], relations: [], layout: {} };
      const saved = await call("/assignments/" + copy + "/versions", actor, {
        operationId: "draft-" + ++opSeq,
        document: doc,
      });
      await call("/assignments/" + copy + "/submissions", actor, {
        operationId: "submit-" + ++opSeq,
        versionId: saved.document.versionId,
      });
    }
    await call("/items/" + third.item + "/revoke", "teacher", {
      actor: "reviewer",
    });
    await call("/items/" + third.item + "/schedule", "teacher", {
      action: "close",
      epoch: 0,
    });
    expect(
      (
        await pool.query(
          "select method,reviewed from decisions where item=$1",
          [third.item],
        )
      ).rows[0],
    ).toMatchObject({ method: "automatic" });
    expect(
      (
        await pool.query(
          "select method,reviewed from decisions where item=$1",
          [third.item],
        )
      ).rows[0].reviewed,
    ).toHaveLength(2);

    // Single submission cannot be finalized automatically.
    const single = await makeTask(["demo-student"], "单份任务");
    const copy = single.copies.get("demo-student")!;
    const opened = (await call("/assignments/" + copy, "demo-student"))
      .document;
    const saved = await call(
      "/assignments/" + copy + "/versions",
      "demo-student",
      {
        operationId: "draft-" + ++opSeq,
        document: identicalDoc(opened),
      },
    );
    await call("/assignments/" + copy + "/submissions", "demo-student", {
      operationId: "submit-" + ++opSeq,
      versionId: saved.document.versionId,
    });
    await call("/items/" + single.item + "/schedule", "teacher", {
      action: "close",
      epoch: 0,
    });
    expect(
      (
        await pool.query(
          "select count(*)::int n from decisions where item=$1",
          [single.item],
        )
      ).rows[0].n,
    ).toBe(0);

    // Identical submissions with syntax errors never auto-finalize.
    const invalid = await makeTask(["demo-student", "other"], "错误任务");
    for (const actor of ["demo-student", "other"]) {
      const target = invalid.copies.get(actor)!;
      const doc = (await call("/assignments/" + target, actor)).document;
      const saved = await call("/assignments/" + target + "/versions", actor, {
        operationId: "draft-" + ++opSeq,
        document: {
          ...doc,
          annotations: sample.annotations,
          relations: [
            { id: "bad", kind: "S", args: [sample.annotations[0]!.id, null] },
          ],
          layout: {},
        },
      });
      await call("/assignments/" + target + "/submissions", actor, {
        operationId: "submit-" + ++opSeq,
        versionId: saved.document.versionId,
      });
    }
    await call("/items/" + invalid.item + "/schedule", "teacher", {
      action: "close",
      epoch: 0,
    });
    expect(
      (
        await pool.query(
          "select count(*)::int n from decisions where item=$1",
          [invalid.item],
        )
      ).rows[0].n,
    ).toBe(0);

    // Workflow cut close and teaching close never auto-finalize.
    const workflow = await call("/tasks", "teacher", {
      title: "工作流任务",
      workflow: true,
      materials: [{ from: { document: sample } }],
    });
    const workflowInvites = await call(
      "/tasks/" + workflow.id + "/invitations",
      "teacher",
      {
        items: workflow.items,
        targets: [
          { actor: "demo-student", duty: "annotator" },
          { actor: "other", duty: "annotator" },
        ],
      },
    );
    for (const row of workflowInvites) {
      const accepted = await call(
        "/invitations/" + row.id + "/accept",
        row.actor,
        {},
      );
      const copyId = accepted.assignments[0].id;
      const opened = (await call("/assignments/" + copyId, row.actor)).document;
      const saved = await call(
        "/assignments/" + copyId + "/versions",
        row.actor,
        {
          operationId: "cut-draft-" + ++opSeq,
          document: identicalDoc(opened),
        },
      );
      await call("/assignments/" + copyId + "/submissions", row.actor, {
        operationId: "cut-submit-" + ++opSeq,
        versionId: saved.document.versionId,
      });
    }
    await call("/items/" + workflow.items[0] + "/schedule", "teacher", {
      action: "close",
      epoch: 0,
    });
    expect(
      (
        await pool.query(
          "select count(*)::int n from decisions where item=$1",
          [workflow.items[0]],
        )
      ).rows[0].n,
    ).toBe(0);

    const teaching = await call("/tasks", "teacher", {
      title: "教学任务",
      teaching: { feedback: "manual", record: true },
      materials: [{ from: { document: sample } }],
    });
    const teachingInvites = await call(
      "/tasks/" + teaching.id + "/invitations",
      "teacher",
      {
        items: teaching.items,
        targets: [
          { actor: "demo-student", duty: "annotator" },
          { actor: "other", duty: "annotator" },
        ],
      },
    );
    for (const row of teachingInvites) {
      const accepted = await call(
        "/invitations/" + row.id + "/accept",
        row.actor,
        {},
      );
      const copyId = accepted.assignments[0].id;
      await call("/assignments/" + copyId + "/submissions", row.actor, {
        operationId: "teach-submit-" + ++opSeq,
        versionId: accepted.assignments[0].versionId,
      });
    }
    await call("/items/" + teaching.items[0] + "/schedule", "teacher", {
      action: "close",
      epoch: 0,
    });
    expect(
      (
        await pool.query(
          "select count(*)::int n from decisions where item=$1",
          [teaching.items[0]],
        )
      ).rows[0].n,
    ).toBe(0);
  },
  30000,
);

pg(
  "share codes separate creator QR from explicit open invitations and fail without widening access",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const platform = wechatFixture(onTestFinished);
    const parseLink = (link: string) => {
      const target = new URL(link);
      return {
        path: target.searchParams.get("path"),
        query: target.searchParams.get("query"),
      };
    };
    const openInvites = async (task: string) =>
      (
        await pool.query(
          `select id from invitations
           where task=$1 and item is null and actor is null and duty='annotator'
             and not restricted and not revoked and expires>clock_timestamp()
           order by id`,
          [task],
        )
      ).rows as { id: string }[];
    const makeTask = (title: string) =>
      call("/tasks", "teacher", {
        title,
        materials: [{ from: { document: sample } }],
      });

    const openTask = await makeTask("开放分享任务");
    expect(await openInvites(openTask.id)).toEqual([]);
    const share = await call(
      "/tasks/" + openTask.id + "/share-code",
      "teacher",
      {},
    );
    expect(share.qrImage).toMatch(/^data:image\/png;base64,/);
    expect(share.invitation).toBeNull();
    expect(share.link).toBeNull();
    expect(share.scene).toMatch(/^[0-9a-zA-Z_-]{4,32}$/);
    expect(platform.codes.at(-1)?.page).toBe("pages/share/index");
    expect(await openInvites(openTask.id)).toEqual([]);
    const storedScene = (
      await pool.query(
        "select invitation,open_invitation from share_codes where scene=$1",
        [share.scene],
      )
    ).rows[0];
    expect(storedScene).toEqual({ invitation: null, open_invitation: false });
    const again = await call(
      "/tasks/" + openTask.id + "/share-code",
      "teacher",
      {},
    );
    expect(again.qrImage).toMatch(/^data:image\/png;base64,/);
    expect(again.invitation).toBeNull();
    expect(again.scene).not.toBe(share.scene);
    expect(await openInvites(openTask.id)).toEqual([]);
    const resolved = await call("/shares/" + share.scene, "teacher");
    expect(resolved).toMatchObject({
      task: openTask.id,
      invitation: null,
    });
    for (const actor of ["demo-student", "unrelated"]) {
      await call("/shares/" + share.scene, actor, undefined, 403);
      await call("/tasks/" + openTask.id + "/share-code", actor, {}, 403);
      await call("/tasks/" + openTask.id + "/open-invitation", actor, {}, 403);
    }
    await call("/shares/" + "x".repeat(20), "teacher", undefined, 410);

    // Only an explicit open-sharing action creates the open invitation.
    const opened = await call(
      "/tasks/" + openTask.id + "/share-code",
      "teacher",
      { open: true },
    );
    expect(opened.invitation).toBeTruthy();
    expect(opened.qrImage).toMatch(/^data:image\/png;base64,/);
    expect(parseLink(opened.link)).toEqual({
      path: "pages/invitation/index",
      query: "id=" + encodeURIComponent(opened.invitation),
    });
    expect((await openInvites(openTask.id)).map((row) => row.id)).toEqual([
      opened.invitation,
    ]);
    expect((await call("/shares/" + opened.scene, "teacher")).invitation).toBe(
      opened.invitation,
    );
    const repeated = await call(
      "/tasks/" + openTask.id + "/share-code",
      "teacher",
      { open: true },
    );
    expect(repeated.invitation).toBe(opened.invitation);
    expect(repeated.scene).not.toBe(opened.scene);
    expect(await openInvites(openTask.id)).toHaveLength(1);

    const explicitTask = await makeTask("显式开放邀请任务");
    const created = await call(
      "/tasks/" + explicitTask.id + "/open-invitation",
      "teacher",
      {},
    );
    expect(created).toMatchObject({
      task: explicitTask.id,
      item: null,
      actor: null,
      role: "annotator",
      restricted: false,
    });
    const createdAgain = await call(
      "/tasks/" + explicitTask.id + "/open-invitation",
      "teacher",
      {},
    );
    expect(createdAgain.id).toBe(created.id);
    expect((await openInvites(explicitTask.id)).map((row) => row.id)).toEqual([
      created.id,
    ]);
    const creatorOnly = await call(
      "/tasks/" + explicitTask.id + "/share-code",
      "teacher",
      {},
    );
    expect(creatorOnly.invitation).toBeNull();
    expect(creatorOnly.link).toBeNull();
    expect(await openInvites(explicitTask.id)).toHaveLength(1);

    // A task originally limited to named participants never gains an open
    // invitation because a create, QR request, member selection or invite
    // request happened; only the explicit open action does.
    const targeted = await call("/tasks", "teacher", {
      title: "定向任务",
      materials: [{ from: { document: sample } }],
      targets: [{ actor: "other", duty: "annotator" }],
    });
    expect(await openInvites(targeted.id)).toEqual([]);
    const closed = await call(
      "/tasks/" + targeted.id + "/share-code",
      "teacher",
      {},
    );
    expect(closed.qrImage).toMatch(/^data:image\/png;base64,/);
    expect(closed.invitation).toBeNull();
    expect(closed.link).toBeNull();
    expect(await openInvites(targeted.id)).toEqual([]);
    const targetedInvites = await call(
      "/tasks/" + targeted.id + "/invitations",
      "teacher",
    );
    expect(targetedInvites).toHaveLength(1);
    expect(targetedInvites[0]).toMatchObject({
      actor: "other",
      restricted: false,
    });
    const targetedOpened = await call(
      "/tasks/" + targeted.id + "/share-code",
      "teacher",
      { open: true },
    );
    expect(targetedOpened.invitation).toBeTruthy();
    expect(targetedOpened.invitation).not.toBe(targetedInvites[0].id);
    expect(parseLink(targetedOpened.link)).toEqual({
      path: "pages/invitation/index",
      query: "id=" + encodeURIComponent(targetedOpened.invitation),
    });
    expect(targetedInvites).toHaveLength(1);
    expect(await openInvites(targeted.id)).toHaveLength(1);

    // One capability failing keeps the other visible without creating an open
    // invitation whose link was never issued.
    const qrOnly = await makeTask("仅二维码任务");
    platform.hooks.linkError = "throw";
    const qrResult = await call(
      "/tasks/" + qrOnly.id + "/share-code",
      "teacher",
      { open: true },
    );
    expect(qrResult.qrImage).toMatch(/^data:image\/png;base64,/);
    expect(qrResult.link).toBeNull();
    expect(qrResult.invitation).toBeNull();
    expect(await openInvites(qrOnly.id)).toEqual([]);
    platform.hooks.linkError = undefined;

    const linkOnly = await makeTask("仅链接任务");
    platform.hooks.codeError = "throw";
    const linkResult = await call(
      "/tasks/" + linkOnly.id + "/share-code",
      "teacher",
      { open: true },
    );
    expect(linkResult.qrImage).toBeNull();
    expect(linkResult.invitation).toBeTruthy();
    expect(parseLink(linkResult.link)).toEqual({
      path: "pages/invitation/index",
      query: "id=" + encodeURIComponent(linkResult.invitation),
    });
    expect((await openInvites(linkOnly.id)).map((row) => row.id)).toEqual([
      linkResult.invitation,
    ]);
    platform.hooks.codeError = undefined;

    const failedTask = await makeTask("分享失败任务");
    platform.hooks.codeError = "throw";
    platform.hooks.linkError = "throw";
    await call(
      "/tasks/" + failedTask.id + "/share-code",
      "teacher",
      { open: true },
      503,
    );
    expect(await openInvites(failedTask.id)).toEqual([]);
    expect(
      (
        await pool.query(
          "select count(*)::int n from share_codes where task=$1",
          [failedTask.id],
        )
      ).rows[0].n,
    ).toBe(0);
    platform.hooks.codeError = undefined;
    platform.hooks.linkError = undefined;

    const concurrentTask = await makeTask("并发开放任务");
    const [first, second] = await Promise.all([
      call("/tasks/" + concurrentTask.id + "/share-code", "teacher", {
        open: true,
      }),
      call("/tasks/" + concurrentTask.id + "/share-code", "teacher", {
        open: true,
      }),
    ]);
    expect(first.invitation).toBeTruthy();
    expect(second.invitation).toBe(first.invitation);
    expect(await openInvites(concurrentTask.id)).toHaveLength(1);

    const lostTask = await makeTask("生成中失权任务");
    platform.hooks.duringLink = async () => {
      await pool.query("update tasks set archived=true where id=$1", [
        lostTask.id,
      ]);
    };
    await call(
      "/tasks/" + lostTask.id + "/share-code",
      "teacher",
      { open: true },
      403,
    );
    expect(await openInvites(lostTask.id)).toEqual([]);
    expect(
      (
        await pool.query(
          "select count(*)::int n from share_codes where task=$1",
          [lostTask.id],
        )
      ).rows[0].n,
    ).toBe(0);
    platform.hooks.duringLink = undefined;

    const closingTask = await makeTask("关闭任务");
    const closingItem = closingTask.items[0] as string;
    await call("/items/" + closingItem + "/schedule", "teacher", {
      epoch: 0,
      action: "close",
    });
    await call(
      "/tasks/" + closingTask.id + "/share-code",
      "teacher",
      { open: true },
      409,
    );
    await call(
      "/tasks/" + closingTask.id + "/open-invitation",
      "teacher",
      {},
      409,
    );
    expect(await openInvites(closingTask.id)).toEqual([]);

    const archivedTask = await makeTask("归档任务");
    await pool.query("update tasks set archived=true where id=$1", [
      archivedTask.id,
    ]);
    await call("/tasks/" + archivedTask.id + "/share-code", "teacher", {}, 403);
    await call(
      "/tasks/" + archivedTask.id + "/open-invitation",
      "teacher",
      {},
      403,
    );
    expect(await openInvites(archivedTask.id)).toEqual([]);
  },
);

pg(
  "a task owns one deadline across append, reschedule and concurrent stale edits",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const material = { from: { document: sample } };
    const deadline = new Date(Date.now() + 3600000).toISOString();
    await call(
      "/tasks",
      "teacher",
      { title: "共同截止", materials: [{ ...material, deadline }] },
      400,
    );
    const task = await call("/tasks", "teacher", {
      title: "共同截止",
      materials: [material, material],
      deadline,
    });
    const base = "/tasks/" + task.id;
    await call(base + "/items", "teacher", material);
    const read = async () =>
      (await call(base + "/progress")).map(
        (r: { deadline: string | null }) => r.deadline,
      );
    expect(await read()).toEqual([deadline, deadline, deadline]);
    const change = (id: string, status: number) =>
      call(
        "/items/" + id + "/schedule",
        "teacher",
        { epoch: 0, action: "reschedule", deadline: null },
        status,
      );
    await change(task.items[1], 200);
    await change(task.items[0], 409);
    expect(await read()).toEqual([null, null, null]);
  },
);

pg(
  "batch allocation is manager-only and a dual-role reviewer must submit independently",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const { result, paths } = await publish(call);
    const path = "/tasks/" + result.id;
    const extra = await call(path + "/items", "teacher", {
      from: { document: sample },
    });
    const batch = {
      actors: ["reviewer", "demo-student"],
      items: [result.items[0], extra.id],
    };
    await call(path + "/annotators", "reviewer", batch, 403);
    await call(path + "/annotators", "teacher", batch);
    await call(path + "/annotators", "teacher", batch);
    const progress = await call(path + "/progress", "teacher");
    expect(progress.map((row: { assigned: number }) => row.assigned)).toEqual([
      2, 2,
    ]);
    await call(paths[1] + "/comparison", "reviewer", undefined, 403);
    const copy = progress
      .find((r: { id: string }) => r.id === result.items[0])
      .participants.find(
        (p: { actor: string; role: string }) =>
          p.actor === "reviewer" && p.role === "annotator",
      );
    await call("/assignments/" + copy.id + "/submissions", "reviewer", {
      operationId: randomUUID(),
      versionId: copy.versionId,
    });
    expect(
      (await call(paths[1] + "/comparison", "reviewer")).rows,
    ).toHaveLength(1);
  },
);

pg(
  "balanced allocation tops up targets atomically with deterministic fair counts",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const empty = await call("/tasks", "teacher", { title: "空任务" });
    expect(empty.items).toEqual([]);
    const task = await call("/tasks", "teacher", {
      title: "均衡分配任务",
      materials: [
        { from: { document: sample } },
        { from: { document: sample } },
        { from: { document: sample } },
      ],
    });
    await call("/tasks/" + task.id + "/invitations", "teacher", {
      items: [],
      targets: [
        { actor: "demo-student", duty: "annotator" },
        { actor: "other", duty: "annotator" },
      ],
    });
    for (const actor of ["demo-student", "other"])
      await call(
        "/invitations/" +
          (
            await call("/tasks/" + task.id + "/invitations", "teacher", {
              items: [],
              targets: [{ actor, duty: "annotator" }],
            })
          )[0].id +
          "/accept",
        actor,
        {},
      );
    const body = {
      actors: ["demo-student", "other"],
      items: task.items,
      perItem: 2,
    };
    const path = "/tasks/" + task.id + "/allocations/balanced";
    await call(path, "demo-student", body, 403);
    const [first, second] = await Promise.all([
      call(path, "teacher", body),
      call(path, "teacher", body),
    ]);
    expect(first.created.length + second.created.length).toBe(6);
    expect([...first.skipped, ...second.skipped]).toEqual(
      expect.arrayContaining(task.items),
    );
    const progress = await call("/tasks/" + task.id + "/progress", "teacher");
    expect(progress.map((row: { assigned: number }) => row.assigned)).toEqual([
      2, 2, 2,
    ]);
    const again = await call(path, "teacher", body);
    expect(again.created).toEqual([]);
    expect(again.skipped.sort()).toEqual([...task.items].sort());
    await call(path, "teacher", { ...body, perItem: 3 }, 400);
    await call(
      path,
      "teacher",
      {
        actors: ["demo-student", "unrelated"],
        items: task.items,
        perItem: 2,
      },
      400,
    );
    // Closed documents are skipped, not assigned.
    const extra = await call("/tasks/" + task.id + "/items", "teacher", {
      from: { document: sample },
    });
    const closed = await call("/tasks/" + task.id + "/items", "teacher", {
      from: { document: sample },
    });
    await pool.query("update cases set closed=true where id=$1", [closed.id]);
    const partial = await call(path, "teacher", {
      actors: ["demo-student", "other"],
      items: [extra.id, closed.id],
      perItem: 2,
    });
    expect(partial.created.map((row: { item: string }) => row.item)).toEqual([
      extra.id,
      extra.id,
    ]);
    expect(partial.skipped).toContain(closed.id);
  },
);

pg(
  "a completed document advances to unified cut and finalization without closing the task",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const { result, paths } = await publish(call, { workflow: true }, [
      "demo-student",
      "other",
      "reviewer",
    ]);
    const studentA = paths[0]!;
    const studentB = paths[1]!;
    const reviewer = paths[2]!;
    const cutDoc = async (path: string, user: string, count: number) => {
      const opened = (await call(path, user)).document;
      return {
        ...opened,
        annotations: sample.annotations.slice(0, count).map((a) => ({ ...a })),
        relations: [],
        layout: {},
      };
    };
    const submitDoc = async (
      path: string,
      user: string,
      document: unknown,
      tag: string,
    ) => {
      const saved = await call(path + "/versions", user, {
        operationId: "save-" + tag,
        document,
      });
      return call(path + "/submissions", user, {
        operationId: "submit-" + tag,
        versionId: saved.document.versionId,
      });
    };
    await submitDoc(
      studentA,
      "demo-student",
      await cutDoc(studentA, "demo-student", 1),
      "a-cut",
    );
    await submitDoc(
      studentB,
      "other",
      await cutDoc(studentB, "other", 2),
      "b-cut",
    );
    const studentAssignment = (await call(studentA, "demo-student")).assignment;
    expect(studentAssignment.closed).toBe(false);
    expect(studentAssignment.reviewReady).toBe(false);
    const comparison = await call(reviewer + "/comparison", "reviewer");
    expect(comparison.ready).toBe(true);
    expect(comparison.rows).toHaveLength(2);
    const reviewDraft = await call(reviewer + "/versions", "reviewer", {
      operationId: "review-cut",
      document: await cutDoc(reviewer, "reviewer", 2),
    });
    const cutDecision = await call(reviewer + "/decisions", "reviewer", {
      epoch: comparison.epoch,
      expectedFinal: null,
      targets: comparison.rows.map((row: { id: string }) => row.id),
      version: reviewDraft.document.versionId,
      reason: "人工确认统一切割",
    });
    expect(
      cutDecision.result.annotations.every(
        (a: { label: null }) => a.label === null,
      ),
    ).toBe(true);
    const progress = await call("/tasks/" + result.id + "/progress", "teacher");
    expect(progress.map((row: { stage: string }) => row.stage)).toEqual([
      "annotation",
    ]);
    expect(progress[0].closed).toBe(false);
    // Structured annotation submissions on the unified cut version.
    const fullDoc = async (path: string, user: string, flip: boolean) => {
      const opened = (await call(path, user)).document;
      const annotations = sample.annotations.map((a) => ({ ...a }));
      if (flip && annotations[0])
        annotations[0] = {
          ...annotations[0],
          label: annotations[0].label === "SF" ? "SM" : "SF",
        };
      return {
        ...opened,
        annotations,
        relations: sample.relations.map((r) => ({ ...r })),
        layout: sample.layout,
      };
    };
    await submitDoc(
      studentA,
      "demo-student",
      await fullDoc(studentA, "demo-student", false),
      "a-ann",
    );
    await submitDoc(
      studentB,
      "other",
      await fullDoc(studentB, "other", true),
      "b-ann",
    );
    const finalComparison = await call(reviewer + "/comparison", "reviewer");
    expect(finalComparison.ready).toBe(true);
    const finalDraft = await call(reviewer + "/versions", "reviewer", {
      operationId: "review-final",
      document: await fullDoc(reviewer, "reviewer", false),
    });
    const decision = await call(reviewer + "/decisions", "reviewer", {
      epoch: finalComparison.epoch,
      expectedFinal: null,
      targets: finalComparison.rows.map((row: { id: string }) => row.id),
      version: finalDraft.document.versionId,
      reason: "人工确认定稿",
    });
    const after = await call("/tasks/" + result.id + "/progress", "teacher");
    expect(after[0]).toMatchObject({
      final: decision.id,
      closed: true,
      exported: false,
    });
    const exported = await call("/exports", "teacher", {
      format: "json",
      entries: [{ name: "最终成果", source: { item: result.items[0] } }],
    });
    await call("/exports/" + exported.id + "/build", "teacher", {});
    const done = await call("/tasks/" + result.id + "/progress", "teacher");
    expect(done[0].exported).toBe(true);
    const assignment = (await call(studentA, "demo-student")).assignment;
    expect(assignment.finalized).toBe(true);
    expect(assignment.exported).toBe(true);
    expect(assignment.assignedCount).toBe(2);
    expect(assignment.submittedCount).toBe(2);
    expect(assignment.effectiveSubmittedCount).toBe(2);
  },
);

pg(
  "teaching defaults allocate task-wide students, keep targeted practice private and skip staff",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const task = await call("/tasks", "teacher", {
      title: "教学默认分配",
      teaching: { feedback: "submitted", record: true },
      materials: [{ from: { document: sample } }],
    });
    const base = "/tasks/" + task.id;
    const invite = (actor: string, items: string[], duty = "annotator") =>
      call(base + "/invitations", "teacher", {
        items,
        targets: [{ actor, duty }],
      });
    const [openInvite] = await invite("demo-student", []);
    await call("/invitations/" + openInvite.id + "/accept", "demo-student", {});
    const [itemInvite] = await invite("other", task.items);
    await call("/invitations/" + itemInvite.id + "/accept", "other", {});
    const [reviewInvite] = await invite("reviewer", [], "reviewer");
    await call("/invitations/" + reviewInvite.id + "/accept", "reviewer", {});
    const added = await call(base + "/items", "teacher", {
      from: { document: sample },
    });
    const progress = await call(base + "/progress", "teacher");
    expect(progress).toHaveLength(2);
    const actors = (row: { participants: { actor: string; role: string }[] }) =>
      row.participants
        .filter((entry) => entry.role === "annotator")
        .map((entry) => entry.actor)
        .sort();
    const first = progress.find(
      (row: { id: string }) => row.id === task.items[0],
    );
    const second = progress.find((row: { id: string }) => row.id === added.id);
    expect(actors(first)).toEqual(["demo-student", "other"]);
    expect(actors(second)).toEqual(["demo-student"]);
    // Re-accepting/refreshing never duplicates assignments.
    await call("/invitations/" + openInvite.id + "/accept", "demo-student", {});
    const list = await call("/assignments", "demo-student");
    expect(list.map((a: { id: string }) => a.id).length).toBe(2);
    // Promoting an auto-assigned student to manager withdraws unstarted work.
    const [managerInvite] = await invite("delegate", []);
    await call("/invitations/" + managerInvite.id + "/accept", "delegate", {});
    expect(
      (await call("/assignments", "delegate")).filter(
        (a: { taskId: string }) => a.taskId === task.id,
      ),
    ).toHaveLength(2);
    await call(base + "/managers", "teacher", {
      actor: "delegate",
      enabled: true,
    });
    expect(
      (await call("/assignments", "delegate")).filter(
        (a: { taskId: string }) => a.taskId === task.id,
      ),
    ).toHaveLength(0);
    // A targeted task created for another student is inaccessible to others.
    const targeted = await call("/tasks", "teacher", {
      title: "针对性练习",
      teaching: { feedback: "submitted", record: true },
      materials: [{ from: { document: sample } }],
    });
    const targetedInvite = await call(
      "/tasks/" + targeted.id + "/invitations",
      "teacher",
      {
        items: targeted.items,
        targets: [{ actor: "other", duty: "annotator" }],
      },
    );
    await call("/invitations/" + targetedInvite[0].id + "/accept", "other", {});
    await call(
      "/invitations/" + targetedInvite[0].id,
      "demo-student",
      undefined,
      403,
    );
    await call(
      "/tasks/" + targeted.id + "/progress",
      "demo-student",
      undefined,
      403,
    );
    expect(
      (await call("/assignments", "demo-student")).every(
        (assignment: { taskId: string }) => assignment.taskId !== targeted.id,
      ),
    ).toBe(true);
  },
);
