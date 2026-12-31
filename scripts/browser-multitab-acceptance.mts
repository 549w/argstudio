// Real Chrome multi-tab acceptance for the cloud workbench: independent pages
// share storage/origin but not JavaScript state. Uses Nest + PostgreSQL + real
// Web Locks and IndexedDB in the browser.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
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
    if (url.includes("/wxa/getwxacodeunlimit"))
      return new Response(Buffer.from("mini-code"), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    if (url.includes("/wxa/generate_urllink"))
      return Response.json({
        errcode: 0,
        url_link: "https://wxaurl.cn/multitab-fixture",
      });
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
  interval = 100,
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
  error?: { message?: string };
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
          expression.slice(0, 240),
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

function clickButton(cdp: Cdp, text: string) {
  return cdp.eval<boolean>(`(() => {
    const button = [...document.querySelectorAll("button")].find(
      (item) => item.offsetParent !== null && item.textContent.trim() === ${JSON.stringify(text)},
    );
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
}
function bodyIncludes(cdp: Cdp, text: string) {
  return cdp.eval<boolean>(
    `document.body.innerText.includes(${JSON.stringify(text)})`,
  );
}

type Page = { cdp: Cdp; targetId: string };

async function main() {
  const schema = "arg_multitab_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  const workRoot = await mkdtemp(join(tmpdir(), "arg-multitab-"));
  const profile = join(workRoot, "chrome-profile");
  const screenshots = resolve(root, "tmp/multitab-acceptance");
  await mkdir(profile, { recursive: true });
  await mkdir(screenshots, { recursive: true });
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let staticServer: ReturnType<typeof createHttpServer> | undefined;
  let chrome: ReturnType<typeof spawn> | undefined;
  const pages: Page[] = [];
  let debugPort = 0;
  let holdNextSave: {
    promise: Promise<void>;
    entered: () => void;
    drop: () => boolean;
  } | null = null;
  let blockApi = false;
  const report: { scenarios: Record<string, string> } = { scenarios: {} };

  const capture = async (page: Page, name: string) => {
    try {
      const value = (await page.cdp.send("Page.captureScreenshot", {
        format: "png",
      })) as { data?: string };
      if (value.data)
        await writeFile(
          resolve(screenshots, name + ".png"),
          Buffer.from(value.data, "base64"),
        );
    } catch {
      /* screenshot is optional evidence */
    }
  };
  const closePage = async (page: Page) => {
    try {
      await originalFetch(
        `http://127.0.0.1:${debugPort}/json/close/${page.targetId}`,
      );
    } catch {
      /* closing is best effort */
    }
    page.cdp.close();
  };
  const setOffline = async (page: Page, offline: boolean) => {
    await page.cdp.send("Network.enable");
    await page.cdp.send("Network.emulateNetworkConditions", {
      offline,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
      connectionType: offline ? "none" : "wifi",
    });
    if (!offline)
      await page.cdp.eval(`window.dispatchEvent(new Event("online"))`);
  };
  const readPending = (page: Page, owner: string) =>
    page.cdp.eval<
      Array<{
        owner: string;
        documentId: string;
        operationId: string;
        document?: { source?: { text?: string } };
        latestDocument?: { source?: { text?: string } };
      }>
    >(`new Promise((resolve, reject) => {
      const request = indexedDB.open("arg-workbench-temporary", 2);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("pendingRecords")) {
          db.close();
          resolve([]);
          return;
        }
        const all = db.transaction("pendingRecords").objectStore("pendingRecords").getAll();
        all.onerror = () => { db.close(); reject(all.error); };
        all.onsuccess = () => {
          db.close();
          resolve(
            all.result
              .filter((row) => row.owner === ${JSON.stringify(owner)})
              .map((row) => row.record),
          );
        };
      };
    })`);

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
    const makeDoc = async (title: string) =>
      api("/documents", "mp-teacher", {
        document: {
          ...labor,
          metadata: { ...labor.metadata, title },
        },
      }) as Promise<{ documentId: string; versionId: string }>;
    const cloudDoc = async (id: string) =>
      (await api("/documents/" + id, "mp-teacher")).document as {
        versionId: string;
        source: { text: string };
        layout: Record<string, number[]>;
      };

    const server = createHttpServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname.startsWith("/api/")) {
        if (blockApi) {
          req.socket.destroy();
          return;
        }
        const targetPath = url.pathname.slice(4) + url.search;
        const hold =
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
            headers: { ...req.headers, host: `127.0.0.1:${nestPort}` },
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
              if (hold.drop()) {
                blockApi = true;
                req.socket.destroy();
                res.destroy();
                return;
              }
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

    debugPort = await freePort();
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
    await waitFor(
      "Chrome target",
      async () => {
        try {
          const res = await originalFetch(
            `http://127.0.0.1:${debugPort}/json/list`,
          );
          return res.ok;
        } catch {
          return null;
        }
      },
      20000,
    );

    const newPage = async (url: string): Promise<Page> => {
      const response = await originalFetch(
        `http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`,
        { method: "PUT" },
      );
      const target = (await response.json()) as {
        id: string;
        webSocketDebuggerUrl: string;
      };
      const cdp = new Cdp(target.webSocketDebuggerUrl);
      await cdp.ready();
      await cdp.send("Page.enable");
      await cdp.send("Runtime.enable");
      const page = { cdp, targetId: target.id };
      pages.push(page);
      return page;
    };
    const knownDeviceIds = async () =>
      new Set(
        (
          await pool.query<{ id: string }>("select id from device_logins")
        ).rows.map((row) => row.id),
      );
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
    const login = async (page: Page, phoneToken: string, display: string) => {
      await waitFor("landing", () => bodyIncludes(page.cdp, "法律论证工作台"));
      const before = await knownDeviceIds();
      await page.cdp.eval(`document.querySelector(".landing-login").click()`);

      const device = await newDeviceRow(before, "web");
      await api(`/sessions/device/${device.id}/decision`, phoneToken, {
        decision: "approve",
      });
      await waitFor(
        "workspace logged in",
        async () =>
          (await bodyIncludes(page.cdp, "我的文书")) &&
          (await bodyIncludes(page.cdp, display)),
        12000,
      );
    };
    const openDoc = async (page: Page, title: string) => {
      await page.cdp.eval(`(() => {
        const button = document.querySelector('button[aria-label="我的文书"]');
        if (button) button.click();
      })()`);
      await waitFor("library row", () => bodyIncludes(page.cdp, title));
      await page.cdp.eval(`(() => {
        const row = [...document.querySelectorAll(".resource-row.doc-row")].find(
          (item) =>
            item.querySelector(".resource-title strong")?.textContent.trim() ===
            ${JSON.stringify(title)},
        );
        row.querySelector(".resource-title").click();
      })()`);
      await waitFor("editor", () =>
        page.cdp.eval<boolean>(
          `Boolean(document.querySelector(".editor-grid"))`,
        ),
      );
    };
    const waitOwned = async (page: Page) => {
      let last: unknown;
      try {
        await waitFor(
          "editing allowed",
          async () => {
            const state = await page.cdp.eval<{
              banner: string;
              button: boolean;
              disabled: boolean;
              tabs: string;
            }>(`(() => {
              const edit = document.querySelector('button[title="修订原文"]');
              return {
                banner: document.querySelector(".edit-lock-banner")?.textContent || "",
                button: Boolean(edit),
                disabled: Boolean(edit?.disabled),
                tabs: document.querySelector(".main")?.textContent?.slice(0, 80) || "",
              };
            })()`);
            last = state;
            return state.banner === "" && state.button && !state.disabled;
          },
          15000,
        );
      } catch (error) {
        throw new Error(`${String(error)} last=${JSON.stringify(last)}`, {
          cause: error,
        });
      }
    };
    const waitLocked = async (page: Page) => {
      await waitFor(
        "editing locked",
        async () => {
          const state = await page.cdp.eval<{
            banner: string;
            button: boolean;
          }>(`(() => ({
            banner: document.querySelector(".edit-lock-banner")?.textContent || "",
            button: Boolean(document.querySelector('button[title="修订原文"]')),
          }))()`);
          return state.banner.includes("另一个窗口编辑") && !state.button;
        },
        15000,
      );
    };
    const editSource = async (page: Page, marker: string) => {
      await page.cdp.eval(
        `document.querySelector('button[title="修订原文"]').click()`,
      );
      await waitFor("source editable", () =>
        page.cdp.eval<boolean>(
          `Boolean(document.querySelector(".source-editable"))`,
        ),
      );
      await page.cdp.eval(`(() => {
        const el = document.querySelector(".source-editable");
        el.textContent = (el.textContent || "") + ${JSON.stringify(marker)};
        el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ${JSON.stringify(marker)} }));
      })()`);
      assert.ok(
        await clickButton(page.cdp, "应用修订"),
        "apply source revision",
      );
    };
    const waitCloudText = async (
      docId: string,
      marker: string,
      timeout = 12000,
    ) =>
      waitFor(
        "cloud text " + marker,
        async () =>
          (await cloudDoc(docId)).source.text.includes(marker) ? true : null,
        timeout,
      );
    const scenario = async (name: string, run: () => Promise<void>) => {
      console.log("• " + name);
      await run();
      report.scenarios[name] = "passed";
    };

    const doc1 = await makeDoc("多窗口共享文书");
    const doc2 = await makeDoc("响应丢失文书");
    const doc3 = await makeDoc("双页并发甲");
    const doc4 = await makeDoc("双页并发乙");
    const doc5 = await makeDoc("外部修改冲突文书");
    const doc6 = await makeDoc("登出隔离文书");
    const doc7 = await makeDoc("替换写入失败文书");

    // Page A and B are two independent browser tabs of the same account.
    const pageA = await newPage(appUrl + "/");
    await login(pageA, "mp-teacher", "王老师");
    await openDoc(pageA, "多窗口共享文书");
    await waitOwned(pageA);
    const pageB = await newPage(appUrl + "/");
    await login(pageB, "mp-teacher", "王老师");
    await openDoc(pageB, "多窗口共享文书");
    await waitLocked(pageB);
    await capture(pageB, "01-second-tab-locked");

    await scenario(
      "两个独立标签页同一文书只允许一个窗口编辑，另一窗口只读并有明确提示",
      async () => {
        assert.ok(await bodyIncludes(pageB.cdp, "这份文书正在另一个窗口编辑"));
        const attempt = await pageB.cdp.eval<boolean>(`(() => {
          const button = document.querySelector('button[title="修订原文"]');
          return !button || Boolean(button.disabled);
        })()`);
        assert.equal(attempt, true);
        await editSource(pageA, "【A在线】");
        await waitCloudText(doc1.documentId, "【A在线】");
        await waitLocked(pageB);
        assert.ok(
          !(await cloudDoc(doc1.documentId)).source.text.includes("【B"),
          "second tab must not modify the cloud document",
        );
      },
    );

    await scenario(
      "A 断网暂存后关闭，B 不能覆盖 A 的草稿并在接管时恢复同步",
      async () => {
        await setOffline(pageA, true);
        await editSource(pageA, "【A离线】");
        await waitFor(
          "A offline staged",
          () =>
            bodyIncludes(pageA.cdp, "网络已断开，修改已暂存，联网后自动同步"),
          12000,
        );
        const staged = await readPending(pageA, "teacher");
        assert.ok(
          staged.some(
            (record) =>
              record.documentId === doc1.documentId &&
              JSON.stringify(record.latestDocument).includes("【A离线】"),
          ),
          "A latest offline edit must be staged",
        );
        await waitLocked(pageB);
        await capture(pageA, "02-page-a-offline-staged");
        await closePage(pageA);
        await sleep(400);
        assert.ok(
          await clickButton(pageB.cdp, "重新尝试编辑"),
          "retry edit button",
        );
        await waitOwned(pageB);
        await waitCloudText(doc1.documentId, "【A离线】");
        assert.ok(await bodyIncludes(pageB.cdp, "【A离线】"));
        const remaining = await readPending(pageB, "teacher");
        assert.ok(
          !remaining.some((record) => record.documentId === doc1.documentId),
        );
        await editSource(pageB, "【B接手】");
        await waitCloudText(doc1.documentId, "【B接手】");
        const text = (await cloudDoc(doc1.documentId)).source.text;
        assert.ok(text.includes("【A在线】") && text.includes("【A离线】"));
      },
    );

    let pageC!: Page;
    await scenario(
      "保存响应丢失后继续编辑，崩溃关闭与重新打开可靠恢复且不重复提交",
      async () => {
        await openDoc(pageB, "响应丢失文书");
        await waitOwned(pageB);
        let entered!: () => void;
        let release!: () => void;
        const enteredPromise = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let drop = true;
        holdNextSave = {
          promise: gate,
          entered,
          drop: () => drop,
        };
        await editSource(pageB, "【响应丢失首稿】");
        await Promise.race([
          enteredPromise,
          sleep(8000).then(() => {
            throw new Error("held save request did not arrive");
          }),
        ]);
        await editSource(pageB, "【保存中继续】");
        release();
        drop = true;
        await waitFor(
          "B response lost staged",
          () =>
            bodyIncludes(pageB.cdp, "网络已断开，修改已暂存，联网后自动同步"),
          12000,
        );
        const pending = await readPending(pageB, "teacher");
        const record = pending.find(
          (item) => item.documentId === doc2.documentId,
        );
        assert.ok(record, "response-lost buffer missing");
        assert.ok(JSON.stringify(record.document).includes("【响应丢失首稿】"));
        assert.ok(
          JSON.stringify(record.latestDocument).includes("【保存中继续】"),
        );
        const committed = (await cloudDoc(doc2.documentId)).source.text;
        assert.ok(committed.includes("【响应丢失首稿】"));
        assert.ok(!committed.includes("【保存中继续】"));
        await closePage(pageB);
        await sleep(400);
        blockApi = false;
        pageC = await newPage(appUrl + "/");
        await login(pageC, "mp-teacher", "王老师");
        await waitCloudText(doc2.documentId, "【保存中继续】", 15000);
        const finalDoc = await cloudDoc(doc2.documentId);
        assert.ok(
          finalDoc.source.text.includes("【响应丢失首稿】") &&
            finalDoc.source.text.includes("【保存中继续】"),
        );
        const documentState = await api(
          `/documents/${doc2.documentId}`,
          "mp-teacher",
        );
        assert.equal(documentState.history.length, 3);
        await waitFor(
          "response-lost pending cleared",
          async () =>
            !(await readPending(pageC, "teacher")).some(
              (item) => item.documentId === doc2.documentId,
            ),
          8000,
        );
        await openDoc(pageC, "响应丢失文书");
        await waitOwned(pageC);
        assert.ok(await bodyIncludes(pageC.cdp, "【保存中继续】"));
        await capture(pageC, "03-recovered-after-crash");
        // Page C stays as the online teacher window for later scenarios.
      },
    );

    const pageD = await newPage(appUrl + "/");
    await login(pageD, "mp-teacher", "王老师");

    await scenario(
      "同一账号两个页面分别离线编辑不同文书，同时恢复只补存一次且互不删除",
      async () => {
        await openDoc(pageC, "双页并发甲");
        await waitOwned(pageC);
        await openDoc(pageD, "双页并发乙");
        await waitOwned(pageD);
        await setOffline(pageC, true);
        await setOffline(pageD, true);
        await editSource(pageC, "【甲离线】");
        await editSource(pageD, "【乙离线】");
        await waitFor(
          "both pages staged",
          () => bodyIncludes(pageC.cdp, "联网后自动同步"),
          12000,
        );
        await waitFor(
          "page D staged",
          () => bodyIncludes(pageD.cdp, "联网后自动同步"),
          12000,
        );
        const shared = await readPending(pageC, "teacher");
        assert.ok(
          shared.some((item) => item.documentId === doc3.documentId) &&
            shared.some((item) => item.documentId === doc4.documentId),
        );
        await Promise.all([setOffline(pageC, false), setOffline(pageD, false)]);
        await waitCloudText(doc3.documentId, "【甲离线】", 15000);
        await waitCloudText(doc4.documentId, "【乙离线】", 15000);
        const state3 = await api(`/documents/${doc3.documentId}`, "mp-teacher");
        const state4 = await api(`/documents/${doc4.documentId}`, "mp-teacher");
        assert.equal(state3.history.length, 2);
        assert.equal(state4.history.length, 2);
        await waitFor(
          "pending cleared after simultaneous restore",
          async () => {
            const after = await readPending(pageC, "teacher");
            return !after.some(
              (item) =>
                item.documentId === doc3.documentId ||
                item.documentId === doc4.documentId,
            );
          },
          8000,
        );
        await waitOwned(pageC);
        await waitOwned(pageD);
        await capture(pageC, "04-both-online-restored");
      },
    );

    await scenario(
      "外部修改与本地旧版本草稿冲突时保留双方成果并要求显式核对",
      async () => {
        await openDoc(pageC, "外部修改冲突文书");
        await waitOwned(pageC);
        await setOffline(pageC, true);
        await editSource(pageC, "【本地未确认】");
        await waitFor(
          "conflict draft staged",
          async () =>
            (await readPending(pageC, "teacher")).some(
              (item) =>
                item.documentId === doc5.documentId &&
                JSON.stringify(item.latestDocument).includes("【本地未确认】"),
            ),
          12000,
        );
        const current = await cloudDoc(doc5.documentId);
        const externalSave = await api(
          `/documents/${doc5.documentId}/versions`,
          "mp-teacher",
          {
            operationId: "external-edit-1",
            expectedHead: current.versionId,
            document: {
              ...(await api(`/documents/${doc5.documentId}`, "mp-teacher"))
                .document,
              metadata: {
                ...labor.metadata,
                title: "外部修改冲突文书·外部更新",
              },
              layout: { p101: [9, 9] },
            },
          },
        );
        await setOffline(pageC, false);
        await waitFor(
          "conflict surfaced",
          () =>
            bodyIncludes(
              pageC.cdp,
              "云端已有较新版本，当前界面保留尚未保存的修改",
            ),
          15000,
        );
        const external = await cloudDoc(doc5.documentId);
        assert.ok(!external.source.text.includes("【本地未确认】"));
        assert.equal(external.versionId, externalSave.versionId);
        assert.ok(
          JSON.stringify(
            (await api(`/documents/${doc5.documentId}`, "mp-teacher")).document
              .metadata,
          ).includes("外部更新"),
        );
        const preserved = await readPending(pageC, "teacher");
        assert.ok(
          preserved.some(
            (item) =>
              item.documentId === doc5.documentId &&
              JSON.stringify(item.latestDocument).includes("【本地未确认】"),
          ),
        );
        await capture(pageC, "05-conflict-preserved");
        assert.ok(await clickButton(pageC.cdp, "载入云端最新版本"));
        await waitFor(
          "conflict resolved by reload",
          async () => !(await bodyIncludes(pageC.cdp, "云端已有较新版本")),
        );
        assert.ok(await bodyIncludes(pageC.cdp, "外部修改冲突文书·外部更新"));
        await waitFor(
          "conflict pending cleared",
          async () =>
            !(await readPending(pageC, "teacher")).some(
              (item) => item.documentId === doc5.documentId,
            ),
          8000,
        );
        assert.ok(
          !(await cloudDoc(doc5.documentId)).source.text.includes(
            "【本地未确认】",
          ),
        );
      },
    );

    await scenario(
      "页面退出和切换账号不清除另一页面未同步编辑，授权与缓存按账号隔离",
      async () => {
        await openDoc(pageD, "登出隔离文书");
        await waitOwned(pageD);
        await setOffline(pageD, true);
        await editSource(pageD, "【B未同步】");
        await waitFor(
          "D staged",
          () => bodyIncludes(pageD.cdp, "联网后自动同步"),
          12000,
        );
        assert.ok(
          (await readPending(pageD, "teacher")).some(
            (item) => item.documentId === doc6.documentId,
          ),
        );
        // Page C (same account) logs out; page D keeps its unsynced buffer.
        await pageC.cdp.eval(`document.querySelector(".side-profile").click()`);
        await waitFor("profile logout", () =>
          bodyIncludes(pageC.cdp, "退出登录"),
        );
        assert.ok(await clickButton(pageC.cdp, "退出登录"));
        await waitFor("logged out", () =>
          bodyIncludes(pageC.cdp, "微信扫码登录"),
        );
        assert.ok(
          (await readPending(pageD, "teacher")).some(
            (item) => item.documentId === doc6.documentId,
          ),
          "page C logout must not clear page D's pending record",
        );
        assert.ok(
          await pageD.cdp.eval<boolean>(
            `Boolean(document.querySelector(".editor-grid"))`,
          ),
        );
        // Switch page C to another account while D still has teacher work.
        await login(pageC, "mp-other", "李同学");
        await waitFor("other library", () =>
          bodyIncludes(pageC.cdp, "我的文书"),
        );
        assert.ok(!(await bodyIncludes(pageC.cdp, "登出隔离文书")));
        assert.ok(!(await bodyIncludes(pageC.cdp, "多窗口共享文书")));
        assert.ok(
          (await readPending(pageC, "teacher")).some(
            (item) => item.documentId === doc6.documentId,
          ),
        );
        await setOffline(pageD, false);
        await waitCloudText(doc6.documentId, "【B未同步】", 15000);
        await waitFor(
          "D pending cleared",
          async () =>
            !(await readPending(pageD, "teacher")).some(
              (item) => item.documentId === doc6.documentId,
            ),
          8000,
        );
        assert.ok(await bodyIncludes(pageD.cdp, "王老师"));
      },
    );

    await scenario(
      "暂存替换写入失败时保留旧记录，崩溃重开后恢复最新编辑且不重复提交",
      async () => {
        const pageE = await newPage(appUrl + "/");
        await login(pageE, "mp-teacher", "王老师");
        await openDoc(pageE, "替换写入失败文书");
        await waitOwned(pageE);
        await setOffline(pageE, true);
        await editSource(pageE, "【替换A】");
        await waitFor(
          "replace A staged offline",
          () =>
            bodyIncludes(pageE.cdp, "网络已断开，修改已暂存，联网后自动同步"),
          12000,
        );
        const first = (await readPending(pageE, "teacher")).find(
          (item) => item.documentId === doc7.documentId,
        );
        assert.ok(first, "first staged record missing");
        const opA = first.operationId;
        assert.ok(JSON.stringify(first.document).includes("【替换A】"));
        await editSource(pageE, "【替换B】");
        await waitFor(
          "replace B staged as latest",
          async () => {
            const record = (await readPending(pageE, "teacher")).find(
              (item) => item.documentId === doc7.documentId,
            );
            return Boolean(
              record &&
              JSON.stringify(record.latestDocument).includes("【替换B】"),
            );
          },
          12000,
        );
        // Fail the next IndexedDB put that would write a new operation record
        // for this document, simulating a storage failure during replacement.
        await pageE.cdp.eval(`(() => {
          const original = IDBObjectStore.prototype.put;
          IDBObjectStore.prototype.put = function (value, ...rest) {
            const record = value && value.record;
            if (
              record &&
              record.documentId === ${JSON.stringify(doc7.documentId)} &&
              record.operationId !== ${JSON.stringify(opA)}
            )
              throw new DOMException("injected quota failure", "QuotaExceededError");
            return original.apply(this, [value, ...rest]);
          };
        })()`);
        await setOffline(pageE, false);
        await waitFor(
          "replace write failure surfaced",
          () => bodyIncludes(pageE.cdp, "修改未保存"),
          15000,
        );
        const afterA = await cloudDoc(doc7.documentId);
        assert.ok(afterA.source.text.includes("【替换A】"));
        assert.ok(!afterA.source.text.includes("【替换B】"));
        assert.equal(
          (await api(`/documents/${doc7.documentId}`, "mp-teacher")).history
            .length,
          2,
        );
        const preserved = (await readPending(pageE, "teacher")).find(
          (item) => item.documentId === doc7.documentId,
        );
        assert.ok(preserved, "previous record must survive failed replace");
        assert.equal(preserved.operationId, opA);
        assert.ok(JSON.stringify(preserved.document).includes("【替换A】"));
        assert.ok(
          JSON.stringify(preserved.latestDocument).includes("【替换B】"),
        );
        await capture(pageE, "06-replace-write-failed");
        await closePage(pageE);
        await sleep(500);
        const pageF = await newPage(appUrl + "/");
        await login(pageF, "mp-teacher", "王老师");
        await waitCloudText(doc7.documentId, "【替换B】", 20000);
        const finalText = (await cloudDoc(doc7.documentId)).source.text;
        assert.ok(
          finalText.includes("【替换A】") && finalText.includes("【替换B】"),
        );
        assert.equal(
          (await api(`/documents/${doc7.documentId}`, "mp-teacher")).history
            .length,
          3,
        );
        await waitFor(
          "replace pending cleared after reopen",
          async () =>
            !(await readPending(pageF, "teacher")).some(
              (item) => item.documentId === doc7.documentId,
            ),
          12000,
        );
        await openDoc(pageF, "替换写入失败文书");
        await waitOwned(pageF);
        assert.ok(await bodyIncludes(pageF.cdp, "【替换B】"));
        await capture(pageF, "07-recovered-from-replace-failure");
        await closePage(pageF);
      },
    );

    await writeFile(
      resolve(screenshots, "report.json"),
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          chrome: chromePath,
          url: appUrl,
          scenarios: report.scenarios,
        },
        null,
        2,
      ) + "\n",
    );
    console.log("全部通过：真实浏览器多标签页验收");
  } finally {
    for (const page of pages) {
      try {
        page.cdp.close();
      } catch {
        /* ignore */
      }
    }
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
