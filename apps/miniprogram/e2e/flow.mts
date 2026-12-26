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
const configuredMockPort =
  process.env.ARG_E2E_MOCK_PORT ?? process.env.MOCK_PORT ?? "";
const configuredAutoPort = process.env.WX_AUTO_PORT ?? "";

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

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function stopChild(child: ChildProcess, label: string): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
    if (child.exitCode === null) {
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 1500).unref();
    }
    void label;
  });
}

async function startMock(): Promise<{ child: ChildProcess; port: number }> {
  const requested =
    configuredMockPort === "" ? "0" : String(configuredMockPort).trim();
  if (requested !== "0" && !/^\d+$/.test(requested)) {
    fail(`无效的 Mock 端口配置：${configuredMockPort}`);
  }
  const child = spawn(process.execPath, [mockPath], {
    cwd: root,
    env: {
      ...process.env,
      MOCK_PORT: requested,
      MOCK_MANAGER: "1",
      MOCK_TEMPLATE_ID: "mock-template-28327",
      MOCK_TEMPLATE_FIELD: "thing1",
      MOCK_DUE: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let port: number | null = null;
  try {
    await new Promise<void>((ready, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Mock 启动超时：${output}`)),
        10000,
      );
      const onData = (chunk: Buffer) => {
        output += chunk.toString();
        const match = /ARG Mock http:\/\/127\.0\.0\.1:(\d+)/.exec(output);
        if (match) {
          port = Number(match[1]);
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
  } catch (error) {
    await stopChild(child, "mock");
    throw error;
  }
  if (!port) {
    await stopChild(child, "mock");
    fail(`Mock 未报告监听端口：${output}`);
  }
  return { child, port };
}

function runCli(
  args: string[],
): Promise<{ code: number | null; output: string }> {
  return new Promise((done, reject) => {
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

async function launchAutomation(autoPort: number): Promise<MiniProgram> {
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
  timeout = 10000,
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
      const timeout =
        error instanceof Error && error.message.includes("timeout");
      if (!timeout || attempt >= 3) throw error;
      await sleep(500);
    }
  }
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

async function open(
  miniProgram: MiniProgram,
  url: string,
  route: string,
  timeout = 15000,
): Promise<Page> {
  return relaunchToRoute(miniProgram, url, route, timeout);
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
  console.log(`Mock 地址：http://127.0.0.1:${mock.port}`);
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
    const autoPort =
      configuredAutoPort === "" ? await freePort() : Number(configuredAutoPort);
    if (!Number.isInteger(autoPort) || autoPort <= 0 || autoPort > 65535)
      fail(`无效的开发者工具自动化端口配置：${configuredAutoPort}`);
    miniProgram = await launchAutomation(autoPort);
    const mp = miniProgram;
    await withTimeout(
      "设置 Mock 端口",
      mp.callWxMethod("setStorageSync", "arg.mock.port", mock.port),
      10000,
    );

    await step("任务 Tab 显示待接受邀请与我创建的参与者/提交状态", async () => {
      const page = await open(
        mp,
        "/pages/index/index",
        "pages/index/index",
        40000,
      );
      const data = await waitForData(
        page,
        "任务页数据",
        (d) =>
          d.state === "ready" &&
          Array.isArray(d.pending) &&
          (d.pending as Data[]).length === 1 &&
          Array.isArray(d.createdTasks) &&
          (d.createdTasks as Data[]).length === 1 &&
          ((d.createdTasks as Data[])[0]?.progressState as string) === "ready",
      );
      const pending = data.pending as Data[];
      equal(pending[0]?.title, "劳务合同案练习", "待接受邀请标题");
      equal(pending[0]?.restricted, false, "普通邀请");
      const created = (data.createdTasks as Data[])[0] as Data;
      equal(created.title, "邀请分享练习", "创建任务标题");
      const participants = (created.participants as Data[]).map(
        (item) => item.name + ":" + item.statusText,
      );
      if (
        !participants.includes("学生乙:待提交") ||
        !participants.includes("学生丙:待分派")
      )
        fail("创建任务参与者状态不符：" + JSON.stringify(participants));
      await screenshot(mp, "01-tasks-tab");
      const segments = (await withTimeout(
        "segments",
        page.$$(".segment"),
      )) as Element[];
      if (!segments[1]) fail("找不到我创建的分区");
      await withTimeout("切换到我创建的", segments[1].tap());
      await waitForData(
        page,
        "我创建的分区",
        (d) => d.activeSegment === "created",
      );
      await screenshot(mp, "01b-tasks-created");
      if (segments[0]) await withTimeout("切回我参与的", segments[0].tap());
    });

    await step("打开邀请并接受，接受结果可放入我的文书库", async () => {
      const page = await open(
        mp,
        "/pages/invitation/index?id=demo",
        "pages/invitation/index",
      );
      await waitForData(
        page,
        "邀请预览",
        (d) =>
          d.state === "ready" &&
          (d.view as Data | null)?.title === "劳务合同案练习",
      );
      await screenshot(mp, "02-invitation");
      await tapByText(page, ".t-button", "接受邀请", "接受邀请");
      const accepted = await waitForData(
        page,
        "接受邀请成功",
        (d) =>
          d.state === "accepted" &&
          Array.isArray(d.acceptedItems) &&
          (d.acceptedItems as Data[]).length === 1 &&
          String((d.acceptedItems as Data[])[0]?.label).includes("原始判决书"),
      );
      const item = (accepted.acceptedItems as Data[])[0] as Data;
      equal(item.statusText, "待提交", "接受后提交状态");
      const buttons = await textsOf(page, ".t-button");
      if (!buttons.includes("放入我的文书库")) fail("缺少放入我的文书库按钮");
      await tapByText(page, ".t-button", "放入我的文书库", "放入我的文书库");
      await waitForData(
        page,
        "放入文书库成功",
        (d) => (d.acceptedItems as Data[])[0]?.libraryState === "added",
      );
      await screenshot(mp, "03-invitation-accepted-library");
    });

    await step(
      "参与者任务详情显示文书信息、已在文书库与电脑继续指引",
      async () => {
        const page = await open(
          mp,
          "/pages/task/index?task=t1",
          "pages/task/index",
        );
        const data = await waitForData(
          page,
          "参与者任务详情",
          (d) =>
            d.state === "ready" &&
            d.viewRole === "participant" &&
            Array.isArray((d.participantView as Data | null)?.items) &&
            (((d.participantView as Data).items as Data[]).length ?? 0) === 1,
        );
        const item = (
          (data.participantView as Data).items as Data[]
        )[0] as Data;
        includes(item.label, "原始判决书", "任务文书标签");
        if (
          !Array.isArray(item.documentFields) ||
          !(item.documentFields as unknown[]).length
        )
          fail("缺少文书基本信息");
        if (item.libraryState !== "already")
          fail("已在文书库状态未识别：" + JSON.stringify(item.libraryState));
        const buttons = await textsOf(page, ".t-button");
        if (!buttons.includes("已在文书库")) fail("缺少已在文书库状态");
        if (buttons.some((text) => /保存|提交成果|裁定/.test(text)))
          fail("小程序不应出现文书编辑/提交/裁定按钮");
        await screenshot(mp, "04-task-participant");
      },
    );

    await step("创建者任务详情显示参与者与文书进度并可进入分享页", async () => {
      const page = await open(
        mp,
        "/pages/task/index?task=t9",
        "pages/task/index",
      );
      const data = await waitForData(
        page,
        "创建者任务详情",
        (d) =>
          d.state === "ready" &&
          d.viewRole === "creator" &&
          (d.creatorView as Data | null)?.progressState === "ready",
      );
      const creator = data.creatorView as Data;
      equal(creator.title, "邀请分享练习", "创建者任务标题");
      const names = (creator.participants as Data[]).map((item) => item.name);
      if (!names.includes("学生乙") || !names.includes("学生丙"))
        fail("创建者参与者名单不符：" + JSON.stringify(names));
      if (
        !((creator.documents as Data[])[0]?.label as string).includes(
          "原始判决书",
        )
      )
        fail("创建者文书标签不符");
      await screenshot(mp, "05-task-creator");
      if (!(await page.$(".direct-share"))) fail("缺少原生分享入口");
      await tapByText(page, ".t-button", "指定与私密邀请", "指定与私密邀请");
      await waitForRoute(mp, "pages/share/index");
    });

    await step("分享页可读标签、受限私密分享准备与失败不降级", async () => {
      const page = await waitForRoute(mp, "pages/share/index");
      const data = await waitForData(
        page,
        "分享列表",
        (d) =>
          d.state === "ready" &&
          Array.isArray(d.items) &&
          (d.items as Data[]).length === 4,
      );
      const titles = (data.items as Data[]).map((item) => item.title);
      if (!titles.includes("标注者 · 整个任务"))
        fail("分享范围标签不符：" + JSON.stringify(titles));
      await screenshot(mp, "06-share-list");

      await tapByText(page, ".t-button", "准备私密分享", "准备私密分享");
      const blocked = await waitForData(
        page,
        "模拟器私密分享降级保护",
        (d) =>
          d.itemErrorId === "restricted-ok" &&
          typeof d.shareError === "string" &&
          d.shareError.length > 0,
        12000,
      );
      equal(blocked.preparedId, "", "模拟器不支持时不保留准备状态");
      if ((await textsOf(page, ".share-button")).includes("转发私密邀请"))
        fail("模拟器未就绪时不应出现私密转发按钮");
      if (
        (await textsOf(page, ".share-button")).filter(
          (text) => text === "转发给好友或群聊",
        ).length !== 2
      )
        fail("普通邀请分享按钮应保持可用");

      const patched = await mp.evaluate(() => {
        const globals = globalThis as unknown as Record<string, unknown>;
        const wxAny = globals.wx as Record<string, unknown> | undefined;
        if (!wxAny || typeof wxAny.updateShareMenu !== "function") return false;
        globals.__argOriginalUpdateShareMenu = wxAny.updateShareMenu;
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
      if (!patched) fail("无法在模拟器中替换 updateShareMenu 验证成功路径");
      await tapByText(page, ".t-button", "准备私密分享", "准备私密分享");
      await waitForData(
        page,
        "受限私密分享已准备",
        (d) => d.preparedId === "restricted-ok" && d.preparedValid === true,
        12000,
      );
      if (!(await textsOf(page, ".share-button")).includes("转发私密邀请"))
        fail("准备成功后缺少私有转发按钮");
      await screenshot(mp, "07-share-restricted-prepared");
      await mp.evaluate(() => {
        const globals = globalThis as unknown as Record<string, unknown>;
        const wxAny = globals.wx as Record<string, unknown> | undefined;
        if (wxAny && typeof globals.__argOriginalUpdateShareMenu === "function")
          wxAny.updateShareMenu = globals.__argOriginalUpdateShareMenu;
      });
    });

    await step("创建者进入无邀请的分享准备页并主动开放分享", async () => {
      const page = await open(
        mp,
        "/pages/share/index?task=t10&title=开放分享准备练习",
        "pages/share/index",
      );
      const data = await waitForData(
        page,
        "空分享准备页",
        (d) =>
          d.state === "ready" &&
          Array.isArray(d.items) &&
          (d.items as Data[]).length === 0 &&
          d.hasOpenInvite === false,
      );
      equal(data.taskTitle, "开放分享准备练习", "空分享页标题");
      const buttons = await textsOf(page, ".t-button");
      if (!buttons.includes("准备开放分享"))
        fail("缺少准备开放分享入口：" + JSON.stringify(buttons));
      await screenshot(mp, "06b-share-empty-prepare");
      await tapByText(page, ".t-button", "准备开放分享", "准备开放分享");
      const opened = await waitForData(
        page,
        "开放分享已准备",
        (d) =>
          d.state === "ready" &&
          d.hasOpenInvite === true &&
          Array.isArray(d.items) &&
          (d.items as Data[]).length === 1,
        12000,
      );
      const item = (opened.items as Data[])[0] as Data;
      if (!String(item.title).includes("整个任务"))
        fail("开放分享标签不符：" + JSON.stringify(item));
      if (!(await textsOf(page, ".share-button")).includes("转发给好友或群聊"))
        fail("开放分享后缺少转发按钮");
      await screenshot(mp, "06c-share-open-prepared");
    });

    await step("通知 Tab 显示未读、打开后进入任务详情并更新已读", async () => {
      const page = await open(
        mp,
        "/pages/notifications/index",
        "pages/notifications/index",
      );
      const data = await waitForData(
        page,
        "通知列表",
        (d) =>
          d.state === "ready" &&
          Array.isArray(d.items) &&
          (d.items as Data[]).length >= 1,
      );
      const first = (data.items as Data[])[0] as Data;
      includes(first.kindLabel, "分派", "通知类型");
      includes(first.taskTitle, "劳务合同案练习", "通知任务名");
      await screenshot(mp, "08-notifications");
      const elements = (await withTimeout(
        "notice elements",
        page.$$(".notice-item"),
      )) as Element[];
      if (!elements[0]) fail("找不到通知行");
      await withTimeout("点击通知", elements[0].tap());
      const detail = await waitForRoute(mp, "pages/task/index");
      await waitForData(
        detail,
        "通知落地详情",
        (d) => d.state === "ready" && d.viewRole === "participant",
      );
      const again = await open(
        mp,
        "/pages/notifications/index",
        "pages/notifications/index",
      );
      await waitForData(
        again,
        "通知已读",
        (d) =>
          d.state === "ready" &&
          (d.items as Data[]).every((item) => item.read === true) &&
          d.unread === 0,
      );
    });

    await step("任务 Tab 接受后待接受邀请清空并显示参与中任务", async () => {
      const page = await open(mp, "/pages/index/index", "pages/index/index");
      const data = await waitForData(
        page,
        "接受后的任务页",
        (d) =>
          d.state === "ready" &&
          Array.isArray(d.pending) &&
          (d.pending as Data[]).length === 0 &&
          Array.isArray(d.joinedActive) &&
          (d.joinedActive as Data[]).length >= 1,
      );
      const titles = (data.joinedActive as Data[]).map((group) => group.title);
      if (!titles.includes("劳务合同案练习"))
        fail("参与中任务缺少劳务合同案练习：" + JSON.stringify(titles));
      await screenshot(mp, "09-tasks-after-accept");
    });

    await step("订阅消息落地页重查通知并进入任务详情", async () => {
      await relaunch(mp, "/pages/index/index?notice=n1");
      const detail = await waitForRoute(mp, "pages/task/index");
      await waitForData(
        detail,
        "订阅落地任务详情",
        (d) => d.state === "ready" && d.viewRole === "participant",
      );
    });

    await step("受限邀请缺少原卡片上下文时不提供接受按钮", async () => {
      const page = await open(
        mp,
        "/pages/invitation/index?id=restricted",
        "pages/invitation/index",
      );
      const data = await waitForData(
        page,
        "受限邀请",
        (d) => d.state === "ready" && d.restrictedBlocked === true,
      );
      includes(data.hint, "原始邀请卡片", "受限邀请指引");
      equal(data.showPrimary, false, "受限邀请无原上下文时隐藏接受按钮");
      await screenshot(mp, "10-restricted-invitation");
    });

    await step("电脑登录确认服务不可用时提示重试且不降级", async () => {
      const page = await open(
        mp,
        "/pages/device-login/index?requestId=demo-device",
        "pages/device-login/index",
      );
      const data = await waitForData(
        page,
        "电脑登录确认",
        (d) => d.state === "failed",
      );
      equal(data.failedTitle, "无法确认电脑登录", "电脑登录失败标题");
      includes(data.errorText, "暂时不可用", "电脑登录失败说明");
      await screenshot(mp, "11-device-unavailable");
    });

    await step(
      "我的页面显示账号与关于入口，关于页集中展示协议与隐私政策",
      async () => {
        const page = await open(mp, "/pages/me/index", "pages/me/index");
        const data = await waitForData(
          page,
          "我的页面",
          (d) => d.state === "ready",
        );
        equal(data.displayName, "学生", "账号显示名");
        await screenshot(mp, "12-me");
        await open(
          mp,
          "/pages/about/index?section=privacy",
          "pages/about/index",
        );
        const about = await waitForRoute(mp, "pages/about/index");
        const aboutData = await waitForData(
          about,
          "隐私政策",
          (d) => d.title === "隐私政策",
        );
        if (
          !Array.isArray(aboutData.blocks) ||
          !(aboutData.blocks as unknown[]).length
        )
          fail("隐私政策内容为空");
      },
    );
  } finally {
    if (miniProgram) await miniProgram.close().catch(() => undefined);
    await stopChild(mock.child, "mock");
  }
  console.log(`全部通过：${passed} 项开发者工具界面流程`);
}

main().catch((error: unknown) => {
  console.error(
    "✘ " + (error instanceof Error ? error.message : String(error)),
  );
  process.exit(1);
});
