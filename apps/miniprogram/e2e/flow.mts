import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import net from "node:net";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import automator from "miniprogram-automator";

type MiniProgram = Awaited<ReturnType<typeof automator.launch>>;
type Page = NonNullable<Awaited<ReturnType<MiniProgram["currentPage"]>>>;
type Element = NonNullable<Awaited<ReturnType<Page["$"]>>>;
type Data = Record<string, unknown>;

const root = fileURLToPath(new URL("../../..", import.meta.url));
const projectPath = resolve(root, "apps/miniprogram");
const mockPath = resolve(root, "scripts/mock.mts");
const shotsDir = resolve(root, "tmp/miniprogram-e2e");
const cliPath =
  process.env.WX_DEVTOOLS_CLI ??
  "C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat";
const mockHost = "127.0.0.1";
const mockPort = 4310;
const autoPort = 9420;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function withTimeout<T>(
  label: string,
  promise: Promise<T>,
  ms = 15000,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} 超时`)), ms),
    ),
  ]);
}

function fail(message: string): never {
  throw new Error(message);
}

function equal(actual: unknown, expected: unknown, label: string) {
  if (actual !== expected) {
    fail(
      `${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`,
    );
  }
}

function includes(actual: unknown, piece: string, label: string) {
  if (typeof actual !== "string" || !actual.includes(piece)) {
    fail(
      `${label}：期望包含 ${JSON.stringify(piece)}，实际 ${JSON.stringify(actual)}`,
    );
  }
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((open) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      open(true);
    });
    socket.once("error", () => open(false));
  });
}

async function startMock(): Promise<ChildProcess> {
  if (await portOpen(mockPort)) {
    fail(`${mockHost}:${mockPort} 已被占用，请先停止本机正在运行的 mock`);
  }
  const child = spawn(process.execPath, [mockPath], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  await new Promise<void>((ready, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Mock 启动超时：${output}`)),
      10000,
    );
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("ARG Mock")) {
        clearTimeout(timer);
        ready();
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Mock 提前退出（${String(code)}）：${output}`));
    });
  });
  return child;
}

function runCli(
  args: string,
): Promise<{ code: number | null; output: string }> {
  return new Promise((done, reject) => {
    // Node 24 在 Windows 上不能直接 spawn .bat，经 cmd 并把工作目录切到 CLI 目录
    const cli = spawn(
      process.env.ComSpec ?? "cmd.exe",
      ["/d", "/s", "/c", `${basename(cliPath)} ${args}`],
      {
        cwd: dirname(cliPath),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let output = "";
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
    };
    cli.stdout?.on("data", collect);
    cli.stderr?.on("data", collect);
    const timer = setTimeout(() => {
      cli.kill();
      reject(new Error(`CLI 执行超时：${output.trim()}`));
    }, 90000);
    cli.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    cli.once("exit", (code) => {
      clearTimeout(timer);
      done({ code, output });
    });
  });
}

async function launchAutomation(): Promise<MiniProgram> {
  const wsEndpoint = `ws://127.0.0.1:${autoPort}`;
  if (!existsSync(cliPath)) {
    fail(`找不到开发者工具 CLI：${cliPath}，可用 WX_DEVTOOLS_CLI 指定`);
  }
  if (await portOpen(autoPort)) {
    // 复用的旧自动化会话会丢失点击或路由调用，先关闭再重新启动
    await runCli("quit").catch(() => undefined);
    const deadline = Date.now() + 15000;
    while ((await portOpen(autoPort)) && Date.now() < deadline) {
      await sleep(300);
    }
    if (await portOpen(autoPort)) {
      fail(`端口 ${autoPort} 仍被占用，请手动完全退出微信开发者工具后重试`);
    }
  }
  const { code, output } = await runCli(
    `auto --project "${projectPath}" --auto-port ${autoPort}`,
  );
  if (code !== 0) {
    fail(`开发者工具自动化启动失败：${output.trim() || "无输出"}`);
  }
  const deadline = Date.now() + 15000;
  while (!(await portOpen(autoPort))) {
    if (Date.now() >= deadline) {
      fail(`等待开发者工具自动化端口 ${autoPort} 超时`);
    }
    await sleep(300);
  }
  await sleep(5000);
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      return await withTimeout(
        "连接开发者工具",
        automator.connect({ wsEndpoint }),
        20000,
      );
    } catch (error) {
      lastError = error;
      await sleep(2000);
    }
  }
  const message =
    lastError instanceof Error ? lastError.message : String(lastError);
  return fail(
    `连接开发者工具自动化失败（可尝试完全关闭微信开发者工具后重试）：${message}`,
  );
}

