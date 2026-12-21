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
  (process.platform === "darwin"
    ? "/Applications/wechatwebdevtools.app/Contents/MacOS/cli"
    : "C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat");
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
    env: {
      ...process.env,
      MOCK_MANAGER: "1",
      MOCK_TEMPLATE_ID: "mock-template-28327",
      MOCK_TEMPLATE_FIELD: "thing1",
      MOCK_DUE: "1",
    },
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
  args: string[],
): Promise<{ code: number | null; output: string }> {
  return new Promise((done, reject) => {
    // Node 24 在 Windows 上不能直接 spawn .bat，经 cmd 并把工作目录切到 CLI 目录
    const cli = spawn(
      process.platform === "win32"
        ? (process.env.ComSpec ?? "cmd.exe")
        : cliPath,
      process.platform === "win32"
        ? ["/d", "/s", "/c", basename(cliPath), ...args]
        : args,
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
    fail(`端口 ${autoPort} 已被占用，请先关闭旧的自动化会话`);
  }
  const { code, output } = await runCli([
    "auto",
    "--project",
    projectPath,
    "--auto-port",
    String(autoPort),
  ]);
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

async function tapByText(
  page: Page,
  selector: string,
  text: string,
  label: string,
) {
  const elements = (await withTimeout(
    "page.$$",
    page.$$(selector),
  )) as Element[];
  for (const element of elements) {
    const value = (await withTimeout("element.text", element.text())).trim();
    if (value === text) {
      await withTimeout(`点击 ${label}`, element.tap());
      return;
    }
  }
  fail(`${label}：找不到文案为 ${JSON.stringify(text)} 的元素 ${selector}`);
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

async function tapTextToRoute(
  miniProgram: MiniProgram,
  page: Page,
  selector: string,
  text: string,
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
      await tapByText(current ?? page, selector, text, label);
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

async function textsOf(page: Page, selector: string) {
  const elements = (await withTimeout(
    "page.$$",
    page.$$(selector),
  )) as Element[];
  const texts: string[] = [];
  for (const element of elements) {
    texts.push((await withTimeout("element.text", element.text())).trim());
  }
  return texts;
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
    await step("欢迎页显示 Mock 身份、1 条待接受邀请与空通知", async () => {
      const data = await waitForData(
        index,
        "欢迎页数据",
        (d) =>
          typeof d.identity === "string" &&
          d.identity.includes("demo-student") &&
          d.invitationsState === "ready" &&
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
      equal(data.mock, true, "Mock 标记");
      equal(data.unread, 0, "接受前未读通知数");
      const invitations = data.invitations as Data[];
      const demo = invitations[0];
      if (!demo) fail("欢迎页缺少待接受邀请");
      equal(demo.id, "demo", "单份邀请标识");
      equal(demo.title, "劳务合同案练习", "单份邀请任务名");
      equal(demo.description, "标注者 · 标注 · 邀请方 teacher", "单份邀请描述");
      equal(
        await textOf(index, ".page-title", "欢迎页标题"),
        "ARG 论证标注",
        "欢迎页标题",
      );
      await screenshot(mp, "01-welcome");
    });

    await tapToRoute(
      mp,
      index,
      ".t-cell",
      0,
      "单份待接受邀请",
      "pages/invitation/index",
    );
    // 自动化中已压栈页面再 navigateTo 偶发不生效，后续流程用 reLaunch 重新进入当前页
    const invitation = await open(
      mp,
      "/pages/invitation/index?id=demo",
      "pages/invitation/index",
    );
    await step(
      "邀请页显示邀请方、创建者、职责、阶段与截止，并展示接受按钮",
      async () => {
        const data = await waitForData(
          invitation,
          "邀请详情",
          (d) => d.state === "ready",
        );
        const view = data.view as Data;
        equal(view.title, "劳务合同案练习", "任务名");
        equal(view.statusText, "待确认", "邀请状态");
        equal(view.inviter, "teacher", "邀请方");
        equal(view.creator, "teacher", "创建者");
        equal(view.role, "标注者", "职责");
        equal(view.stage, "标注", "当前阶段");
        equal(view.deadline, "未设置（由发起人手动结束）", "截止时间");
        equal(view.closed, false, "是否结束");
        equal(view.canAccept, true, "是否可接受");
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
        await screenshot(mp, "02-invitation-pending");
      },
    );

    await step("点击“确认接受任务”后显示已接受并定位分派 a1", async () => {
      await tapByText(invitation, ".t-button", "确认接受任务", "确认接受任务");
      const data = await waitForData(
        invitation,
        "接受结果",
        (d) => d.state === "accepted",
        12000,
      );
      equal(data.assignmentId, "a1", "分派标识");
      const view = data.view as Data;
      equal(view.statusText, "已接受", "接受后状态");
      equal(view.waiting, false, "不是待分派");
      const buttons = await textsOf(invitation, ".t-button");
      if (!buttons.includes("查看任务进度")) fail("接受后缺少查看任务进度按钮");
      await screenshot(mp, "03-invitation-accepted");
    });

    let progress!: Page;
    await step("点击“查看任务进度”进入进度页", async () => {
      progress = await tapTextToRoute(
        mp,
        invitation,
        ".t-button",
        "查看任务进度",
        "查看任务进度",
        "pages/assignment/index",
      );
    });
    await step("进度页显示新契约字段、保存版本与未提交状态", async () => {
      const data = await waitForData(
        progress,
        "任务进度",
        (d) => d.state === "ready",
      );
      const view = data.progress as Data;
      equal(view.title, "劳务合同案练习", "任务名");
      equal(view.inviter, "teacher", "邀请方");
      equal(view.creator, "teacher", "创建者");
      equal(view.role, "标注者", "职责");
      equal(view.stage, "标注", "当前阶段");
      equal(view.closed, false, "是否结束");
      equal(view.assignmentId, "a1", "分派标识");
      equal(view.taskDocumentId, "td1", "任务文书");
      equal(view.versionId, "ver-07", "当前保存版本");
      equal(view.submission, "未提交", "交付状态");
      equal(view.actions, "保存、提交", "可用操作");
      equal(view.deadline, "未设置（由发起人手动结束）", "截止时间");
      await screenshot(mp, "04-assignment-progress");
    });

    await step("重新打开已接受邀请可直接定位原分派 a1", async () => {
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
      equal(data.assignmentId, "a1", "重开后分派标识");
      equal((data.choices as Data[]).length, 0, "单份邀请不显示选择列表");
      const page = await tapTextToRoute(
        mp,
        again,
        ".t-button",
        "查看任务进度",
        "重开后查看任务进度",
        "pages/assignment/index",
      );
      const opened = await waitForData(
        page,
        "重开进入进度页",
        (d) => d.state === "ready",
      );
      equal((opened.progress as Data).assignmentId, "a1", "重开进度分派");
      await screenshot(mp, "05-invitation-reopened");
    });

    await step("已关闭邀请不显示接受按钮并说明原因", async () => {
      const page = await open(
        mp,
        "/pages/invitation/index?id=closed",
        "pages/invitation/index",
      );
      const data = await waitForData(
        page,
        "已关闭邀请",
        (d) => d.state === "ready",
      );
      const view = data.view as Data;
      equal(view.statusText, "已关闭", "关闭状态");
      equal(view.canAccept, false, "服务端未授权接受");
      equal(view.closed, true, "已结束标记");
      equal(data.hint, "该文书已关闭，当前无法接受邀请。", "关闭提示");
      const buttons = await textsOf(page, ".t-button");
      if (buttons.includes("确认接受任务")) fail("已关闭邀请不应显示接受按钮");
      await screenshot(mp, "06-invitation-closed");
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
      await screenshot(mp, "07-invitation-expired");
    });

    await step("受限邀请提示身份核验，核验不可用时保留入口", async () => {
      const page = await open(
        mp,
        "/pages/invitation/index?id=restricted",
        "pages/invitation/index",
      );
      const before = await waitForData(
        page,
        "受限邀请",
        (d) => d.state === "ready",
      );
      equal((before.view as Data).restricted, true, "受限标记");
      equal((before.view as Data).canAccept, true, "受限邀请可发起接受");
      includes(before.hint, "身份核验", "受限邀请提示");
      await tapByText(page, ".t-button", "确认接受任务", "接受受限邀请");
      const after = await waitForData(
        page,
        "受限邀请核验失败",
        (d) =>
          d.state === "ready" &&
          typeof d.errorText === "string" &&
          d.errorText.length > 0,
        12000,
      );
      includes(after.errorText, "身份核验", "核验不可用提示");
      includes(after.errorText, "保留", "核验不可用保留入口");
      equal(after.showPrimary, true, "保留接受按钮");
      equal((after.view as Data).restricted, true, "核验失败仍保留邀请");
      await screenshot(mp, "07b-invitation-restricted");
    });

    await step("task 级邀请接受后显示待分派且不显示查看任务进度", async () => {
      const page = await open(
        mp,
        "/pages/invitation/index?id=group",
        "pages/invitation/index",
      );
      const before = await waitForData(
        page,
        "群组邀请待确认",
        (d) => d.state === "ready",
      );
      equal((before.view as Data).stage, "任务级", "任务级阶段");
      equal((before.view as Data).canAccept, true, "待确认可接受");
      await tapByText(page, ".t-button", "确认接受任务", "确认接受群组邀请");
      const data = await waitForData(
        page,
        "群组邀请接受结果",
        (d) => d.state === "accepted",
        12000,
      );
      const view = data.view as Data;
      equal(view.statusText, "待分派", "待分派状态");
      equal(view.waiting, true, "待分派标记");
      equal(data.assignmentId, "", "待分派没有分派标识");
      equal((data.choices as Data[]).length, 0, "待分派没有分派选项");
      includes(data.hint, "待分派", "待分派提示");
      const buttons = await textsOf(page, ".t-button");
      if (buttons.includes("查看任务进度")) fail("待分派不应显示查看任务进度");
      await screenshot(mp, "08-invitation-waiting");
    });

    await step("任务列表把待分派与已分派分开显示", async () => {
      const list = await open(
        mp,
        "/pages/assignments/index",
        "pages/assignments/index",
      );
      const data = await waitForData(
        list,
        "任务列表",
        (d) => d.state === "ready",
      );
      const items = data.items as Data[];
      const waiting = data.waiting as Data[];
      equal(items.length, 1, "已分派数量");
      equal(items[0]?.id, "a1", "已分派标识");
      equal(
        items[0]?.description,
        "标注者 · 标注 · 邀请方 teacher · 分派 a1",
        "已分派描述",
      );
      equal(waiting.length, 1, "待分派数量");
      equal(waiting[0]?.id, "t2", "待分派任务标识");
      equal(waiting[0]?.title, "劳务合同案练习", "待分派任务名");
      equal(
        waiting[0]?.description,
        "待分派 · 创建者 teacher · 任务 t2",
        "待分派描述",
      );
      await screenshot(mp, "09-assignments-waiting");
    });

    await step("多份邀请接受后可选择分派并打开对应的 b2", async () => {
      const page = await open(
        mp,
        "/pages/invitation/index?id=multi",
        "pages/invitation/index",
      );
      const before = await waitForData(
        page,
        "多份邀请待确认",
        (d) => d.state === "ready",
      );
      equal((before.view as Data).canAccept, true, "多份邀请可接受");
      await tapByText(page, ".t-button", "确认接受任务", "确认接受多份邀请");
      const data = await waitForData(
        page,
        "多份邀请接受结果",
        (d) => d.state === "accepted",
        12000,
      );
      const choices = data.choices as Data[];
      equal(choices.length, 2, "分派选项数量");
      equal(choices[0]?.label, "文书 part0 · 分派 b1", "第一份分派文案");
      equal(choices[1]?.label, "文书 part1 · 分派 b2", "第二份分派文案");
      equal(data.assignmentId, "", "多份邀请不直接定位");
      await screenshot(mp, "10-invitation-multi");
      const target = await tapToRoute(
        mp,
        page,
        ".t-cell",
        1,
        "第二份分派",
        "pages/assignment/index",
      );
      const opened = await waitForData(
        target,
        "多份分派进度页",
        (d) => d.state === "ready",
      );
      const view = opened.progress as Data;
      equal(view.assignmentId, "b2", "选中的分派标识");
      equal(view.taskDocumentId, "part1", "选中的任务文书");
      equal(view.title, "劳务合同案练习", "多份任务名");
      equal(view.versionId, "ver-07", "多份当前版本");
      equal(view.submission, "未提交", "多份交付状态");
      equal(view.actions, "保存、提交", "多份可用操作");
      await screenshot(mp, "11-assignment-b2");
    });

    await step("重新打开已接受的多份邀请仍显示分派选择", async () => {
      const page = await open(
        mp,
        "/pages/invitation/index?id=multi",
        "pages/invitation/index",
      );
      const data = await waitForData(
        page,
        "重开多份邀请",
        (d) => d.state === "accepted",
      );
      equal((data.view as Data).statusText, "已接受", "多份重开状态");
      equal((data.choices as Data[]).length, 2, "多份重开选项数量");
      equal(data.assignmentId, "", "多份重开不直接定位");
    });

    const welcome = await open(mp, "/pages/index/index", "pages/index/index");
    await step("接受全部邀请后欢迎页邀请清空并显示 1 条未读通知", async () => {
      const data = await waitForData(
        welcome,
        "欢迎页未读数",
        (d) =>
          d.unread === 1 &&
          d.invitationsState === "ready" &&
          Array.isArray(d.invitations) &&
          d.invitations.length === 0,
      );
      equal(data.unread, 1, "接受后未读通知数");
      equal((data.invitations as Data[]).length, 0, "待接受邀请数量");
      equal(
        data.identity,
        "学生（demo-student） · 本机模拟身份，不是正式登录",
        "身份文案",
      );
      await screenshot(mp, "12-welcome-empty-invitations");
    });

    let list!: Page;
    await step(
      "点击“我参与的任务”进入列表并显示 1 条待分派与 3 条已分派",
      async () => {
        list = await tapToRoute(
          mp,
          welcome,
          ".t-button",
          0,
          "我参与的任务",
          "pages/assignments/index",
        );
        const data = await waitForData(
          list,
          "全部任务列表",
          (d) => d.state === "ready",
        );
        const items = data.items as Data[];
        const waiting = data.waiting as Data[];
        equal(items.length, 3, "已分派数量");
        equal(
          items.map((item) => item.id).join(","),
          "a1,b1,b2",
          "已分派标识顺序",
        );
        equal(
          items[1]?.description,
          "标注者 · 标注 · 邀请方 teacher · 分派 b1",
          "b1 描述",
        );
        equal(
          items[2]?.description,
          "标注者 · 标注 · 邀请方 teacher · 分派 b2",
          "b2 描述",
        );
        equal(waiting.length, 1, "待分派数量");
        equal(waiting[0]?.id, "t2", "待分派任务标识");
        await screenshot(mp, "13-assignments");
      },
    );

    await step("点击已分派条目进入进度页", async () => {
      list = await open(
        mp,
        "/pages/assignments/index",
        "pages/assignments/index",
      );
      await waitForData(list, "重开任务列表", (d) => d.state === "ready");
      const page = await tapToRoute(
        mp,
        list,
        ".t-cell",
        2,
        "已分派任务条目",
        "pages/assignment/index",
      );
      const data = await waitForData(
        page,
        "列表进入的进度页",
        (d) => d.state === "ready",
      );
      equal((data.progress as Data).assignmentId, "a1", "列表进度分派");
      equal((data.progress as Data).title, "劳务合同案练习", "进度页任务名");
      await screenshot(mp, "14-assignment-from-list");
    });

    let notices!: Page;
    await step("点击“站内通知”按钮进入通知列表并显示新任务", async () => {
      const home = await open(mp, "/pages/index/index", "pages/index/index");
      await waitForData(
        home,
        "重开欢迎页",
        (d) =>
          d.unread === 1 &&
          d.invitationsState === "ready" &&
          Array.isArray(d.invitations) &&
          d.invitations.length === 0,
      );
      notices = await tapToRoute(
        mp,
        home,
        ".t-button",
        1,
        "站内通知",
        "pages/notifications/index",
      );
      const data = await waitForData(
        notices,
        "通知列表",
        (d) => d.state === "ready",
      );
      const items = data.items as Data[];
      equal(items.length, 1, "通知数量");
      const notice = items[0];
      if (!notice) fail("通知列表缺少通知条目");
      equal(notice.title, "新任务", "通知标题");
      equal(notice.read, false, "通知未读");
      equal(notice.assignmentId, "a1", "通知关联分派");
      equal(notice.invitationId, null, "通知无邀请关联");
      includes(notice.description, "任务 t1 · ", "通知描述");
      await screenshot(mp, "15-notifications-unread");
    });

    await step("点击通知重新读取并标记已读后进入原分派进度", async () => {
      notices = await open(
        mp,
        "/pages/notifications/index",
        "pages/notifications/index",
      );
      await waitForData(notices, "重开通知列表", (d) => d.state === "ready");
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
      equal((data.progress as Data).assignmentId, "a1", "通知打开的分派");
      await screenshot(mp, "16-assignment-from-notification");
    });

    await step("重新进入通知列表显示已读", async () => {
      const page = await open(
        mp,
        "/pages/notifications/index",
        "pages/notifications/index",
      );
      const data = await waitForData(
        page,
        "已读通知列表",
        (d) => d.state === "ready",
      );
      const items = data.items as Data[];
      equal(items.length, 1, "通知数量");
      equal(items[0]?.read, true, "通知已读");
      await screenshot(mp, "17-notifications-read");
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
      equal((data.progress as Data).assignmentId, "a1", "落地页分派");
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
      await screenshot(mp, "18-notice-invalid");
    });

    await step("通知页按服务端配置展示提醒偏好入口", async () => {
      const page = await open(
        mp,
        "/pages/notifications/index",
        "pages/notifications/index",
      );
      const data = await waitForData(
        page,
        "提醒偏好",
        (d) =>
          d.state === "ready" &&
          d.reminderAvailable === true &&
          d.reminderBusy === false,
      );
      equal(data.reminderAvailable, true, "订阅配置可用");
      equal(data.reminderEnabled, false, "总偏好默认未开启");
      const titles = await textsOf(page, ".card-title");
      if (!titles.includes("提醒偏好")) fail("通知页缺少提醒偏好卡片");
      await screenshot(mp, "19-notifications-reminder");
    });

    await step("电脑登录确认服务不可用时保留请求且不降级", async () => {
      const page = await open(
        mp,
        "/pages/device-login/index?requestId=demo-device",
        "pages/device-login/index",
      );
      const data = await waitForData(
        page,
        "电脑登录确认不可用",
        (d) => d.state === "failed",
      );
      equal(data.requestId, "demo-device", "保留请求标识");
      equal(data.failedTitle, "无法确认电脑登录", "失败标题");
      equal(data.canRetry, true, "允许重试");
      includes(data.errorText, "不会切换到演示账号", "不降级说明");
      const buttons = await textsOf(page, ".t-button");
      if (buttons.includes("同意登录") || buttons.includes("拒绝登录"))
        fail("服务不可用时不应显示同意或拒绝按钮");
      await screenshot(mp, "20-device-login-unavailable");
    });

    await step("任务列表显示我管理的任务并进入分享页", async () => {
      const list = await open(
        mp,
        "/pages/assignments/index",
        "pages/assignments/index",
      );
      const data = await waitForData(
        list,
        "管理任务",
        (d) =>
          d.state === "ready" &&
          Array.isArray(d.managed) &&
          (d.managed as Data[]).length === 1,
      );
      const managed = (data.managed as Data[])[0];
      equal(managed?.id, "t9", "管理任务标识");
      equal(managed?.title, "邀请分享练习", "管理任务名");
      equal(
        managed?.description,
        "管理邀请 · 创建者 teacher · 任务 t9",
        "管理任务描述",
      );
      const share = await tapToRoute(
        mp,
        list,
        ".t-cell",
        0,
        "我管理的任务",
        "pages/share/index",
      );
      const shareData = await waitForData(
        share,
        "可分享邀请",
        (d) => d.state === "ready",
      );
      const items = shareData.items as Data[];
      equal(items.length, 4, "可分享邀请数量");
      equal(items[0]?.title, "标注者 · 任务级", "任务级邀请标题");
      includes(items[0]?.description, "群邀请（可复用）", "群邀请说明");
      equal(items[1]?.title, "标注者 · 文书 td9", "单文书邀请标题");
      includes(items[1]?.description, "定向 student-b", "定向邀请说明");
      equal(items[2]?.restricted, true, "受限邀请标记");
      includes(items[2]?.description, "受限邀请（需私密分享）", "受限说明");
      equal(items[3]?.restricted, true, "第二个受限邀请标记");
      const buttons = await textsOf(share, ".share-button");
      if (!buttons.includes("转发给他人")) fail("普通邀请缺少分享按钮");
      await screenshot(mp, "21-share-list");
    });

    await step("受限邀请准备私密分享成功与失败均不降级为公开分享", async () => {
      const page = await open(
        mp,
        "/pages/share/index?task=t9",
        "pages/share/index",
      );
      await waitForData(
        page,
        "分享页",
        (d) =>
          d.state === "ready" &&
          Array.isArray(d.items) &&
          (d.items as Data[]).length === 4,
      );
      await tap(page, ".t-button", 0, "准备受限邀请分享");
      const blocked = await waitForData(
        page,
        "平台不支持私密分享",
        (d) =>
          d.itemErrorId === "restricted-ok" &&
          typeof d.shareError === "string" &&
          d.shareError.length > 0,
        12000,
      );
      equal(blocked.preparedId, "", "平台不支持时不保留准备状态");
      includes(blocked.shareError, "不会改为公开分享", "平台不支持提示不降级");
      const blockedButtons = await textsOf(page, ".share-button");
      if (blockedButtons.includes("转发私密邀请"))
        fail("平台不支持时不应出现私密转发按钮");
      equal(
        blockedButtons.filter((text) => text === "转发给他人").length,
        2,
        "平台不支持时普通邀请分享按钮保持可用",
      );

      const patched = await mp.evaluate(() => {
        const wxAny = wx as unknown as Record<string, unknown>;
        const store = globalThis as Record<string, unknown>;
        if (typeof wxAny.updateShareMenu !== "function") return false;
        store.__argOriginalUpdateShareMenu = wxAny.updateShareMenu;
        wxAny.updateShareMenu = (option: Data) => {
          const success = option.success as
            ((result: Data) => void) | undefined;
          const failure = option.fail as ((result: Data) => void) | undefined;
          if (
            option.withShareTicket === false &&
            option.isPrivateMessage === false
          ) {
            success?.({ errMsg: "updateShareMenu:ok" });
            return;
          }
          if (
            option.withShareTicket === true &&
            option.isPrivateMessage === true &&
            option.activityId === "private-1" &&
            success
          ) {
            success({ errMsg: "updateShareMenu:ok" });
            return;
          }
          failure?.({ errMsg: "unexpected updateShareMenu options" });
        };
        return true;
      });
      if (!patched) fail("无法在模拟器中替换 updateShareMenu 以验证成功路径");
      try {
        await tap(page, ".t-button", 0, "准备受限邀请分享");
        const prepared = await waitForData(
          page,
          "准备私密分享",
          (d) => d.preparedId === "restricted-ok",
          12000,
        );
        equal(prepared.preparedId, "restricted-ok", "受限邀请已准备");
        equal(prepared.prepareBusyId, "", "准备结束");
        includes(prepared.preparedExpiresText, "-", "记录准备有效期");
        const shareButtons = await textsOf(page, ".share-button");
        if (!shareButtons.includes("转发私密邀请"))
          fail("已准备后缺少私密转发按钮");
        await screenshot(mp, "22-share-restricted-prepared");

        await tap(page, ".t-button", 0, "准备失败受限邀请");
        const failed = await waitForData(
          page,
          "准备失败提示",
          (d) =>
            d.itemErrorId === "restricted-fail" &&
            typeof d.shareError === "string" &&
            d.shareError.length > 0,
          12000,
        );
        equal(failed.preparedId, "", "失败后不保留已准备状态");
        includes(failed.shareError, "不会改为公开分享", "失败提示不降级");
        equal((failed.items as Data[]).length, 4, "失败后邀请列表保留");
        const remaining = await textsOf(page, ".share-button");
        if (remaining.includes("转发私密邀请"))
          fail("准备失败后不应保留私密转发按钮");
        const normalButtons = remaining.filter(
          (text) => text === "转发给他人",
        ).length;
        equal(normalButtons, 2, "普通邀请分享按钮保持可用");
        await screenshot(mp, "23-share-restricted-failed");
      } finally {
        await mp
          .evaluate(() => {
            const wxAny = wx as unknown as Record<string, unknown>;
            const store = globalThis as Record<string, unknown>;
            const original = store.__argOriginalUpdateShareMenu;
            if (typeof original === "function")
              wxAny.updateShareMenu = original;
            delete store.__argOriginalUpdateShareMenu;
          })
          .catch(() => undefined);
      }
    });

    await step(
      "接受有截止时间的邀请后进度页提供本次截止提醒订阅入口",
      async () => {
        const invitation = await open(
          mp,
          "/pages/invitation/index?id=due",
          "pages/invitation/index",
        );
        const before = await waitForData(
          invitation,
          "截止邀请",
          (d) => d.state === "ready",
        );
        const view = before.view as Data;
        equal(view.canAccept, true, "截止邀请可接受");
        if (view.deadline === "未设置（由发起人手动结束）")
          fail("截止邀请缺少截止时间");
        await tapByText(
          invitation,
          ".t-button",
          "确认接受任务",
          "接受截止邀请",
        );
        const accepted = await waitForData(
          invitation,
          "接受截止邀请结果",
          (d) => d.state === "accepted",
          12000,
        );
        equal(accepted.assignmentId, "d1", "截止邀请分派标识");

        const progress = await open(
          mp,
          "/pages/assignment/index?id=d1",
          "pages/assignment/index",
        );
        const data = await waitForData(
          progress,
          "截止提醒入口",
          (d) =>
            d.state === "ready" &&
            d.templateId === "mock-template-28327" &&
            d.subscribeHint === "",
        );
        const p = data.progress as Data;
        equal(p.assignmentId, "d1", "截止副本标识");
        equal(p.epoch, 2, "副本 epoch");
        equal(p.canSubscribeDeadline, true, "可订阅截止提醒");
        if (p.deadline === "未设置（由发起人手动结束）")
          fail("进度页缺少截止时间");
        const buttons = await textsOf(progress, ".t-button");
        if (!buttons.includes("订阅本次截止提醒"))
          fail("缺少订阅本次截止提醒按钮");
        await screenshot(mp, "24-assignment-deadline-reminder");
      },
    );

    await step("无截止时间的副本不提供本次截止提醒订阅", async () => {
      const page = await open(
        mp,
        "/pages/assignment/index?id=a1",
        "pages/assignment/index",
      );
      const data = await waitForData(
        page,
        "无截止副本",
        (d) => d.state === "ready" && d.templateId === "mock-template-28327",
      );
      equal(
        (data.progress as Data).canSubscribeDeadline,
        false,
        "无截止时间不可订阅",
      );
      const buttons = await textsOf(page, ".t-button");
      if (buttons.includes("订阅本次截止提醒"))
        fail("无截止时间不应显示订阅按钮");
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
