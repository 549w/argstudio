// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import labor from "../../../packages/contracts/examples/labor.json";

vi.mock("../src/DocumentEditor.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    __esModule: true,
    default: defineComponent({
      name: "DocumentEditorStub",
      props: ["doc", "title", "locked", "readonly", "disableExport", "docKey"],
      setup(props) {
        return () => h("div", { class: "editor-stub" }, props.title);
      },
    }),
  };
});

vi.mock("../src/CloudExports.vue", async () => {
  const { defineComponent } = await import("vue");
  return {
    __esModule: true,
    default: defineComponent({
      name: "CloudExportsStub",
      setup() {
        return () => null;
      },
    }),
  };
});

import App from "../src/App.vue";
import ConnectedApps from "../src/ConnectedApps.vue";
import ActionInbox from "../src/ActionInbox.vue";
import TaskCreateDialog from "../src/TaskCreateDialog.vue";

const { document, window, Response, Event, KeyboardEvent, navigator } =
  globalThis;
let app;
let root;

afterEach(() => {
  app?.unmount();
  root?.remove();
  app = root = undefined;
  delete window.argDesktop;
  window.history.replaceState(null, "", "#/");
  vi.unstubAllGlobals();
});

function storage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, String(value)),
    removeItem: (key) => void values.delete(key),
    clear: () => values.clear(),
  };
}

function mountApp(fetchMock, options = {}) {
  vi.stubGlobal("localStorage", storage(options.local));
  vi.stubGlobal("sessionStorage", storage(options.session));
  vi.stubGlobal("fetch", fetchMock);
  window.argDesktop = {
    readLibrary: async () => "[]",
    writeLibrary: async () => undefined,
    readPending: async () => null,
    writePending: async () => undefined,
  };
  root = document.createElement("div");
  document.body.append(root);
  app = createApp(App);
  app.mount(root);
  return root;
}

function mount(component, props) {
  root = document.createElement("div");
  document.body.append(root);
  const reactiveProps = reactive(props);
  app = createApp({ render: () => h(component, reactiveProps) });
  app.mount(root);
  return root;
}

const buttonByText = (text) =>
  [...root.querySelectorAll("button")].find(
    (element) => element.textContent.trim() === text,
  );
const buttonByLabel = (label) =>
  root.querySelector(`button[aria-label="${label}"]`);