async function waitForData(
  page: Page,
  label: string,
  done: (data: Data) => boolean,
  timeout = 8000,
): Promise<Data> {
  const deadline = Date.now() + timeout;
  let last: Data = {};
  while (Date.now() < deadline) {
    try {
      last = (await withTimeout("page.data", page.data(), 5000)) as Data;
      if (done(last)) return last;
    } catch {
      // 页面切换或 setData 进行中，稍后重试
    }
    await sleep(200);
  }
  return fail(`${label}：等待超时，当前数据 ${JSON.stringify(last)}`);
}

async function waitForRoute(
  miniProgram: MiniProgram,
  route: string,
  timeout = 10000,
): Promise<Page> {
  const deadline = Date.now() + timeout;
  let current = "";
  while (Date.now() < deadline) {
    try {
      const page = await withTimeout(
        "currentPage",
        miniProgram.currentPage(),
        5000,
      );
      current = page?.path ?? "";
      if (page && page.path === route) return page;
    } catch {
      // 路由切换中
    }
    await sleep(200);
  }
  return fail(`等待页面 ${route} 超时，当前页面 ${current || "未知"}`);
}

async function relaunch(miniProgram: MiniProgram, url: string) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await withTimeout("reLaunch", miniProgram.reLaunch(url), 20000);
      return;
    } catch (error) {
      // 自动化里路由调用偶尔超时或未执行，重试直到生效
      const timeout =
        error instanceof Error && error.message.includes("timeout");
      if (!timeout || attempt >= 3) throw error;
      await sleep(500);
    }
  }
}

async function open(
  miniProgram: MiniProgram,
  url: string,
  route: string,
  timeout = 15000,
): Promise<Page> {
  return relaunchToRoute(miniProgram, url, route, timeout);
}

async function relaunchToRoute(
  miniProgram: MiniProgram,
  url: string,
  route: string,
  timeout = 8000,
): Promise<Page> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await relaunch(miniProgram, url);
      return await waitForRoute(miniProgram, route, timeout);
    } catch (error) {
      lastError = error;
      await sleep(500);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`未进入页面 ${route}`);
}

async function tap(page: Page, selector: string, index: number, label: string) {
  const elements = (await withTimeout(
    "page.$$",
    page.$$(selector),
  )) as Element[];
  const element = elements[index];
  if (!element) fail(`${label}：找不到元素 ${selector}[${index}]`);
  await withTimeout(`点击 ${label}`, element.tap());
}

async function tapToRoute(
  miniProgram: MiniProgram,
  page: Page,
  selector: string,
  index: number,
  label: string,
  route: string,
): Promise<Page> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const current = await withTimeout(
      "currentPage",
      miniProgram.currentPage(),
    ).catch(() => null);
    if (current?.path === route) return current;
    try {
      await tap(current ?? page, selector, index, label);
      return await waitForRoute(miniProgram, route, 6000);
    } catch (error) {
      lastError = error;
      await sleep(500);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`${label}：未进入 ${route}`);
}

async function textOf(page: Page, selector: string, label: string) {
  const element = await withTimeout("page.$", page.$(selector));
  if (!element) fail(`${label}：找不到元素 ${selector}`);
  return (await withTimeout("element.text", element.text())).trim();
}

