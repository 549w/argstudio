// Real-browser smoke test for the local demo environment: opens each role in
// its own tab in one Chrome profile, verifies shared isolated data and checks
// that other roles' tasks do not leak across tabs. Requires the demo server
// running on 127.0.0.1:4320.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const demoBase = process.env.ARG_DEMO_BASE || "http://127.0.0.1:4320";
const chromePath =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function waitFor<T>(
  label: string,
  probe: () =>
    Promise<T | null | undefined | false> | T | null | undefined | false,
  timeout = 15000,
) {
  const deadline = Date.now() + timeout;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(150);
  }
  throw new Error(
    `Timed out waiting for ${label}${last ? `: ${String(last)}` : ""}`,
  );
}

type CdpResponse = {
  id?: number;
  result?: {
    result?: { value?: unknown };
    exceptionDetails?: { exception?: { description?: string } };
  };
  error?: { message: string };
};

class Tab {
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
    return new Promise<void>((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) return resolve();
      this.ws.addEventListener("open", () => resolve(), { once: true });
      this.ws.addEventListener("error", () => reject(new Error("CDP error")), {
        once: true,
      });
    });
  }
  send(method: string, params: Record<string, unknown> = {}) {
    const id = ++this.nextId;
    return new Promise<NonNullable<CdpResponse["result"]>>(
      (resolve, reject) => {
        this.pending.set(id, (response) => {
          if (response.error) reject(new Error(response.error.message));
          else resolve(response.result ?? {});
        });
        this.ws.send(JSON.stringify({ id, method, params }));
      },
    );
  }
  async eval<T>(expression: string): Promise<T> {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw new Error(
        "evaluate failed: " +
          (result.exceptionDetails.exception?.description ?? ""),
      );
    return result.result?.value as T;
  }
}

let chrome: ChildProcess | undefined;
let profileDir = "";
const tabs: Tab[] = [];
try {
  profileDir = await mkdtemp(join(tmpdir(), "arg-demo-chrome-"));
  const debugPort = 9339;
  chrome = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      "--window-size=1280,800",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const debugBase = `http://127.0.0.1:${debugPort}`;
  await waitFor("chrome devtools", async () => {
    const res = await fetch(debugBase + "/json/version");
    return res.ok;
  });
  const expectations: Array<{
    role: string;
    includes: string[];
    excludes: string[];
  }> = [
    {
      role: "creator",
      includes: ["陈老师", "民事裁判说理结构研究", "买卖合同裁判说理定稿研究"],
      excludes: ["合同法课堂练习"],
    },
    {
      role: "reviewer",
      includes: ["赵老师", "劳动合同纠纷论证标注研究", "民事裁判说理结构研究"],
      excludes: ["合同法课堂练习"],
    },
    {
      role: "teacher",
      includes: ["王老师", "合同法课堂练习"],
      excludes: ["民事裁判说理结构研究"],
    },
    {
      role: "student",
      includes: ["李同学", "合同法课堂练习"],
      excludes: ["民事裁判说理结构研究"],
    },
    {
      role: "annotator",
      includes: ["周同学", "合同法课堂练习", "民事裁判说理结构研究"],
      excludes: ["房屋租赁合同纠纷判决书"],
    },
    {
      role: "personal",
      includes: ["吴同学", "房屋租赁合同纠纷判决书", "买卖合同纠纷判决书"],
      excludes: ["合同法课堂练习", "民事裁判说理结构研究"],
    },
  ];
  const opened: Array<{ role: string; tab: Tab }> = [];
  for (const expect of expectations) {
    const target = await fetch(
      `${debugBase}/json/new?${encodeURIComponent(`${demoBase}/demo-login.html?role=${expect.role}`)}`,
      { method: "PUT" },
    ).then((res) => res.json());
    const tab = new Tab(target.webSocketDebuggerUrl);
    await tab.ready();
    tabs.push(tab);
    opened.push({ role: expect.role, tab });
  }
  // Verify all tabs simultaneously while they stay open (sessionStorage is
  // per-tab, so each role keeps its own identity).
  for (const { role, tab } of opened) {
    const expect = expectations.find((item) => item.role === role)!;
    const text = await waitFor(role + " page", async () => {
      const body = await tab.eval<string>("document.body.innerText");
      return expect.includes.every((needle) => body.includes(needle))
        ? body
        : null;
    });
    for (const excluded of expect.excludes)
      assert.ok(!text.includes(excluded), `${role} should not see ${excluded}`);
    console.log(`✓ ${role} 页面真实渲染，未看到其他身份任务`);
  }
  // Switching role in one tab to another role updates only that tab.
  const studentTab = opened.find((item) => item.role === "student")!.tab;
  await studentTab.eval(
    `location.href = ${JSON.stringify(`${demoBase}/demo-login.html?role=personal`)}`,
  );
  const personalText = await waitFor(
    "student tab switched to personal",
    async () => {
      const body = await studentTab.eval<string>("document.body.innerText");
      return body.includes("吴同学") && body.includes("房屋租赁合同纠纷判决书")
        ? body
        : null;
    },
  );
  assert.ok(!personalText.includes("合同法课堂练习"));
  const reviewerText = await opened
    .find((item) => item.role === "reviewer")!
    .tab.eval<string>("document.body.innerText");
  assert.ok(reviewerText.includes("赵老师"));
  assert.ok(!reviewerText.includes("吴同学"));
  console.log("✓ 同浏览器多标签页身份隔离与单标签切换正常");
  console.log("演示环境浏览器冒烟检查全部通过");
} finally {
  for (const tab of tabs) tab.ws.close();
  chrome?.kill("SIGTERM");
  if (profileDir)
    await rm(profileDir, { recursive: true, force: true }).catch(
      () => undefined,
    );
}
