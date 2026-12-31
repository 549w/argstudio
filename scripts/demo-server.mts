// Local-only demo environment with an isolated PostgreSQL schema, natural
// Chinese demo data, and role entry links. Never touches real data.
//   PGHOST=127.0.0.1 PGPORT=55480 PGDATABASE=arg_test PGUSER=arg PGPASSWORD=arg \
//   ARG_TEST_PG=1 node scripts/demo-server.mts [--reset]
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { createApp } from "../apps/server/src/app.ts";
import { digest, migrate, transaction } from "../apps/server/src/db.ts";
import labor from "../packages/contracts/examples/labor.json" with { type: "json" };

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const distDir = resolve(root, "apps/workbench/dist");
const schema = process.env.ARG_DEMO_SCHEMA || "arg_demo_polish";
const demoPort = Number(process.env.ARG_DEMO_PORT || 4320);
const reset = process.argv.includes("--reset");
if (!/^arg_demo_[a-z0-9_]+$/.test(schema))
  throw new Error("ARG_DEMO_SCHEMA must start with arg_demo_");
if (
  process.env.NODE_ENV === "production" ||
  process.env.ARG_TEST_PG !== "1" ||
  process.env.PGDATABASE !== "arg_test" ||
  !["127.0.0.1", "localhost"].includes(process.env.PGHOST ?? "")
)
  throw new Error(
    "Run the demo only against isolated local arg_test (ARG_TEST_PG=1, PGDATABASE=arg_test, PGHOST=127.0.0.1)",
  );

type Role = {
  key: string;
  actor: string;
  token: string;
  name: string;
  role: string;
  description: string;
};
const roles: Role[] = [
  {
    key: "creator",
    actor: "demo-creator",
    token: "demo-token-creator",
    name: "陈老师",
    role: "科研任务创建者与管理者",
    description: "管理科研任务，查看文书、参与者、进度与定稿结果",
  },
  {
    key: "reviewer",
    actor: "demo-reviewer",
    token: "demo-token-reviewer",
    name: "赵老师",
    role: "科研任务裁定者",
    description: "面对真实存在差异的提交，逐处采用左右、添加批注并定稿",
  },
  {
    key: "teacher",
    actor: "demo-teacher",
    token: "demo-token-teacher",
    name: "王老师",
    role: "教学任务教师",
    description: "查看学情统计、进入学生批阅工作区、过程回放与发布反馈",
  },
  {
    key: "student",
    actor: "demo-student",
    token: "demo-token-student",
    name: "李同学",
    role: "学生",
    description: "查看已发布反馈，提交尚未完成的练习",
  },
  {
    key: "annotator",
    actor: "demo-annotator",
    token: "demo-token-annotator",
    name: "周同学",
    role: "科研标注者（其他标注者）",
    description: "查看自己的标注副本与教学练习",
  },
  {
    key: "annotator2",
    actor: "demo-annotator2",
    token: "demo-token-annotator2",
    name: "林同学",
    role: "科研标注者与学生",
    description: "另一位标注者与提交学生",
  },
  {
    key: "personal",
    actor: "demo-personal",
    token: "demo-token-personal",
    name: "吴同学",
    role: "普通个人文书用户",
    description: "仅有个人文书，没有任务",
  },
];
const tokenByActor = new Map(roles.map((role) => [role.actor, role.token]));
const tokenFor = (actor: string) => {
  const token = tokenByActor.get(actor);
  assert.ok(token, "unknown demo actor " + actor);
  return token;
};