function signedInFetch(extra = {}) {
  const requests = [];
  const fetchMock = vi.fn(async (url, init) => {
    const method = init?.method ?? "GET";
    requests.push({ url, method, init });
    const key = method + " " + url;
    if (extra[key]) return extra[key](url, init, requests);
    if (url === "/api/me")
      return Response.json({
        id: "student",
        displayName: "林同学",
        avatar: null,
      });
    if (
      url === "/api/tasks" ||
      url === "/api/assignments" ||
      url === "/api/invitations" ||
      url === "/api/notifications" ||
      url === "/api/me/connections" ||
      url === "/api/me/confirmations"
    )
      return Response.json([]);
    if (url === "/api/documents") return Response.json([]);
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  return { fetchMock, requests };
}

const cloudDoc = () => ({
  ...labor,
  documentId: "doc-1",
  versionId: "ver-1",
  metadata: { ...labor.metadata, title: "我的劳务案" },
});

it("shows a real profile entry, quiet status, icon-only refresh and a minimal new document chooser", async () => {
  const { fetchMock } = signedInFetch({
    "GET /api/documents": () =>
      Response.json([
        {
          id: "doc-1",
          head: "ver-1",
          origin: null,
          metadata: cloudDoc().metadata,
        },
      ]),
    "GET /api/documents/doc-1": () =>
      Response.json({
        document: cloudDoc(),
        history: [
          {
            id: "ver-1",
            parent: null,
            author: "student",
            created: "2026-01-01T00:00:00Z",
          },
        ],
      }),
  });
  window.history.replaceState(null, "", "#/library");
  mountApp(fetchMock, { session: { "arg.session.token": "session-token" } });
  await vi.waitFor(() => expect(root.textContent).toContain("我的劳务案"));
  const sidebar = root.querySelector(".sidebar");
  expect(sidebar.textContent).not.toContain("成果导出");
  expect(sidebar.textContent).not.toContain("云端已连接");
  expect(sidebar.textContent).not.toContain("退出登录");
  const profile = root.querySelector(".side-profile");
  expect(profile).not.toBeNull();
  expect(profile.textContent).toContain("林同学");
  expect(profile.getAttribute("aria-label")).toContain("我的");
  expect(root.textContent).not.toContain("云端工作区就绪");
  const refresh = buttonByLabel("刷新文书");
  expect(refresh).not.toBeNull();
  expect(refresh.textContent.trim()).toBe("");
  expect(refresh.getAttribute("data-tip")).toBe("刷新文书");
  expect(refresh.getAttribute("title")).toBe("刷新文书");
  expect(refresh.classList.contains("has-tip")).toBe(true);

  // Profile entry opens the shared account page.
  profile.click();
  await vi.waitFor(() =>
    expect(root.querySelector(".profile-page")).not.toBeNull(),
  );
  expect(root.textContent).not.toContain("个人资料");
  expect(root.textContent).toContain("已连接的应用");
  expect(root.textContent).not.toContain("关于");
  expect(root.textContent).toContain("退出登录");
  expect(window.location.hash).toBe("#/me");

  // New document chooser lists only import and paste, without subtitles or cancel.
  buttonByLabel("新建").click();
  await vi.waitFor(() => expect(root.textContent).toContain("新建任务"));
  [...root.querySelectorAll(".fab-menu button")]
    .find((element) => element.textContent.includes("新建文书"))
    .click();
  await vi.waitFor(() =>
    expect(root.querySelector(".source-grid")).not.toBeNull(),
  );
  const dialog = root.querySelector('.dialog[aria-label="新建文书"]');
  expect(dialog).not.toBeNull();
  const labels = [...dialog.querySelectorAll(".source-option")].map((item) =>
    item.textContent.trim(),
  );
  expect(labels).toEqual(["导入文件", "粘贴原文"]);
  expect(dialog.textContent).not.toContain("派生");
  expect(dialog.textContent).not.toContain("说明");
  expect(buttonByText("取消")).toBeUndefined();
  expect(document.activeElement.closest('[aria-modal="true"]')).toBeTruthy();
  document.activeElement.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      isComposing: true,
    }),
  );
  await nextTick();
  expect(root.querySelector(".source-grid")).toBeTruthy();
  document.activeElement.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  await vi.waitFor(() => expect(root.querySelector(".source-grid")).toBeNull());
});

