// Isolated Electron runtime acceptance for the cloud workbench.
// Usage:
//   PGHOST=127.0.0.1 PGPORT=55432 PGDATABASE=arg_test PGUSER=arg PGPASSWORD=... \
//   pnpm --filter @arg/workbench build && node scripts/electron-acceptance.mts
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  createServer as createHttpServer,
  request as httpRequest,
} from "node:http";
import { createRequire } from "node:module";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { createApp } from "../apps/server/src/app.ts";
import { digest } from "../apps/server/src/db.ts";
import { fixture } from "./server-fixture.mts";
import labor from "../packages/contracts/examples/labor.json" with { type: "json" };

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const appDir = resolve(root, "apps/desktop");
const electronBinary = createRequire(resolve(appDir, "package.json"))(
  "electron",
) as string;

assert.equal(process.env.PGDATABASE, "arg_test");
assert.ok(["127.0.0.1", "localhost"].includes(process.env.PGHOST ?? ""));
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
      return new Response(Buffer.from("mini-code"), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    }
    if (url.includes("/wxa/generate_urllink")) {
      return Response.json({
        errcode: 0,
        url_link: "https://wxaurl.cn/electron-fixture",
      });
    }
    if (url.includes("/cgi-bin/message/wxopen/activityid/create")) {
      return Response.json({
        errcode: 0,
        activity_id: "electron-activity",
        expiration_time: Math.floor(Date.now() / 1000) + 3600,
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
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${String(lastError)}` : ""}`,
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
      this.ws.addEventListener(
        "error",
        () => reject(new Error("CDP websocket error")),
        { once: true },
      );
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
    const inner = result.result as { value?: T } | undefined;
    return inner?.value as T;
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

type ElectronHandle = {
  child: ChildProcess;
  cdp: Cdp;
  debugPort: number;
  output: () => string;
  stop: () => Promise<void>;
};

async function launchElectron(options: {
  userData: string;
  downloads: string;
  apiBase: string;
  label: string;
}): Promise<ElectronHandle> {
  const debugPort = await freePort();
  let output = "";
  const child = spawn(
    electronBinary,
    [appDir, `--remote-debugging-port=${debugPort}`],
    {
      cwd: appDir,
      env: {
        ...process.env,
        ARG_DESKTOP_API_BASE: options.apiBase,
        ARG_DESKTOP_USER_DATA: options.userData,
        ARG_DESKTOP_DOWNLOAD_DIR: options.downloads,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout?.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr?.on("data", (chunk) => {
    output += chunk.toString();
  });
  let cdp: Cdp | undefined;
  try {
    const target = await waitFor(
      "Electron page target",
      async () => {
        if (child.exitCode !== null)
          throw new Error(`Electron exited early: ${output.slice(-2000)}`);
        try {
          const res = await originalFetch(
            `http://127.0.0.1:${debugPort}/json/list`,
          );
          if (!res.ok) return null;
          const list = (await res.json()) as Array<{
            type: string;
            url: string;
            webSocketDebuggerUrl?: string;
          }>;
          return list.find(
            (item) =>
              item.type === "page" &&
              item.url.startsWith("arg://workbench/") &&
              item.webSocketDebuggerUrl,
          );
        } catch {
          return null;
        }
      },
      30000,
    );
    cdp = new Cdp(target.webSocketDebuggerUrl!);
    await cdp.ready();
    await waitFor(
      "workbench markup",
      async () => {
        const ready = await cdp!.eval<boolean>(
          `document.readyState === "complete" && document.body && document.body.innerText.includes("法律论证工作台")`,
        );
        return ready;
      },
      20000,
    );
  } catch (error) {
    cdp?.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise<void>((done) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
          setTimeout(done, 500);
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          done();
        });
      });
    }
    throw error;
  }
  const readyCdp = cdp;
  return {
    child,
    cdp: readyCdp,
    debugPort,
    output: () => output,
    stop: async () => {
      readyCdp.close();
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await Promise.race([
        new Promise<void>((done) => child.once("exit", () => done())),
        sleep(4000).then(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
        }),
      ]);
    },
  };
}

function clickButton(cdp: Cdp, text: string) {
  return cdp.eval<boolean>(`(() => {
    const buttons = [...document.querySelectorAll("button")];
    const button = buttons.find((item) => item.offsetParent !== null && item.textContent.trim() === ${JSON.stringify(text)});
    if (!button) return false;
    button.click();
    return true;
  })()`);
}

function bodyIncludes(cdp: Cdp, text: string) {
  return cdp.eval<boolean>(
    `document.body.innerText.includes(${JSON.stringify(text)})`,
  );
}

async function main() {
  const schema = "arg_electron_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  const workRoot = await mkdtemp(join(tmpdir(), "arg-electron-"));
  const userData = join(workRoot, "user-data");
  const downloads = join(workRoot, "downloads");
  await mkdir(userData, { recursive: true });
  await mkdir(downloads, { recursive: true });
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let proxy: ReturnType<typeof createHttpServer> | undefined;
  let electron: ElectronHandle | undefined;
  let online = true;
  try {
    await pool.query("create schema " + schema);
    const appInstance = await createApp(pool);
    app = appInstance;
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
    for (const [actor, token] of [
      ["teacher", "mp-teacher"],
      ["other", "mp-other"],
    ]) {
      await pool.query(
        `insert into sessions(digest,actor,expires,channel) values($1,$2,now()+interval '2 hours','wechat')
         on conflict(digest) do update set expires=excluded.expires,channel='wechat'`,
        [digest(token!), actor],
      );
    }
    await appInstance.listen(0, "127.0.0.1");
    const nestUrl = await appInstance.getUrl();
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
        metadata: { ...labor.metadata, title: "电子验收文书" },
      },
    });
    await api("/documents", "mp-other", {
      document: {
        ...labor,
        annotation: undefined,
        metadata: { ...labor.metadata, title: "他人文书" },
      },
    });

    const proxyServer = createHttpServer((req, res) => {
      if (!online) {
        req.socket.destroy();
        return;
      }
      const target = httpRequest(
        {
          host: "127.0.0.1",
          port: Number(new URL(nestUrl).port),
          path: req.url,
          method: req.method,
          headers: req.headers,
        },
        (upstream) => {
          res.writeHead(upstream.statusCode ?? 502, upstream.headers);
          upstream.pipe(res);
        },
      );
      target.on("error", () => req.socket.destroy());
      req.pipe(target);
    });
    proxy = proxyServer;
    await new Promise<void>((ready) =>
      proxyServer.listen(0, "127.0.0.1", () => ready()),
    );
    const proxyAddress = proxyServer.address();
    const proxyPort =
      typeof proxyAddress === "object" && proxyAddress ? proxyAddress.port : 0;
    const proxyUrl = `http://127.0.0.1:${proxyPort}`;

    const screenshots = resolve(root, "tmp/electron-acceptance");
    await mkdir(screenshots, { recursive: true });
    const capture = async (cdp: Cdp, name: string) => {
      try {
        const value = (await cdp.send("Page.captureScreenshot", {
          format: "png",
        })) as { data?: string };
        if (value.data)
          await writeFile(
            resolve(screenshots, name + ".png"),
            Buffer.from(value.data, "base64"),
          );
      } catch {
        /* Screenshot is optional evidence. */
      }
    };

    console.log("1. 启动与窗口加载");
    electron = await launchElectron({
      userData,
      downloads,
      apiBase: proxyUrl,
      label: "first",
    });
    let cdp = electron.cdp;
    await cdp.send("Page.enable");
    const href = await cdp.eval<string>("location.href");
    assert.ok(href.startsWith("arg://workbench/index.html"), href);
    const landingText = await cdp.eval<string>("document.body.innerText");
    assert.ok(landingText.includes("法律论证工作台"));
    assert.ok(landingText.includes("微信扫码登录"));
    for (const banned of ["本地文书库", "本机文书", "本机版本数量"])
      assert.ok(!landingText.includes(banned), `old local UI text: ${banned}`);
    await capture(cdp, "01-landing");

    console.log("2. IPC owner/session 校验与导航限制");
    const ipc = await cdp.eval<Record<string, unknown>>(`(async () => {
      const host = window.argDesktop;
      const out = {};
      out.hasHost = Boolean(host);
      out.outOfPage = true;
      out.invalidRead = await host.readPending("../evil").then(() => "resolved", () => "rejected");
      out.invalidWrite = await host.writeLibrary("../evil", "[]").then(() => "resolved", () => "rejected");
      out.invalidLibraryRead = await host.readLibrary("a/b").then(() => "resolved", () => "rejected");
      const token = "0123456789abcdef0123456789abcdef";
      out.writeSession = await host.writeSession(token);
      out.readSession = await host.readSession();
      await host.clearSession();
      out.afterClear = await host.readSession();
      const original = location.href;
      location.href = "https://example.com/";
      await new Promise((done) => setTimeout(done, 250));
      out.stayed = location.href === original;
      out.popup = window.open("https://example.com/");
      return out;
    })()`);
    assert.equal(ipc.hasHost, true);
    assert.equal(ipc.invalidRead, "rejected");
    assert.equal(ipc.invalidWrite, "rejected");
    assert.equal(ipc.invalidLibraryRead, "rejected");
    assert.equal(typeof ipc.writeSession, "boolean");
    if (ipc.writeSession)
      assert.equal(ipc.readSession, "0123456789abcdef0123456789abcdef");
    else assert.ok(ipc.readSession === null || ipc.readSession === "");
    assert.ok(ipc.afterClear === null || ipc.afterClear === "");
    assert.equal(ipc.stayed, true);
    assert.equal(ipc.popup, null);
    // Main-process pending persistence serializes concurrent record writes and
    // keeps cleanup scopes exact. The app currently only opens one window, so
    // this verifies the cross-window coordination primitive directly.
    const pendingConcurrency = await cdp.eval<
      Record<string, unknown>
    >(`(async () => {
      const host = window.argDesktop;
      const out = {};
      out.invalidRecord = await host
        .savePendingRecord("../evil", "{}")
        .then(() => "resolved", () => "rejected");
      out.invalidScope = await host
        .deletePendingRecords(
          "ipc-fixture",
          JSON.stringify({ documentId: "doc-1" }),
        )
        .then(() => "resolved", () => "rejected");
      const owner = "ipc-fixture";
      const record = (op, win) => ({
        owner,
        documentId: "doc-1",
        baseVersion: "v1",
        operationId: op,
        document: {},
        title: "并发暂存",
        queuedAt: Date.now(),
        windowId: win,
      });
      const initial = Array.from({ length: 8 }, (_, index) =>
        record("op-" + index, "win-" + (index < 4 ? 0 : 1)),
      );
      await Promise.all(
        initial.map((row) => host.savePendingRecord(owner, JSON.stringify(row))),
      );
      await Promise.all([
        host.savePendingRecord(owner, JSON.stringify(record("same", "win-same"))),
        host.savePendingRecord(owner, JSON.stringify(record("same", "win-same"))),
      ]);
      const listed = JSON.parse((await host.listPendingRecords(owner)) || "[]");
      out.concurrentCount = listed.length;
      out.concurrentOps = listed.map((row) => row.operationId).sort();
      out.sameCount = listed.filter((row) => row.operationId === "same").length;
      await Promise.all([
        host.deletePendingRecords(
          owner,
          JSON.stringify({ documentId: "doc-1", operationId: "op-0" }),
        ),
        host.deletePendingRecords(
          owner,
          JSON.stringify({ documentId: "doc-1", operationId: "op-1" }),
        ),
      ]);
      out.afterDelete = JSON.parse(
        (await host.listPendingRecords(owner)) || "[]",
      )
        .map((row) => row.operationId)
        .sort();
      await host.clearPendingRecords(owner, "win-0");
      out.afterClearWin0 = JSON.parse(
        (await host.listPendingRecords(owner)) || "[]",
      )
        .map((row) => row.operationId)
        .sort();
      await host.clearPendingRecords(owner, "win-1");
      await host.clearPendingRecords(owner, "win-same");
      out.afterClearAll = JSON.parse(
        (await host.listPendingRecords(owner)) || "[]",
      );
      const ownerR = "ipc-replace";
      const replaceRecord = (op, win, docId = "doc-1") => ({
        owner: ownerR,
        documentId: docId,
        baseVersion: "v1",
        operationId: op,
        document: { layout: { p101: [1, 1] } },
        title: "替换暂存",
        queuedAt: Date.now(),
        latestDocument: { layout: { p101: [2, 2] } },
        windowId: win,
      });
      await host.savePendingRecord(
        ownerR,
        JSON.stringify(replaceRecord("op-old", "win-a")),
      );
      await host.savePendingRecord(
        ownerR,
        JSON.stringify(replaceRecord("op-other-window", "win-b")),
      );
      await host.savePendingRecord(
        ownerR,
        JSON.stringify(replaceRecord("op-other-doc", "win-b", "doc-2")),
      );
      out.invalidReplace = await host
        .replacePendingRecord(ownerR, "{}", "op-old")
        .then(() => "resolved", () => "rejected");
      out.invalidPrevious = await host
        .replacePendingRecord(
          ownerR,
          JSON.stringify(replaceRecord("op-new", "win-a")),
          "../evil",
        )
        .then(() => "resolved", () => "rejected");
      out.afterInvalidReplace = JSON.parse(
        (await host.listPendingRecords(ownerR)) || "[]",
      )
        .map((row) => row.operationId)
        .sort();
      await host.replacePendingRecord(
        ownerR,
        JSON.stringify(replaceRecord("op-new", "win-a")),
        "op-old",
      );
      out.afterReplace = JSON.parse(
        (await host.listPendingRecords(ownerR)) || "[]",
      )
        .map((row) => row.operationId)
        .sort();
      await Promise.all([
        host.replacePendingRecord(
          ownerR,
          JSON.stringify(replaceRecord("op-new-b", "win-b")),
          "op-other-window",
        ),
        host.replacePendingRecord(
          ownerR,
          JSON.stringify(replaceRecord("op-new-doc", "win-c", "doc-2")),
          "op-other-doc",
        ),
      ]);
      out.afterConcurrentReplace = JSON.parse(
        (await host.listPendingRecords(ownerR)) || "[]",
      )
        .map((row) => row.operationId)
        .sort();
      await host.clearPendingRecords(ownerR, "win-a");
      await host.clearPendingRecords(ownerR, "win-b");
      await host.clearPendingRecords(ownerR, "win-c");
      out.replaceCleared = JSON.parse(
        (await host.listPendingRecords(ownerR)) || "[]",
      );
      return out;
    })()`);
    assert.equal(pendingConcurrency.invalidRecord, "rejected");
    assert.equal(pendingConcurrency.invalidScope, "rejected");
    assert.equal(pendingConcurrency.concurrentCount, 9);
    assert.equal(pendingConcurrency.sameCount, 1);
    assert.deepEqual(pendingConcurrency.concurrentOps, [
      "op-0",
      "op-1",
      "op-2",
      "op-3",
      "op-4",
      "op-5",
      "op-6",
      "op-7",
      "same",
    ]);
    assert.deepEqual(pendingConcurrency.afterDelete, [
      "op-2",
      "op-3",
      "op-4",
      "op-5",
      "op-6",
      "op-7",
      "same",
    ]);
    assert.deepEqual(pendingConcurrency.afterClearWin0, [
      "op-4",
      "op-5",
      "op-6",
      "op-7",
      "same",
    ]);
    assert.deepEqual(pendingConcurrency.afterClearAll, []);
    assert.equal(pendingConcurrency.invalidReplace, "rejected");
    assert.equal(pendingConcurrency.invalidPrevious, "rejected");
    assert.deepEqual(pendingConcurrency.afterInvalidReplace, [
      "op-old",
      "op-other-doc",
      "op-other-window",
    ]);
    assert.deepEqual(pendingConcurrency.afterReplace, [
      "op-new",
      "op-other-doc",
      "op-other-window",
    ]);
    assert.deepEqual(pendingConcurrency.afterConcurrentReplace, [
      "op-new",
      "op-new-b",
      "op-new-doc",
    ]);
    assert.deepEqual(pendingConcurrency.replaceCleared, []);
    try {
      for (const file of await readdir(join(userData, "pending")))
        await rm(join(userData, "pending", file), { force: true });
    } catch {
      /* No pending directory yet. */
    }

    const login = async (phoneToken: string, display: string) => {
      const already = await bodyIncludes(cdp, display);
      if (already && (await bodyIncludes(cdp, "我的文书"))) return;
      const before = await pool.query<{ id: string }>(
        "select id from device_logins where client='electron' and phone is null",
      );
      const opened = await cdp.eval<boolean>(`(() => {
        const landing = document.querySelector(".landing-login");
        if (landing && landing.offsetParent !== null) {
          landing.click();
          return true;
        }
        const side = document.querySelector(".side-login");
        if (side && side.offsetParent !== null) {
          side.click();
          return true;
        }
        const buttons = [...document.querySelectorAll("button")].filter((item) => item.offsetParent !== null);
        const target = buttons.find((item) => item.textContent.includes("微信登录"));
        if (!target) return false;
        target.click();
        return true;
      })()`);
      assert.ok(opened, "login button not found");
      try {
        await waitFor(
          "login dialog",
          () =>
            cdp.eval<boolean>(
              `document.body.innerText.includes("发起微信确认")`,
            ),
          5000,
        );
      } catch {
        await cdp.eval<boolean>(`(() => {
          const landing = document.querySelector(".landing-login");
          if (landing && landing.offsetParent !== null) landing.click();
          return true;
        })()`);
        try {
          await waitFor(
            "login dialog retry",
            () =>
              cdp.eval<boolean>(
                `document.body.innerText.includes("发起微信确认")`,
              ),
            3000,
          );
        } catch (retryError) {
          console.error(
            "LOGIN DEBUG",
            await cdp.eval<string>("document.body.innerText"),
            await cdp.eval<number>(
              `document.querySelectorAll('[role="dialog"]').length`,
            ),
            await cdp.eval<string>("location.href"),
          );
          throw retryError;
        }
      }
      assert.ok(await clickButton(cdp, "发起微信确认"));
      const known = new Set(before.rows.map((row) => row.id));
      const request = await waitFor(
        "device login request",
        async () => {
          const rows = (
            await pool.query<{ id: string }>(
              "select id from device_logins where client='electron' and phone is null order by expires desc",
            )
          ).rows;
          return rows.find((row) => !known.has(row.id));
        },
        6000,
      );
      await api(`/sessions/device/${request.id}/decision`, phoneToken, {
        decision: "approve",
      });
      await waitFor(
        "workspace after device login",
        async () =>
          (await bodyIncludes(cdp, "我的文书")) &&
          (await bodyIncludes(cdp, display)),
        12000,
      );
    };

    console.log("3. 微信扫码登录与个人信息");
    await login("mp-teacher", "王老师");
    await capture(cdp, "02-workspace");
    await cdp.eval(`document.querySelector('.side-profile').click()`);
    await waitFor(
      "profile page",
      async () =>
        (await bodyIncludes(cdp, "个人资料")) &&
        (await bodyIncludes(cdp, "王老师")),
    );
    await capture(cdp, "03-profile");
    await cdp.eval(
      `document.querySelector('button[aria-label="我的文书"]').click()`,
    );
    await waitFor("library list", () => bodyIncludes(cdp, "电子验收文书"));

    console.log("4. 云文书读取、编辑与保存");
    await cdp.eval(`(() => {
      const row = [...document.querySelectorAll(".resource-row.doc-row")].find((item) => item.textContent.includes("电子验收文书"));
      row.querySelector(".resource-title").click();
    })()`);
    await waitFor(
      "editor opened",
      async () =>
        (await bodyIncludes(cdp, "电子验收文书")) &&
        (await cdp.eval<boolean>(
          `Boolean(document.querySelector('button[title="修订原文"]'))`,
        )),
    );
    await cdp.eval(
      `document.querySelector('button[title="修订原文"]').click()`,
    );
    await waitFor("editable source", () =>
      cdp.eval<boolean>(`Boolean(document.querySelector(".source-editable"))`),
    );
    await cdp.eval(`(() => {
      const el = document.querySelector(".source-editable");
      el.textContent = (el.textContent || "") + "【验收追加】";
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "【验收追加】" }));
    })()`);
    assert.ok(await clickButton(cdp, "应用修订"));
    await waitFor(
      "cloud save after revision",
      async () => {
        const doc = await api(
          `/documents/${teacherDoc.documentId}`,
          "mp-teacher",
        );
        return (
          doc.document.source.text.includes("【验收追加】") &&
          doc.history.length === 2
        );
      },
      12000,
    );
    await capture(cdp, "04-saved-document");
    // Keyboard shortcut path used by the native menu command handler.
    await cdp.eval(
      `document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true }))`,
    );
    await waitFor(
      "save notice",
      () => bodyIncludes(cdp, "当前内容已是已保存版本"),
      4000,
    );

    console.log("5. 文件导入与导出适配");
    const importPath = join(workRoot, "导入验收文书.json");
    await writeFile(
      importPath,
      JSON.stringify({
        ...labor,
        metadata: { ...labor.metadata, title: "导入验收文书" },
      }),
    );
    const documentRoot = (await cdp.send("DOM.getDocument", {
      depth: -1,
    })) as { root: { nodeId: number } };
    const input = (await cdp.send("DOM.querySelector", {
      nodeId: documentRoot.root.nodeId,
      selector: 'input[type="file"][accept*=".json"]',
    })) as { nodeId?: number };
    assert.ok(input.nodeId, "file input missing");
    await cdp.send("DOM.setFileInputFiles", {
      nodeId: input.nodeId,
      files: [importPath],
    });
    await waitFor(
      "imported cloud document",
      async () =>
        (await api("/documents", "mp-teacher")).some(
          (row: { metadata: { title?: string } }) =>
            row.metadata.title === "导入验收文书",
        ),
      12000,
    );
    // Export the edited document through the row menu and isolated download dir.
    await cdp.eval(
      `document.querySelector('button[aria-label="我的文书"]').click()`,
    );
    await waitFor("library after import", () =>
      bodyIncludes(cdp, "导入验收文书"),
    );
    await cdp.eval(`(() => {
      const row = [...document.querySelectorAll(".resource-row.doc-row")].find((item) => item.textContent.includes("电子验收文书"));
      row.querySelector(".row-menu-btn").click();
    })()`);
    await waitFor("row menu", () => bodyIncludes(cdp, "导出…"));
    await cdp.eval(`(() => {
      const button = [...document.querySelectorAll(".row-menu .menu-item")].find((item) => item.textContent.includes("导出…"));
      button.click();
    })()`);
    await waitFor("export dialog", () => bodyIncludes(cdp, "导出文书"));
    assert.ok(await clickButton(cdp, "导出"));
    const exported = await waitFor(
      "downloaded export file",
      async () => {
        const files = (await readdir(downloads)).filter((name) =>
          name.endsWith(".json"),
        );
        if (!files.length) return null;
        const content = await readFile(join(downloads, files[0]!), "utf8");
        return { name: files[0]!, content };
      },
      20000,
    );
    assert.ok(
      exported.content.includes("验收追加"),
      "exported JSON misses saved content",
    );
    await capture(cdp, "05-export");
    await clickButton(cdp, "关闭");

    console.log("6. 断网暂存、退出确认与重启恢复");
    await cdp.eval(`(() => {
      const row = [...document.querySelectorAll(".resource-row.doc-row")].find((item) => item.textContent.includes("电子验收文书"));
      row.querySelector(".resource-title").click();
    })()`);
    await waitFor("editor reopened", () =>
      cdp.eval<boolean>(
        `Boolean(document.querySelector('button[title="修订原文"]'))`,
      ),
    );
    online = false;
    proxyServer.closeAllConnections?.();
    await cdp.eval(
      `document.querySelector('button[title="修订原文"]').click()`,
    );
    await waitFor("editable source offline", () =>
      cdp.eval<boolean>(`Boolean(document.querySelector(".source-editable"))`),
    );
    await cdp.eval(`(() => {
      const el = document.querySelector(".source-editable");
      el.textContent = (el.textContent || "") + "【离线修改】";
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "【离线修改】" }));
    })()`);
    assert.ok(await clickButton(cdp, "应用修订"));
    await waitFor(
      "offline staged status",
      () => bodyIncludes(cdp, "网络已断开，修改已暂存，联网后自动同步"),
      12000,
    );
    const serverBefore = await api(
      `/documents/${teacherDoc.documentId}`,
      "mp-teacher",
    );
    assert.ok(!serverBefore.document.source.text.includes("【离线修改】"));
    const pendingDir = join(userData, "pending");
    const pendingFiles = await readdir(pendingDir);
    assert.ok(pendingFiles.length >= 1, "pending buffer file missing");
    const pendingRaw = await readFile(
      join(pendingDir, pendingFiles[0]!),
      "utf8",
    );
    const pendingList = JSON.parse(pendingRaw) as Array<{
      latestDocument?: { source?: { text?: string } };
      document: { source?: { text?: string } };
    }>;
    assert.ok(
      pendingList.some((record) =>
        (record.latestDocument?.source?.text ?? "").includes("【离线修改】"),
      ),
      "latest edit not in Electron pending buffer",
    );
    await capture(cdp, "06-offline-staged");
    // Logout is blocked by a confirmation while unsaved staged edits exist.
    await cdp.eval(`document.querySelector('.side-profile').click()`);
    await waitFor("profile while offline", () => bodyIncludes(cdp, "退出登录"));
    await clickButton(cdp, "退出登录");
    await waitFor("logout confirm dialog", () =>
      bodyIncludes(cdp, "还有尚未同步的修改"),
    );
    await clickButton(cdp, "取消");
    await waitFor(
      "dialog closed",
      async () => !(await bodyIncludes(cdp, "还有尚未同步的修改")),
    );
    assert.ok(await bodyIncludes(cdp, "王老师"));
    await electron.stop();
    electron = undefined;
    online = true;

    // Restart Electron with the same isolated user data directory.
    electron = await launchElectron({
      userData,
      downloads,
      apiBase: proxyUrl,
      label: "restart",
    });
    cdp = electron.cdp;
    await cdp.send("Page.enable");
    await waitFor(
      "restart workspace",
      async () =>
        (await bodyIncludes(cdp, "我的文书")) ||
        (!(await bodyIncludes(cdp, "我的文书")) &&
          (await cdp.eval<boolean>(
            `[...document.querySelectorAll("button")].some((item) => item.textContent.includes("微信扫码登录"))`,
          ))),
      10000,
    );
    if (!(await bodyIncludes(cdp, "我的文书"))) {
      await login("mp-teacher", "王老师");
    }
    await waitFor(
      "pending edit synced after restart",
      async () => {
        const doc = await api(
          `/documents/${teacherDoc.documentId}`,
          "mp-teacher",
        );
        return (
          doc.document.source.text.includes("【离线修改】") &&
          doc.history.length === 3
        );
      },
      15000,
    );
    await waitFor(
      "pending buffer cleared",
      async () => {
        try {
          const files = await readdir(pendingDir);
          if (!files.length) return true;
          for (const file of files) {
            const rows = JSON.parse(
              await readFile(join(pendingDir, file), "utf8"),
            ) as unknown[];
            if (rows.length) return false;
          }
          return true;
        } catch {
          return true;
        }
      },
      8000,
    );
    await capture(cdp, "07-restarted-synced");

    console.log("7. 切换账号后的本地隔离");
    await cdp.eval(`document.querySelector('.side-profile').click()`);
    await waitFor("profile for logout", () => bodyIncludes(cdp, "退出登录"));
    await clickButton(cdp, "退出登录");
    await waitFor("landing after logout", () =>
      bodyIncludes(cdp, "法律论证工作台"),
    );
    await login("mp-other", "李同学");
    await cdp.eval(
      `document.querySelector('button[aria-label="我的文书"]').click()`,
    );
    await waitFor("other library", () => bodyIncludes(cdp, "他人文书"));
    const otherText = await cdp.eval<string>("document.body.innerText");
    assert.ok(
      !otherText.includes("电子验收文书"),
      "teacher doc leaked to other account",
    );
    assert.ok(
      !otherText.includes("导入验收文书"),
      "teacher import leaked to other account",
    );
    await capture(cdp, "08-other-account");
    console.log("全部通过：Electron 实际运行验收");
  } finally {
    if (electron) await electron.stop().catch(() => undefined);
    if (proxy)
      await new Promise<void>((done) => proxy!.close(() => done())).catch(
        () => undefined,
      );
    if (app) await app.close().catch(() => undefined);
    await pool
      .query("drop schema if exists " + schema + " cascade")
      .catch(() => undefined);
    await pool.end().catch(() => undefined);
    if (!process.env.KEEP_ELECTRON_TMP)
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