async function seed(pool: Pool, apiBase: string) {
  const api = async (
    path: string,
    token: string,
    body?: unknown,
    method?: string,
  ) => {
    const res = await fetch(apiBase + path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        Authorization: "Bearer " + token,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    assert.ok(
      res.status === 200 || res.status === 201,
      `${path} ${res.status} ${text.slice(0, 300)}`,
    );
    return text ? JSON.parse(text) : null;
  };
  await transaction(pool, async (db) => {
    for (const role of roles) {
      await db.query(
        "insert into people(id,display) values($1,$2) on conflict(id) do update set display=excluded.display",
        [role.actor, role.name],
      );
      await db.query(
        `insert into sessions(digest,actor,expires,channel)
         values($1,$2,now()+interval '30 days','wechat')
         on conflict(digest) do update set expires=excluded.expires, channel='wechat'`,
        [digest(role.token), role.actor],
      );
    }
  });
  const doc = (title: string, overrides: Record<string, unknown> = {}) => ({
    ...labor,
    metadata: { ...labor.metadata, title },
    ...overrides,
  });
  for (const title of [
    "房屋租赁合同纠纷判决书",
    "买卖合同纠纷判决书",
    "劳动争议仲裁裁决书",
  ])
    await api("/documents", tokenFor("demo-personal"), {
      document: doc(title),
    });
  const creatorDoc = await api("/documents", tokenFor("demo-creator"), {
    document: doc("周某与某公司劳务合同纠纷判决书"),
  });
  const exerciseOne = await api("/documents", tokenFor("demo-teacher"), {
    document: doc("合同效力与履行裁判文书"),
  });
  const exerciseTwo = await api("/documents", tokenFor("demo-teacher"), {
    document: doc("违约责任裁判说理文书"),
  });
  const acceptInvitation = async (invitation: { id: string; actor: string }) =>
    api(`/invitations/${invitation.id}/accept`, tokenFor(invitation.actor), {});
  const acceptAll = async (task: {
    invitations: Array<{
      id: string;
      actor: string;
      item?: string;
      duty?: string;
    }>;
  }) => {
    const result = new Map<string, string>();
    for (const invitation of task.invitations) {
      const accepted = await acceptInvitation(invitation);
      result.set(invitation.actor, accepted.assignments[0].id);
      if (invitation.item)
        result.set(
          `${invitation.actor}:${invitation.item}`,
          accepted.assignments[0].id,
        );
    }
    return result;
  };
  const submitAssignment = async (
    assignmentId: string,
    token: string,
    operationId: string,
    document: Record<string, unknown>,
  ) => {
    const saved = await api(`/assignments/${assignmentId}/versions`, token, {
      operationId: operationId + "-save",
      document,
    });
    return api(`/assignments/${assignmentId}/submissions`, token, {
      operationId: operationId + "-submit",
      versionId: saved.document.versionId,
    });
  };
  const assignmentWorkspace = (assignmentId: string, token: string) =>
    api(`/assignments/${assignmentId}`, token);
  const reviewerAssignment = async (token: string, taskId: string) => {
    const rows = (await api("/assignments", token)) as Array<{
      id: string;
      taskId: string;
      role: string;
    }>;
    const row = rows.find(
      (entry) => entry.taskId === taskId && entry.role === "reviewer",
    );
    assert.ok(row, "missing reviewer assignment for " + taskId);
    return row;
  };

  // Research task 1: cut stage with real boundary differences.
  const researchOne = await api("/tasks", tokenFor("demo-creator"), {
    title: "民事裁判说理结构研究",
    workflow: true,
    materials: [
      {
        from: { library: creatorDoc.documentId, version: creatorDoc.versionId },
      },
    ],
    targets: [
      { actor: "demo-annotator", duty: "annotator" },
      { actor: "demo-annotator2", duty: "annotator" },
      { actor: "demo-reviewer", duty: "reviewer" },
    ],
  });
  const r1Assignments = await acceptAll(researchOne);
  const r1Ws1 = await assignmentWorkspace(
    r1Assignments.get("demo-annotator")!,
    tokenFor("demo-annotator"),
  );
  const r1Ws2 = await assignmentWorkspace(
    r1Assignments.get("demo-annotator2")!,
    tokenFor("demo-annotator2"),
  );
  const r1Submission1 = await submitAssignment(
    r1Assignments.get("demo-annotator")!,
    tokenFor("demo-annotator"),
    "demo-r1-annotator",
    {
      ...r1Ws1.document,
      annotations: [
        { id: "cut-a", span: [704, 719], label: null },
        { id: "cut-b", span: [719, 738], label: null },
        { id: "cut-c", span: [738, 781], label: null },
      ],
      relations: [],
      layout: {},
    },
  );
  await submitAssignment(
    r1Assignments.get("demo-annotator2")!,
    tokenFor("demo-annotator2"),
    "demo-r1-annotator2",
    {
      ...r1Ws2.document,
      annotations: [
        { id: "cut-a2", span: [704, 717], label: null },
        { id: "cut-c2", span: [738, 781], label: null },
      ],
      relations: [],
      layout: {},
    },
  );
  const r1Reviewer = await reviewerAssignment(
    tokenFor("demo-reviewer"),
    researchOne.id,
  );
  await api(
    `/assignments/${r1Reviewer.id}/reviews`,
    tokenFor("demo-reviewer"),
    {
      category: "cut",
      reason: "第一处边界与另一份提交略有差异，请核对后逐处裁定。",
      targets: [r1Submission1.id],
      anchors: [{ submission: r1Submission1.id, start: 704, end: 719 }],
      outcome: "comment",
    },
  );

  // Research task 2: annotation stage with label, overlap and relation
  // direction differences ready for finalization.
  const researchTwo = await api("/tasks", tokenFor("demo-creator"), {
    title: "劳动合同纠纷论证标注研究",
    materials: [
      {
        from: { library: creatorDoc.documentId, version: creatorDoc.versionId },
      },
    ],
    targets: [
      { actor: "demo-annotator", duty: "annotator" },
      { actor: "demo-annotator2", duty: "annotator" },
      { actor: "demo-reviewer", duty: "reviewer" },
    ],
  });
  const r2Assignments = await acceptAll(researchTwo);
  const r2Ws1 = await assignmentWorkspace(
    r2Assignments.get("demo-annotator")!,
    tokenFor("demo-annotator"),
  );
  const r2Ws2 = await assignmentWorkspace(
    r2Assignments.get("demo-annotator2")!,
    tokenFor("demo-annotator2"),
  );
  const r2Submission1 = await submitAssignment(
    r2Assignments.get("demo-annotator")!,
    tokenFor("demo-annotator"),
    "demo-r2-annotator",
    {
      ...r2Ws1.document,
      annotations: [
        { id: "cut-a", span: [704, 719], label: "GM-L" },
        { id: "cut-b", span: [719, 738], label: "SM" },
        { id: "cut-c", span: [738, 781], label: "SF" },
        { id: "cut-d", span: [738, 760], label: "GM-L" },
      ],
      relations: [{ id: "o-r1", kind: "S", args: ["cut-b", "cut-a"] }],
      layout: {},
    },
  );
  const r2Submission2 = await submitAssignment(
    r2Assignments.get("demo-annotator2")!,
    tokenFor("demo-annotator2"),
    "demo-r2-annotator2",
    {
      ...r2Ws2.document,
      annotations: [
        { id: "cut-a", span: [704, 719], label: "SM" },
        { id: "cut-b", span: [719, 738], label: "SM" },
        { id: "cut-c", span: [738, 781], label: "GM-L" },
      ],
      relations: [{ id: "d-r1", kind: "S", args: ["cut-a", "cut-b"] }],
      layout: {},
    },
  );
  const r2Reviewer = await reviewerAssignment(
    tokenFor("demo-reviewer"),
    researchTwo.id,
  );
  await api(
    `/assignments/${r2Reviewer.id}/reviews`,
    tokenFor("demo-reviewer"),
    {
      category: "label",
      reason: "两侧标签判断不同，建议裁定前核对该命题类型。",
      targets: [r2Submission1.id],
      anchors: [{ submission: r2Submission1.id, quote: "依法成立的合同" }],
      outcome: "comment",
    },
  );
  await api(
    `/assignments/${r2Reviewer.id}/reviews`,
    tokenFor("demo-reviewer"),
    {
      category: "relation",
      reason: "两侧支持关系方向相反，需要确认论证方向。",
      targets: [r2Submission2.id],
      anchors: [{ submission: r2Submission2.id, quote: "当事人应当按照约定" }],
      outcome: "comment",
    },
  );

  // Research task 3: fully finalized research task.
  const researchThree = await api("/tasks", tokenFor("demo-creator"), {
    title: "买卖合同裁判说理定稿研究",
    materials: [
      {
        from: { library: creatorDoc.documentId, version: creatorDoc.versionId },
      },
    ],
    targets: [
      { actor: "demo-annotator", duty: "annotator" },
      { actor: "demo-reviewer", duty: "reviewer" },
    ],
  });
  const r3Assignments = await acceptAll(researchThree);
  const r3Ws = await assignmentWorkspace(
    r3Assignments.get("demo-annotator")!,
    tokenFor("demo-annotator"),
  );
  const r3Submission = await submitAssignment(
    r3Assignments.get("demo-annotator")!,
    tokenFor("demo-annotator"),
    "demo-r3-annotator",
    {
      ...r3Ws.document,
      annotations: [
        { id: "f-a", span: [704, 719], label: "GM-L" },
        { id: "f-b", span: [719, 738], label: "SM" },
        { id: "f-c", span: [738, 781], label: "SF" },
      ],
      relations: [{ id: "f-r1", kind: "S", args: ["f-b", "f-a"] }],
      layout: {},
    },
  );
  const r3Reviewer = await reviewerAssignment(
    tokenFor("demo-reviewer"),
    researchThree.id,
  );
  const r3ReviewerWorkspace = await assignmentWorkspace(
    r3Reviewer.id,
    tokenFor("demo-reviewer"),
  );
  const r3Draft = await api(
    `/assignments/${r3Reviewer.id}/versions`,
    tokenFor("demo-reviewer"),
    {
      operationId: "demo-r3-draft-save",
      document: {
        ...r3ReviewerWorkspace.document,
        annotations: [
          { id: "f-a", span: [704, 719], label: "GM-L" },
          { id: "f-b", span: [719, 738], label: "SM" },
          { id: "f-c", span: [738, 781], label: "SF" },
        ],
        relations: [{ id: "f-r1", kind: "S", args: ["f-b", "f-a"] }],
        layout: {},
      },
    },
  );
  const r3Comparison = await api(
    `/assignments/${r3Reviewer.id}/comparison`,
    tokenFor("demo-reviewer"),
  );
  await api(
    `/assignments/${r3Reviewer.id}/decisions`,
    tokenFor("demo-reviewer"),
    {
      epoch: r3Comparison.epoch,
      expectedFinal: r3Comparison.current,
      version: r3Draft.document.versionId,
      targets: [r3Submission.id],
      reason: "核对一致后定稿",
    },
  );

  // Teaching task: partial submissions, grading, comments, replay events,
  // released feedback for 李同学 item 1, pending grading for 林同学/周同学.
  const teaching = await api("/tasks", tokenFor("demo-teacher"), {
    title: "合同法课堂练习",
    teaching: { feedback: "manual", record: true },
    materials: [
      {
        from: {
          library: exerciseOne.documentId,
          version: exerciseOne.versionId,
        },
      },
      {
        from: {
          library: exerciseTwo.documentId,
          version: exerciseTwo.versionId,
        },
      },
    ],
  });
  const [itemOne, itemTwo] = teaching.items as [string, string];
  const teachingInvites = (await api(
    `/tasks/${teaching.id}/invitations`,
    tokenFor("demo-teacher"),
    {
      items: teaching.items,
      targets: ["demo-student", "demo-annotator2", "demo-annotator"].map(
        (actor) => ({ actor, duty: "annotator" }),
      ),
    },
  )) as Array<{
    id: string;
    actor: string;
    item: string;
  }>;
  const teachingAssignments = new Map<string, string>();
  for (const invite of teachingInvites) {
    const accepted = await api(
      `/invitations/${invite.id}/accept`,
      tokenFor(invite.actor),
      {},
    );
    teachingAssignments.set(
      `${invite.actor}:${invite.item}`,
      accepted.assignments[0].id,
    );
  }
  const teachAssignment = (actor: string, item: string) => {
    const id = teachingAssignments.get(`${actor}:${item}`);
    assert.ok(id, `missing teaching assignment ${actor}:${item}`);
    return id;
  };
  const studentWs = await assignmentWorkspace(
    teachAssignment("demo-student", itemOne),
    tokenFor("demo-student"),
  );
  const studentV2 = await api(
    `/assignments/${teachAssignment("demo-student", itemOne)}/versions`,
    tokenFor("demo-student"),
    {
      operationId: "demo-student-v2",
      document: {
        ...studentWs.document,
        annotations: [
          { id: "s-a", span: [704, 719], label: "GM-L" },
          { id: "s-b", span: [719, 738], label: "SM" },
        ],
        relations: [],
        layout: {},
      },
    },
  );
  const studentV3 = await api(
    `/assignments/${teachAssignment("demo-student", itemOne)}/versions`,
    tokenFor("demo-student"),
    {
      operationId: "demo-student-v3",
      document: {
        ...studentV2.document,
        annotations: [
          { id: "s-a", span: [704, 719], label: "GM-L" },
          { id: "s-b", span: [719, 738], label: "SM" },
          { id: "s-c", span: [738, 781], label: "SF" },
        ],
        relations: [{ id: "s-r1", kind: "S", args: ["s-b", "s-a"] }],
      },
    },
  );
  await api(
    `/assignments/${teachAssignment("demo-student", itemOne)}/events`,
    tokenFor("demo-student"),
    {
      events: [
        {
          seq: 1,
          atMs: Date.now() - 4000,
          action: {
            kind: "checkpoint",
            version: studentV2.document.versionId,
            changes: {},
          },
        },
        {
          seq: 2,
          atMs: Date.now() - 1000,
          action: {
            kind: "checkpoint",
            version: studentV3.document.versionId,
            changes: {},
          },
        },
      ],
    },
  );
  const studentSubmission = await api(
    `/assignments/${teachAssignment("demo-student", itemOne)}/submissions`,
    tokenFor("demo-student"),
    {
      operationId: "demo-student-submit",
      versionId: studentV3.document.versionId,
    },
  );
  await api(`/items/${itemOne}/grade`, tokenFor("demo-teacher"), {
    submission: studentSubmission.id,
    review: "命题边界较准确，请补充支持关系并核对标签。",
  });
  await api(`/items/${itemOne}/release`, tokenFor("demo-teacher"), {});

  const linOneWs = await assignmentWorkspace(
    teachAssignment("demo-annotator2", itemOne),
    tokenFor("demo-annotator2"),
  );
  const linOneSubmission = await submitAssignment(
    teachAssignment("demo-annotator2", itemOne),
    tokenFor("demo-annotator2"),
    "demo-lin-one",
    {
      ...linOneWs.document,
      annotations: [
        { id: "l-a", span: [704, 719], label: "SM" },
        { id: "l-b", span: [719, 738], label: "GM-L" },
      ],
      relations: [],
      layout: {},
    },
  );
  await api(`/items/${itemOne}/grade`, tokenFor("demo-teacher"), {
    submission: linOneSubmission.id,
    review: "标签判断需要再核对。",
  });
  const linTwoWs = await assignmentWorkspace(
    teachAssignment("demo-annotator2", itemTwo),
    tokenFor("demo-annotator2"),
  );
  await submitAssignment(
    teachAssignment("demo-annotator2", itemTwo),
    tokenFor("demo-annotator2"),
    "demo-lin-two",
    {
      ...linTwoWs.document,
      annotations: [
        { id: "l2-a", span: [704, 719], label: "SF" },
        { id: "l2-b", span: [719, 738], label: "GM-L" },
      ],
      relations: [],
      layout: {},
    },
  );
  const zhouTwoWs = await assignmentWorkspace(
    teachAssignment("demo-annotator", itemTwo),
    tokenFor("demo-annotator"),
  );
  await submitAssignment(
    teachAssignment("demo-annotator", itemTwo),
    tokenFor("demo-annotator"),
    "demo-zhou-two",
    {
      ...zhouTwoWs.document,
      annotations: [{ id: "z2-a", span: [704, 719], label: "SF" }],
      relations: [],
      layout: {},
    },
  );
}

async function main() {
  const pool = new Pool({ options: "-c search_path=" + schema });
  await pool.query("select 1");
  if (reset) await pool.query(`drop schema if exists ${schema} cascade`);
  const exists = (
    await pool.query(
      "select 1 from information_schema.schemata where schema_name=$1",
      [schema],
    )
  ).rowCount;
  if (!exists) await pool.query("create schema " + schema);
  await migrate(pool);
  const app = await createApp(pool);
  await app.listen(0, "127.0.0.1");
  const nestUrl = await app.getUrl();
  const hasData = await pool
    .query("select 1 from people where id='demo-creator'")
    .then((result) => Boolean(result.rowCount));
  if (!hasData) {
    console.log("正在初始化本地演示数据…");
    await seed(pool, nestUrl);
  } else {
    const complete = await pool
      .query("select 1 from tasks where title='民事裁判说理结构研究'")
      .then((result) => Boolean(result.rowCount));
    if (!complete)
      throw new Error("演示数据不完整，请使用 --reset 重新初始化隔离演示环境");
  }
  await transaction(pool, async (db) => {
    for (const role of roles) {
      await db.query(
        `insert into sessions(digest,actor,expires,channel)
         values($1,$2,now()+interval '30 days','wechat')
         on conflict(digest) do update set expires=excluded.expires, channel='wechat'`,
        [digest(role.token), role.actor],
      );
    }
  });
  const nestPort = Number(new URL(nestUrl).port);
  const mime: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".json": "application/json",
  };
  const demoBase = `http://127.0.0.1:${demoPort}`;
  const loginHtml = (role: Role) => `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>ARG 本地体验 · ${role.name}</title>
<body style="font:14px -apple-system,sans-serif;padding:40px;background:#f7f7f8">
<p>正在以 ${role.name}（${role.role}）身份进入本地体验环境…</p>
<script>sessionStorage.setItem("arg.session.token", ${JSON.stringify(role.token)});location.replace("/#/");</script>
</body></html>`;
  const rolesHtml = () => `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>ARG 本地体验入口</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font:14px/1.6 -apple-system,'PingFang SC',sans-serif;padding:32px;max-width:760px;margin:auto;background:#f7f7f8;color:#202124">
<h1>ARG 本地体验入口</h1>
<p>所有身份共享同一份隔离演示数据，可在不同浏览器标签页中同时登录（会话按标签页保存）。</p>
<ul>${roles
    .map(
      (role) =>
        `<li style="margin:8px 0"><a href="/demo-login.html?role=${role.key}">${role.name} · ${role.role}</a><br><small>${role.description}</small></li>`,
    )
    .join("")}</ul>
<p><small>本地演示只连接隔离 schema <code>${schema}</code>，不会影响正式环境数据。</small></p>
</body></html>`;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", demoBase);
    if (url.pathname.startsWith("/api/")) {
      const target = httpRequest(
        {
          host: "127.0.0.1",
          port: nestPort,
          path: url.pathname.slice(4) + url.search,
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${nestPort}` },
        },
        (upstream) => {
          res.writeHead(upstream.statusCode ?? 502, upstream.headers);
          upstream.pipe(res);
        },
      );
      target.on("error", () => res.destroy());
      req.pipe(target);
      return;
    }
    if (url.pathname === "/demo.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(rolesHtml());
      return;
    }
    if (url.pathname === "/demo-login.html") {
      const role = roles.find(
        (item) => item.key === url.searchParams.get("role"),
      );
      if (!role) {
        res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
        res.end("unknown demo role");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(loginHtml(role));
      return;
    }
    const relative = decodeURIComponent(
      url.pathname === "/" ? "/index.html" : url.pathname,
    );
    const file = resolve(distDir, "." + relative);
    if (!file.startsWith(distDir)) {
      res.writeHead(403);
      res.end();
      return;
    }
    try {
      const data = await readFile(file);
      res.writeHead(200, {
        "Content-Type": mime[extname(file)] ?? "application/octet-stream",
      });
      res.end(data);
    } catch {
      try {
        const data = await readFile(resolve(distDir, "index.html"));
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(data);
      } catch {
        res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("请先运行 pnpm --filter @arg/workbench build 构建工作台");
      }
    }
  });
  await new Promise<void>((ready, reject) => {
    server.once("error", reject);
    server.listen(demoPort, "127.0.0.1", () => ready());
  });
  console.log(`ARG 本地体验环境已启动：${demoBase}/demo.html`);
  for (const role of roles)
    console.log(
      `- ${role.role}（${role.name}）：${demoBase}/demo-login.html?role=${role.key}`,
    );
  console.log(
    `隔离数据：${process.env.PGHOST}:${process.env.PGPORT ?? "5432"}/arg_test (schema ${schema})`,
  );
  console.log(
    "按 Ctrl+C 停止；数据会保留，重新运行本命令即可继续；--reset 可重建演示数据。",
  );
  const shutdown = async () => {
    server.close();
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

await main();