it("opens the copy dialog with annotations included by default and can create a clean copy with another notation", async () => {
  const requests = [];
  const copyDoc = {
    ...cloudDoc(),
    documentId: "doc-copy",
    versionId: "ver-copy",
    annotations: [],
    relations: [],
    layout: {},
    notation: { ...labor.notation, version: "custom-2" },
    metadata: { ...labor.metadata, title: "空白副本" },
  };
  const { fetchMock } = signedInFetch({
    "GET /api/documents": () =>
      Response.json([
        {
          id: "doc-1",
          head: "ver-1",
          origin: null,
          metadata: cloudDoc().metadata,
        },
      ]),
    "GET /api/documents/doc-1": () =>
      Response.json({
        document: cloudDoc(),
        history: [
          {
            id: "ver-1",
            parent: null,
            author: "student",
            created: "2026-01-01T00:00:00Z",
          },
        ],
      }),
    "POST /api/documents/doc-1/copy": (url, init) => {
      requests.push(JSON.parse(String(init.body)));
      return Response.json(copyDoc);
    },
    "GET /api/documents/doc-copy": () =>
      Response.json({
        document: copyDoc,
        history: [
          {
            id: "ver-copy",
            parent: null,
            author: "student",
            created: "2026-01-01T00:00:00Z",
          },
        ],
      }),
  });
  window.history.replaceState(null, "", "#/library");
  mountApp(fetchMock, { session: { "arg.session.token": "session-token" } });
  await vi.waitFor(() => expect(root.textContent).toContain("我的劳务案"));
  root.querySelector(".row-menu-btn").click();
  await vi.waitFor(() => expect(buttonByText("复制文书")).toBeDefined());
  buttonByText("复制文书").click();
  await vi.waitFor(() =>
    expect(root.querySelector('.dialog[aria-label="复制文书"]')).not.toBeNull(),
  );
  const dialog = root.querySelector('.dialog[aria-label="复制文书"]');
  const include = dialog.querySelector('input[type="checkbox"]');
  expect(include.checked).toBe(true);
  const titleInput = dialog.querySelector("input:not([type])");
  titleInput.value = "空白副本";
  titleInput.dispatchEvent(new Event("input"));
  include.checked = false;
  include.dispatchEvent(new Event("change"));
  await nextTick();
  const notation = dialog.querySelector("select");
  expect(notation).not.toBeNull();
  const custom = [...notation.options].find((option) =>
    option.textContent.includes("新建规范版本"),
  );
  notation.value = custom.value;
  notation.dispatchEvent(new Event("change"));
  await nextTick();
  const versionInput = [
    ...dialog.querySelectorAll("input[type='text'], input:not([type])"),
  ].at(-1);
  versionInput.value = "custom-2";
  versionInput.dispatchEvent(new Event("input"));
  await nextTick();
  const confirm = [...dialog.querySelectorAll("button")].find(
    (element) =>
      element.textContent.trim() === "复制文书" && element.type === "submit",
  );
  dialog.querySelector("form").dispatchEvent(new Event("submit"));
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toMatchObject({
    includeAnnotations: false,
    title: "空白副本",
    notation: { version: "custom-2" },
  });
  await vi.waitFor(() =>
    expect(root.textContent).toContain("已复制为《空白副本》"),
  );
  expect(confirm).toBeTruthy();
});