let shotsEnabled = true;

async function screenshot(miniProgram: MiniProgram, name: string) {
  if (!shotsEnabled) return;
  try {
    await sleep(400);
    await Promise.race([
      miniProgram.screenshot({ path: resolve(shotsDir, name + ".png") }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("截图超时")), 8000),
      ),
    ]);
  } catch {
    shotsEnabled = false;
    console.warn("! 当前开发者工具自动化不支持截图，跳过后续截图");
  }
}

async function main() {
  await mkdir(shotsDir, { recursive: true });
  console.log(`开发者工具 CLI：${cliPath}`);
  console.log(`截图输出：${shotsDir}`);
  const mock = await startMock();
  let miniProgram: MiniProgram | null = null;
  let passed = 0;
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${name}：${message}`, { cause: error });
    }
    passed += 1;
    console.log(`✔ ${name}`);
  };
  try {
    miniProgram = await launchAutomation();
    const mp = miniProgram;

    const index = await open(
      mp,
      "/pages/index/index",
      "pages/index/index",
      40000,
    );
    await step(
      "欢迎页显示 Mock 身份、服务地址、1 条未读与待接受邀请",
      async () => {
        const data = await waitForData(
          index,
          "欢迎页身份",
          (d) =>
            typeof d.identity === "string" &&
            d.identity.includes("demo-student") &&
            Array.isArray(d.invitations) &&
            d.invitations.length === 1,
        );
        equal(
          data.identity,
          "学生（demo-student） · 本机模拟身份，不是正式登录",
          "身份文案",
        );
        equal(data.envLabel, "本机 Mock（仅开发者工具可用）", "服务地址文案");
        equal(data.needsLogin, false, "Mock 模式不需要登录");
        equal(data.unread, 1, "接受前未读通知数");
        const invitations = data.invitations as Data[];
        const pending = invitations[0];
        if (!pending) fail("欢迎页缺少待接受邀请");
        equal(pending.id, "demo", "待接受邀请标识");
        equal(pending.title, "劳务合同案练习", "待接受邀请任务名");
        equal(
          pending.description,
          "学生 · 标注 · 邀请方 demo-teacher",
          "待接受邀请描述",
        );
        equal(
          await textOf(index, ".page-title", "欢迎页标题"),
          "ARG 论证标注",
          "欢迎页标题",
        );
        await screenshot(mp, "01-welcome");
      },
    );

    const invitation = await tapToRoute(
      mp,
      index,
      ".t-cell",
      0,
      "待接受邀请",
      "pages/invitation/index",
    );
    await step("邀请页显示待确认任务的邀请方、职责、阶段与截止", async () => {
      const data = await waitForData(
        invitation,
        "邀请详情",
        (d) => d.state === "ready",
      );
      const view = data.view as Data;
      equal(view.title, "劳务合同案练习", "任务名");
      equal(view.statusText, "待确认", "邀请状态");
      equal(view.inviter, "demo-teacher", "邀请方");
      equal(view.role, "学生", "职责");
      equal(view.stage, "标注", "当前阶段");
      equal(view.deadline, "未设置（由发起人手动结束）", "截止时间");
      equal(
        await textOf(invitation, ".page-title", "邀请页标题"),
        "劳务合同案练习",
        "邀请页标题",
      );
      equal(
        await textOf(invitation, ".t-button", "接受按钮"),
        "确认接受任务",
        "接受按钮文案",
      );
      equal(view.closed, false, "是否结束");
      await screenshot(mp, "02-invitation-pending");
    });

    await step("点击“确认接受任务”后显示已接受和分派 a1", async () => {
      await tap(invitation, ".t-button", 0, "确认接受任务");
      const data = await waitForData(
        invitation,
        "接受结果",
        (d) => d.state === "accepted",
        12000,
      );
      equal(data.assignmentId, "a1", "分派标识");
      equal((data.view as Data).statusText, "已接受", "接受后状态");
      await screenshot(mp, "03-invitation-accepted");
    });

    let progress!: Page;
    await step("点击“查看任务进度”进入进度页", async () => {
      progress = await tapToRoute(
        mp,
        invitation,
        ".t-button",
        0,
        "查看任务进度",
        "pages/assignment/index",
      );
    });
    await step("进度页显示阶段、当前版本与未提交状态", async () => {
      const data = await waitForData(
        progress,
        "任务进度",
        (d) => d.state === "ready",
      );
      const view = data.progress as Data;
      equal(view.title, "劳务合同案练习", "任务名");
      equal(view.inviter, "demo-teacher", "邀请方");
      equal(view.role, "学生", "职责");
      equal(view.stage, "标注", "当前阶段");
      equal(view.closed, false, "是否结束");
      equal(view.versionId, "ver-07", "当前版本");
      equal(view.submission, "未提交", "交付状态");
      equal(view.deadline, "未设置（由发起人手动结束）", "截止时间");
      await screenshot(mp, "04-assignment-progress");
    });

    await step("重复打开同一邀请直接显示已接受", async () => {
      const again = await open(
        mp,
        "/pages/invitation/index?id=demo",
        "pages/invitation/index",
      );
      const data = await waitForData(
        again,
        "重复打开邀请",
        (d) => d.state === "accepted",
      );
      equal((data.view as Data).statusText, "已接受", "重复打开状态");
    });

    const list = await open(
      mp,
      "/pages/assignments/index",
      "pages/assignments/index",
    );
    await step("任务列表显示新分派及演示任务的状态", async () => {
      const data = await waitForData(
        list,
        "任务列表",
        (d) => d.state === "ready",
      );
      const items = data.items as Data[];
      equal(items.length, 3, "分派数量");
      const [item, review, graph] = items;
      if (!item || !review || !graph) fail("任务列表缺少分派条目");
      equal(item.title, "劳务合同案练习", "列表任务名");
      equal(
        item.description,
        "学生 · 标注 · 邀请方 demo-teacher · 分派 a1",
        "列表描述",
      );
      equal(review.title, "劳务合同案复核", "复核任务名");
      equal(
        review.description,
        "复核者 · 复核 · 邀请方 demo-teacher · 分派 a2",
        "复核任务描述",
      );
      equal(graph.title, "劳务合同案论证图", "论证图任务名");
      equal(
        graph.description,
        "标注者 · 论证图 · 邀请方 demo-reviewer · 分派 a3 · 已结束",
        "论证图任务描述",
      );
      await screenshot(mp, "05-assignments");
    });

    await step("点击任务条目进入进度页", async () => {
      const page = await tapToRoute(
        mp,
        list,
        ".t-cell",
        0,
        "任务条目",
        "pages/assignment/index",
      );
      const data = await waitForData(
        page,
        "列表进入的进度页",
        (d) => d.state === "ready",
      );
      equal((data.progress as Data).title, "劳务合同案练习", "进度页任务名");
      await screenshot(mp, "06-assignment-from-list");
    });

    const welcome = await open(mp, "/pages/index/index", "pages/index/index");
    await step("接受后欢迎页显示 2 条未读通知且邀请已消失", async () => {
      const data = await waitForData(
        welcome,
        "欢迎页未读数",
        (d) =>
          d.unread === 2 &&
          Array.isArray(d.invitations) &&
          d.invitations.length === 0,
      );
      equal(data.unread, 2, "接受后未读通知数");
      equal((data.invitations as Data[]).length, 0, "接受后待接受邀请数量");
      equal(
        data.identity,
        "学生（demo-student） · 本机模拟身份，不是正式登录",
        "身份文案",
      );
      await screenshot(mp, "07-welcome-unread");
    });

    let notices!: Page;
    await step("点击“站内通知”按钮进入通知列表", async () => {
      notices = await tapToRoute(
        mp,
        welcome,
        ".t-button",
        1,
        "站内通知",
        "pages/notifications/index",
      );
    });
    await step("通知列表显示新任务及演示通知", async () => {
      const data = await waitForData(
        notices,
        "通知列表",
        (d) => d.state === "ready",
      );
      const items = data.items as Data[];
      equal(items.length, 3, "通知数量");
      const [notice, review, graph] = items;
      if (!notice || !review || !graph) fail("通知列表缺少通知条目");
      equal(notice.title, "新任务", "通知标题");
      equal(notice.read, false, "通知未读");
      equal(notice.assignmentId, "a1", "通知关联分派");
      includes(notice.description, "任务 t1 · ", "通知描述");
      equal(review.title, "可复核", "演示通知标题");
      equal(review.read, false, "演示通知未读");
      equal(review.assignmentId, "a2", "演示通知关联分派");
      includes(review.description, "任务 t2 · ", "演示通知描述");
      equal(graph.title, "已结束", "已读通知标题");
      equal(graph.read, true, "已读通知状态");
      equal(graph.assignmentId, "a3", "已读通知关联分派");
      includes(graph.description, "任务 t3 · ", "已读通知描述");
      await screenshot(mp, "08-notifications-unread");
    });

    await step("点击通知标记已读并进入任务进度", async () => {
      const page = await tapToRoute(
        mp,
        notices,
        ".t-cell",
        0,
        "通知条目",
        "pages/assignment/index",
      );
      const data = await waitForData(
        page,
        "通知打开的进度页",
        (d) => d.state === "ready",
      );
      equal((data.progress as Data).title, "劳务合同案练习", "通知打开的标题");
      await screenshot(mp, "09-assignment-from-notification");
    });

    const noticesRead = await open(
      mp,
      "/pages/notifications/index",
      "pages/notifications/index",
    );
    await step("重新进入通知列表显示已读", async () => {
      const data = await waitForData(
        noticesRead,
        "已读通知列表",
        (d) => d.state === "ready",
      );
      const items = data.items as Data[];
      equal(items.length, 3, "通知数量");
      equal(items[0]?.read, true, "通知已读");
      equal(items[1]?.read, false, "演示通知仍未读");
      await screenshot(mp, "10-notifications-read");
    });

    await step("订阅消息落地页按 ?notice=n1 打开任务进度", async () => {
      const page = await relaunchToRoute(
        mp,
        "/pages/index/index?notice=n1",
        "pages/assignment/index",
      );
      const data = await waitForData(
        page,
        "通知落地进度页",
        (d) => d.state === "ready",
      );
      equal((data.progress as Data).title, "劳务合同案练习", "落地页任务名");
    });

    await step("失效通知给出提示且停留在欢迎页", async () => {
      const page = await open(
        mp,
        "/pages/index/index?notice=missing",
        "pages/index/index",
      );
      const data = await waitForData(
        page,
        "失效通知提示",
        (d) => typeof d.noticeHint === "string" && d.noticeHint.length > 0,
      );
      includes(data.noticeHint, "已失效", "失效通知提示");
      await screenshot(mp, "11-notice-invalid");
    });

    await step("已失效邀请显示失效说明", async () => {
      const page = await open(
        mp,
        "/pages/invitation/index?id=expired",
        "pages/invitation/index",
      );
      const data = await waitForData(
        page,
        "失效邀请",
        (d) => d.state === "failed",
      );
      equal(data.errorText, "这份邀请已失效，无法接受。", "失效邀请文案");
      await screenshot(mp, "12-invitation-expired");
    });
  } finally {
    if (miniProgram) await miniProgram.close().catch(() => undefined);
    mock.kill();
  }
  console.log(`全部通过：${passed} 项开发者工具界面流程`);
}

main().catch((error: unknown) => {
  console.error(
    "✘ " + (error instanceof Error ? error.message : String(error)),
  );
  process.exit(1);
});
