// Real Chrome headless acceptance for the built workbench against an isolated
// Nest + PostgreSQL test server. Usage:
//   pnpm --filter @arg/workbench build
//   PGHOST=127.0.0.1 PGPORT=55432 PGDATABASE=arg_test PGUSER=arg PGPASSWORD=... \
//     node scripts/browser-acceptance.mts
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  createServer as createHttpServer,
  request as httpRequest,
} from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { createApp } from "../apps/server/src/app.ts";
import { digest } from "../apps/server/src/db.ts";
import { fixture } from "./server-fixture.mts";
import labor from "../packages/contracts/examples/labor.json" with { type: "json" };

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const distDir = resolve(root, "apps/workbench/dist");
const chromePath =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert.equal(process.env.PGDATABASE, "arg_test");
process.env.ARG_TEST_PG = "1";
process.env.HOST ??= "127.0.0.1";
process.env.WECHAT_APP_ID = "mini";
process.env.WECHAT_ACCESS_TOKEN = "test-only";
process.env.WECHAT_DEVICE_LOGIN = "isolated";
process.env.WECHAT_DEVICE_CODE_ENV = "develop";

const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  if (url.startsWith("https://api.weixin.qq.com/")) {
    if (url.includes("/wxa/getwxacodeunlimit")) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="430" height="430" viewBox="0 0 430 430"><rect width="430" height="430" fill="#fff"/><g fill="#171717"><rect x="42" y="42" width="118" height="118"/><rect x="70" y="70" width="62" height="62" fill="#fff"/><rect x="90" y="90" width="22" height="22"/><rect x="270" y="42" width="118" height="118"/><rect x="298" y="70" width="62" height="62" fill="#fff"/><rect x="318" y="90" width="22" height="22"/><rect x="42" y="270" width="118" height="118"/><rect x="70" y="298" width="62" height="62" fill="#fff"/><rect x="90" y="318" width="22" height="22"/><rect x="190" y="60" width="24" height="24"/><rect x="190" y="110" width="24" height="24"/><rect x="230" y="150" width="24" height="24"/><rect x="190" y="200" width="24" height="24"/><rect x="270" y="210" width="24" height="24"/><rect x="320" y="230" width="24" height="24"/><rect x="190" y="270" width="24" height="24"/><rect x="240" y="310" width="24" height="24"/><rect x="310" y="300" width="24" height="24"/><rect x="350" y="350" width="24" height="24"/><rect x="250" y="370" width="24" height="24"/></g></svg>`;
      return new Response(svg, {
        status: 200,
        headers: { "Content-Type": "image/svg+xml" },
      });
    }
    if (url.includes("/wxa/generate_urllink")) {
      return Response.json({
        errcode: 0,
        url_link: "https://wxaurl.cn/browser-fixture",
      });
    }
    return Response.json({ errcode: 0 });
  }
  return originalFetch(input as RequestInfo, init);
}) as typeof fetch;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function waitFor<T>(
  label: string,
  probe: () =>
    Promise<T | null | undefined | false> | T | null | undefined | false,
  timeout = 15000,
  interval = 120,
): Promise<T> {
  const deadline = Date.now() + timeout;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(interval);
  }
  throw new Error(
    `Timed out waiting for ${label}${last ? `: ${String(last)}` : ""}`,
  );
}

async function freePort() {
  return new Promise<number>((resolvePort, reject) => {
    const server = createHttpServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolvePort(port)));
    });
  });
}

type CdpResponse = {
  id: number;
  result?: Record<string, unknown>;
  error?: { message: string };
};
class Cdp {
  ws: WebSocket;
  nextId = 0;
  pending = new Map<number, (value: CdpResponse) => void>();
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", (event) => {
      const data = JSON.parse(String(event.data)) as CdpResponse;
      if (typeof data.id !== "number") return;
      const done = this.pending.get(data.id);
      if (!done) return;
      this.pending.delete(data.id);
      done(data);
    });
  }
  ready() {
    return new Promise<void>((resolveReady, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) return resolveReady();
      this.ws.addEventListener("open", () => resolveReady(), { once: true });
      this.ws.addEventListener("error", () => reject(new Error("CDP error")), {
        once: true,
      });
    });
  }
  send(method: string, params: Record<string, unknown> = {}) {
    const id = ++this.nextId;
    return new Promise<Record<string, unknown>>((resolveSend, reject) => {
      this.pending.set(id, (response) => {
        if (response.error) reject(new Error(response.error.message));
        else resolveSend(response.result ?? {});
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval<T>(expression: string): Promise<T> {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    const exception = result.exceptionDetails as
      { exception?: { description?: string }; text?: string } | undefined;
    if (exception)
      throw new Error(
        "Page evaluate failed: " +
          (exception.exception?.description ?? exception.text ?? "unknown") +
          "\n" +
          expression.slice(0, 200),
      );
    return (result.result as { value?: T } | undefined)?.value as T;
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".wasm": "application/wasm",
};

function clickButtonIn(cdp: Cdp, scope: string, text: string) {
  return cdp.eval<boolean>(`(() => {
    const root = ${scope ? `document.querySelector(${JSON.stringify(scope)})` : "document"};
    if (!root) return false;
    const button = [...root.querySelectorAll("button")].find(
      (item) => item.offsetParent !== null && item.textContent.trim() === ${JSON.stringify(text)},
    );
    if (!button) return false;
    button.click();
    return true;
  })()`);
}
function clickButton(cdp: Cdp, text: string) {
  return clickButtonIn(cdp, "", text);
}
function bodyIncludes(cdp: Cdp, text: string) {
  return cdp.eval<boolean>(
    `document.body.innerText.includes(${JSON.stringify(text)})`,
  );
}

async function main() {
  const schema = "arg_browser_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  const workRoot = await mkdtemp(join(tmpdir(), "arg-browser-"));
  const profile = join(workRoot, "chrome-profile");
  const screenshots = resolve(root, "tmp/browser-acceptance");
  await mkdir(profile, { recursive: true });
  await mkdir(screenshots, { recursive: true });
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let staticServer: ReturnType<typeof createHttpServer> | undefined;
  let chrome: ChildProcess | undefined;
  let cdp: Cdp | undefined;
  let online = true;
  let holdNextSave: { promise: Promise<void>; entered: () => void } | null =
    null;
  const layoutRecords: Record<string, unknown>[] = [];

  try {
    await pool.query("create schema " + schema);
    app = await createApp(pool);
    await fixture(pool);
    await pool.query(
      "insert into wechat_issuer(app) values('mini') on conflict do nothing",
    );
    await pool.query(
      "update people set wechat='mini:teacher', display='王老师' where id='teacher'",
    );
    await pool.query(
      "update people set wechat='mini:other', display='李同学' where id='other'",
    );
    await pool.query(
      "update people set display='赵老师', wechat='mini:reviewer' where id='reviewer'",
    );
    await pool.query(
      "update people set display='demo-student' where id='demo-student'",
    );
    await pool.query(
      "update people set display='unrelated' where id='unrelated'",
    );
    await pool.query(
      "update people set display='陈同学', wechat='mini:delegate' where id='delegate'",
    );
    for (const [actor, token] of [
      ["teacher", "mp-teacher"],
      ["other", "mp-other"],
      ["demo-student", "mp-demo-student"],
      ["unrelated", "mp-unrelated"],
      ["reviewer", "mp-reviewer"],
      ["delegate", "mp-delegate"],
    ]) {
      await pool.query(
        `insert into sessions(digest,actor,expires,channel) values($1,$2,now()+interval '2 hours','wechat')
         on conflict(digest) do update set expires=excluded.expires,channel='wechat'`,
        [digest(token!), actor],
      );
    }
    await app.listen(0, "127.0.0.1");
    const nestUrl = await app.getUrl();
    const nestPort = Number(new URL(nestUrl).port);
    const api = async (
      path: string,
      token?: string,
      body?: unknown,
      method?: string,
    ) => {
      const res = await originalFetch(nestUrl + path, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          ...(token ? { Authorization: "Bearer " + token } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      assert.ok(
        res.status === 200 || res.status === 201,
        `${path} ${res.status} ${text.slice(0, 200)}`,
      );
      return text ? JSON.parse(text) : null;
    };
    const teacherDoc = await api("/documents", "mp-teacher", {
      document: {
        ...labor,
        metadata: { ...labor.metadata, title: "浏览器验收文书" },
      },
    });
    await api("/documents", "mp-other", {
      document: {
        ...labor,
        metadata: { ...labor.metadata, title: "他人文书" },
      },
    });
    // Make one historical member visible for the share dialog.
    await api("/invitations/demo/accept", "mp-demo-student", {});
    const teacherDoc2 = await api("/documents", "mp-teacher", {
      document: {
        ...labor,
        source: {
          ...labor.source,
          text: labor.source.text + " 第二份练习补充说明：当事人应依约履行。",
        },
        metadata: { ...labor.metadata, title: "浏览器验收文书二" },
      },
    });
    // Long-title and large-list visual data (does not match the primary
    // browser acceptance document selector).
    await api("/documents", "mp-teacher", {
      document: {
        ...labor,
        metadata: {
          ...labor.metadata,
          title:
            "最高人民法院关于审理劳动争议案件适用法律问题的解释（二）适用与劳务合同纠纷裁判说理研究长标题校验",
        },
      },
    });
    for (let index = 1; index <= 18; index += 1)
      await api("/documents", "mp-teacher", {
        document: {
          ...labor,
          metadata: {
            ...labor.metadata,
            title: `批量列表文书 ${String(index).padStart(2, "0")}`,
          },
        },
      });
    // Rich teaching data: two exercises, two submitted students with different
    // answers, one unsubmitted student, recorded versions, teacher comments,
    // re-grading history and one submitted-but-ungraded exercise.
    const teachingTask = await api("/tasks", "mp-teacher", {
      title: "浏览器教学任务",
      teaching: { feedback: "manual", record: true },
      materials: [
        {
          from: {
            library: teacherDoc.documentId,
            version: teacherDoc.versionId,
          },
        },
        {
          from: {
            library: teacherDoc2.documentId,
            version: teacherDoc2.versionId,
          },
        },
      ],
    });
    const [itemOne, itemTwo] = teachingTask.items as [string, string];
    const teachingTokens: Record<string, string> = {
      other: "mp-other",
      "demo-student": "mp-demo-student",
      unrelated: "mp-unrelated",
    };
    const teachingInvites = (await api(
      `/tasks/${teachingTask.id}/invitations`,
      "mp-teacher",
      {
        items: teachingTask.items,
        targets: Object.keys(teachingTokens).map((actor) => ({
          actor,
          duty: "annotator",
        })),
      },
    )) as Array<{ id: string; actor: string; item: string }>;
    const assignmentIds = new Map<string, string>();
    for (const invite of teachingInvites) {
      const accepted = await api(
        `/invitations/${invite.id}/accept`,
        teachingTokens[invite.actor],
        {},
      );
      assignmentIds.set(
        `${invite.actor}:${invite.item}`,
        accepted.assignments[0].id,
      );
    }
    const assignmentId = (actor: string, item: string) =>
      assignmentIds.get(`${actor}:${item}`)!;
    const assignmentWorkspace = (actor: string, item: string) =>
      api(`/assignments/${assignmentId(actor, item)}`, teachingTokens[actor]);
    const saveAssignmentVersion = async (
      actor: string,
      item: string,
      operationId: string,
      document: Record<string, unknown>,
      expectedHead: string,
    ) => {
      assert.equal(document.versionId, expectedHead);
      const saved = await api(
        `/assignments/${assignmentId(actor, item)}/versions`,
        teachingTokens[actor],
        { operationId, document },
      );
      return saved.document;
    };
    const otherWs1 = await assignmentWorkspace("other", itemOne);
    const otherV2 = await saveAssignmentVersion(
      "other",
      itemOne,
      "seed-other-one-v2",
      {
        ...otherWs1.document,
        annotations: [
          { id: "p101", span: [704, 719], label: "GM-L" },
          { id: "p108", span: [719, 738], label: "SM" },
        ],
        relations: [],
        layout: {},
      },
      otherWs1.document.versionId,
    );
    const otherV3 = await saveAssignmentVersion(
      "other",
      itemOne,
      "seed-other-one-v3",
      {
        ...otherV2,
        annotations: [
          { id: "p101", span: [704, 719], label: "GM-L" },
          { id: "p108", span: [719, 738], label: "GF" },
          { id: "p115", span: [738, 781], label: "SM" },
        ],
        relations: [{ id: "r1", kind: "S", args: ["p108", "p101"] }],
        layout: {},
      },
      otherV2.versionId,
    );
    await api(
      `/assignments/${assignmentId("other", itemOne)}/events`,
      "mp-other",
      {
        events: [
          {
            seq: 1,
            atMs: Date.now() - 3000,
            action: {
              kind: "checkpoint",
              version: otherV2.versionId,
              changes: {},
            },
          },
          {
            seq: 2,
            atMs: Date.now() - 1000,
            action: {
              kind: "checkpoint",
              version: otherV3.versionId,
              changes: {},
            },
          },
        ],
      },
    );
    const otherSubmission1 = await api(
      `/assignments/${assignmentId("other", itemOne)}/submissions`,
      "mp-other",
      { operationId: "seed-other-one-submit", versionId: otherV3.versionId },
    );
    await api(`/items/${itemOne}/grade`, "mp-teacher", {
      submission: otherSubmission1.id,
    });
    await api(`/items/${itemOne}/grade`, "mp-teacher", {
      submission: otherSubmission1.id,
      review: "一次批阅：请补充支持关系并核对标签。",
    });
    await api(`/items/${itemOne}/grade`, "mp-teacher", {
      submission: otherSubmission1.id,
      review: "二次批阅：关系已补充，仍需说明论证结构。",
    });

    const otherWs2 = await assignmentWorkspace("other", itemTwo);
    const otherTwoV2 = await saveAssignmentVersion(
      "other",
      itemTwo,
      "seed-other-two-v2",
      {
        ...otherWs2.document,
        annotations: [
          { id: "q101", span: [704, 719], label: "SF" },
          { id: "q108", span: [719, 738], label: "GF" },
        ],
        relations: [{ id: "qr1", kind: "S", args: ["q108", "q101"] }],
        layout: {},
      },
      otherWs2.document.versionId,
    );
    const otherSubmission2 = await api(
      `/assignments/${assignmentId("other", itemTwo)}/submissions`,
      "mp-other",
      {
        operationId: "seed-other-two-submit",
        versionId: otherTwoV2.versionId,
      },
    );
    await api(`/items/${itemTwo}/grade`, "mp-teacher", {
      submission: otherSubmission2.id,
    });
    await api(`/items/${itemTwo}/grade`, "mp-teacher", {
      submission: otherSubmission2.id,
      review: "练习二批阅：注意支持关系的方向。",
    });
    await api(`/items/${itemTwo}/release`, "mp-teacher", {});

    const demoWs1 = await assignmentWorkspace("demo-student", itemOne);
    const demoV2 = await saveAssignmentVersion(
      "demo-student",
      itemOne,
      "seed-demo-one-v2",
      {
        ...demoWs1.document,
        annotations: [
          { id: "d101", span: [704, 719], label: "SM" },
          { id: "d108", span: [719, 738], label: "GM-L" },
        ],
        relations: [],
        layout: {},
      },
      demoWs1.document.versionId,
    );
    await api(
      `/assignments/${assignmentId("demo-student", itemOne)}/submissions`,
      "mp-demo-student",
      { operationId: "seed-demo-one-submit", versionId: demoV2.versionId },
    );

    // Research workflow task with two independent cuts for review comparison
    // and adjudication visual acceptance.
    const researchTask = await api("/tasks", "mp-teacher", {
      title: "浏览器科研裁定任务",
      workflow: true,
      materials: [
        {
          from: {
            library: teacherDoc.documentId,
            version: teacherDoc.versionId,
          },
        },
      ],
      targets: [
        { actor: "other", duty: "annotator" },
        { actor: "demo-student", duty: "annotator" },
        { actor: "reviewer", duty: "reviewer" },
      ],
    });
    const cutTokens: Record<string, string> = {
      other: "mp-other",
      "demo-student": "mp-demo-student",
      reviewer: "mp-reviewer",
    };
    for (const invitation of researchTask.invitations) {
      const accepted = await api(
        `/invitations/${invitation.id}/accept`,
        cutTokens[invitation.actor],
        {},
      );
      if (invitation.role !== "annotator") continue;
      const copyId = accepted.assignments[0].id as string;
      const workspaceRead = await api(
        `/assignments/${copyId}`,
        cutTokens[invitation.actor],
      );
      const cutSaved = await api(
        `/assignments/${copyId}/versions`,
        cutTokens[invitation.actor],
        {
          operationId: `seed-research-cut-${invitation.actor}`,
          document: {
            ...workspaceRead.document,
            annotations:
              invitation.actor === "other"
                ? [
                    { id: "cut-a", span: [704, 719], label: null },
                    { id: "cut-b", span: [719, 738], label: null },
                    { id: "cut-c", span: [738, 781], label: null },
                  ]
                : [
                    { id: "cut-a2", span: [704, 717], label: null },
                    { id: "cut-c2", span: [738, 781], label: null },
                  ],
            relations: [],
            layout: {},
          },
        },
      );
      await api(
        `/assignments/${copyId}/submissions`,
        cutTokens[invitation.actor],
        {
          operationId: `seed-research-submit-${invitation.actor}`,
          versionId: cutSaved.document.versionId,
        },
      );
    }

    // Static server: built workbench + /api proxy + OAuth callback page.
    const server = createHttpServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/callback") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html><body>OAuth callback</body></html>");
        return;
      }
      const directProxy =
        url.pathname.startsWith("/.well-known/") ||
        url.pathname === "/mcp" ||
        url.pathname.startsWith("/oauth/");
      if (url.pathname.startsWith("/api/") || directProxy) {
        if (!online) {
          req.socket.destroy();
          return;
        }
        const targetPath = directProxy
          ? url.pathname + url.search
          : url.pathname.slice(4) + url.search;
        const hold =
          !directProxy &&
          holdNextSave &&
          req.method === "POST" &&
          /^\/documents\/[^/]+\/versions$/.test(targetPath)
            ? holdNextSave
            : null;
        if (hold) holdNextSave = null;
        const target = httpRequest(
          {
            host: "127.0.0.1",
            port: nestPort,
            path: targetPath,
            method: req.method,
            headers: {
              ...req.headers,
              host: `127.0.0.1:${nestPort}`,
              ...(directProxy
                ? {
                    "x-forwarded-host": req.headers.host ?? "",
                    "x-forwarded-proto": "http",
                  }
                : {}),
            },
          },
          async (upstream) => {
            if (hold) {
              const chunks: Buffer[] = [];
              for await (const chunk of upstream) chunks.push(chunk as Buffer);
              const body = Buffer.concat(chunks);
              const headers = { ...upstream.headers };
              delete headers["transfer-encoding"];
              headers["content-length"] = String(body.length);
              hold.entered();
              await hold.promise;
              res.writeHead(upstream.statusCode ?? 502, headers);
              res.end(body);
            } else {
              res.writeHead(upstream.statusCode ?? 502, upstream.headers);
              upstream.pipe(res);
            }
          },
        );
        target.on("error", () => req.socket.destroy());
        req.pipe(target);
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
        const data = await readFile(resolve(distDir, "index.html"));
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(data);
      }
    });
    staticServer = server;
    await new Promise<void>((ready) =>
      server.listen(0, "127.0.0.1", () => ready()),
    );
    const address = server.address();
    const appPort = typeof address === "object" && address ? address.port : 0;
    const appUrl = `http://127.0.0.1:${appPort}`;
    process.env.ARG_ALLOWED_ORIGINS = appUrl;

    const debugPort = await freePort();
    chrome = spawn(
      chromePath,
      [
        "--headless=new",
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-extensions",
        "--window-size=1440,900",
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const target = await waitFor(
      "Chrome page target",
      async () => {
        try {
          const res = await originalFetch(
            `http://127.0.0.1:${debugPort}/json/list`,
          );
          if (!res.ok) return null;
          const list = (await res.json()) as Array<{
            type: string;
            webSocketDebuggerUrl?: string;
          }>;
          return list.find(
            (item) => item.type === "page" && item.webSocketDebuggerUrl,
          );
        } catch {
          return null;
        }
      },
      20000,
    );
    cdp = new Cdp(target.webSocketDebuggerUrl!);
    await cdp.ready();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    const navigate = async (url: string) => {
      await cdp!.send("Page.navigate", { url });
    };
    const capture = async (name: string) => {
      try {
        const value = (await cdp!.send("Page.captureScreenshot", {
          format: "png",
        })) as { data?: string };
        if (value.data)
          await writeFile(
            resolve(screenshots, name + ".png"),
            Buffer.from(value.data, "base64"),
          );
      } catch {
        /* optional */
      }
    };
    const captureSizes = async (name: string) => {
      for (const [width, height] of [
        [1280, 720],
        [1440, 900],
        [1710, 980],
        [1920, 1080],
      ] as const) {
        await cdp!.send("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await sleep(220);
        const overflow = await cdp!.eval<{ scroll: number; inner: number }>(
          `({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth })`,
        );
        assert.ok(
          overflow.scroll <= overflow.inner + 1,
          `${name} horizontal overflow at ${width}x${height}: ${JSON.stringify(overflow)}`,
        );
        const layout = await cdp!.eval<{
          screenshot: string;
          viewport: { width: number; height: number };
          horizontalOverflow: boolean;
          outerMainScrolls: boolean;
          workspace: { width: number; height: number } | null;
          main: { width: number; height: number } | null;
          editor: { width: number; height: number } | null;
          elementPane: { width: number; height: number } | null;
          sourcePane: {
            x: number;
            y: number;
            width: number;
            height: number;
            right: number;
            bottom: number;
          } | null;
          diagramPane: { width: number; height: number } | null;
          toolbar: { width: number; height: number } | null;
          panel: { width: number; height: number } | null;
          sourceReadableWidth: number;
          hasProgressStrip: boolean;
          hasNestedTaskPage: boolean;
          controlsInViewport: boolean;
        } | null>(`(() => {
          if (!document.querySelector(".teaching-review-workspace")) return null;
          const box = (selector) => {
            const el = document.querySelector(selector);
            if (!el) return null;
            const rect = el.getBoundingClientRect();
            return {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              right: Math.round(rect.right),
              bottom: Math.round(rect.bottom),
            };
          };
          const controls = [...document.querySelectorAll(
            ".teaching-review-head button, .teaching-review-nav button, .teaching-panel-tabs button, .teaching-panel-toggle",
          )];
          const main = document.querySelector(".main");
          const source = box(".source-pane");
          return {
            screenshot: ${JSON.stringify(name + "-")} + ${width} + "x" + ${height},
            viewport: { width: innerWidth, height: innerHeight },
            horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
            outerMainScrolls:
              main ? main.scrollHeight > main.clientHeight + 1 : false,
            workspace: box(".teaching-review-workspace"),
            main: box(".teaching-review-main"),
            editor: box(".teaching-review-document .editor-grid"),
            elementPane: box(".element-pane"),
            sourcePane: source,
            diagramPane: box(".diagram-pane"),
            toolbar: box(".teaching-review-toolbar"),
            panel: box(".teaching-review-panel"),
            sourceReadableWidth: source ? source.width : 0,
            hasProgressStrip: Boolean(document.querySelector(".task-progress-strip")),
            hasNestedTaskPage: Boolean(document.querySelector(".task-page")),
            controlsInViewport: controls.every((el) => {
              const rect = el.getBoundingClientRect();
              return (
                rect.width > 0 &&
                rect.height > 0 &&
                rect.left >= -1 &&
                rect.top >= -1 &&
                rect.right <= innerWidth + 1 &&
                rect.bottom <= innerHeight + 1
              );
            }),
          };
        })()`);
        if (layout) {
          layoutRecords.push(layout);
          assert.equal(
            layout.hasProgressStrip,
            false,
            `${name} ${width}x${height}: task progress strip must not remain in workspace`,
          );
          assert.equal(
            layout.hasNestedTaskPage,
            false,
            `${name} ${width}x${height}: workspace must be a standalone route`,
          );
          assert.ok(
            layout.sourceReadableWidth >= 240,
            `${name} ${width}x${height}: source pane too narrow: ${JSON.stringify(layout.sourcePane)}`,
          );
          assert.ok(
            layout.workspace && layout.workspace.height >= 420,
            `${name} ${width}x${height}: workspace too short: ${JSON.stringify(layout.workspace)}`,
          );
          assert.equal(
            layout.controlsInViewport,
            true,
            `${name} ${width}x${height}: key controls outside viewport`,
          );
        }
        await capture(`${name}-${width}x${height}`);
      }
      await cdp!.send("Emulation.clearDeviceMetricsOverride");
      await sleep(180);
    };
    const mcpTool = async (token: string, name: string, args: unknown) => {
      const res = await originalFetch(nestUrl + "/mcp", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const text = await res.text();
      assert.equal(res.status, 200, text.slice(0, 200));
      const parsed = JSON.parse(text);
      assert.ok(
        !parsed.result?.isError,
        `${name}: ${JSON.stringify(parsed.result?.structuredContent)}`,
      );
      return parsed.result.structuredContent as Record<string, unknown>;
    };
    const newDeviceRow = async (known: Set<string>, client: string) =>
      waitFor(
        "device login row",
        async () => {
          const rows = (
            await pool.query<{ id: string }>(
              "select id from device_logins where client=$1 and phone is null order by expires desc",
              [client],
            )
          ).rows;
          return rows.find((row) => !known.has(row.id));
        },
        8000,
      );
    const knownDeviceIds = async () =>
      new Set(
        (
          await pool.query<{ id: string }>("select id from device_logins")
        ).rows.map((row) => row.id),
      );

    const authorizeMcpToken = async (
      phoneToken: string,
      clientId: string,
      state: string,
    ) => {
      const verifier = "browser-verifier-" + "b".repeat(43);
      const challenge = createHash("sha256")
        .update(verifier)
        .digest("base64url");
      const params = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: appUrl + "/callback",
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope: "arg:read arg:write",
        resource: nestUrl + "/mcp",
        state,
      });
      const described = await originalFetch(
        nestUrl + "/oauth/authorize?" + params.toString(),
        { headers: { Accept: "application/json" } },
      );
      assert.equal(described.status, 200);
      const startRes = await originalFetch(nestUrl + "/oauth/device/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(startRes.status, 200);
      const start = (await startRes.json()) as {
        requestId: string;
        pollToken: string;
      };
      const approved = await originalFetch(
        `${nestUrl}/sessions/device/${start.requestId}/decision`,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + phoneToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ decision: "approve" }),
        },
      );
      assert.equal(approved.status, 200);
      const pollRes = await originalFetch(nestUrl + "/oauth/device/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: start.requestId,
          pollToken: start.pollToken,
        }),
      });
      assert.equal(pollRes.status, 200);
      const sessionToken = (
        (await pollRes.json()) as {
          session: { token: string };
        }
      ).session.token;
      const consentRes = await originalFetch(nestUrl + "/oauth/consent", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + sessionToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          response_type: "code",
          client_id: clientId,
          redirect_uri: appUrl + "/callback",
          code_challenge: challenge,
          code_challenge_method: "S256",
          scope: "arg:read arg:write",
          resource: nestUrl + "/mcp",
          state,
          decision: "approve",
        }),
      });
      assert.equal(consentRes.status, 200);
      const consent = (await consentRes.json()) as { redirectUrl: string };
      const code = new URL(consent.redirectUrl).searchParams.get("code")!;
      assert.ok(code);
      const tokenRes = await originalFetch(nestUrl + "/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: clientId,
          redirect_uri: appUrl + "/callback",
          code_verifier: verifier,
          resource: nestUrl + "/mcp",
        }),
      });
      assert.equal(tokenRes.status, 200);
      return ((await tokenRes.json()) as { access_token: string }).access_token;
    };

    console.log("1. 未登录首页与内置体验");
    await navigate(appUrl + "/");
    await waitFor("landing", () => bodyIncludes(cdp!, "法律论证工作台"));
    const landing = await cdp.eval<string>("document.body.innerText");
    assert.ok(landing.includes("微信扫码登录"));
    assert.ok(landing.includes("体验内置劳务合同纠纷案例"));
    await capture("00-landing");
    await captureSizes("00-landing");
    const beforeTrial = await knownDeviceIds();
    // Trial opens without login and never becomes a formal document.
    await cdp.eval(`document.querySelector(".landing-try").click()`);
    await waitFor("trial mode", () => bodyIncludes(cdp!, "体验模式"));
    assert.ok(await bodyIncludes(cdp, "修改仅保留在当前会话"));
    await capture("01-trial");
    await cdp.eval(
      `document.querySelector(".trial-brand .brand-button").click()`,
    );
    await waitFor("back to landing", () =>
      bodyIncludes(cdp!, "法律论证工作台"),
    );
    assert.equal((await knownDeviceIds()).size, beforeTrial.size);

    console.log("2. 真实浏览器 OAuth 授权页与 MCP 业务准备");
    const verifier = "browser-verifier-" + "a".repeat(43);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const registeredRes = await originalFetch(nestUrl + "/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "浏览器验收应用",
        redirect_uris: [appUrl + "/callback"],
      }),
    });
    assert.equal(registeredRes.status, 201);
    const client = (await registeredRes.json()) as { client_id: string };
    const state = "browser-state-1";
    const authorize = new URL(nestUrl + "/oauth/authorize");
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: appUrl + "/callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "arg:read arg:write",
      resource: nestUrl + "/mcp",
      state,
    }).toString();
    const beforeOAuth = await knownDeviceIds();
    await navigate(authorize.toString());
    await waitFor("oauth page", () => bodyIncludes(cdp!, "授权应用访问 ARG"));
    const oauthDevice = await newDeviceRow(beforeOAuth, "web");
    await api(`/sessions/device/${oauthDevice.id}/decision`, "mp-teacher", {
      decision: "approve",
    });
    await waitFor(
      "oauth consent",
      () =>
        cdp!.eval<boolean>(
          `!document.getElementById("consent-panel")?.classList.contains("hidden")`,
        ),
      30000,
    );
    const oauthText = await cdp.eval<string>("document.body.innerText");
    assert.ok(oauthText.includes("浏览器验收应用"));
    assert.ok(oauthText.includes("arg:read"));
    assert.ok(oauthText.includes("arg:write"));
    assert.ok(oauthText.includes("王老师"));
    await capture("02-oauth-authorize");
    await cdp.eval(`document.getElementById("approve").click()`);
    await waitFor(
      "oauth callback redirect",
      async () => {
        const href = await cdp!.eval<string>("location.href");
        return href.startsWith(appUrl + "/callback");
      },
      8000,
    );
    const callbackUrl = new URL(await cdp.eval<string>("location.href"));
    assert.equal(callbackUrl.searchParams.get("state"), state);
    const code = callbackUrl.searchParams.get("code")!;
    const tokenRes = await originalFetch(nestUrl + "/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: client.client_id,
        redirect_uri: appUrl + "/callback",
        code_verifier: verifier,
        resource: nestUrl + "/mcp",
      }),
    });
    if (tokenRes.status !== 200)
      console.error(
        "DEBUG token exchange failed",
        tokenRes.status,
        await tokenRes.clone().text(),
        { callbackUrl: callbackUrl.toString(), state },
      );
    assert.equal(tokenRes.status, 200);
    const mcpTokens = (await tokenRes.json()) as { access_token: string };
    const preview = await mcpTool(
      mcpTokens.access_token,
      "preview_document_edits",
      {
        library: teacherDoc.documentId,
        baseVersion: teacherDoc.versionId,
        operations: [
          {
            op: "add_annotation",
            id: "agent-extra",
            span: [0, 1],
            label: "SM",
          },
        ],
      },
    );
    const appliedBatch = await mcpTool(
      mcpTokens.access_token,
      "apply_document_edits",
      { previewId: preview.previewId, operationId: "browser-agent-1" },
    );
    assert.ok(appliedBatch.batchId);
    const confirmTask = await mcpTool(mcpTokens.access_token, "create_task", {
      operationId: "browser-confirm-1",
      title: "浏览器确认任务",
      type: "research",
      materials: [
        { library: teacherDoc.documentId, version: teacherDoc.versionId },
      ],
    });
    assert.equal(confirmTask.status, "confirmation_required");
    const denyTask = await mcpTool(mcpTokens.access_token, "create_task", {
      operationId: "browser-deny-1",
      title: "浏览器拒绝任务",
      type: "research",
      materials: [
        { library: teacherDoc.documentId, version: teacherDoc.versionId },
      ],
    });
    assert.equal(denyTask.status, "confirmation_required");

    console.log("3. 浏览器微信扫码登录与个人中心");
    await navigate(appUrl + "/");
    await waitFor("landing 2", () => bodyIncludes(cdp!, "法律论证工作台"));
    const beforeLogin = await knownDeviceIds();
    await cdp.eval(`document.querySelector(".landing-login").click()`);
    await waitFor(
      "login qr ready",
      () =>
        cdp!.eval<boolean>(
          `Boolean(document.querySelector('img[alt="ARG 登录小程序码"]')) && document.body.innerText.includes("请使用微信扫码并在手机上确认登录")`,
        ),
      8000,
    );
    await capture("02b-login-qr");

    const webDevice = await newDeviceRow(beforeLogin, "web");
    await api(`/sessions/device/${webDevice.id}/decision`, "mp-teacher", {
      decision: "approve",
    });
    await waitFor(
      "workspace logged in",
      async () =>
        (await bodyIncludes(cdp!, "我的文书")) &&
        (await bodyIncludes(cdp!, "王老师")),
      30000,
    );
    await capture("03-overview");
    await captureSizes("03-overview");
    await waitFor("overview", () => bodyIncludes(cdp!, "Argument Studio"));
    const beforeCollapse = await cdp.eval<{ width: number; glyph: number }>(
      `(() => {
        const side = document.querySelector(".sidebar");
        const glyph = document.querySelector(".brand-glyph");
        return {
          width: side ? side.getBoundingClientRect().width : 0,
          glyph: glyph ? glyph.getBoundingClientRect().width : 0,
        };
      })()`,
    );
    assert.ok(beforeCollapse.width > 100);
    await cdp.eval(`document.querySelector(".sidebar-toggle").click()`);
    await waitFor("sidebar collapsed", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".shell.sidebar-collapsed"))`,
      ),
    );
    await sleep(350);
    const collapsed = await cdp.eval<{ width: number; glyph: number }>(
      `(() => {
        const side = document.querySelector(".sidebar");
        const glyph = document.querySelector(".brand-glyph");
        return {
          width: side ? side.getBoundingClientRect().width : 0,
          glyph: glyph ? glyph.getBoundingClientRect().width : 0,
        };
      })()`,
    );
    assert.ok(collapsed.width < beforeCollapse.width);
    assert.ok(collapsed.glyph >= 14, "collapsed brand glyph too small");
    await capture("03b-sidebar-collapsed");
    await cdp.eval(`document.querySelector(".sidebar-toggle").click()`);
    await waitFor("sidebar expanded", () =>
      cdp!.eval<boolean>(`!document.querySelector(".shell.sidebar-collapsed")`),
    );
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const button = [...document.querySelectorAll("button")].find(
          (item) => item.textContent.includes("连接智能体（MCP）"),
        );
        if (!button) return false;
        button.click();
        return true;
      })()`),
      "mcp guide entry",
    );
    await waitFor("mcp guide open", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".mcp-guide"))`),
    );
    await waitFor("mcp guide clients", () => bodyIncludes(cdp!, "Claude Code"));
    assert.ok(
      await cdp.eval<boolean>(
        `document.querySelectorAll(".mcp-clients button").length >= 6`,
      ),
    );
    await capture("03c-mcp-guide");
    await captureSizes("03c-mcp-guide");
    await cdp.eval(
      `document.querySelector('.mcp-guide button[aria-label="关闭"]')?.click()`,
    );
    await waitFor("mcp guide closed", () =>
      cdp!.eval<boolean>('!document.querySelector(".mcp-guide")'),
    );
    await cdp.eval(`document.querySelector(".side-profile").click()`);
    await waitFor("account", () => bodyIncludes(cdp!, "退出登录"));
    await cdp.eval(
      `document.querySelector('button[aria-label="通知"]').click()`,
    );
    await waitFor(
      "notifications",
      async () =>
        (await bodyIncludes(cdp!, "待确认的操作")) &&
        (await bodyIncludes(cdp!, "浏览器验收应用")),
    );
    // Confirm and deny pending agent actions with readable app identity.
    const confirmCard = await cdp.eval<boolean>(`(() => {
      const card = [...document.querySelectorAll(".confirm-card")].find(
        (item) => item.textContent.includes("浏览器确认任务"),
      );
      if (!card || !card.textContent.includes("浏览器验收应用")) return false;
      const button = [...card.querySelectorAll("button")].find((item) => item.textContent.trim() === "确认执行");
      button.click();
      return true;
    })()`);
    assert.ok(confirmCard);
    await waitFor("confirmation applied", () =>
      bodyIncludes(cdp!, "已确认并执行该操作"),
    );
    const denyCard = await cdp.eval<boolean>(`(() => {
      const card = [...document.querySelectorAll(".confirm-card")].find(
        (item) => item.textContent.includes("浏览器拒绝任务"),
      );
      if (!card) return false;
      const button = [...card.querySelectorAll("button")].find((item) => item.textContent.trim() === "拒绝");
      button.click();
      return true;
    })()`);
    assert.ok(denyCard);
    await waitFor("confirmation denied", () =>
      bodyIncludes(cdp!, "已拒绝该操作"),
    );
    const tasksAfterConfirm = await api("/tasks", "mp-teacher");
    assert.ok(
      tasksAfterConfirm.some(
        (row: { title: string }) => row.title === "浏览器确认任务",
      ),
    );
    assert.ok(
      !tasksAfterConfirm.some(
        (row: { title: string }) => row.title === "浏览器拒绝任务",
      ),
    );
    await capture("04-profile-confirmations");

    console.log("4. 文书列表、复制、Agent 批次与撤销");
    await cdp.eval(
      `document.querySelector('button[aria-label="我的文书"]').click()`,
    );
    await waitFor("library", () => bodyIncludes(cdp!, "浏览器验收文书"));
    // Normal connection stays quiet (no boastful online status).
    const libraryText = await cdp.eval<string>("document.body.innerText");
    for (const term of ["已连接网络", "正常联网", "网络正常"])
      assert.ok(!libraryText.includes(term));
    // Copy document from row menu.
    const beforeDocs = (await api("/documents", "mp-teacher")).length;
    await cdp.eval(`(() => {
      const row = [...document.querySelectorAll(".resource-row.doc-row")].find(
        (item) => item.textContent.includes("浏览器验收文书"),
      );
      row.querySelector(".row-menu-btn").click();
    })()`);
    await waitFor("row menu", () => bodyIncludes(cdp!, "复制文书"));
    await sleep(150);
    await cdp.eval(`(() => {
      const item = [...document.querySelectorAll(".row-menu .menu-item")].find(
        (el) => el.querySelector(".menu-text")?.textContent.trim() === "复制文书",
      );
      item.click();
    })()`);
    await waitFor(
      "copied document",
      async () =>
        (await api("/documents", "mp-teacher")).length === beforeDocs + 1,
      8000,
    );
    assert.ok(
      (await api("/documents", "mp-teacher")).some(
        (row: { metadata: { title?: string } }) =>
          row.metadata?.title === "浏览器验收文书 副本",
      ),
      "one-click copy should name the copy with 副本",
    );
    console.log("4b. 粘贴原文与行内重命名");
    await cdp.eval(`document.querySelector(".fab").click()`);
    await waitFor("create menu groups", () =>
      cdp!.eval<boolean>(`(() => {
        const menu = document.querySelector(".fab-menu");
        if (!menu) return false;
        const headings = [...menu.querySelectorAll(".create-menu-heading")].map((el) => el.textContent.trim());
        const items = [...menu.querySelectorAll(".create-menu-item")].map((el) => el.textContent.trim());
        return headings.includes("新建文书") && headings.includes("新建任务") &&
          ["粘贴原文","导入文书","科研任务","教学任务"].every((label) => items.includes(label));
      })()`),
    );
    await capture("04b-create-menu");
    await cdp.eval(`(() => {
      const item = [...document.querySelectorAll(".create-menu-item")].find(
        (el) => el.textContent.includes("粘贴原文"),
      );
      item.click();
    })()`);
    await waitFor("paste dialog", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".paste-input"))`),
    );
    const pasteText =
      "民事判决书\n（2026）苏0102民初1234号\n原告与被告买卖合同纠纷一案，本院认为，当事人应当按照约定全面履行义务。";
    await cdp.eval(`(() => {
      const input = document.querySelector(".paste-input");
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      set.call(input, ${JSON.stringify(pasteText)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await waitFor("paste preview", () => bodyIncludes(cdp!, "将创建为"));
    await capture("04b-paste-dialog");
    assert.ok(await clickButton(cdp, "创建并打开"));
    await waitFor("pasted document opened", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector('button[aria-label="版本历史"]'))`,
      ),
    );
    await waitFor(
      "pasted document saved",
      async () =>
        (await api("/documents", "mp-teacher")).length === beforeDocs + 2,
      8000,
    );
    await cdp.eval(
      `document.querySelector('button[aria-label="我的文书"]').click()`,
    );
    await waitFor("library after paste", () =>
      bodyIncludes(cdp!, "浏览器验收文书"),
    );
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const row = [...document.querySelectorAll(".resource-row.doc-row")].find(
          (item) => item.querySelector(".resource-title strong")?.textContent.trim() === "浏览器验收文书 副本",
        );
        if (!row) return false;
        row.querySelector(".row-menu-btn").click();
        return true;
      })()`),
      "copied document row missing",
    );
    await waitFor("rename menu", () => bodyIncludes(cdp!, "重命名"));
    await cdp.eval(`(() => {
      const item = [...document.querySelectorAll(".row-menu .menu-item")].find(
        (el) => el.textContent.includes("重命名"),
      );
      item.click();
    })()`);
    await waitFor("rename input", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector('input[aria-label="重命名文书"]'))`,
      ),
    );
    await cdp.eval(`(() => {
      const input = document.querySelector('input[aria-label="重命名文书"]');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      set.call(input, "浏览器验收文书 副本改名");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    })()`);
    await waitFor(
      "renamed document persisted",
      async () =>
        (await api("/documents", "mp-teacher")).some(
          (row: { metadata: { title?: string } }) =>
            row.metadata?.title === "浏览器验收文书 副本改名",
        ),
      8000,
    );
    await waitFor("rename shown", () =>
      bodyIncludes(cdp!, "浏览器验收文书 副本改名"),
    );
    await waitFor("rename row updated", () =>
      cdp!.eval<boolean>(
        `[...document.querySelectorAll(".resource-title strong")].some((el) => el.textContent.trim() === "浏览器验收文书 副本改名")`,
      ),
    );
    await capture("04c-library-renamed");
    // Open document and inspect/undo the agent batch in unified version history.
    await cdp.eval(
      `document.querySelector('button[aria-label="我的文书"]').click()`,
    );
    await waitFor("library after copy", () =>
      bodyIncludes(cdp!, "浏览器验收文书"),
    );
    await cdp.eval(`(() => {
      const row = [...document.querySelectorAll(".resource-row.doc-row")].find(
        (item) => item.querySelector(".resource-title strong")?.textContent.trim() === "浏览器验收文书",
      );
      row.querySelector(".resource-title").click();
    })()`);
    await waitFor("editor", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector('button[aria-label="版本历史"]'))`,
      ),
    );
    await cdp.eval(
      `document.querySelector('button[aria-label="版本历史"]').click()`,
    );
    await waitFor(
      "version history batch",
      async () =>
        (await bodyIncludes(cdp!, "浏览器验收应用")) &&
        (await bodyIncludes(cdp!, "应用修改")) &&
        (await bodyIncludes(cdp!, "新增 1 个命题")),
    );
    await cdp.eval(
      `document.querySelector(".version-batch details summary")?.click()`,
    );
    await waitFor("batch changes visible", () =>
      bodyIncludes(cdp!, "新增命题"),
    );
    await capture("05-version-history-batch");
    assert.ok(await clickButton(cdp, "撤销该批修改"));
    await waitFor("batch undone", () => bodyIncludes(cdp!, "已撤销该批修改"));
    const afterUndo = await waitFor(
      "annotations restored",
      async () => {
        const doc = await api(
          `/documents/${teacherDoc.documentId}`,
          "mp-teacher",
        );
        return doc.document.annotations.length === labor.annotations.length
          ? doc
          : null;
      },
      8000,
    );
    assert.ok(afterUndo.history.length >= 3);
    await cdp.eval(
      `document.querySelector('.dialog .icon-btn[aria-label="关闭"]').click()`,
    );

    console.log("5. 保存中的二次编辑与断网暂存/刷新恢复");
    // Race: hold the first save response after the server committed, edit again.
    let entered!: () => void;
    let release!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    holdNextSave = { promise: gate, entered };
    await waitFor("source editor ready after undo", () =>
      cdp!.eval<boolean>(
        `!!document.querySelector('button[title="修订原文"]:not(:disabled)')`,
      ),
    );
    await cdp.eval(
      `document.querySelector('button[title="修订原文"]').click()`,
    );
    await waitFor("editable 1", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".source-editable"))`),
    );
    await cdp.eval(`(() => {
      const el = document.querySelector(".source-editable");
      el.textContent = (el.textContent || "") + "【浏览器首次】";
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "【浏览器首次】" }));
    })()`);
    assert.ok(await clickButton(cdp, "应用修订"));
    await Promise.race([
      enteredPromise,
      sleep(8000).then(() => {
        throw new Error("First save request did not arrive");
      }),
    ]);
    await cdp.eval(
      `document.querySelector('button[title="修订原文"]').click()`,
    );
    await waitFor("editable 2", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".source-editable"))`),
    );
    await cdp.eval(`(() => {
      const el = document.querySelector(".source-editable");
      el.textContent = (el.textContent || "") + "【浏览器二次】";
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "【浏览器二次】" }));
    })()`);
    assert.ok(await clickButton(cdp, "应用修订"));
    release();
    await waitFor(
      "second edit saved after late response",
      async () => {
        const doc = await api(
          `/documents/${teacherDoc.documentId}`,
          "mp-teacher",
        );
        return (
          doc.document.source.text.includes("【浏览器首次】") &&
          doc.document.source.text.includes("【浏览器二次】")
        );
      },
      30000,
    );
    await capture("06-after-race");

    // Offline edit: status message only after real IndexedDB write.
    online = false;
    server.closeAllConnections?.();
    await cdp.eval(
      `document.querySelector('button[title="修订原文"]').click()`,
    );
    await waitFor("editable offline", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".source-editable"))`),
    );
    await cdp.eval(`(() => {
      const el = document.querySelector(".source-editable");
      el.textContent = (el.textContent || "") + "【浏览器离线】";
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "【浏览器离线】" }));
    })()`);
    assert.ok(await clickButton(cdp, "应用修订"));
    await waitFor(
      "offline staged in browser",
      () => bodyIncludes(cdp!, "网络已断开，修改已暂存，联网后自动同步"),
      30000,
    );
    const stored = await cdp.eval<
      Array<{
        latestDocument?: { source?: { text?: string } };
        document: { source?: { text?: string } };
      }>
    >(`new Promise((resolve, reject) => {
      const request = indexedDB.open("arg-workbench-temporary", 2);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const all = db.transaction("pendingRecords").objectStore("pendingRecords").getAll();
        all.onerror = () => reject(all.error);
        all.onsuccess = () => {
          db.close();
          resolve(all.result.map((row) => row.record));
        };
      };
    })`);
    assert.ok(
      stored.some((record) =>
        (record.latestDocument?.source?.text ?? "").includes("【浏览器离线】"),
      ),
      "latest offline edit was not stored in IndexedDB",
    );
    await capture("07-offline-staged");
    // Logout confirmation blocks while unsaved staged edits exist.
    await cdp.eval(`document.querySelector(".side-profile").click()`);
    await waitFor("profile offline", () => bodyIncludes(cdp!, "退出登录"));
    await clickButton(cdp, "退出登录");
    await waitFor("logout confirm", () =>
      bodyIncludes(cdp!, "还有尚未同步的修改"),
    );
    await clickButton(cdp, "取消");
    await waitFor(
      "confirm closed",
      async () => !(await bodyIncludes(cdp!, "还有尚未同步的修改")),
    );
    assert.ok(await bodyIncludes(cdp, "王老师"));
    // Reload the page with network restored: same account resumes from
    // sessionStorage + IndexedDB and reconciles the staged edit.
    online = true;
    await cdp.send("Page.reload");
    await waitFor(
      "workspace after reload",
      async () =>
        (await bodyIncludes(cdp!, "我的文书")) &&
        (await bodyIncludes(cdp!, "王老师")),
      15000,
    );
    await waitFor(
      "offline edit synced after reload",
      async () => {
        const doc = await api(
          `/documents/${teacherDoc.documentId}`,
          "mp-teacher",
        );
        return doc.document.source.text.includes("【浏览器离线】") ? doc : null;
      },
      30000,
    );
    await waitFor(
      "IndexedDB pending cleared",
      () =>
        cdp!.eval<boolean>(`new Promise((resolve) => {
          const request = indexedDB.open("arg-workbench-temporary", 2);
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains("pendingRecords")) { db.close(); resolve(true); return; }
            const all = db.transaction("pendingRecords").objectStore("pendingRecords").getAll();
            all.onsuccess = () => { const left = all.result.length; db.close(); resolve(left === 0); };
            all.onerror = () => { db.close(); resolve(false); };
          };
          request.onerror = () => resolve(false);
        })`),
      8000,
    );
    await capture("08-reloaded-synced");

    console.log("6. 新建任务确认与分享步骤");
    await cdp.eval(
      `document.querySelector('button[aria-label="我的文书"]').click()`,
    );
    await waitFor("library for task create", () =>
      bodyIncludes(cdp!, "浏览器验收文书"),
    );
    await cdp.eval(`document.querySelector(".fab").click()`);
    await waitFor("create menu", () => bodyIncludes(cdp!, "新建任务"));
    await cdp.eval(`(() => {
      const item = [...document.querySelectorAll(".create-menu-item")].find(
        (el) => el.textContent.includes("科研任务"),
      );
      item.click();
    })()`);
    await waitFor("task dialog", () => bodyIncludes(cdp!, "新建任务"));
    // Empty title must explain itself instead of silently disabling create.
    assert.ok(await clickButton(cdp, "创建任务"));
    await waitFor(
      "task title error",
      async () =>
        (await bodyIncludes(cdp!, "请填写任务名称")) &&
        (await cdp!.eval<boolean>(
          `document.activeElement?.getAttribute("placeholder") === "任务名称"`,
        )),
    );
    await capture("09a-task-title-required");
    await cdp.eval(`(() => {
      const input = document.querySelector('input[placeholder="任务名称"]');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      set.call(input, "浏览器新建任务");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const option = document.querySelector(".task-doc-option input");
      option.click();
    })()`);
    await waitFor("task can create", () =>
      cdp!.eval<boolean>(
        `!(document.querySelector(".task-create-dialog .dialog-actions .primary")?.disabled ?? true)`,
      ),
    );
    assert.ok(await clickButton(cdp, "创建任务"));
    await waitFor(
      "task created and opened",
      async () =>
        (await bodyIncludes(cdp!, "浏览器新建任务")) &&
        (await bodyIncludes(cdp!, "邀请成员")),
      30000,
    );
    await capture("09-task-created");
    const createdTasks = await api("/tasks", "mp-teacher");
    const createdTask = createdTasks.find(
      (row: { title: string }) => row.title === "浏览器新建任务",
    );
    assert.ok(createdTask);
    assert.ok(await clickButton(cdp, "邀请成员"));
    await waitFor("invite dialog", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".task-invite-dialog"))`,
      ),
    );
    // Loading the creator QR alone must not create an open invitation.
    await waitFor(
      "share code ready",
      () =>
        cdp!.eval<boolean>(
          `Boolean(document.querySelector('img[alt="ARG 小程序分享码"]'))`,
        ),
      8000,
    );
    assert.deepEqual(
      await api(`/tasks/${createdTask.id}/invitations`, "mp-teacher"),
      [],
    );
    await waitFor(
      "manager share link ready",
      () =>
        cdp!.eval<boolean>(`(() => {
        const dialog = document.querySelector(".task-invite-dialog");
        if (!dialog) return false;
        const copy = [...dialog.querySelectorAll("button")].find(
          (button) => button.textContent.trim() === "复制分享入口链接",
        );
        const anchor = dialog.querySelector("a.invite-copy");
        return (
          Boolean(copy) &&
          Boolean(anchor) &&
          (anchor.getAttribute("href") ?? "").includes("wxaurl.cn")
        );
      })()`),
      8000,
    );
    const shareDialogText = await cdp.eval<string>(
      `document.querySelector(".task-invite-dialog")?.innerText ?? ""`,
    );
    assert.ok(
      shareDialogText.includes("管理者本人"),
      "share link semantics missing",
    );
    assert.ok(
      !shareDialogText.includes("复制邀请链接"),
      "share link must not be mislabeled as invite link",
    );
    await waitFor("history member picker", () =>
      bodyIncludes(cdp!, "demo-student"),
    );
    await capture("10-task-share");
    await captureSizes("10-task-share");
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const dialog = document.querySelector(".task-invite-dialog");
        const label = [...(dialog?.querySelectorAll("label") ?? [])].find(
          (item) => item.textContent.includes("demo-student"),
        );
        const input = label?.querySelector('input[type="checkbox"]');
        if (!input) return false;
        input.click();
        return true;
      })()`),
      "member selection missing",
    );
    await waitFor("invite send ready", () =>
      bodyIncludes(cdp!, "发送邀请（1）"),
    );
    assert.ok(await clickButton(cdp, "发送邀请（1）"));
    await waitFor(
      "targeted invitation sent",
      async () =>
        (await api(`/tasks/${createdTask.id}/invitations`, "mp-teacher"))
          .length === 1,
      8000,
    );
    await waitFor("invite sent message", () =>
      bodyIncludes(cdp!, "已向 1 位成员发送邀请。"),
    );
    await capture("10b-task-invite-sent");
    await cdp.eval(
      `document.querySelector('.task-invite-dialog button[aria-label="关闭"]')?.click()`,
    );
    await waitFor("invite dialog closed", () =>
      cdp!.eval<boolean>('!document.querySelector(".task-invite-dialog")'),
    );

    console.log("6b. 任务阶段、参与者与均衡分配");
    await cdp.eval(
      `document.querySelector('button[aria-label="我的任务"]').click()`,
    );
    await waitFor("tasks page for created task", () =>
      bodyIncludes(cdp!, "我的任务"),
    );
    await waitFor("tasks filter control", () =>
      cdp!.eval<boolean>('Boolean(document.querySelector(".filter-btn"))'),
    );
    await cdp.eval(`document.querySelector(".filter-btn").click()`);
    await waitFor("tasks filter panel", () =>
      cdp!.eval<boolean>(
        'Boolean(document.querySelector(".tasks-filter-panel"))',
      ),
    );
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const label = [...document.querySelectorAll(".tasks-filter-panel .filter-radio")].find(
          (item) => item.textContent.trim() === "我管理的",
        );
        const input = label?.querySelector('input[type="radio"]');
        if (!input) return false;
        input.click();
        return true;
      })()`),
      "managed scope filter option",
    );
    await waitFor("managed scope applied", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector('.tasks-filter-chips [aria-label="移除筛选 我管理的"]'))`,
      ),
    );
    await cdp.eval(`document.querySelector(".filter-btn").click()`);
    await waitFor("created task visible", () =>
      bodyIncludes(cdp!, "浏览器新建任务"),
    );
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const card = document.querySelector('article.arg-task-card[aria-label="浏览器新建任务"]');
        if (!card) return false;
        const button = [...card.querySelectorAll("button")].find(
          (item) => item.textContent.trim() === "管理任务",
        );
        if (!button) return false;
        button.click();
        return true;
      })()`),
      "manage created task",
    );
    await waitFor(
      "task detail phases",
      async () =>
        (await bodyIncludes(cdp!, "任务准备")) &&
        (await bodyIncludes(cdp!, "独立标注")) &&
        (await bodyIncludes(cdp!, "审核裁定")) &&
        (await bodyIncludes(cdp!, "成果输出")),
    );
    await capture("09b-task-progress");
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const trigger = document.querySelector(".task-head-actions .deadline-pill");
        if (!trigger) return false;
        trigger.click();
        return true;
      })()`),
      "open deadline popover",
    );
    await waitFor(
      "deadline popover menu",
      async () =>
        (await cdp!.eval<boolean>(
          `Boolean(document.querySelector('[role="dialog"][aria-label="提交与截止时间"] .deadline-menu'))`,
        )) &&
        ((await bodyIncludes(cdp!, "设置截止时间")) ||
          (await bodyIncludes(cdp!, "修改截止时间"))),
    );
    await capture("09e-deadline-popover");
    await captureSizes("09e-deadline-popover");
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const button = document.querySelector(
          '[role="dialog"][aria-label="提交与截止时间"] .deadline-menu-actions button',
        );
        if (!button) return false;
        button.click();
        return true;
      })()`),
      "open deadline calendar",
    );
    await waitFor("deadline calendar", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector('[role="dialog"][aria-label="提交与截止时间"] .deadline-calendar'))`,
      ),
    );
    await capture("09e-deadline-calendar");
    await cdp!.eval(
      `document.querySelector(".task-head-actions .deadline-pill").click()`,
    );
    await waitFor("deadline popover closed", () =>
      cdp!.eval<boolean>(
        `!document.querySelector('[role="dialog"][aria-label="提交与截止时间"]')`,
      ),
    );
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const button = document.querySelector(".doc-rows button.doc-faces");
        if (!button) return false;
        button.click();
        return true;
      })()`),
      "open annotator picker",
    );
    await waitFor("annotator picker dialog", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".doc-annotators-dialog .annotator-dialog"))`,
      ),
    );
    await capture("09g-annotator-picker");
    await captureSizes("09g-annotator-picker");
    await cdp.eval(
      `document.querySelector('.doc-annotators-dialog header button[aria-label="关闭"]').click()`,
    );
    await waitFor("annotator picker closed", () =>
      cdp!.eval<boolean>('!document.querySelector(".doc-annotators-dialog")'),
    );
    const taskTabState = await cdp.eval<{
      counts: string[];
      progressRequests: number;
    }>(`(() => ({
      counts: [...document.querySelectorAll(".page-tabs button")].map((button) =>
        (button.querySelector(".tab-count")?.textContent ?? "").trim(),
      ),
      progressRequests: performance
        .getEntriesByType("resource")
        .filter((entry) => entry.name.includes("/progress") && entry.name.includes("/tasks/"))
        .length,
    }))()`);
    const selectedAll = await waitFor(
      "task document list selectable",
      () =>
        cdp!.eval<boolean>(`(() => {
          const all = document.querySelector('input[aria-label="全选筛选结果"]');
          if (!all) return false;
          all.click();
          return true;
        })()`),
      30000,
    );
    assert.ok(selectedAll, "select-all in task document list");
    await waitFor("batch bar selected", () => bodyIncludes(cdp!, "已选 1 份"));
    assert.ok(await clickButton(cdp, "分配标注"));
    await waitFor("assign dialog", () => bodyIncludes(cdp!, "选择人员"));
    const selectedAssignee = await waitFor(
      "assignee option",
      () =>
        cdp!.eval<boolean>(`(() => {
        const input = document.querySelector(".assign-person input");
        if (!input) return false;
        input.click();
        return true;
      })()`),
      10000,
    );
    assert.ok(selectedAssignee, "select assignee");
    assert.ok(await clickButton(cdp, "均衡分配"));
    await waitFor("balanced count selector", () =>
      bodyIncludes(cdp!, "每份文书的标注人数"),
    );
    await capture("09c-balanced-assign");
    assert.ok(await clickButton(cdp, "取消"));
    await waitFor("assign dialog closed", () =>
      cdp!.eval<boolean>('!document.querySelector(".task-assign-dialog")'),
    );
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const tab = [...document.querySelectorAll(".page-tabs button")].find(
          (button) => button.textContent.trim().startsWith("参与者"),
        );
        if (!tab) return false;
        tab.click();
        return true;
      })()`),
      "participants tab",
    );
    await waitFor("participant list", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".member-row")) || !document.querySelector(".member-list") === false`,
      ),
    );
    await capture("09h-participants-tab");
    const switchedToParticipants = await cdp.eval<{
      counts: string[];
      progressRequests: number;
    }>(`(() => ({
      counts: [...document.querySelectorAll(".page-tabs button")].map((button) =>
        (button.querySelector(".tab-count")?.textContent ?? "").trim(),
      ),
      progressRequests: performance
        .getEntriesByType("resource")
        .filter((entry) => entry.name.includes("/progress") && entry.name.includes("/tasks/"))
        .length,
    }))()`);
    assert.deepEqual(
      switchedToParticipants.counts,
      taskTabState.counts,
      "tab counts must stay stable after switching to participants",
    );
    assert.equal(
      switchedToParticipants.progressRequests,
      taskTabState.progressRequests,
      "switching tabs must not refetch task progress",
    );
    assert.ok(await clickButton(cdp, "邀请成员"));
    await waitFor("invite dialog without role checkboxes", () =>
      cdp!.eval<boolean>(`(() => {
        const dialog = document.querySelector(".task-invite-dialog");
        return Boolean(dialog) && !dialog.textContent.includes("邀请裁定者");
      })()`),
    );
    await capture("09d-participant-invite");
    await cdp.eval(
      `document.querySelector('.task-invite-dialog button[aria-label="关闭"]')?.click()`,
    );
    await waitFor("invite dialog closed", () =>
      cdp!.eval<boolean>('!document.querySelector(".task-invite-dialog")'),
    );
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const tab = [...document.querySelectorAll(".page-tabs button")].find(
          (button) => button.textContent.trim().startsWith("文书"),
        );
        if (!tab) return false;
        tab.click();
        return true;
      })()`),
      "switch back to documents tab",
    );
    await waitFor("documents tab restored", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".doc-rows"))`),
    );
    const switchedBack = await cdp.eval<{
      counts: string[];
      progressRequests: number;
    }>(`(() => ({
      counts: [...document.querySelectorAll(".page-tabs button")].map((button) =>
        (button.querySelector(".tab-count")?.textContent ?? "").trim(),
      ),
      progressRequests: performance
        .getEntriesByType("resource")
        .filter((entry) => entry.name.includes("/progress") && entry.name.includes("/tasks/"))
        .length,
    }))()`);
    assert.deepEqual(
      switchedBack.counts,
      taskTabState.counts,
      "tab counts must stay stable after switching back to documents",
    );
    assert.equal(
      switchedBack.progressRequests,
      taskTabState.progressRequests,
      "switching back must not refetch task progress",
    );
    await capture("09i-documents-tab-restored");

    console.log("7. 学情统计与针对性练习入口");
    await cdp.eval(
      `document.querySelector('button[aria-label="我的任务"]').click()`,
    );
    await waitFor("tasks page", () => bodyIncludes(cdp!, "浏览器教学任务"));
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const card = document.querySelector('article.arg-task-card[aria-label="浏览器教学任务"]');
        if (!card) return false;
        const button = [...card.querySelectorAll("button")].find(
          (item) => item.textContent.trim() === "管理任务",
        );
        if (!button) return false;
        button.click();
        return true;
      })()`),
      "manage teaching task",
    );
    await waitFor("task detail teaching", () => bodyIncludes(cdp!, "练习反馈"));
    await capture("11a-teaching-task");
    await captureSizes("11a-teaching-task");
    assert.ok(await clickButton(cdp, "练习反馈"));
    await waitFor("learning table", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".learning-table"))`),
    );
    await waitFor(
      "learning rows",
      () =>
        cdp!.eval<boolean>(`(() => {
        const rows = [...document.querySelectorAll(".learning-table tbody tr")];
        return (
          rows.some((row) =>
            row.textContent.includes("李同学") &&
            row.textContent.includes("已提交 2/2") &&
            row.textContent.includes("已批阅")
          ) &&
          rows.some((row) =>
            row.textContent.includes("demo-student") &&
            row.textContent.includes("已提交 1/2")
          ) &&
          rows.some((row) =>
            row.textContent.includes("unrelated") && row.textContent.includes("未提交")
          )
        );
      })()`),
      30000,
    );
    const learningForLock = await api(
      `/tasks/${teachingTask.id}/learning/query`,
      "mp-teacher",
      { actor: "other" },
    );
    const lockedRow = learningForLock.find(
      (row: { item: string }) => row.item === itemOne,
    );
    const lockedSubmission = lockedRow.students.find(
      (row: { actor: string; submission: string | null }) =>
        row.actor === "other" && row.submission,
    );
    assert.ok(lockedSubmission?.submission, "student submission missing");
    const originalSubmission = await api(
      `/items/${itemOne}/submissions/${lockedSubmission.submission}`,
      "mp-teacher",
    );
    await capture("11i-teaching-learning-all");
    await captureSizes("11i-teaching-learning-all");
    assert.ok(
      await cdp!.eval<boolean>(`(() => {
        const trigger = document.querySelector(
          '[role="combobox"][aria-label="统计范围"]',
        );
        if (!trigger) return false;
        trigger.click();
        return true;
      })()`),
      "item scope selector missing",
    );
    await waitFor("item scope options", () =>
      cdp!.eval<boolean>(
        `document.querySelectorAll('[role="option"]').length >= 2`,
      ),
    );
    assert.ok(
      await cdp!.eval<boolean>(`(() => {
        const option = [...document.querySelectorAll('[role="option"]')].find(
          (item) => item.textContent.trim() === "浏览器验收文书",
        );
        if (!option) return false;
        option.click();
        return true;
      })()`),
      "item scope option missing",
    );
    await waitFor("item scope rows", () =>
      cdp!.eval<boolean>(`(() => {
        const rows = [...document.querySelectorAll(".learning-table tbody tr")];
        return (
          rows.some((row) =>
            row.textContent.includes("李同学") && row.textContent.includes("已提交")
          ) &&
          rows.some((row) =>
            row.textContent.includes("demo-student") &&
            row.textContent.includes("已提交")
          ) &&
          rows.some((row) =>
            row.textContent.includes("unrelated") && row.textContent.includes("未提交")
          ) &&
          rows.every((row) => !row.textContent.includes("已提交 1/2"))
        );
      })()`),
    );
    await capture("11-teaching-learning");
    await captureSizes("11-teaching-learning");
    await cdp.eval(`(() => {
      const table = document.querySelector(".learning-table");
      const row = [...(table?.querySelectorAll("tbody tr") ?? [])].find(
        (item) => item.textContent.includes("李同学") && item.textContent.includes("已提交"),
      );
      row?.querySelector(".learning-name")?.click();
    })()`);
    await waitFor("teaching review workspace", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".teaching-review-workspace"))`,
      ),
    );
    const reviewRoute = await cdp.eval<string>(`location.hash`);
    assert.match(
      reviewRoute,
      /^#\/tasks\/created\/[^/]+\/review\/[^/]+\/[^/]+$/,
      "teacher review must use its own route",
    );
    assert.equal(
      await cdp.eval<boolean>(
        `Boolean(document.querySelector(".task-page")) || Boolean(document.querySelector(".task-progress-strip"))`,
      ),
      false,
      "teacher review must not stay nested inside task management",
    );
    await waitFor(
      "review tabs",
      () =>
        cdp!.eval<boolean>(
          `["批阅","差异","回放","历史"].every((name) => [...document.querySelectorAll(".teaching-panel-tabs button")].some((button) => button.textContent.includes(name)))`,
        ),
      8000,
    );
    await waitFor(
      "review document loaded",
      () =>
        cdp!.eval<boolean>(
          `Boolean(document.querySelector(".teaching-review-document .editor-grid")) && (document.querySelector(".teaching-review-title")?.textContent ?? "").includes("李同学")`,
        ),
      30000,
    );
    assert.ok(
      await bodyIncludes(cdp!, "学生提交版本只读"),
      "readonly student work hint missing",
    );
    assert.ok(await bodyIncludes(cdp!, "返回学情"));
    assert.ok(await bodyIncludes(cdp!, "浏览器教学任务"));
    // Default at 1440px: all three panes are visible and the review panel is
    // collapsed; the review tools stay one click away in the toolbar.
    assert.equal(
      await cdp.eval<boolean>(
        `Boolean(document.querySelector(".teaching-review-panel"))`,
      ),
      false,
      "teacher panel should start collapsed below 1500px",
    );
    await capture("11b-teaching-review");
    await captureSizes("11b-teaching-review");
    // Open the review panel via the always-visible tab strip.
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const tab = [...document.querySelectorAll(".teaching-panel-tabs button")].find(
          (button) => button.textContent.includes("批阅"),
        );
        if (!tab) return false;
        tab.click();
        return true;
      })()`),
    );
    await waitFor("side panel opened", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".teaching-review-panel"))`,
      ),
    );
    await waitFor("teacher review and readonly hint", () =>
      bodyIncludes(cdp!, "当前评语：二次批阅"),
    );
    await capture("11b-teaching-review-panel");
    await captureSizes("11b-teaching-review-panel");
    // Collapsing the side panel restores the full three-pane reading workspace.
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const button = document.querySelector(".teaching-panel-toggle");
        if (!button || !button.textContent.includes("收起面板")) return false;
        button.click();
        return true;
      })()`),
      "collapse panel button missing",
    );
    await waitFor("side panel collapsed", () =>
      cdp!.eval<boolean>(`!document.querySelector(".teaching-review-panel")`),
    );
    // Reopen the panel again for the remaining review checks.
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const tab = [...document.querySelectorAll(".teaching-panel-tabs button")].find(
          (button) => button.textContent.includes("批阅"),
        );
        if (!tab) return false;
        tab.click();
        return true;
      })()`),
    );
    await waitFor("side panel reopened", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".teaching-review-panel"))`,
      ),
    );
    // Refresh keeps the current student and workspace context.
    const reloadRoute = await cdp.eval<string>(`location.hash`);
    await cdp.send("Page.reload", { ignoreCache: true });
    await waitFor(
      "review workspace after reload",
      () =>
        cdp!.eval<boolean>(
          `Boolean(document.querySelector(".teaching-review-workspace")) && location.hash === ${JSON.stringify(reloadRoute)} && (document.querySelector(".teaching-review-title")?.textContent ?? "").includes("李同学")`,
        ),
      30000,
    );
    await waitFor("review state after reload", () =>
      bodyIncludes(cdp!, "当前评语：二次批阅"),
    );
    // Back returns to the teaching learning table with the saved scope.
    await cdp.eval(`history.back()`);
    await waitFor(
      "learning table after history back",
      () =>
        cdp!.eval<boolean>(
          `Boolean(document.querySelector(".learning-table")) && Boolean(document.querySelector(".page-content"))`,
        ),
      30000,
    );
    assert.ok(!(await cdp.eval<string>(`location.hash`)).includes("/review/"));
    await cdp.eval(`history.forward()`);
    await waitFor(
      "review workspace after history forward",
      () =>
        cdp!.eval<boolean>(
          `Boolean(document.querySelector(".teaching-review-workspace")) && (document.querySelector(".teaching-review-title")?.textContent ?? "").includes("李同学")`,
        ),
      30000,
    );
    await waitFor("review state after history forward", () =>
      bodyIncludes(cdp!, "当前评语：二次批阅"),
    );
    // Teacher comment input state (draft only, never saved).
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const textarea = document.querySelector(".teaching-review-panel textarea");
        if (!textarea) return false;
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        set.call(textarea, "批阅草稿：请核对支持关系方向。");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      })()`),
    );
    await waitFor("teacher comment draft", () =>
      cdp!.eval<boolean>(
        `(document.querySelector(".teaching-review-panel textarea")?.value ?? "").includes("批阅草稿：请核对支持关系方向。")`,
      ),
    );
    await capture("11j-teaching-comment");
    await captureSizes("11j-teaching-comment");
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const textarea = document.querySelector(".teaching-review-panel textarea");
        if (!textarea) return false;
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        set.call(textarea, "");
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      })()`),
    );

    // Switch to another submitted student and back; replay/review state must
    // not leak across students.
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const button = [...document.querySelectorAll(".teaching-review-nav button")].find(
          (item) => !item.disabled,
        );
        if (!button) return false;
        button.click();
        return true;
      })()`),
      "next or previous student button missing",
    );
    await waitFor("switched student", () =>
      cdp!.eval<boolean>(`(() => {
        const title = document.querySelector(".teaching-review-title");
        return Boolean(title) && title.textContent.includes("demo-student");
      })()`),
    );
    await waitFor(
      "ungraded student panel",
      async () => await bodyIncludes(cdp!, "自动评价"),
    );
    assert.ok(
      !(await bodyIncludes(cdp!, "当前评语：二次批阅")),
      "previous student review leaked after switch",
    );
    await capture("11f-teaching-student-switch");
    await captureSizes("11f-teaching-student-switch");
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const button = [...document.querySelectorAll(".teaching-review-nav button")].find(
          (item) => !item.disabled,
        );
        if (!button) return false;
        button.click();
        return true;
      })()`),
      "return to first student button missing",
    );
    await waitFor("returned student review", () =>
      cdp!.eval<boolean>(`(() => {
        const title = document.querySelector(".teaching-review-title");
        return (
          Boolean(title) &&
          title.textContent.includes("李同学") &&
          document.body.textContent.includes("当前评语：二次批阅")
        );
      })()`),
    );

    await cdp.eval(`(() => {
      const tab = [...document.querySelectorAll(".teaching-panel-tabs button")].find(
        (button) => button.textContent.includes("回放"),
      );
      tab?.click();
    })()`);
    await waitFor("review replay tab", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector('[aria-label="版本回放"]')) && Boolean(document.querySelector(".replay-badge"))`,
      ),
    );
    await waitFor("replay first version in main workspace", () =>
      bodyIncludes(cdp!, "版本回放"),
    );
    assert.ok(
      await bodyIncludes(cdp!, "1 / 2"),
      "replay did not start at step 1",
    );
    assert.ok(
      await cdp!.eval<boolean>(
        `document.querySelectorAll(".replay-changes button").length >= 1`,
      ),
      "replay did not list changed objects",
    );
    await capture("11d-teaching-replay");
    await captureSizes("11d-teaching-replay");
    assert.ok(await clickButton(cdp, "下一步"));
    await waitFor("replay second version", () => bodyIncludes(cdp!, "2 / 2"));
    assert.ok(
      await cdp!.eval<boolean>(
        `document.querySelectorAll(".replay-changes button").length >= 1`,
      ),
      "second replay step did not list changed objects",
    );
    await capture("11e-teaching-replay-step2");
    assert.ok(
      await cdp!.eval<boolean>(`(() => {
        const button = document.querySelector(".replay-toolbar button");
        if (!button) return false;
        button.click();
        return true;
      })()`),
    );
    await waitFor("exited replay", () =>
      cdp!.eval<boolean>(
        `!document.querySelector(".replay-badge") && document.body.textContent.includes("当前评语：二次批阅")`,
      ),
    );
    // Reference view and manual feedback release.
    assert.ok(
      await cdp!.eval<boolean>(`(() => {
        const tab = [...document.querySelectorAll('[aria-label="批阅文档切换"] button')].find(
          (button) => button.textContent.includes("参考答案"),
        );
        if (!tab) return false;
        tab.click();
        return true;
      })()`),
    );
    await waitFor("reference view", () =>
      cdp!.eval<boolean>(
        `(document.querySelector(".source-pane h3")?.textContent ?? "").includes("参考答案")`,
      ),
    );
    await capture("11g-teaching-reference");
    await captureSizes("11g-teaching-reference");
    assert.ok(
      await cdp!.eval<boolean>(`(() => {
        const tab = [...document.querySelectorAll('[aria-label="批阅文档切换"] button')].find(
          (button) => button.textContent.includes("学生作答"),
        );
        if (!tab) return false;
        tab.click();
        return true;
      })()`),
    );
    await waitFor("work view restored", () =>
      cdp!.eval<boolean>(`(() => {
        const title = document.querySelector(".source-pane h3")?.textContent ?? "";
        return title.includes("李同学") && !title.includes("参考答案");
      })()`),
    );
    assert.ok(await clickButton(cdp, "发布本练习反馈"));
    await waitFor("feedback released", () =>
      bodyIncludes(cdp!, "已发布本练习反馈"),
    );
    await cdp.eval(`(() => {
      const tab = [...document.querySelectorAll(".teaching-panel-tabs button")].find(
        (button) => button.textContent.includes("差异"),
      );
      tab?.click();
    })()`);
    await waitFor("review diff tab", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".diff-summary"))`),
    );
    await capture("11c-teaching-diff");
    await captureSizes("11c-teaching-diff");
    assert.ok(
      await cdp!.eval<boolean>(`(() => {
        const item = document.querySelector(".diff-item");
        if (!item) return false;
        item.click();
        return true;
      })()`),
      "diff locate item missing",
    );
    await capture("11h-teaching-diff-located");
    // Teacher review never enables editing or saving over the student's work.
    assert.equal(
      await cdp.eval<boolean>(
        `Boolean(document.querySelector('.source-pane [contenteditable="true"]')) || Boolean(document.querySelector('button[title="修订原文"]'))`,
      ),
      false,
      "teacher review must stay read-only",
    );
    await cdp.eval(
      `document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }))`,
    );
    await sleep(250);
    assert.ok(
      (await cdp.eval<string>(`location.hash`)).includes("/review/"),
      "review shortcut must not leave the workspace",
    );
    assert.deepEqual(
      await api(
        `/items/${itemOne}/submissions/${lockedSubmission.submission}`,
        "mp-teacher",
      ),
      originalSubmission,
      "teacher review must not modify the original submission",
    );
    assert.ok(await clickButton(cdp, "返回学情"));
    await waitFor("back to learning", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".learning-table"))`),
    );
    assert.ok(
      (await cdp.eval<string>(`location.hash`)).startsWith("#/tasks/created/"),
      "closing review should return to the task learning page",
    );
    await waitFor(
      "restored scope after review",
      async () =>
        (await cdp!.eval<boolean>(`(() => {
          const select = document.querySelector('[aria-label="统计范围"]');
          return Boolean(select) && (select.textContent ?? "").includes("浏览器验收文书");
        })()`)) && (await bodyIncludes(cdp!, "当前范围：")),
    );
    const exerciseEntry = await cdp.eval<boolean>(`(() => {
      const table = document.querySelector(".learning-table");
      const row = [...(table?.querySelectorAll("tbody tr") ?? [])].find(
        (item) => item.textContent.includes("李同学") && item.textContent.includes("已提交"),
      );
      const box = row?.querySelector('input[type="checkbox"]');
      if (!box) return false;
      box.click();
      return true;
    })()`);
    assert.ok(exerciseEntry, "learning checkbox missing");
    await waitFor("learning followup bar", () =>
      bodyIncludes(cdp!, "已选 1 位学生"),
    );
    await waitFor("exercise button enabled", () =>
      cdp!.eval<boolean>(`(() => {
        const button = [...document.querySelectorAll(".learning-followup-bar button")].find(
          (item) => item.textContent.trim() === "布置练习",
        );
        return Boolean(button) && !button.disabled;
      })()`),
    );
    assert.ok(await clickButton(cdp, "布置练习"));
    const prefilled = await waitFor(
      "targeted exercise dialog prefilled",
      () =>
        cdp!.eval<boolean>(`(() => {
          const dialog = document.querySelector(".task-create-dialog");
          if (!dialog) return false;
          const input = dialog.querySelector('input[placeholder="任务名称"]');
          const teaching = dialog.querySelector('input[type="radio"][value="teaching"]');
          return input?.value === "再练习" && Boolean(teaching?.checked);
        })()`),
      8000,
    );
    assert.ok(prefilled, "targeted exercise dialog not prefilled");
    await capture("12-targeted-exercise-prefill");
    const focusTrapped = await waitFor(
      "task dialog focus trap",
      () =>
        cdp!.eval<boolean>(`(() => {
      const panel = document.querySelector(".task-create-dialog");
      if (!panel || !panel.contains(document.activeElement)) return false;
      panel.focus();
      const press = (key,shiftKey=false) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key,shiftKey,bubbles:true,cancelable:true}));
      press("Tab",true);
      const last = document.activeElement;
      press("Tab");
      const first = document.activeElement;
      press("Tab",true);
      const wrapped = first !== last && panel.contains(first) && document.activeElement === last;
      press("Escape");
      return wrapped;
    })()`),
      4000,
    );
    assert.ok(focusTrapped, "dialog focus should wrap in both directions");
    await waitFor("close exercise with Escape", () =>
      cdp!.eval<boolean>('!document.querySelector(".task-create-dialog")'),
    );

    console.log("8. 连接应用撤销、窄窗口与键盘");
    await cdp.eval(`document.querySelector(".side-profile").click()`);
    await waitFor("profile for revoke", () =>
      bodyIncludes(cdp!, "浏览器验收应用"),
    );
    await cdp.eval(`(() => {
      const card = [...document.querySelectorAll(".connection-card")].find(
        (item) => item.textContent.includes("浏览器验收应用"),
      );
      const button = [...card.querySelectorAll("button")].find((item) => item.textContent.trim() === "撤销");
      button.click();
    })()`);
    await waitFor("revoke confirm", () => bodyIncludes(cdp!, "确认撤销"));
    await clickButton(cdp, "确认撤销");
    await waitFor("connection revoked", () =>
      bodyIncludes(cdp!, "已撤销该应用的访问权限"),
    );
    const revokedPing = await originalFetch(nestUrl + "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + mcpTokens.access_token,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(revokedPing.status, 401);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 900,
      height: 760,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(300);
    const narrow = await cdp.eval<{ scroll: number; inner: number }>(
      `({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth })`,
    );
    assert.ok(
      narrow.scroll <= narrow.inner + 1,
      `horizontal overflow at narrow width: ${JSON.stringify(narrow)}`,
    );
    await capture("13-narrow-window");
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    // Keyboard command path: Cmd+S shows a quiet notice for an unchanged doc.
    await cdp.eval(
      `document.querySelector('button[aria-label="我的文书"]').click()`,
    );
    await waitFor("library for keyboard", () =>
      bodyIncludes(cdp!, "浏览器验收文书"),
    );
    await waitFor("library large list and long title", () =>
      cdp!.eval<boolean>(`(() => {
        const rows = [...document.querySelectorAll(".resource-row.doc-row")];
        return (
          rows.length >= 20 &&
          rows.some((row) => row.textContent.includes("长标题校验")) &&
          rows.some((row) => row.textContent.includes("批量列表文书 18"))
        );
      })()`),
    );
    await capture("14-library-large-list");
    await captureSizes("14-library-large-list");
    await cdp.eval(`(() => {
      const row = [...document.querySelectorAll(".resource-row.doc-row")].find(
        (item) => item.querySelector(".resource-title strong")?.textContent.trim() === "浏览器验收文书",
      );
      row.querySelector(".resource-title").click();
    })()`);
    await waitFor("editor for keyboard", () => bodyIncludes(cdp!, "修订原文"));
    await cdp.eval(
      `document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }))`,
    );
    await waitFor(
      "shortcut notice",
      () =>
        bodyIncludes(cdp!, "当前内容已是已保存版本") ||
        bodyIncludes(cdp!, "已保存当前版本"),
    );

    await cdp.eval(
      `document.querySelector('button[aria-label="我的文书"]').click()`,
    );
    await waitFor("library for empty search", () =>
      bodyIncludes(cdp!, "浏览器验收文书"),
    );
    assert.ok(
      await cdp!.eval<boolean>(`(() => {
        const input = document.querySelector('input[aria-label="搜索文书"]');
        if (!input) return false;
        const set = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set;
        set.call(input, "不存在的文书关键词");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      })()`),
      "library search input missing",
    );
    await waitFor("library empty search", () =>
      bodyIncludes(cdp!, "没有匹配名称的文书"),
    );
    await capture("14b-empty-search");
    await captureSizes("14b-empty-search");
    console.log("9. 学生查看教学反馈");
    await cdp.eval(`document.querySelector(".side-profile").click()`);
    await waitFor("profile to logout", () => bodyIncludes(cdp!, "退出登录"));
    assert.ok(await clickButton(cdp, "退出登录"));
    await waitFor("landing after logout", () =>
      bodyIncludes(cdp!, "法律论证工作台"),
    );
    const beforeStudentLogin = await knownDeviceIds();
    await cdp.eval(`document.querySelector(".landing-login").click()`);
    const studentDevice = await newDeviceRow(beforeStudentLogin, "web");
    await api(`/sessions/device/${studentDevice.id}/decision`, "mp-other", {
      decision: "approve",
    });
    await waitFor(
      "student logged in",
      async () =>
        (await bodyIncludes(cdp!, "李同学")) &&
        (await bodyIncludes(cdp!, "我的任务")),
      30000,
    );
    await cdp.eval(
      `document.querySelector('button[aria-label="我的任务"]').click()`,
    );
    await waitFor("student tasks page", () =>
      bodyIncludes(cdp!, "浏览器教学任务"),
    );
    await waitFor("student task card clickable", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector('article.arg-task-card.clickable[aria-label="浏览器教学任务"]'))`,
      ),
    );
    await sleep(250);
    await cdp.eval(
      `document.querySelector('article.arg-task-card.clickable[aria-label="浏览器教学任务"]').click()`,
    );
    await sleep(300);
    await waitFor(
      "student assignment workspace",
      async () =>
        (await bodyIncludes(cdp!, "命题与关系")) &&
        (await bodyIncludes(cdp!, "查看反馈")),
      30000,
    );
    assert.ok(await clickButton(cdp, "查看反馈"));
    await waitFor(
      "student feedback workspace",
      () =>
        cdp!.eval<boolean>(
          `Boolean(document.querySelector(".student-feedback-workspace")) && location.hash.startsWith("#/feedback/")`,
        ),
      30000,
    );
    assert.equal(
      await cdp.eval<boolean>(
        `Boolean(document.querySelector(".task-page")) || Boolean(document.querySelector(".student-steps")) || Boolean(document.querySelector(".page-content"))`,
      ),
      false,
      "student feedback must be a standalone full-size workspace",
    );
    await waitFor(
      "student feedback teacher review",
      () => bodyIncludes(cdp!, "教师评语"),
      30000,
    );
    await waitFor(
      "student feedback comment",
      async () =>
        (await bodyIncludes(cdp!, "二次批阅")) ||
        (await bodyIncludes(cdp!, "练习二批阅")),
      30000,
    );
    await waitFor(
      "student feedback reference tab",
      () =>
        cdp!.eval<boolean>(
          `Boolean([...document.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent.includes("参考答案")))`,
        ),
      30000,
    );
    const studentFeedbackText = await cdp.eval<string>(
      `document.body.innerText`,
    );
    assert.ok(studentFeedbackText.includes("适用于本次提交整体"));
    assert.ok(!studentFeedbackText.includes("已开启过程记录"));
    assert.ok(!studentFeedbackText.includes("查看该次提交的评价"));
    assert.ok(await bodyIncludes(cdp!, "分项匹配率"));
    assert.ok(
      await cdp.eval<boolean>(
        `Boolean(document.querySelector(".teaching-review-document .editor-grid"))`,
      ),
    );
    assert.equal(
      await cdp.eval<boolean>(
        `Boolean(document.querySelector('.source-pane [contenteditable="true"]')) || Boolean(document.querySelector('button[title="修订原文"]'))`,
      ),
      false,
      "student feedback workspace must stay read-only",
    );
    const studentFeedbackRoute = await cdp.eval<string>(`location.hash`);
    await capture("15-student-feedback");
    await captureSizes("15-student-feedback");
    // Differences locate their objects; reference opens on demand.
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const tab = [...document.querySelectorAll(".teaching-panel-tabs button")].find(
          (button) => button.textContent.includes("差异"),
        );
        if (!tab) return false;
        tab.click();
        return true;
      })()`),
    );
    await waitFor("student diff items", () =>
      cdp!.eval<boolean>(`document.querySelectorAll(".diff-item").length >= 1`),
    );
    await capture("15b-student-diff");
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const item = document.querySelector(".diff-item");
        if (!item) return false;
        item.click();
        return true;
      })()`),
    );
    await waitFor("student diff located", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".teaching-review-main .editor-grid"))`,
      ),
    );
    await capture("15c-student-diff-located");
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const tab = [...document.querySelectorAll('[aria-label="反馈文档切换"] button')].find(
          (button) => button.textContent.includes("参考答案"),
        );
        if (!tab) return false;
        tab.click();
        return true;
      })()`),
    );
    await waitFor("student reference view", () =>
      cdp!.eval<boolean>(
        `(document.querySelector(".source-pane h3")?.textContent ?? "").includes("参考答案")`,
      ),
    );
    await capture("15d-student-reference");
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const tab = [...document.querySelectorAll('[aria-label="反馈文档切换"] button')].find(
          (button) => button.textContent.includes("我的作答"),
        );
        if (!tab) return false;
        tab.click();
        return true;
      })()`),
    );
    await waitFor("student work view restored", () =>
      cdp!.eval<boolean>(
        `(document.querySelector(".source-pane h3")?.textContent ?? "").includes("我的作答")`,
      ),
    );
    // Refresh keeps the feedback workspace; closing returns to their work.
    await cdp.send("Page.reload", { ignoreCache: true });
    await waitFor(
      "student feedback after reload",
      () =>
        cdp!.eval<boolean>(
          `Boolean(document.querySelector(".student-feedback-workspace")) && location.hash === ${JSON.stringify(studentFeedbackRoute)}`,
        ),
      30000,
    );
    await waitFor(
      "student feedback reloaded",
      () => bodyIncludes(cdp!, "教师评语"),
      30000,
    );
    assert.ok(await bodyIncludes(cdp!, "继续作答"));
    assert.ok(await clickButton(cdp, "返回我的作答"));
    await waitFor(
      "back to student assignment document",
      () =>
        cdp!.eval<boolean>(
          `location.hash.startsWith("#/documents/") && Boolean(document.querySelector(".editor-grid")) && !document.querySelector(".student-feedback-workspace")`,
        ),
      30000,
    );

    // 9b. Student submission success feedback (real server confirmation).
    const submitTask = await api("/tasks", "mp-teacher", {
      title: "浏览器提交体验练习",
      targeted: true,
      teaching: { feedback: "submitted", record: true },
      materials: [
        {
          from: {
            library: teacherDoc.documentId,
            version: teacherDoc.versionId,
          },
        },
      ],
      targets: [{ actor: "other", duty: "annotator" }],
    });
    for (const invitation of submitTask.invitations as Array<{
      id: string;
      actor: string;
    }>) {
      await api(`/invitations/${invitation.id}/accept`, "mp-other", {});
    }
    await cdp.eval(
      `document.querySelector('button[aria-label="我的任务"]').click()`,
    );
    await waitFor("student tasks after targeted exercise", () =>
      bodyIncludes(cdp!, "浏览器提交体验练习"),
    );
    await waitFor("targeted submit task clickable", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector('article.arg-task-card.clickable[aria-label="浏览器提交体验练习"]'))`,
      ),
    );
    await sleep(250);
    await cdp.eval(
      `document.querySelector('article.arg-task-card.clickable[aria-label="浏览器提交体验练习"]').click()`,
    );
    await waitFor(
      "submit exercise workspace",
      async () =>
        (await bodyIncludes(cdp!, "提交练习")) &&
        (await cdp!.eval<boolean>(
          `Boolean(document.querySelector(".editor-grid"))`,
        )),
      30000,
    );
    assert.ok(await clickButton(cdp, "提交练习"));
    await waitFor(
      "submission success toast",
      async () =>
        (await bodyIncludes(cdp!, "练习已提交")) &&
        (await bodyIncludes(cdp!, "第 1 次提交")),
      30000,
    );
    await waitFor("submitted toolbar state", () =>
      cdp!.eval<boolean>(`(() => {
        const buttons = [...document.querySelectorAll("button")].filter(
          (button) => button.textContent.trim() === "已提交",
        );
        const state = document.querySelector(".submission-state")?.textContent ?? "";
        return buttons.length >= 1 && buttons.some((button) => button.disabled) && state.includes("已提交");
      })()`),
    );
    await capture("15e-student-submit-success");
    await captureSizes("15e-student-submit-success");
    await cdp.eval(`(() => {
      const button = [...document.querySelectorAll(".submit-success button")].find(
        (item) => item.textContent.trim() === "返回任务",
      );
      button?.click();
    })()`);
    await waitFor("returned to tasks after submit", () =>
      bodyIncludes(cdp!, "浏览器提交体验练习"),
    );

    // 9c. New task without personal documents, returning with a newly pasted
    // document and preserving the form, then read-only task document workspace.
    await cdp.eval(`document.querySelector(".side-profile").click()`);
    await waitFor("profile to switch delegate", () =>
      bodyIncludes(cdp!, "退出登录"),
    );
    assert.ok(await clickButton(cdp, "退出登录"));
    await waitFor("landing after student logout for delegate", () =>
      bodyIncludes(cdp!, "法律论证工作台"),
    );
    const beforeDelegate = await knownDeviceIds();
    await cdp.eval(`document.querySelector(".landing-login").click()`);
    const delegateDevice = await newDeviceRow(beforeDelegate, "web");
    await api(`/sessions/device/${delegateDevice.id}/decision`, "mp-delegate", {
      decision: "approve",
    });
    await waitFor(
      "delegate logged in",
      async () =>
        (await bodyIncludes(cdp!, "陈同学")) &&
        (await bodyIncludes(cdp!, "我的任务")),
      30000,
    );
    await cdp.eval(`document.querySelector(".fab").click()`);
    await waitFor("create menu for delegate", () =>
      bodyIncludes(cdp!, "新建任务"),
    );
    await cdp.eval(`(() => {
      const item = [...document.querySelectorAll(".create-menu-item")].find(
        (el) => el.textContent.includes("科研任务"),
      );
      item?.click();
    })()`);
    await waitFor(
      "empty task dialog",
      async () =>
        (await bodyIncludes(cdp!, "还没有个人文书")) &&
        (await cdp!.eval<boolean>(`(() => {
          const dialog = document.querySelector(".task-create-dialog");
          return Boolean(dialog) &&
            ["粘贴原文","导入文书","新建文书"].every((label) =>
              [...dialog.querySelectorAll("button")].some((button) => button.textContent.includes(label)),
            );
        })()`)),
      15000,
    );
    await cdp.eval(`(() => {
      const input = document.querySelector('.task-create-dialog input[placeholder="任务名称"]');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      set.call(input, "无文书新建任务");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await capture("17-task-no-documents");
    await cdp.eval(`(() => {
      const button = [...document.querySelectorAll(".task-create-dialog button")].find(
        (item) => item.textContent.trim() === "粘贴原文",
      );
      button?.click();
    })()`);
    await waitFor("paste dialog from task", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".paste-input"))`),
    );
    await cdp.eval(`(() => {
      const input = document.querySelector(".paste-input");
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      set.call(input, "民事判决书 原告与被告买卖合同纠纷一案，本院认为，当事人应当按照约定全面履行义务。");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await waitFor("paste preview from task", () =>
      bodyIncludes(cdp!, "将创建为"),
    );
    assert.ok(await clickButton(cdp, "创建并打开"));
    await waitFor(
      "task form preserved with new document selected",
      () =>
        cdp!.eval<boolean>(`(() => {
          const dialog = document.querySelector(".task-create-dialog");
          if (!dialog) return false;
          const input = dialog.querySelector('input[placeholder="任务名称"]');
          const checked = dialog.querySelector(".task-doc-option input:checked");
          return Boolean(input && input.value === "无文书新建任务" && checked);
        })()`),
      30000,
    );
    await capture("17a-task-returned-with-document");
    assert.ok(await clickButton(cdp, "创建任务"));
    await waitFor(
      "task with new document created",
      async () =>
        (await bodyIncludes(cdp!, "无文书新建任务")) &&
        (await bodyIncludes(cdp!, "邀请成员")),
      30000,
    );
    // A task created without reviewer assignments gives the manager a real
    // read-only task document workspace on row click.
    const roDoc = await api("/documents", "mp-delegate", {
      document: {
        ...labor,
        metadata: { ...labor.metadata, title: "只读查看文书" },
      },
    });
    await api("/tasks", "mp-delegate", {
      title: "只读任务文书查看",
      materials: [
        { from: { library: roDoc.documentId, version: roDoc.versionId } },
      ],
    });
    await cdp.eval(
      `document.querySelector('button[aria-label="我的任务"]').click()`,
    );
    await waitFor("delegate tasks page", () =>
      bodyIncludes(cdp!, "只读任务文书查看"),
    );
    await waitFor("readonly task card clickable", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector('article.arg-task-card.clickable[aria-label="只读任务文书查看"]'))`,
      ),
    );
    await sleep(250);
    await cdp.eval(
      `document.querySelector('article.arg-task-card.clickable[aria-label="只读任务文书查看"]').click()`,
    );
    await waitFor("readonly task detail", () =>
      bodyIncludes(cdp!, "只读查看文书"),
    );
    const rowButton = await waitFor("task document open button", () =>
      cdp!.eval<boolean>(`(() => {
        const button = [...document.querySelectorAll(".doc-rows button")].find(
          (item) => item.textContent.includes("只读查看文书"),
        );
        if (!button) return false;
        button.click();
        return true;
      })()`),
    );
    assert.ok(rowButton);
    await waitFor(
      "readonly task document workspace",
      async () =>
        (await cdp!.eval<boolean>(
          `location.hash.includes("/docs/") && Boolean(document.querySelector(".task-doc-workspace"))`,
        )) && (await bodyIncludes(cdp!, "只读")),
      30000,
    );
    assert.equal(
      await cdp.eval<boolean>(
        `Boolean(document.querySelector('.source-pane [contenteditable="true"]')) || Boolean(document.querySelector('button[title="修订原文"]'))`,
      ),
      false,
      "task document workspace must be read-only",
    );
    await capture("17b-readonly-task-document");
    await captureSizes("17b-readonly-task-document");
    assert.ok(await clickButton(cdp, "返回任务"));
    await waitFor("back to readonly task detail", () =>
      bodyIncludes(cdp!, "只读查看文书"),
    );

    // Prepare a real MCP decide_case confirmation for the reviewer account so
    // the human confirmation inbox is visually verified with a decision preview.
    const reviewConfirmDoc = await api("/documents", "mp-teacher", {
      document: {
        ...labor,
        metadata: { ...labor.metadata, title: "浏览器裁定确认文书" },
      },
    });
    const reviewConfirmTask = await api("/tasks", "mp-teacher", {
      title: "浏览器裁定确认任务",
      materials: [
        {
          from: {
            library: reviewConfirmDoc.documentId,
            version: reviewConfirmDoc.versionId,
          },
        },
      ],
      targets: [
        { actor: "other", duty: "annotator" },
        { actor: "reviewer", duty: "reviewer" },
      ],
    });
    const reviewConfirmAssignments: Record<string, string> = {};
    for (const invitation of reviewConfirmTask.invitations as Array<{
      id: string;
      actor: string;
    }>) {
      const accepted = await api(
        `/invitations/${invitation.id}/accept`,
        invitation.actor === "other" ? "mp-other" : "mp-reviewer",
        {},
      );
      reviewConfirmAssignments[invitation.actor] = accepted.assignments[0].id;
    }
    const reviewConfirmOtherWorkspace = await api(
      `/assignments/${reviewConfirmAssignments.other}`,
      "mp-other",
    );
    const reviewConfirmOtherSaved = await api(
      `/assignments/${reviewConfirmAssignments.other}/versions`,
      "mp-other",
      {
        operationId: "seed-confirm-edit",
        document: {
          ...reviewConfirmOtherWorkspace.document,
          annotations: [{ id: "confirm-a1", span: [704, 719], label: "GM-L" }],
          relations: [],
          layout: {},
        },
      },
    );
    await api(
      `/assignments/${reviewConfirmAssignments.other}/submissions`,
      "mp-other",
      {
        operationId: "seed-confirm-submit",
        versionId: reviewConfirmOtherSaved.document.versionId,
      },
    );
    const reviewConfirmComparison = await api(
      `/assignments/${reviewConfirmAssignments.reviewer}/comparison`,
      "mp-reviewer",
    );
    const reviewConfirmReviewerWorkspace = await api(
      `/assignments/${reviewConfirmAssignments.reviewer}`,
      "mp-reviewer",
    );
    const reviewerMcpToken = await authorizeMcpToken(
      "mp-reviewer",
      client.client_id,
      "browser-reviewer-mcp",
    );
    const reviewConfirmDecision = await mcpTool(
      reviewerMcpToken,
      "decide_case",
      {
        operationId: "browser-mcp-decision-preview",
        assignment: reviewConfirmAssignments.reviewer,
        epoch: reviewConfirmComparison.epoch,
        targets: (reviewConfirmComparison.rows as Array<{ id: string }>).map(
          (row) => row.id,
        ),
        expectedFinal: reviewConfirmComparison.current,
        version: reviewConfirmReviewerWorkspace.document.versionId,
        reason: "MCP 评审确认：核对提交与文书后正式定稿",
      },
    );
    assert.equal(reviewConfirmDecision.status, "confirmation_required");
    assert.ok(
      String(
        (reviewConfirmDecision.summary as { heading?: string })?.heading ?? "",
      ).includes("正式定稿"),
    );
    const confirmSummary = (
      (reviewConfirmDecision.summary as { lines?: string[] })?.lines ?? []
    ).join("\n");
    assert.ok(confirmSummary.includes("浏览器裁定确认任务"));
    assert.ok(confirmSummary.includes("MCP 评审确认"));

    console.log("10. 科研命题划分比对与裁定视觉验收");
    await cdp.eval(`document.querySelector(".side-profile").click()`);
    await waitFor("student profile for reviewer switch", () =>
      bodyIncludes(cdp!, "退出登录"),
    );
    assert.ok(await clickButton(cdp, "退出登录"));
    await waitFor("landing after student logout", () =>
      bodyIncludes(cdp!, "法律论证工作台"),
    );
    const beforeReviewer = await knownDeviceIds();
    await cdp.eval(`document.querySelector(".landing-login").click()`);
    const reviewerDevice = await newDeviceRow(beforeReviewer, "web");
    await api(`/sessions/device/${reviewerDevice.id}/decision`, "mp-reviewer", {
      decision: "approve",
    });
    await waitFor(
      "reviewer logged in",
      async () =>
        (await bodyIncludes(cdp!, "赵老师")) &&
        (await bodyIncludes(cdp!, "我的任务")),
      30000,
    );
    await cdp.eval(
      `document.querySelector('button[aria-label="通知"]').click()`,
    );
    await waitFor(
      "reviewer decision confirmation inbox",
      async () =>
        (await bodyIncludes(cdp!, "待确认的操作")) &&
        (await bodyIncludes(cdp!, "正式定稿")) &&
        (await bodyIncludes(cdp!, "浏览器裁定确认任务")) &&
        (await bodyIncludes(cdp!, "MCP 评审确认")),
      15000,
    );
    await capture("16d-mcp-decision-confirm");
    await captureSizes("16d-mcp-decision-confirm");
    await cdp.eval(
      `document.querySelector('button[aria-label="我的任务"]').click()`,
    );
    await waitFor("reviewer tasks page", () =>
      bodyIncludes(cdp!, "浏览器科研裁定任务"),
    );
    await sleep(250);
    await cdp.eval(`(() => {
      const card = document.querySelector(
        'article.arg-task-card.clickable[aria-label="浏览器科研裁定任务"]',
      );
      card?.click();
    })()`);
    await waitFor(
      "research reviewer workspace",
      async () =>
        (await bodyIncludes(cdp!, "确认命题划分")) &&
        (await bodyIncludes(cdp!, "浏览器科研裁定任务")),
      30000,
    );
    await waitFor(
      "per-difference panel with real differences",
      () =>
        cdp!.eval<boolean>(`(() => {
          const panel = document.querySelector(".diff-panel");
          if (!panel) return false;
          const text = panel.innerText;
          const position = document.querySelector(".diff-position")?.textContent ?? "";
          return text.includes("逐处差异") && position.startsWith("差异 1 /") && panel.querySelectorAll(".diff-actions button").length === 3;
        })()`),
      30000,
    );
    await capture("16-research-review");
    await captureSizes("16-research-review");
    await waitFor("empty cut draft blocks confirmation", async () =>
      cdp!.eval<boolean>(`(() => {
        const button = document.querySelector(".confirm-trigger");
        return Boolean(button) && button.disabled && document.body.innerText.includes("请采用提交版本或编辑裁定稿");
      })()`),
    );
    // Per-difference flow: walk every difference and adopt the left side.
    const diffTotal = await cdp!.eval<number>(`(() => {
      const raw = document.querySelector(".diff-position")?.textContent ?? "";
      const total = raw.split("/")[1]?.trim() ?? "";
      return Number(total) || 0;
    })()`);
    assert.ok(
      diffTotal >= 2,
      "expected real differences in seeded research data",
    );
    for (let index = 0; index < diffTotal; index += 1) {
      assert.ok(await clickButton(cdp, "采用右侧"));
      await sleep(220);
      if (index + 1 < diffTotal) {
        assert.ok(await clickButton(cdp, "下一处"));
        await sleep(180);
      }
    }
    await capture("16a-research-diff-adopted");
    assert.ok(await clickButton(cdp, "保存裁定稿"));
    await waitFor(
      "cut draft saved and confirmable",
      async () =>
        cdp!.eval<boolean>(`(() => {
        const button = document.querySelector(".confirm-trigger");
        return Boolean(button) && !button.disabled;
      })()`),
      30000,
    );
    assert.ok(await clickButton(cdp, "确认命题划分"));
    await waitFor("unified cut confirmation dialog", async () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".confirm-box")) && document.body.innerText.includes("裁定说明（可选）")`,
      ),
    );
    await capture("16b-research-confirm");
    await cdp.eval(`(() => {
      const box = document.querySelector(".confirm-box textarea");
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      set.call(box, "浏览器人工比对后确认");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    assert.ok(await clickButton(cdp, "确认命题划分并进入标注"));
    await sleep(1200);
    await capture("16c-research-decided");
    await waitFor(
      "unified cut recorded",
      async () =>
        (await bodyIncludes(cdp!, "已记录裁定")) &&
        (await bodyIncludes(cdp!, "结构化标注")),
      30000,
    );
    const researchRows = await api("/tasks", "mp-reviewer");
    const research = researchRows.find(
      (row: { title: string }) => row.title === "浏览器科研裁定任务",
    );
    assert.ok(research, "research task missing after unified cut");
    await capture("16c-research-decided");

    console.log("10b. 标注差异、原文批注、保存重开与定稿");
    const otherAssignments = (await api("/assignments", "mp-other")) as Array<{
      id: string;
      taskId: string;
    }>;
    const demoAssignments = (await api(
      "/assignments",
      "mp-demo-student",
    )) as Array<{ id: string; taskId: string }>;
    const reviewerAssignments = (await api(
      "/assignments",
      "mp-reviewer",
    )) as Array<{ id: string; taskId: string }>;
    const otherResearch = otherAssignments.find(
      (entry) => entry.taskId === researchTask.id,
    );
    const demoResearch = demoAssignments.find(
      (entry) => entry.taskId === researchTask.id,
    );
    const reviewerResearch = reviewerAssignments.find(
      (entry) => entry.taskId === researchTask.id,
    );
    assert.ok(otherResearch && demoResearch && reviewerResearch);
    const otherCutHead = await api(
      `/assignments/${otherResearch.id}`,
      "mp-other",
    );
    const otherAnnotationDoc = {
      ...otherCutHead.document,
      annotations: [
        { id: "cut-a", span: [704, 719], label: "GM-L" },
        { id: "cut-b", span: [719, 738], label: "SM" },
        { id: "cut-c", span: [738, 781], label: "SF" },
        { id: "cut-d", span: [738, 760], label: "GM-L" },
      ],
      relations: [{ id: "o-r1", kind: "S", args: ["cut-b", "cut-a"] }],
      layout: {},
    };
    const otherAnnSaved = await api(
      `/assignments/${otherResearch.id}/versions`,
      "mp-other",
      {
        operationId: "seed-ann-other",
        document: otherAnnotationDoc,
      },
    );
    const otherAnnSubmission = await api(
      `/assignments/${otherResearch.id}/submissions`,
      "mp-other",
      {
        operationId: "seed-ann-other-submit",
        versionId: otherAnnSaved.document.versionId,
      },
    );
    const demoCutHead = await api(
      `/assignments/${demoResearch.id}`,
      "mp-demo-student",
    );
    const demoAnnotationDoc = {
      ...demoCutHead.document,
      annotations: [
        { id: "cut-a", span: [704, 719], label: "SM" },
        { id: "cut-b", span: [719, 738], label: "SM" },
        { id: "cut-c", span: [738, 781], label: "GM-L" },
      ],
      relations: [{ id: "d-r1", kind: "S", args: ["cut-a", "cut-b"] }],
      layout: {},
    };
    const demoAnnSaved = await api(
      `/assignments/${demoResearch.id}/versions`,
      "mp-demo-student",
      {
        operationId: "seed-ann-demo",
        document: demoAnnotationDoc,
      },
    );
    const demoAnnSubmission = await api(
      `/assignments/${demoResearch.id}/submissions`,
      "mp-demo-student",
      {
        operationId: "seed-ann-demo-submit",
        versionId: demoAnnSaved.document.versionId,
      },
    );
    const comparisonBefore = await api(
      `/assignments/${reviewerResearch.id}/comparison`,
      "mp-reviewer",
    );
    const originalRows = JSON.stringify(
      comparisonBefore.rows.map((row: { id: string; body: unknown }) => [
        row.id,
        row.body,
      ]),
    );
    assert.equal(comparisonBefore.rows.length, 2);
    assert.equal(comparisonBefore.stage, "annotation");

    await cdp.send("Page.reload", { ignoreCache: true });
    await waitFor(
      "annotation review real differences",
      () =>
        cdp!.eval<boolean>(`(() => {
          const panel = document.querySelector(".diff-panel");
          if (!panel) return false;
          const position = document.querySelector(".diff-position")?.textContent ?? "";
          const actions = [...panel.querySelectorAll(".diff-actions button")].map((button) => button.textContent.trim());
          return position.startsWith("差异 1 / 3") &&
            ["采用左侧","自行调整","采用右侧"].every((label) => actions.includes(label)) &&
            Boolean(document.querySelector(".whole-adopt"));
        })()`),
      30000,
    );
    await capture("18-research-annotation-diff");
    await captureSizes("18-research-annotation-diff");
    // Adopt right for the label difference, then left for the one-to-many
    // overlap, and left for the relation direction difference.
    assert.ok(await clickButton(cdp, "采用右侧"));
    await sleep(250);
    assert.ok(await clickButton(cdp, "下一处"));
    await sleep(200);
    assert.ok(await clickButton(cdp, "采用左侧"));
    await sleep(250);
    assert.ok(await clickButton(cdp, "下一处"));
    await sleep(200);
    assert.ok(await clickButton(cdp, "采用左侧"));
    await sleep(250);
    await capture("18a-research-annotation-adopted");
    // Manual adjustment enters the draft editor with a focused target.
    assert.ok(await clickButton(cdp, "自行调整"));
    await waitFor(
      "draft editor entered from difference",
      () =>
        cdp!.eval<boolean>(
          `Boolean(document.querySelector(".editor-grid")) && [...document.querySelectorAll("button")].some((button) => button.textContent.includes("返回比对"))`,
        ),
      15000,
    );
    await capture("18b-research-edit-draft");
    assert.ok(await clickButton(cdp, "返回比对"));
    await waitFor("back to difference workspace", () =>
      cdp!.eval<boolean>(`Boolean(document.querySelector(".diff-panel"))`),
    );
    assert.ok(await clickButton(cdp, "预览裁定稿"));
    await waitFor(
      "draft preview modal",
      async () =>
        (await bodyIncludes(cdp!, "处理后的裁定稿")) &&
        Boolean(
          await cdp!.eval<boolean>(
            `Boolean(document.querySelector(".review-draft-preview"))`,
          ),
        ),
      8000,
    );
    await capture("18c-research-draft-preview");
    await cdp.eval(`(() => {
      const button = [...document.querySelectorAll(".review-draft-preview button")].find(
        (item) => item.textContent.trim() === "关闭",
      );
      button?.click();
    })()`);
    await waitFor("draft preview closed", () =>
      cdp!.eval<boolean>(`!document.querySelector(".review-draft-preview")`),
    );

    // Note on the right submission proposition only.
    const rightPaneSelector =
      '.review-source-pane[aria-label="右侧完整原文与标注"]';
    const leftPaneSelector =
      '.review-source-pane[aria-label="左侧完整原文与标注"]';
    assert.ok(
      await cdp.eval<boolean>(`(() => {
        const pane = document.querySelector(${JSON.stringify(rightPaneSelector)});
        const mark = pane?.querySelector("span.marked");
        if (!mark) return false;
        mark.click();
        return true;
      })()`),
    );
    await waitFor("picked proposition note entry", () =>
      cdp!.eval<boolean>(
        `Boolean([...document.querySelectorAll(".picked-group button")].find((button) => button.textContent.trim() === "添加批注"))`,
      ),
    );
    await cdp.eval(`(() => {
      const button = [...document.querySelectorAll(".picked-group button")].find(
        (item) => item.textContent.trim() === "添加批注",
      );
      button?.click();
    })()`);
    await waitFor("inline note composer", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector('.review-notes-panel form.note-composer'))`,
      ),
    );
    await cdp.eval(`(() => {
      const form = document.querySelector(".review-notes-panel form.note-composer");
      const area = form.querySelector('textarea[aria-label="批注内容"]');
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      set.call(area, "右侧命题标签需要复核");
      area.dispatchEvent(new Event("input", { bubbles: true }));
      form.requestSubmit();
    })()`);
    await waitFor("proposition note saved", () =>
      bodyIncludes(cdp!, "右侧命题标签需要复核"),
    );
    const afterPropositionNote = await api(
      `/assignments/${reviewerResearch.id}/comparison`,
      "mp-reviewer",
    );
    const propositionNote = afterPropositionNote.notes.find(
      (note: { reason: string }) => note.reason === "右侧命题标签需要复核",
    );
    assert.ok(propositionNote);
    assert.deepEqual(propositionNote.targets, [otherAnnSubmission.id]);
    assert.equal(propositionNote.anchors.length, 1);
    assert.equal(propositionNote.anchors[0].submission, otherAnnSubmission.id);
    assert.equal(typeof propositionNote.anchors[0].element, "string");
    assert.equal(propositionNote.feedback, null);

    // Range note from a real text selection in the left submission stays on
    // the left submission and records exact code point offsets.
    const selectedQuote = await cdp!.eval<{
      quote: string;
      start: number;
      end: number;
    } | null>(`(() => {
      const pane = document.querySelector(${JSON.stringify(leftPaneSelector)});
      const root = pane?.querySelector(".review-source");
      if (!root) return null;
      const run = [...root.querySelectorAll("span[data-from]")].find((element) =>
        [...element.textContent].length >= 4 && !element.querySelector(".source-note-marker"),
      );
      const node = run ? [...run.childNodes].find((item) => item.nodeType === Node.TEXT_NODE && (item.textContent ?? "").length >= 4) : null;
      if (!run || !node) return null;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 2);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      run.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      const quote = node.textContent.slice(0, 2);
      return { quote, start: Number(run.dataset.from), end: Number(run.dataset.from) + 2 };
    })()`);
    assert.ok(selectedQuote, "could not select left source text");
    await waitFor("selection note action", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".review-selection-action button"))`,
      ),
    );
    await cdp.eval(
      `document.querySelector(".review-selection-action button").click()`,
    );
    await waitFor("floating note composer", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector("form.note-composer.note-composer-floating"))`,
      ),
    );
    await cdp.eval(`(() => {
      const form = document.querySelector("form.note-composer.note-composer-floating");
      const area = form.querySelector('textarea[aria-label="批注内容"]');
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      set.call(area, "左侧原文选区批注");
      area.dispatchEvent(new Event("input", { bubbles: true }));
      form.requestSubmit();
    })()`);
    await waitFor("selection note saved", () =>
      bodyIncludes(cdp!, "左侧原文选区批注"),
    );
    const afterRangeNote = await api(
      `/assignments/${reviewerResearch.id}/comparison`,
      "mp-reviewer",
    );
    const rangeNote = afterRangeNote.notes.find(
      (note: { reason: string }) => note.reason === "左侧原文选区批注",
    );
    assert.ok(rangeNote);
    assert.deepEqual(rangeNote.targets, [demoAnnSubmission.id]);
    assert.equal(rangeNote.anchors[0].submission, demoAnnSubmission.id);
    assert.equal(rangeNote.anchors[0].quote, selectedQuote.quote);
    assert.equal(rangeNote.anchors[0].end - rangeNote.anchors[0].start, 2);
    assert.ok(
      !rangeNote.anchors.some(
        (anchor: { submission: string }) =>
          anchor.submission === otherAnnSubmission.id,
      ),
      "left annotation must not attach to the right submission",
    );
    await capture("18d-research-inline-notes");
    await captureSizes("18d-research-inline-notes");

    // Save, close/reopen, continue and finalize with original submissions intact.
    assert.ok(await clickButton(cdp, "保存裁定稿"));
    await waitFor(
      "draft saved before reload",
      () =>
        cdp!.eval<boolean>(`(() => {
          const button = [...document.querySelectorAll("button")].find(
            (item) => item.textContent.trim() === "保存裁定稿",
          );
          return Boolean(button) && button.disabled;
        })()`),
      15000,
    );
    await cdp.send("Page.reload", { ignoreCache: true });
    await waitFor(
      "reopened review with saved draft and notes",
      async () =>
        (await bodyIncludes(cdp!, "右侧命题标签需要复核")) &&
        (await bodyIncludes(cdp!, "左侧原文选区批注")) &&
        (await cdp!.eval<boolean>(
          `Boolean(document.querySelector(".diff-panel"))`,
        )),
      30000,
    );
    assert.ok(
      await cdp!.eval<boolean>(
        `Boolean(document.querySelector(".source-note-marker"))`,
      ),
      "saved notes should be visible on source text",
    );
    await cdp.eval(`document.querySelector(".whole-adopt summary")?.click()`);
    await sleep(150);
    assert.ok(await clickButton(cdp, "整份采用左侧"));
    await sleep(300);
    assert.ok(await clickButton(cdp, "保存裁定稿"));
    await waitFor(
      "final draft confirmable",
      () =>
        cdp!.eval<boolean>(`(() => {
          const button = document.querySelector(".confirm-trigger");
          return Boolean(button) && !button.disabled && button.textContent.includes("确认定稿");
        })()`),
      30000,
    );
    assert.ok(await clickButton(cdp, "确认定稿"));
    await waitFor("final confirmation dialog", () =>
      cdp!.eval<boolean>(
        `Boolean(document.querySelector(".confirm-box")) && document.body.innerText.includes("裁定说明（可选）")`,
      ),
    );
    await capture("18e-research-final-confirm");
    await cdp.eval(`(() => {
      const box = document.querySelector(".confirm-box textarea");
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      set.call(box, "浏览器逐处差异核对后定稿");
      box.dispatchEvent(new Event("input", { bubbles: true }));
      const submit = [...document.querySelectorAll(".confirm-box button")].find(
        (item) => item.textContent.trim() === "确认定稿",
      );
      submit?.click();
    })()`);
    await waitFor(
      "final decision recorded",
      async () =>
        (await bodyIncludes(cdp!, "已记录裁定")) ||
        (await cdp!.eval<boolean>(
          `Boolean(document.querySelector(".review-closed, .review-open"))`,
        )),
      30000,
    );
    await capture("18f-research-finalized");
    const comparisonAfter = await api(
      `/assignments/${reviewerResearch.id}/comparison`,
      "mp-reviewer",
    );
    assert.ok(comparisonAfter.current, "final decision missing");
    assert.equal(
      JSON.stringify(
        comparisonAfter.rows.map((row: { id: string; body: unknown }) => [
          row.id,
          row.body,
        ]),
      ),
      originalRows,
      "original submissions must stay immutable after adjudication",
    );
    const finalResult = await api(
      `/items/${researchTask.items[0]}/final`,
      "mp-reviewer",
    );
    assert.equal(finalResult.final.method, "manual");
    const taskDocument = await api(
      `/items/${researchTask.items[0]}/document`,
      "mp-teacher",
    );
    assert.ok(
      taskDocument.final,
      "manager read-only task document should include final",
    );
    assert.ok(
      layoutRecords.length >= 12,
      `workspace layout measurements missing: ${layoutRecords.length}`,
    );
    await writeFile(
      resolve(screenshots, "layout-measurements.json"),
      JSON.stringify(layoutRecords, null, 2),
    );
    console.log("全部通过：真实浏览器验收", {
      layoutRecords: layoutRecords.length,
    });
  } finally {
    cdp?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill("SIGTERM");
      await Promise.race([
        new Promise<void>((done) => chrome!.once("exit", () => done())),
        sleep(3000).then(() => {
          if (chrome && chrome.exitCode === null) chrome.kill("SIGKILL");
        }),
      ]);
    }
    if (staticServer)
      await new Promise<void>((done) =>
        staticServer!.close(() => done()),
      ).catch(() => undefined);
    if (app) await app.close().catch(() => undefined);
    await pool
      .query("drop schema if exists " + schema + " cascade")
      .catch(() => undefined);
    await pool.end().catch(() => undefined);
    if (!process.env.KEEP_BROWSER_TMP)
      await rm(workRoot, { recursive: true, force: true }).catch(
        () => undefined,
      );
    else console.log("保留临时目录：" + workRoot);
  }
}

main().catch((error: unknown) => {
  console.error(
    "✘ " +
      (error instanceof Error ? (error.stack ?? error.message) : String(error)),
  );
  process.exit(1);
});