it("shares teaching task creation skeleton, validates annotations, previews and invites historical members", async () => {
  const requests = [];
  const taskResponse = {
    id: "task-1",
    items: ["item-1"],
    invitations: [],
  };
  const fetchMock = vi.fn(async (url, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method, body });
    if (method === "POST" && url === "/api/tasks")
      return Response.json(taskResponse);
    if (method === "POST" && url === "/api/tasks/task-1/share-code")
      return Response.json({
        task: "task-1",
        invitation: "inv-1",
        scene: "scene1",
        qrImage: "data:image/png;base64,AAAA",
        link: "https://wxaurl.cn/mock-share",
        expiresAt: "2099-01-01T00:00:00Z",
      });
    if (method === "GET" && url === "/api/history-members")
      return Response.json({
        tasks: [
          {
            id: "old-task",
            title: "历史任务",
            members: [
              { actor: "u1", display: "张同学", avatar: null },
              {
                actor: "u2",
                display: "李同学",
                avatar: "data:image/png;base64,AAAA",
              },
            ],
          },
          {
            id: "old-task-2",
            title: "另一任务",
            members: [{ actor: "u1", display: "张同学", avatar: null }],
          },
        ],
        people: [],
      });
    if (method === "POST" && url === "/api/tasks/task-1/invitations")
      return Response.json([
        {
          id: "inv-u1",
          actor: "u1",
          item: "item-1",
          role: "annotator",
          restricted: false,
        },
        {
          id: "inv-u2",
          actor: "u2",
          item: "item-1",
          role: "annotator",
          restricted: false,
        },
      ]);
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  const annotated = {
    id: "doc-annotated",
    title: "已标注文书",
    document: labor,
    updated: 2,
    cloud: {
      id: "doc-annotated",
      head: "ver-1",
      origin: null,
      metadata: labor.metadata,
      history: [],
    },
  };
  const clean = {
    id: "doc-clean",
    title: "未标注文书",
    document: { ...labor, annotations: [], relations: [], layout: {} },
    updated: 1,
    cloud: {
      id: "doc-clean",
      head: "ver-2",
      origin: null,
      metadata: labor.metadata,
      history: [],
    },
  };
  const opened = [];
  const created = [];
  mount(TaskCreateDialog, {
    token: "session",
    documents: [annotated, clean],
    createDocument: vi.fn(),
    preset: null,
    onClose: () => undefined,
    onCreated: (task) => created.push(task),
    onOpenDocument: (id) => opened.push(id),
  });
  await nextTick();
  // Shared controls stay in place when switching task types.
  const titleInput = root.querySelector('input[placeholder="任务名称"]');
  titleInput.value = "组合关系练习";
  titleInput.dispatchEvent(new Event("input"));
  const research = root.querySelector('input[type="radio"][value="research"]');
  const teaching = root.querySelector('input[type="radio"][value="teaching"]');
  expect(research.checked).toBe(true);
  // Advanced options are collapsed and do not leak across types.
  expect(root.querySelector('select[aria-label="反馈时机"]')).toBeNull();
  buttonByText("更多设置").click();
  await nextTick();
  expect(root.textContent).toContain("使用切割、标注与裁定阶段");
  expect(root.querySelector('select[aria-label="反馈时机"]')).toBeNull();
  const workflow = [...root.querySelectorAll("input[type=checkbox]")].find(
    (input) => input.closest(".task-advanced") && input.type === "checkbox",
  );
  workflow.checked = true;
  workflow.dispatchEvent(new Event("change"));
  teaching.checked = true;
  teaching.dispatchEvent(new Event("change"));
  await nextTick();
  expect(titleInput.value).toBe("组合关系练习");
  expect(root.querySelector('select[aria-label="反馈时机"]')?.value).toBe(
    "submitted",
  );
  expect(root.querySelector(".task-advanced").textContent).not.toContain(
    "使用切割",
  );
  // Choose an unannotated document under teaching: inline hint and go-to-annotate.
  const checkboxes = [...root.querySelectorAll(".task-doc-option input")];
  checkboxes[1].checked = true;
  checkboxes[1].dispatchEvent(new Event("change"));
  await nextTick();
  expect(root.textContent).toContain("需先完成标注");
  expect(buttonByText("创建任务").disabled).toBe(true);
  buttonByText("去标注").click();
  expect(opened).toEqual(["doc-clean"]);
  // Replace with the annotated reference and confirm a preview before creation.
  checkboxes[1].checked = false;
  checkboxes[1].dispatchEvent(new Event("change"));
  checkboxes[0].checked = true;
  checkboxes[0].dispatchEvent(new Event("change"));
  expect(root.querySelector('input[type="datetime-local"]')).toBeNull();
  const time = root
    .querySelector(".deadline-picker button")
    .textContent.trim()
    .replace(" ", "T");
  expect(Date.parse(time)).toBeGreaterThan(Date.now());
  await nextTick();
  expect(buttonByText("创建任务").disabled).toBe(false);
  buttonByText("创建任务").click();
  await nextTick();
  expect(root.textContent).toContain("确认创建任务");
  expect(root.textContent).toContain("组合关系练习");
  expect(requests.filter((r) => r.url === "/api/tasks")).toHaveLength(0);
  buttonByText("确认创建").click();
  await vi.waitFor(() =>
    expect(requests.filter((r) => r.url === "/api/tasks")).toHaveLength(1),
  );
  const taskPosts = requests.filter((r) => r.url === "/api/tasks");
  expect(taskPosts[0].body).toMatchObject({
    title: "组合关系练习",
    teaching: { feedback: "submitted", record: true },
    materials: [{ from: { library: "doc-annotated", version: "ver-1" } }],
  });
  expect(taskPosts[0].body.deadline).toBe(new Date(time).toISOString());
  await vi.waitFor(() => expect(created).toHaveLength(1));
  // Share step: scan QR, copy share link, pick historical members, send invite.
  await vi.waitFor(() => expect(root.textContent).toContain("任务已创建"));
  await vi.waitFor(() =>
    expect(root.querySelector('img[alt="ARG 小程序分享码"]')).not.toBeNull(),
  );
  expect(root.textContent).toContain("微信扫码分享");
  buttonByText("复制分享链接").click();
  await vi.waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("https://wxaurl.cn/mock-share"),
  );
  await vi.waitFor(() => expect(root.textContent).toContain("张同学"));
  // The same person appears in two groups but is deduplicated by actor.
  const memberCheckboxes = [...root.querySelectorAll(".member-row input")];
  expect(memberCheckboxes).toHaveLength(3);
  memberCheckboxes[0].click();
  memberCheckboxes[1].click();
  await nextTick();
  expect(root.textContent).toContain("已选 2 位成员");
  const search = root.querySelector(".member-search");
  search.value = "不存在的名字";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
  expect(root.textContent).toContain("其中 2 位不在搜索结果中");
  search.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  await nextTick();
  expect(search.value).toBe("");
  expect(root.querySelectorAll(".member-row input")).toHaveLength(3);
  buttonByText("发送邀请（2）").click();
  await vi.waitFor(() =>
    expect(
      requests.filter(
        (r) => r.method === "POST" && r.url === "/api/tasks/task-1/invitations",
      ),
    ).toHaveLength(1),
  );
  const invitePost = requests.find(
    (r) => r.method === "POST" && r.url === "/api/tasks/task-1/invitations",
  );
  expect(invitePost.body).toMatchObject({
    items: ["item-1"],
    targets: [
      { actor: "u1", duty: "annotator" },
      { actor: "u2", duty: "annotator" },
    ],
  });
  await vi.waitFor(() =>
    expect(root.textContent).toContain("已向 2 位成员发送邀请"),
  );
});

