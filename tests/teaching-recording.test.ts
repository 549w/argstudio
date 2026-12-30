import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { expect, test, vi, onTestFinished } from "vitest";
import { createApp } from "../apps/server/src/app.ts";
import { digest, migrate } from "../apps/server/src/db.ts";
import { fixture } from "../scripts/server-fixture.mts";
import { wechatFixture } from "./wechat-handoff.ts";
import labor from "../packages/contracts/examples/labor.json";

const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");

const cleanDoc = {
  ...labor,
  annotations: [],
  relations: [],
  layout: {},
};

type RequestOptions = {
  token?: string;
  body?: unknown;
  method?: string;
  status?: number;
  headers?: Record<string, string>;
};

async function request(
  baseUrl: string,
  path: string,
  options: RequestOptions = {},
) {
  const res = await fetch(baseUrl + path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(options.token ? { Authorization: "Bearer " + options.token } : {}),
      ...(options.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
      ...(options.headers ?? {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  expect(res.status, path + " " + JSON.stringify(body).slice(0, 300)).toBe(
    options.status ?? 200,
  );
  return body;
}

async function form(
  baseUrl: string,
  path: string,
  fields: Record<string, string>,
) {
  const res = await fetch(baseUrl + path, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  const body = await res.json();
  expect(res.status, path + " " + JSON.stringify(body)).toBe(200);
  return body;
}

async function setupNormal() {
  const schema = "arg_record_" + randomUUID().replaceAll("-", "");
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
  return {
    pool,
    url,
    call: (path: string, token: string, body?: unknown, status = 200) =>
      request(url, path, { token, body, status }),
    close: async () => {
      await app.close();
      await pool.query("drop schema " + schema + " cascade");
      await pool.end();
    },
  };
}

async function prepareWechatAccounts(pool: Pool, url: string) {
  await request(url, "/sessions/wechat", { body: { code: "first" } });
  for (const actor of [
    "teacher",
    "other",
    "demo-student",
    "unrelated",
    "reviewer",
  ]) {
    await pool.query("update people set wechat=$2 where id=$1", [
      actor,
      "mini:" + actor,
    ]);
    await pool.query(
      "insert into sessions(digest,actor,expires,channel) values($1,$2,now()+interval '1 hour','wechat')",
      [digest("mp-" + actor), actor],
    );
  }
}

function base64url(buffer: Buffer) {
  return buffer
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function studentAppAccess(
  url: string,
  phoneToken: string,
  clientName: string,
) {
  const registered = await request(url, "/oauth/register", {
    body: {
      client_name: clientName,
      redirect_uris: ["http://127.0.0.1:9977/cb"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    status: 201,
  });
  const verifier = base64url(randomBytes(32));
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const start = await request(url, "/oauth/device/start", { body: {} });
  await request(url, "/sessions/device/" + start.requestId + "/decision", {
    token: phoneToken,
    body: { decision: "approve" },
  });
  const polled = await request(url, "/oauth/device/poll", {
    body: { requestId: start.requestId, pollToken: start.pollToken },
  });
  const consent = await request(url, "/oauth/consent", {
    token: polled.session.token,
    body: {
      response_type: "code",
      client_id: registered.client_id,
      redirect_uri: "http://127.0.0.1:9977/cb",
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "arg:read arg:write",
      resource: url + "/mcp",
      state: "record-state",
      decision: "approve",
    },
  });
  const code = new URL(consent.redirectUrl).searchParams.get("code")!;
  const tokens = await form(url, "/oauth/token", {
    grant_type: "authorization_code",
    code,
    client_id: registered.client_id,
    redirect_uri: "http://127.0.0.1:9977/cb",
    code_verifier: verifier,
    resource: url + "/mcp",
  });
  return tokens.access_token as string;
}

async function callTool(
  url: string,
  access: string,
  name: string,
  args: unknown,
) {
  const res = await fetch(url + "/mcp", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + access,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status, name).toBe(200);
  const payload = (await res.json()) as {
    result?: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
    };
  };
  return {
    isError: Boolean(payload.result?.isError),
    result: payload.result?.structuredContent ?? {},
  };
}

let sequence = 0;
async function createItem(
  ctx: { call: Awaited<ReturnType<typeof setupNormal>>["call"]; url: string },
  teacher: string,
  student: string,
  options: { record: boolean; feedback?: string; title?: string },
) {
  sequence += 1;
  const reference = await ctx.call("/documents", teacher, {
    document: { ...labor, metadata: { ...labor.metadata, title: "参考答案" } },
  });
  const task = await ctx.call("/tasks", teacher, {
    title: options.title ?? "记录测试" + sequence,
    teaching: {
      feedback: options.feedback ?? "manual",
      record: options.record,
    },
    materials: [
      { from: { library: reference.documentId, version: reference.versionId } },
    ],
  });
  const item = task.items[0] as string;
  const invites = await ctx.call(
    "/tasks/" + task.id + "/invitations",
    teacher,
    {
      items: [item],
      targets: [{ actor: student, duty: "annotator" }],
    },
  );
  const accepted = await ctx.call(
    "/invitations/" + invites[0].id + "/accept",
    student,
    {},
  );
  const copyId = accepted.assignments[0].id as string;
  return { taskId: task.id as string, item, copyId };
}

async function saveVersion(
  call: Awaited<ReturnType<typeof setupNormal>>["call"],
  token: string,
  copyId: string,
  operationId: string,
  annotationId?: string,
) {
  const current = await call("/assignments/" + copyId, token);
  const document = {
    ...current.document,
    annotations: annotationId
      ? [
          ...current.document.annotations,
          { id: annotationId, span: [0, 1], label: "SF" },
        ]
      : current.document.annotations,
  };
  return call("/assignments/" + copyId + "/versions", token, {
    operationId,
    document,
  });
}

async function saveAndRecord(
  ctx: { call: Awaited<ReturnType<typeof setupNormal>>["call"] },
  token: string,
  world: { copyId: string; item: string },
  seq: number,
  operationId: string,
  atMs = Date.now(),
  annotationId?: string,
) {
  const saved = await saveVersion(
    ctx.call,
    token,
    world.copyId,
    operationId,
    annotationId,
  );
  const captured = await ctx.call(
    "/assignments/" + world.copyId + "/events",
    token,
    {
      events: [
        {
          seq,
          atMs,
          action: {
            kind: "checkpoint",
            version: saved.document.versionId,
            changes: {},
          },
        },
      ],
    },
  );
  return { versionId: saved.document.versionId as string, captured };
}

async function events(
  call: Awaited<ReturnType<typeof setupNormal>>["call"],
  copyId: string,
) {
  return call("/assignments/" + copyId + "/events", "mp-other");
}

async function applySchemaTo(pool: Pool, upto: number) {
  await pool.query(
    "create table migrations(name text primary key, checksum text not null)",
  );
  for (let i = 1; i <= upto; i += 1) {
    const name = String(i).padStart(3, "0") + ".sql";
    const sql = (
      await readFile(
        new URL("../apps/server/migrations/" + name, import.meta.url),
        "utf8",
      )
    ).replaceAll("\r\n", "\n");
    await pool.query(sql);
    await pool.query("insert into migrations values($1,$2)", [
      name,
      digest(sql),
    ]);
  }
}

pg(
  "upgraded 026 -infinity policy history runs real teaching edits, events and replay without time type errors",
  async () => {
    const schema = "arg_inf_" + randomUUID().replaceAll("-", "");
    const pool = new Pool({ options: "-c search_path=" + schema });
    let app: Awaited<ReturnType<typeof createApp>> | undefined;
    try {
      expect(
        (await pool.query("select current_database() db")).rows[0].db,
      ).toBe("arg_test");
      await pool.query("create schema " + schema);
      await applySchemaTo(pool, 25);
      await pool.query(
        "insert into people(id,display,wechat) values('teacher','老师',null),('other','学生',null)",
      );
      await pool.query(
        "insert into sessions(digest,actor,expires) values($1,'teacher',now()+interval '1 hour'),($2,'other',now()+interval '1 hour')",
        [digest("teacher"), digest("other")],
      );
      for (const index of [0, 1]) {
        const suffix = String(index + 1);
        const copyId = "copy" + suffix;
        const version = "v" + suffix;
        const doc = {
          ...cleanDoc,
          documentId: "doc-copy" + suffix,
          versionId: version,
        };
        await pool.query(
          "insert into revisions(copy,id,author,body,phase) values($1,$2,'teacher',$3,'annotation')",
          [copyId, version, doc],
        );
        await pool.query(
          "insert into tasks(id,title,owner_id,workflow,teaching,notation,teacher) values($1,'升级任务','teacher',false,true,$2,'teacher')",
          ["task" + suffix, labor.notation],
        );
        await pool.query(
          "insert into cases(id,task,question,stage) values($1,$2,$3,'annotation')",
          ["item" + suffix, "task" + suffix, doc],
        );
        await pool.query(
          "insert into lessons(item,answer,policy) values($1,$2,$3)",
          [
            "item" + suffix,
            labor,
            JSON.stringify(
              index === 0
                ? {
                    feedback: "manual",
                    mode: "practice",
                    grading: "ai",
                    studentAI: true,
                    record: false,
                  }
                : { feedback: "manual", record: true },
            ),
          ],
        );
        await pool.query(
          "insert into invitations(id,task,item,actor,sender,duty,expires) values($1,$2,$3,'other','teacher','annotator',now()+interval '1 day')",
          ["inv" + suffix, "task" + suffix, "item" + suffix],
        );
        await pool.query(
          "insert into acceptances(invitation,actor) values($1,'other')",
          ["inv" + suffix],
        );
        await pool.query(
          "insert into assignments(id,item,actor,duty,head,sender) values($1,$2,'other','annotator',$3,'teacher')",
          [copyId, "item" + suffix, version],
        );
      }
      await migrate(pool);
      const migrated = await pool.query(
        "select item,record,changed='-infinity'::timestamptz as old from lesson_policy_history order by item",
      );
      expect(migrated.rows).toEqual([
        { item: "item1", record: false, old: true },
        { item: "item2", record: true, old: true },
      ]);
      app = await createApp(pool);
      await app.listen(0, "127.0.0.1");
      const url = await app.getUrl();
      const call = (
        path: string,
        token: string,
        body?: unknown,
        status = 200,
      ) => request(url, path, { token, body, status });
      const world1 = { item: "item1", copyId: "copy1" };
      // Recording was off at -infinity: a real edit and spoofed event fail
      // closed until the teacher explicitly enables recording.
      const off = await saveVersion(call, "other", "copy1", "off-save-1");
      await call(
        "/assignments/copy1/events",
        "other",
        {
          events: [
            {
              seq: 1,
              atMs: Date.now(),
              action: {
                kind: "checkpoint",
                version: off.document.versionId,
                changes: {},
              },
            },
          ],
        },
        403,
      );
      expect(
        (
          await pool.query(
            "select count(*)::int n from events where copy='copy1'",
          )
        ).rows[0].n,
      ).toBe(0);
      await call("/items/item1/policy", "teacher", {
        feedback: "manual",
        record: true,
      });
      const saved = await saveAndRecord(
        { call },
        "other",
        world1,
        1,
        "on-save-1",
        Date.now(),
        "inf-1",
      );
      expect(saved.captured).toEqual({ accepted: 1, discarded: 0 });
      const replayOn = await call("/items/item1/replay/copy1", "teacher");
      expect(replayOn.events).toHaveLength(1);
      expect(replayOn.events[0]).toMatchObject({
        seq: 1,
        action: { version: saved.versionId },
      });
      expect(
        replayOn.versions.map((doc: { versionId: string }) => doc.versionId),
      ).toEqual([saved.versionId]);
      expect(replayOn.paused).toHaveLength(1);
      expect(replayOn.paused[0].to).toBeLessThanOrEqual(Date.now());
      expect(replayOn.paused[0].from).toBeLessThanOrEqual(
        replayOn.paused[0].to,
      );
      // The pre-upgrade off-period version stays in the student's own
      // history, remains hidden from replay and its backfill is discarded.
      const backfill = await call("/assignments/copy1/events", "other", {
        events: [
          {
            seq: 2,
            atMs: Date.now(),
            action: {
              kind: "checkpoint",
              version: off.document.versionId,
              changes: {},
            },
          },
        ],
      });
      expect(backfill).toEqual({ accepted: 0, discarded: 1 });
      const studentHistory = await call("/assignments/copy1/history", "other");
      expect(
        studentHistory.versions.map((row: { id: string }) => row.id),
      ).toEqual([
        ...studentHistory.versions
          .slice(0, 1)
          .map((row: { id: string }) => row.id),
        off.document.versionId,
        saved.versionId,
      ]);
      expect(studentHistory.versions).toHaveLength(3);
      await call("/assignments/copy1/history", "teacher", undefined, 403);

      // Item 2 began with recording on at -infinity; normalize a feedback
      // change only after upgrade and verify editing still works.
      await call("/items/item2/policy", "teacher", {
        feedback: "live",
        record: true,
      });
      const world2 = { item: "item2", copyId: "copy2" };
      const saved2 = await saveAndRecord(
        { call },
        "other",
        world2,
        1,
        "on2-save-1",
        Date.now(),
        "inf-2",
      );
      expect(saved2.captured).toEqual({ accepted: 1, discarded: 0 });
      const replay2 = await call("/items/item2/replay/copy2", "teacher");
      expect(replay2.events).toHaveLength(1);
      expect(replay2.paused).toEqual([]);
      expect(
        replay2.versions.map((doc: { versionId: string }) => doc.versionId),
      ).toEqual([saved2.versionId]);
    } finally {
      if (app) await app.close().catch(() => undefined);
      await pool
        .query("drop schema if exists " + schema + " cascade")
        .catch(() => undefined);
      await pool.end().catch(() => undefined);
    }
  },
  60000,
);

pg(
  "recording policy matrix covers feedback-only changes, untrusted times, agent batches, delayed and multi-device events and privacy",
  async () => {
    const server = await setupNormal();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, server.url);
    const call = server.call;
    const teacher = "mp-teacher";
    const student = "mp-other";
    const setPolicy = (
      item: string,
      record: boolean,
      feedback: "manual" | "live" | "submitted" = "manual",
    ) => call("/items/" + item + "/policy", teacher, { feedback, record });
    const studentEvents = (copyId: string, list: unknown[]) =>
      call("/assignments/" + copyId + "/events", student, { events: list });
    const checkpoint = (seq: number, version: string, atMs = Date.now()) => ({
      seq,
      atMs,
      action: { kind: "checkpoint", version, changes: {} },
    });

    // true -> false -> true with spoofed event times, duplicates and gaps.
    const a = await createItem({ call, url: server.url }, teacher, "other", {
      record: true,
      title: "开关切换",
    });
    const a1 = await saveVersion(call, student, a.copyId, "a-save-1", "a1");
    const a1Event = checkpoint(1, a1.document.versionId, 0);
    expect(await studentEvents(a.copyId, [a1Event])).toEqual({
      accepted: 1,
      discarded: 0,
    });
    expect(await studentEvents(a.copyId, [a1Event])).toEqual({
      accepted: 1,
      discarded: 0,
    });
    await setPolicy(a.item, false, "manual");
    const a2 = await saveVersion(call, student, a.copyId, "a-save-2", "a2");
    await setPolicy(a.item, true, "manual");
    const a3 = await saveVersion(call, student, a.copyId, "a-save-3", "a3");
    // The closed-period version is rejected even when the client claims a
    // timestamp inside an allowed interval.
    expect(
      await studentEvents(a.copyId, [checkpoint(2, a2.document.versionId, 1)]),
    ).toEqual({ accepted: 0, discarded: 1 });
    expect(
      await studentEvents(a.copyId, [checkpoint(3, a3.document.versionId, 0)]),
    ).toEqual({ accepted: 1, discarded: 0 });
    const replayA = await call(
      "/items/" + a.item + "/replay/" + a.copyId,
      teacher,
    );
    expect(replayA.events.map((row: { seq: number }) => row.seq)).toEqual([
      1, 3,
    ]);
    expect(replayA.gaps).toEqual([[2, 2]]);
    expect(replayA.paused).toHaveLength(1);
    expect(
      replayA.versions.map((doc: { versionId: string }) => doc.versionId),
    ).toEqual([a1.document.versionId, a3.document.versionId]);
    expect(JSON.stringify(replayA)).not.toContain(a2.document.versionId);
    const storedEvents = (
      await server.pool.query(
        "select seq,action->>'version' version from events where copy=$1 order by seq",
        [a.copyId],
      )
    ).rows;
    expect(storedEvents).toEqual([
      { seq: 1, version: a1.document.versionId },
      { seq: 3, version: a3.document.versionId },
    ]);

    // Formal submission and grading stay available and only expose the
    // submitted version, never the closed intermediate one.
    const submitted = await call(
      "/assignments/" + a.copyId + "/submissions",
      student,
      { operationId: "a-submit", versionId: a3.document.versionId },
    );
    expect(submitted.versionId).toBe(a3.document.versionId);
    const graded = await call("/items/" + a.item + "/grade", teacher, {
      submission: submitted.id,
    });
    expect(graded.report.workVersion).toBe(a3.document.versionId);
    const historyAfter = await call(
      "/items/" + a.item + "/grades/" + submitted.id,
      teacher,
    );
    expect(historyAfter.work.versionId).toBe(a3.document.versionId);
    expect(JSON.stringify(historyAfter)).not.toContain(a2.document.versionId);
    await call(
      "/assignments/" + a.copyId + "/versions/" + a2.document.versionId,
      teacher,
      undefined,
      403,
    );
    await call(
      "/assignments/" + a.copyId + "/history",
      teacher,
      undefined,
      403,
    );
    await call("/assignments/" + a.copyId + "/events", teacher, undefined, 403);

    const teacherApp = await studentAppAccess(
      server.url,
      teacher,
      "教师查看应用",
    );
    const mcpGrade = await callTool(
      server.url,
      teacherApp,
      "get_grade_history",
      {
        item: a.item,
        submission: submitted.id,
      },
    );
    expect(mcpGrade.isError).toBe(false);
    expect((mcpGrade.result.work as { versionId: string }).versionId).toBe(
      a3.document.versionId,
    );
    expect(JSON.stringify(mcpGrade.result)).not.toContain(
      a2.document.versionId,
    );
    const mcpAssignment = await callTool(
      server.url,
      teacherApp,
      "get_document",
      {
        assignment: a.copyId,
      },
    );
    expect(mcpAssignment.isError).toBe(true);
    expect((mcpAssignment.result.error as { code: string }).code).toBe(
      "FORBIDDEN",
    );
    const mcpVersions = await callTool(
      server.url,
      teacherApp,
      "list_document_versions",
      { assignment: a.copyId },
    );
    expect(mcpVersions.isError).toBe(true);
    const mcpLearning = await callTool(
      server.url,
      teacherApp,
      "list_learning",
      {
        task: a.taskId,
      },
    );
    expect(mcpLearning.isError).toBe(false);
    expect(JSON.stringify(mcpLearning.result)).not.toContain(
      a2.document.versionId,
    );

    // false -> false -> true with a feedback-only change in the middle.
    const b = await createItem({ call, url: server.url }, teacher, "other", {
      record: false,
      title: "反馈变化保持关闭",
    });
    const b1 = await saveVersion(call, student, b.copyId, "b-save-1", "b1");
    await call("/items/" + b.item + "/policy", teacher, {
      feedback: "live",
      record: false,
    });
    expect(
      (await call("/items/" + b.item + "/policy", teacher)).policy,
    ).toEqual({ feedback: "live", record: false });
    const b2 = await saveVersion(call, student, b.copyId, "b-save-2", "b2");
    await call(
      "/assignments/" + b.copyId + "/events",
      student,
      {
        events: [
          checkpoint(1, b1.document.versionId),
          checkpoint(2, b2.document.versionId),
        ],
      },
      403,
    );
    expect(await events(call, b.copyId)).toMatchObject({
      events: [],
      nextSeq: 1,
    });
    await setPolicy(b.item, true, "live");
    expect(
      await studentEvents(b.copyId, [
        checkpoint(1, b1.document.versionId),
        checkpoint(2, b2.document.versionId),
      ]),
    ).toEqual({ accepted: 0, discarded: 2 });
    const b3 = await saveVersion(call, student, b.copyId, "b-save-3", "b3");
    expect(
      await studentEvents(b.copyId, [checkpoint(1, b3.document.versionId)]),
    ).toEqual({ accepted: 1, discarded: 0 });
    const replayB = await call(
      "/items/" + b.item + "/replay/" + b.copyId,
      teacher,
    );
    expect(
      replayB.versions.map((doc: { versionId: string }) => doc.versionId),
    ).toEqual([b3.document.versionId]);
    expect(replayB.paused).toHaveLength(1);

    // true -> true -> false: changing feedback never closes recording.
    const c = await createItem({ call, url: server.url }, teacher, "other", {
      record: true,
      title: "仅修改反馈",
    });
    await setPolicy(c.item, true, "live");
    const c1 = await saveAndRecord(
      { call },
      student,
      c,
      1,
      "c-save-1",
      Date.now(),
      "c1",
    );
    expect(c1.captured).toEqual({ accepted: 1, discarded: 0 });
    await setPolicy(c.item, false, "submitted");
    const c2 = await saveVersion(call, student, c.copyId, "c-save-2", "c2");
    await call(
      "/assignments/" + c.copyId + "/events",
      student,
      { events: [checkpoint(2, c2.document.versionId)] },
      403,
    );
    expect((await events(call, c.copyId)).events).toHaveLength(1);
    const replayC = await call(
      "/items/" + c.item + "/replay/" + c.copyId,
      teacher,
    );
    expect(replayC.events).toHaveLength(1);
    expect(
      replayC.versions.map((doc: { versionId: string }) => doc.versionId),
    ).toEqual([c1.versionId]);
    expect(replayC.paused).toHaveLength(1);

    // Multiple mixed feedback/recording changes produce separate paused
    // intervals without any missing authorization.
    const d = await createItem({ call, url: server.url }, teacher, "other", {
      record: true,
      title: "多次切换",
    });
    const d1 = await saveAndRecord(
      { call },
      student,
      d,
      1,
      "d-save-1",
      Date.now(),
      "d1",
    );
    expect(d1.captured.accepted).toBe(1);
    await setPolicy(d.item, false, "manual");
    const dClosed1 = await saveVersion(
      call,
      student,
      d.copyId,
      "d-save-2",
      "d2",
    );
    await setPolicy(d.item, false, "live");
    const dClosed2 = await saveVersion(
      call,
      student,
      d.copyId,
      "d-save-3",
      "d3",
    );
    await setPolicy(d.item, true, "live");
    const d2 = await saveAndRecord(
      { call },
      student,
      d,
      2,
      "d-save-4",
      Date.now(),
      "d4",
    );
    expect(d2.captured.accepted).toBe(1);
    await setPolicy(d.item, false, "live");
    const dClosed3 = await saveVersion(
      call,
      student,
      d.copyId,
      "d-save-5",
      "d5",
    );
    await setPolicy(d.item, true, "manual");
    const d3 = await saveAndRecord(
      { call },
      student,
      d,
      3,
      "d-save-6",
      Date.now(),
      "d6",
    );
    expect(d3.captured.accepted).toBe(1);
    expect(
      await studentEvents(d.copyId, [
        checkpoint(4, dClosed1.document.versionId),
        checkpoint(5, dClosed2.document.versionId),
        checkpoint(6, dClosed3.document.versionId),
      ]),
    ).toEqual({ accepted: 0, discarded: 3 });
    const replayD = await call(
      "/items/" + d.item + "/replay/" + d.copyId,
      teacher,
    );
    expect(replayD.events).toHaveLength(3);
    expect(replayD.paused).toHaveLength(2);
    for (const span of replayD.paused)
      expect(span.to).toBeGreaterThan(span.from);
    expect(
      replayD.versions.map((doc: { versionId: string }) => doc.versionId),
    ).toEqual([d1.versionId, d2.versionId, d3.versionId]);

    // Normal edits and Agent batches mix with closed-period Agent apply/undo.
    const e = await createItem({ call, url: server.url }, teacher, "other", {
      record: true,
      title: "Agent 混合",
    });
    const studentApp = await studentAppAccess(
      server.url,
      student,
      "学生编辑应用",
    );
    const preview = async (id: string, annotationId: string) => {
      const previewed = await callTool(
        server.url,
        studentApp,
        "preview_document_edits",
        {
          assignment: e.copyId,
          operations: [
            {
              op: "add_annotation",
              id: annotationId,
              span: [0, 1],
              label: "SF",
            },
          ],
        },
      );
      expect(previewed.isError).toBe(false);
      return previewed.result.previewId as string;
    };
    const apply = async (operationId: string, annotationId: string) => {
      const previewId = await preview(operationId, annotationId);
      const applied = await callTool(
        server.url,
        studentApp,
        "apply_document_edits",
        { previewId, operationId },
      );
      expect(applied.isError).toBe(false);
      return applied.result;
    };
    const e1 = await saveVersion(call, student, e.copyId, "e-save-1", "e1");
    expect(
      await studentEvents(e.copyId, [checkpoint(1, e1.document.versionId)]),
    ).toEqual({ accepted: 1, discarded: 0 });
    const appliedOn = await apply("e-agent-on-1", "agent-on-1");
    expect(
      (
        await server.pool.query(
          "select seq,action->>'kind' kind from events where copy=$1 order by seq",
          [e.copyId],
        )
      ).rows,
    ).toEqual([
      { seq: 1, kind: "checkpoint" },
      { seq: 2, kind: "agent" },
    ]);
    await setPolicy(e.item, false, "manual");
    const appliedOff = await apply("e-agent-off-1", "agent-off-1");
    const undoneOff = await callTool(
      server.url,
      studentApp,
      "undo_edit_batch",
      { batchId: appliedOff.batchId },
    );
    expect(undoneOff.isError).toBe(false);
    const eOff = await saveVersion(
      call,
      student,
      e.copyId,
      "e-save-off",
      "eoff",
    );
    expect(
      (
        await server.pool.query(
          "select count(*)::int n from events where copy=$1",
          [e.copyId],
        )
      ).rows[0].n,
    ).toBe(2);
    await setPolicy(e.item, true, "manual");
    expect(
      await studentEvents(e.copyId, [
        checkpoint(3, appliedOff.resultVersion as string),
        checkpoint(4, undoneOff.result.restoredVersion as string),
        checkpoint(5, eOff.document.versionId),
      ]),
    ).toEqual({ accepted: 0, discarded: 3 });
    const appliedOn2 = await apply("e-agent-on-2", "agent-on-2");
    const undoneOn = await callTool(server.url, studentApp, "undo_edit_batch", {
      batchId: appliedOn2.batchId,
    });
    expect(undoneOn.isError, JSON.stringify(undoneOn.result)).toBe(false);
    const eOn = await saveVersion(call, student, e.copyId, "e-save-on", "eon");
    expect(
      await studentEvents(e.copyId, [checkpoint(5, eOn.document.versionId)]),
    ).toEqual({ accepted: 1, discarded: 0 });
    const replayE = await call(
      "/items/" + e.item + "/replay/" + e.copyId,
      teacher,
    );
    const onVersions = [
      e1.document.versionId,
      appliedOn.resultVersion as string,
      appliedOn2.resultVersion as string,
      undoneOn.result.restoredVersion as string,
      eOn.document.versionId,
    ];
    expect(
      replayE.versions.map((doc: { versionId: string }) => doc.versionId),
    ).toEqual(onVersions);
    expect(JSON.stringify(replayE)).not.toContain(appliedOff.resultVersion);
    expect(JSON.stringify(replayE)).not.toContain(
      undoneOff.result.restoredVersion,
    );
    expect(JSON.stringify(replayE)).not.toContain(eOff.document.versionId);
    expect(
      replayE.events.some(
        (row: { action: { kind: string } }) => row.action.kind === "agent",
      ),
    ).toBe(true);

    // A delayed legal event from an allowed version is accepted after a
    // closed interval; a closed-interval version stays hidden.
    const f = await createItem({ call, url: server.url }, teacher, "other", {
      record: true,
      title: "延迟补交",
    });
    const fOn = await saveVersion(call, student, f.copyId, "f-save-on", "f1");
    await setPolicy(f.item, false, "manual");
    const fOff = await saveVersion(call, student, f.copyId, "f-save-off", "f2");
    await setPolicy(f.item, true, "manual");
    expect(
      await studentEvents(f.copyId, [
        checkpoint(1, fOn.document.versionId, Date.now()),
        checkpoint(2, fOff.document.versionId, Date.now()),
      ]),
    ).toEqual({ accepted: 1, discarded: 1 });
    const replayF = await call(
      "/items/" + f.item + "/replay/" + f.copyId,
      teacher,
    );
    expect(
      replayF.versions.map((doc: { versionId: string }) => doc.versionId),
    ).toEqual([fOn.document.versionId]);

    // Two devices reporting events for the same allowed version both append
    // without losing the other device's work.
    const fOn2 = await saveVersion(
      call,
      student,
      f.copyId,
      "f-save-on-2",
      "f3",
    );
    expect(
      await call("/assignments/" + f.copyId + "/events", "other", {
        events: [checkpoint(10, fOn2.document.versionId)],
      }),
    ).toEqual({ accepted: 1, discarded: 0 });
    expect(
      await studentEvents(f.copyId, [checkpoint(11, fOn2.document.versionId)]),
    ).toEqual({ accepted: 1, discarded: 0 });
    const replayF2 = await call(
      "/items/" + f.item + "/replay/" + f.copyId,
      teacher,
    );
    expect(replayF2.events.map((row: { seq: number }) => row.seq)).toEqual([
      1, 10, 11,
    ]);

    // Submitting during a closed recording period stays possible and grade
    // history exposes the formal submission while replay still hides it.
    const g = await createItem({ call, url: server.url }, teacher, "other", {
      record: true,
      title: "关闭期间提交",
    });
    const gOn = await saveAndRecord(
      { call },
      student,
      g,
      1,
      "g-save-1",
      Date.now(),
      "g1",
    );
    await setPolicy(g.item, false, "manual");
    const gOff = await saveVersion(call, student, g.copyId, "g-save-off", "g2");
    const gSubmit = await call(
      "/assignments/" + g.copyId + "/submissions",
      student,
      { operationId: "g-submit", versionId: gOff.document.versionId },
    );
    expect(gSubmit.versionId).toBe(gOff.document.versionId);
    const gGrade = await call("/items/" + g.item + "/grade", teacher, {
      submission: gSubmit.id,
    });
    expect(gGrade.report.workVersion).toBe(gOff.document.versionId);
    const gReplay = await call(
      "/items/" + g.item + "/replay/" + g.copyId,
      teacher,
    );
    expect(
      gReplay.versions.map((doc: { versionId: string }) => doc.versionId),
    ).toEqual([gOn.versionId]);
    expect(JSON.stringify(gReplay)).not.toContain(gOff.document.versionId);
    await call("/assignments/" + g.copyId + "/history", student);

    // Teacher losing the teaching permission closes replay.
    const h = await createItem({ call, url: server.url }, teacher, "other", {
      record: true,
      title: "教师失权",
    });
    const hOn = await saveAndRecord(
      { call },
      student,
      h,
      1,
      "h-save-1",
      Date.now(),
      "h1",
    );
    expect(
      (await call("/items/" + h.item + "/replay/" + h.copyId, teacher)).events,
    ).toHaveLength(1);
    await server.pool.query(
      "update tasks set owner_id='unrelated' where id=$1",
      [h.taskId],
    );
    await call(
      "/items/" + h.item + "/replay/" + h.copyId,
      teacher,
      undefined,
      403,
    );
    expect(hOn.captured.accepted).toBe(1);
    await server.pool.query("update tasks set owner_id='teacher' where id=$1", [
      h.taskId,
    ]);

    // Revoking the student assignment blocks further capture and preserves
    // the legally recorded history for the authorized teacher.
    await call(
      "/tasks/" + h.taskId + "/participants/other/revoke",
      teacher,
      {},
    );
    await call("/assignments/" + h.copyId + "/events", student, undefined, 403);
    await call("/assignments/" + h.copyId, student, undefined, 403);
    await call(
      "/assignments/" + h.copyId + "/versions",
      student,
      {
        operationId: "h-save-revoked",
        document: cleanDoc,
      },
      403,
    );
    expect(
      (
        await server.pool.query(
          "select count(*)::int n from events where copy=$1",
          [h.copyId],
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      (await call("/items/" + h.item + "/replay/" + h.copyId, teacher)).events,
    ).toHaveLength(1);
  },
  90000,
);