it("keeps account controls out of the inbox, lists grants and confirms pending operations", async () => {
  const calls = [];
  const fetchMock = vi.fn(async (url, init) => {
    const method = init?.method ?? "GET";
    calls.push({
      url,
      method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url === "/api/me/connections" && method === "GET")
      return Response.json([
        {
          id: "c1",
          clientName: "外部标注助手",
          scope: "arg:read arg:write",
          scopes: ["arg:read", "arg:write"],
          resource: "https://arg.example/mcp",
          createdAt: "2026-01-01T00:00:00Z",
        },
      ]);
    if (url === "/api/me/connections/c1/revoke" && method === "POST")
      return Response.json({ ok: true });
    if (url === "/api/me/confirmations" && method === "GET")
      return Response.json([
        {
          id: "cf1",
          action: "invite",
          summary: {
            heading: "向 1 位成员发送任务邀请",
            lines: ["任务：组合关系练习", "成员：张同学"],
          },
          status: "pending",
          expiresAt: "2099-01-01T00:00:00Z",
          createdAt: "2026-01-01T00:00:00Z",
          clientName: "外部标注助手",
        },
      ]);
    if (url === "/api/me/confirmations/cf1" && method === "POST")
      return Response.json({ id: "cf1", status: "applied", result: {} });
    if (url === "/api/me/connections" && method === "GET")
      return Response.json([]);
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  mount(ActionInbox, { token: "session", onUnauthorized: () => undefined });
  await vi.waitFor(() => expect(root.textContent).toContain("外部标注助手"));
  await vi.waitFor(() =>
    expect(root.textContent).toContain("向 1 位成员发送任务邀请"),
  );
  expect(root.textContent).toContain("任务：组合关系练习");
  expect(root.textContent).toContain("来自应用：外部标注助手");
  expect(root.textContent).not.toContain("c1");
  expect(root.querySelector("input")).toBeNull();
  // Confirm a pending agent operation explicitly.
  buttonByText("确认执行").click();
  await vi.waitFor(() =>
    expect(root.textContent).toContain("已确认并执行该操作"),
  );
  expect(
    calls.some(
      (call) =>
        call.method === "POST" &&
        call.url === "/api/me/confirmations/cf1" &&
        call.body.decision === "approve",
    ),
  ).toBe(true);
  app.unmount();
  mount(ConnectedApps, { token: "session" });
  await vi.waitFor(() => expect(root.textContent).toContain("外部标注助手"));
  expect(root.textContent).toContain("MCP");
  buttonByText("撤销").click();
  await nextTick();
  buttonByText("确认撤销").click();
  await vi.waitFor(() =>
    expect(root.textContent).toContain("已撤销该应用的访问权限"),
  );
  expect(
    calls.some(
      (call) =>
        call.method === "POST" && call.url === "/api/me/connections/c1/revoke",
    ),
  ).toBe(true);
  expect(root.textContent).toContain("已撤销该应用的访问权限");
});

it("navigates to a page with one task deadline and separates member controls", async () => {
  const { default: TaskPage } = await import("../src/TaskPage.vue");
  const { parseRoute, hashForRoute } = await import("../src/routing");
  const task = {
    id: "test-task",
    title: "论证练习",
    created: true,
    canManage: true,
  };
  const route = { name: "tasks", view: "created", id: task.id };
  expect(parseRoute(hashForRoute(route))).toEqual(route);
  const items = ["裁定书", "判决书"].map((kind, i) => ({
    kind,
    id: String(i),
    stage: "annotation",
    epoch: 0,
    closed: false,
    participants: [],
    deadline: null,
    assigned: 0,
    submitted: 0,
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) =>
      Response.json(String(url).endsWith("/progress") ? items : []),
    ),
  );
  mount(TaskPage, { token: "test", tasks: [task], task });
  await vi.waitFor(() => expect(root.textContent).toContain("判决书"));
  expect(root.querySelector('[role="dialog"]')).toBeNull();
  expect(root.textContent.match(/截止时间/g)).toHaveLength(1);
  expect(root.textContent).not.toContain("刷新");
  buttonByText("设置").click();
  await nextTick();
  expect(root.querySelectorAll(".deadline-picker")).toHaveLength(1);
  expect(
    root.querySelectorAll(".progress-entry button.face-stack"),
  ).toHaveLength(2);
  expect(root.textContent.match(/结束任务提交/g)).toHaveLength(1);
  buttonByText("参与者").click();
  await vi.waitFor(() => expect(root.textContent).toContain("邀请成员"));
  expect(root.querySelector('input[type="datetime-local"]')).toBeNull();
  expect(root.textContent).not.toContain("刷新参与者");
});

it("keeps a failed notification available for retry and respects later navigation", async () => {
  const item = {
    id: "n1",
    taskId: "t1",
    kind: "accepted",
    createdAt: "2026-01-01T00:00:00Z",
    read: true,
  };
  let finish;
  let attempts = 0;
  const { fetchMock } = signedInFetch({
    "GET /api/notifications": () => Response.json([item]),
    "GET /api/notifications/n1": () => {
      if (++attempts === 1) throw new Error("offline");
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  window.history.replaceState(null, "", "#/notifications");
  mountApp(fetchMock, { session: { "arg.session.token": "session-token" } });
  const row = () => root.querySelector(".notice-row");
  await vi.waitFor(() => expect(row()).toBeTruthy());
  row().click();
  await vi.waitFor(() => expect(attempts).toBe(1));
  await vi.waitFor(() =>
    expect(row()?.getAttribute("aria-busy")).toBe("false"),
  );
  row().click();
  row().click();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(attempts).toBe(2);
  buttonByLabel("我的文书").click();
  finish(Response.json(item));
  await nextTick();
  await vi.waitFor(() =>
    expect(root.querySelector(".search-box")).toBeTruthy(),
  );
});
