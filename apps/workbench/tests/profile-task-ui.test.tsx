// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import labor from "../../../packages/contracts/examples/labor.json";

vi.mock("../src/features/documents/DocumentEditor", async () => {
  function DocumentEditorStub(props: { title?: string }) {
    return (
      <div className="editor-stub">
        <span className="stub-title">{props.title}</span>
      </div>
    );
  }
  return { DocumentEditor: DocumentEditorStub };
});

vi.mock("../src/features/tasks/CloudExports", () => {
  const CloudExports = () => null;
  return { CloudExports };
});

vi.mock("../src/features/documents/ArgumentCanvas", async () => {
  const React = await import("react");
  const ArgumentCanvas = React.forwardRef(function ArgumentCanvasStub(
    _props: unknown,
    ref: React.ForwardedRef<unknown>,
  ) {
    React.useImperativeHandle(ref, () => ({
      center() {},
      fit() {},
      focusArgument() {},
      zoomIn() {},
      zoomOut() {},
      resetZoom() {},
      selectionAnchor() {
        return null;
      },
      saveImage() {
        return Promise.resolve(new Blob());
      },
    }));
    return <div className="canvas-stub" />;
  });
  return { ArgumentCanvas };
});

import { App } from "../src/app/App";
import { WorkbenchProvider } from "../src/state/WorkbenchContext";
import { createWorkbenchStore } from "../src/state/workbenchStore";
import { ConnectedApps } from "../src/features/settings/ConnectedApps";
import { ActionInbox } from "../src/features/notifications/ActionInbox";
import { TaskCreateDialog } from "../src/features/tasks/TaskCreateDialog";
import { TaskPage } from "../src/features/tasks/TaskPage";
import { parseRoute, hashForRoute } from "../src/routing";

const { window, Response } = globalThis;

afterEach(() => {
  cleanup();
  delete window.argDesktop;
  window.history.replaceState(null, "", "#/");
  vi.unstubAllGlobals();
});

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) =>
      void values.set(key, String(value)),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
  };
}

function mountApp(
  fetchMock: any,
  options: {
    session?: Record<string, string>;
    local?: Record<string, string>;
  } = {},
) {
  vi.stubGlobal("localStorage", storage(options.local));
  vi.stubGlobal("sessionStorage", storage(options.session));
  vi.stubGlobal("fetch", fetchMock);
  window.argDesktop = {
    readLibrary: async () => "[]",
    writeLibrary: async () => undefined,
    readPending: async () => null,
    writePending: async () => undefined,
  } as any;
  const store = createWorkbenchStore();
  const view = render(
    <WorkbenchProvider store={store}>
      <App />
    </WorkbenchProvider>,
  );
  return { ...view, store };
}

const buttonByText = (text: string, root: HTMLElement = document.body) =>
  [...root.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === text,
  ) as HTMLButtonElement | undefined;
const buttonByLabel = (label: string, root: HTMLElement = document.body) =>
  root.querySelector(
    `button[aria-label="${label}"]`,
  ) as HTMLButtonElement | null;

function signedInFetch(
  extra: Record<
    string,
    (url: string, init: RequestInit, requests: any[]) => any
  > = {},
) {
  const requests: any[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requests.push({ url, method, init });
    const key = method + " " + url;
    const handler = extra[key];
    if (handler) return handler(url, init as RequestInit, requests);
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

it("shows a real profile entry, quiet status and a minimal new document chooser", async () => {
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
  const { container } = mountApp(fetchMock, {
    session: { "arg.session.token": "session-token" },
  });
  await waitFor(() =>
    expect(container.querySelector(".library-page .search-box")).not.toBeNull(),
  );
  await waitFor(() => expect(container.textContent).toContain("我的劳务案"));
  const sidebar = container.querySelector(".sidebar")!;
  expect(sidebar.textContent).not.toContain("成果导出");
  expect(sidebar.textContent).not.toContain("云端已连接");
  expect(sidebar.textContent).not.toContain("退出登录");
  const profile = container.querySelector(".side-profile") as HTMLElement;
  expect(profile).not.toBeNull();
  expect(profile.textContent).toContain("林同学");
  expect(profile.getAttribute("aria-label")).toContain("我的");
  expect(container.textContent).not.toContain("云端工作区就绪");
  expect(container.querySelector(".library-page .search-box")).not.toBeNull();

  // Profile entry opens the shared account page.
  fireEvent.click(profile);
  await waitFor(() =>
    expect(container.querySelector(".profile-page")).not.toBeNull(),
  );
  expect(container.textContent).not.toContain("个人资料");
  expect(container.textContent).toContain("已连接的应用");
  expect(container.textContent).not.toContain("关于");
  expect(container.textContent).toContain("退出登录");
  expect(window.location.hash).toBe("#/me");

  // New document chooser lists only import and paste, without subtitles or cancel.
  fireEvent.click(buttonByLabel("新建", container)!);
  await waitFor(() => expect(container.textContent).toContain("新建任务"));
  const docItem = [...container.querySelectorAll(".fab-menu button")].find(
    (element) => element.textContent?.includes("新建文书"),
  )!;
  fireEvent.click(docItem);
  await waitFor(() =>
    expect(container.querySelector(".source-grid")).not.toBeNull(),
  );
  const dialog = container.querySelector(
    '.dialog[aria-label="新建文书"]',
  ) as HTMLElement;
  expect(dialog).not.toBeNull();
  const labels = [...dialog.querySelectorAll(".source-option")].map((item) =>
    item.textContent?.trim(),
  );
  expect(labels).toEqual(["导入文件", "粘贴原文"]);
  expect(dialog.textContent).not.toContain("派生");
  expect(dialog.textContent).not.toContain("说明");
  expect(buttonByText("取消", dialog)).toBeUndefined();
  expect(
    (document.activeElement as HTMLElement).closest('[aria-modal="true"]'),
  ).toBeTruthy();
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      isComposing: true,
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(container.querySelector(".source-grid")).toBeTruthy();
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  await waitFor(() =>
    expect(container.querySelector(".source-grid")).toBeNull(),
  );
});

it("opens the copy dialog with annotations included by default and can create a clean copy with another notation", async () => {
  const requests: any[] = [];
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
  const { container } = mountApp(fetchMock, {
    session: { "arg.session.token": "session-token" },
  });
  await waitFor(() =>
    expect(container.querySelector(".row-menu-btn")).not.toBeNull(),
  );
  await waitFor(() => expect(container.textContent).toContain("我的劳务案"));
  fireEvent.click(container.querySelector(".row-menu-btn")!);
  await waitFor(() =>
    expect(buttonByText("复制选项…", container)).toBeDefined(),
  );
  fireEvent.click(buttonByText("复制选项…", container)!);
  await waitFor(() =>
    expect(
      container.querySelector('.dialog[aria-label="复制文书"]'),
    ).not.toBeNull(),
  );
  const dialog = container.querySelector(
    '.dialog[aria-label="复制文书"]',
  ) as HTMLElement;
  const include = dialog.querySelector(
    'input[type="checkbox"]',
  ) as HTMLInputElement;
  expect(include.checked).toBe(true);
  const titleInput = dialog.querySelector(
    "input:not([type])",
  ) as HTMLInputElement;
  fireEvent.change(titleInput, { target: { value: "空白副本" } });
  fireEvent.click(include);
  await waitFor(() => expect(dialog.querySelector("select")).not.toBeNull());
  const notation = dialog.querySelector("select") as HTMLSelectElement;
  const custom = [...notation.options].find((option) =>
    option.textContent?.includes("新建规范版本"),
  )!;
  fireEvent.change(notation, { target: { value: custom.value } });
  await waitFor(() =>
    expect(
      dialog.querySelectorAll("input[type='text'], input:not([type])").length,
    ).toBeGreaterThanOrEqual(2),
  );
  const versionInput = [
    ...dialog.querySelectorAll("input[type='text'], input:not([type])"),
  ].at(-1) as HTMLInputElement;
  fireEvent.change(versionInput, { target: { value: "custom-2" } });
  const confirm = [...dialog.querySelectorAll("button")].find(
    (element) =>
      element.textContent?.trim() === "复制文书" &&
      element.getAttribute("type") === "submit",
  );
  expect(confirm).toBeTruthy();
  fireEvent.submit(dialog.querySelector("form")!);
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toMatchObject({
    includeAnnotations: false,
    title: "空白副本",
    notation: { version: "custom-2" },
  });
  await waitFor(() =>
    expect(container.textContent).toContain("已复制为《空白副本》"),
  );
  expect(confirm).toBeTruthy();
});

it("shares teaching task creation skeleton, validates annotations, previews and invites historical members", async () => {
  const requests: any[] = [];
  const taskResponse = {
    id: "task-1",
    items: ["item-1"],
    invitations: [],
  };
  const collaborators = [
    {
      actor: "u1",
      display: "张同学",
      avatar: null,
      lastCollaboratedAt: "2026-01-01T00:00:00Z",
      sharedTaskCount: 2,
    },
    {
      actor: "u2",
      display: "李同学",
      avatar: "data:image/png;base64,AAAA",
      lastCollaboratedAt: "2026-01-01T00:00:00Z",
      sharedTaskCount: 1,
    },
  ];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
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
    if (method === "GET" && url === "/api/me")
      return Response.json({ id: "teacher" });
    if (method === "GET" && url.startsWith("/api/collaborators")) {
      const parsed = new URL(url, "http://localhost");
      const q = (parsed.searchParams.get("q") ?? "").toLowerCase();
      return Response.json({
        people: collaborators.filter((person) =>
          person.display.toLowerCase().includes(q),
        ),
        nextCursor: null,
      });
    }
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
  const opened: string[] = [];
  const created: any[] = [];
  const { container } = render(
    <TaskCreateDialog
      token="session"
      documents={[annotated as any, clean as any]}
      preset={null}
      onClose={() => undefined}
      onCreated={(task) => created.push(task)}
      onOpenDocument={(id) => opened.push(id)}
      onRefreshed={() => undefined}
      onUnauthorized={() => undefined}
    />,
  );
  // Shared controls stay in place when switching task types.
  const titleInput = container.querySelector(
    'input[placeholder="任务名称"]',
  ) as HTMLInputElement;
  fireEvent.change(titleInput, { target: { value: "组合关系练习" } });
  const research = container.querySelector(
    'input[type="radio"][value="research"]',
  ) as HTMLInputElement;
  const teaching = container.querySelector(
    'input[type="radio"][value="teaching"]',
  ) as HTMLInputElement;
  expect(research.checked).toBe(true);
  // Advanced options are collapsed and do not leak across types.
  expect(container.querySelector('select[aria-label="反馈时机"]')).toBeNull();
  fireEvent.click(buttonByText("更多设置", container)!);
  await waitFor(() =>
    expect(container.textContent).toContain("使用切割、标注与裁定阶段"),
  );
  expect(container.querySelector('select[aria-label="反馈时机"]')).toBeNull();
  const workflow = [...container.querySelectorAll("input[type=checkbox]")].find(
    (input) =>
      input.closest(".task-advanced") &&
      (input as HTMLInputElement).type === "checkbox",
  ) as HTMLInputElement;
  fireEvent.click(workflow);
  fireEvent.click(teaching);
  await waitFor(() =>
    expect(
      (
        container.querySelector(
          'select[aria-label="反馈时机"]',
        ) as HTMLSelectElement
      )?.value,
    ).toBe("submitted"),
  );
  expect(titleInput.value).toBe("组合关系练习");
  expect(container.querySelector(".task-advanced")?.textContent).not.toContain(
    "使用切割",
  );
  // Choose an unannotated document under teaching: inline hint and go-to-annotate.
  const docCheckboxes = () =>
    [
      ...container.querySelectorAll(".task-doc-option input"),
    ] as HTMLInputElement[];
  fireEvent.click(docCheckboxes()[1]!);
  await waitFor(() => expect(container.textContent).toContain("需先完成标注"));
  expect(buttonByText("创建任务", container)!.disabled).toBe(true);
  fireEvent.click(buttonByText("去标注", container)!);
  expect(opened).toEqual(["doc-clean"]);
  // Replace with the annotated reference and confirm a preview before creation.
  fireEvent.click(docCheckboxes()[1]!);
  fireEvent.click(docCheckboxes()[0]!);
  expect(container.querySelector('input[type="datetime-local"]')).toBeNull();
  const time = container
    .querySelector(".deadline-picker button")!
    .textContent!.trim()
    .replace(" ", "T");
  expect(Date.parse(time)).toBeGreaterThan(Date.now());
  await waitFor(() =>
    expect(buttonByText("创建任务", container)!.disabled).toBe(false),
  );
  fireEvent.click(buttonByText("创建任务", container)!);
  await waitFor(() => expect(container.textContent).toContain("确认创建任务"));
  expect(container.textContent).toContain("组合关系练习");
  expect(requests.filter((r) => r.url === "/api/tasks")).toHaveLength(0);
  fireEvent.click(buttonByText("确认创建", container)!);
  await waitFor(() =>
    expect(requests.filter((r) => r.url === "/api/tasks")).toHaveLength(1),
  );
  const taskPosts = requests.filter((r) => r.url === "/api/tasks");
  expect(taskPosts[0]!.body).toMatchObject({
    title: "组合关系练习",
    teaching: { feedback: "submitted", record: true },
    materials: [{ from: { library: "doc-annotated", version: "ver-1" } }],
  });
  expect(taskPosts[0]!.body.deadline).toBe(new Date(time).toISOString());
  await waitFor(() => expect(created).toHaveLength(1));
  // Share step: scan QR, copy share link, pick historical members, send invite.
  await waitFor(() => expect(container.textContent).toContain("任务已创建"));
  await waitFor(() =>
    expect(
      container.querySelector('img[alt="ARG 小程序分享码"]'),
    ).not.toBeNull(),
  );
  expect(container.textContent).toContain("微信扫码分享");
  fireEvent.click(buttonByText("复制分享链接", container)!);
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("https://wxaurl.cn/mock-share"),
  );
  const search = container.querySelector(".member-search") as HTMLInputElement;
  await waitFor(() => expect(container.textContent).toContain("张同学"));
  // Collaborators are deduplicated by actor by the server.
  const memberCheckboxes = [
    ...container.querySelectorAll(".member-row input"),
  ] as HTMLInputElement[];
  expect(memberCheckboxes).toHaveLength(2);
  fireEvent.click(memberCheckboxes[0]!);
  fireEvent.click(memberCheckboxes[1]!);
  await waitFor(() => expect(container.textContent).toContain("已选 2 位成员"));
  fireEvent.change(search, { target: { value: "不存在的名字" } });
  await waitFor(() =>
    expect(container.textContent).toContain("其中 2 位不在当前列表中"),
  );
  fireEvent.keyDown(search, {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  await waitFor(() => expect(search.value).toBe(""));
  await waitFor(() =>
    expect(container.querySelectorAll(".member-row input")).toHaveLength(2),
  );
  fireEvent.click(buttonByText("发送邀请（2）", container)!);
  await waitFor(() =>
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
  await waitFor(() =>
    expect(container.textContent).toContain("已向 2 位成员发送邀请"),
  );
});

it("keeps account controls out of the inbox, lists grants and confirms pending operations", async () => {
  const calls: any[] = [];
  let connections = [
    {
      id: "c1",
      clientName: "外部标注助手",
      scope: "arg:read arg:write",
      scopes: ["arg:read", "arg:write"],
      resource: "https://arg.example/mcp",
      createdAt: "2026-01-01T00:00:00Z",
    },
  ];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({
      url,
      method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url === "/api/me/connections" && method === "GET")
      return Response.json(connections);
    if (url === "/api/me/connections/c1/revoke" && method === "POST") {
      connections = [];
      return Response.json({ ok: true });
    }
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
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const inbox = render(
    <ActionInbox token="session" onUnauthorized={() => undefined} />,
  );
  await waitFor(() =>
    expect(inbox.container.textContent).toContain("外部标注助手"),
  );
  await waitFor(() =>
    expect(inbox.container.textContent).toContain("向 1 位成员发送任务邀请"),
  );
  expect(inbox.container.textContent).toContain("任务：组合关系练习");
  expect(inbox.container.textContent).toContain("来自应用：外部标注助手");
  expect(inbox.container.textContent).not.toContain("c1");
  expect(inbox.container.querySelector("input")).toBeNull();
  // Confirm a pending agent operation explicitly.
  fireEvent.click(buttonByText("确认执行", inbox.container)!);
  await waitFor(() =>
    expect(inbox.container.textContent).toContain("已确认并执行该操作"),
  );
  expect(
    calls.some(
      (call) =>
        call.method === "POST" &&
        call.url === "/api/me/confirmations/cf1" &&
        call.body.decision === "approve",
    ),
  ).toBe(true);
  inbox.unmount();
  const apps = render(
    <ConnectedApps token="session" onUnauthorized={() => undefined} />,
  );
  await waitFor(() =>
    expect(apps.container.textContent).toContain("外部标注助手"),
  );
  expect(apps.container.textContent).toContain("MCP");
  fireEvent.click(buttonByText("撤销", apps.container)!);
  await waitFor(() =>
    expect(buttonByText("确认撤销", apps.container)).toBeDefined(),
  );
  fireEvent.click(buttonByText("确认撤销", apps.container)!);
  await waitFor(() =>
    expect(apps.container.textContent).toContain("已撤销该应用的访问权限"),
  );
  expect(
    calls.some(
      (call) =>
        call.method === "POST" && call.url === "/api/me/connections/c1/revoke",
    ),
  ).toBe(true);
  expect(apps.container.textContent).toContain("已撤销该应用的访问权限");
});

it("navigates to a page with one task deadline and separates member controls", async () => {
  const task = {
    id: "test-task",
    title: "论证练习",
    created: true,
    canManage: true,
    teaching: false,
    workflow: false,
    creator: "老师",
    creatorId: "teacher",
    participating: false,
  };
  const route = { name: "tasks", view: "created", id: task.id } as const;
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
    effectiveSubmitted: 0,
    exported: false,
    final: null,
    metadata: { title: kind },
    reviewers: 0,
    lesson: null,
  }));
  const schedule = {
    taskId: task.id,
    deadline: null,
    submissionClosed: false,
    expired: false,
    open: true,
    epoch: 0,
    capabilities: {
      isCreator: true,
      manage: true,
      manageManagers: true,
      invite: true,
      addDocuments: true,
      allocate: true,
      manageReviewers: true,
      manageSchedule: true,
      manageSubmissions: true,
      removeParticipants: true,
      review: false,
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        String(url).endsWith("/progress")
          ? items
          : String(url).endsWith("/schedule")
            ? schedule
            : [],
      ),
    ),
  );
  const { container } = render(
    <TaskPage
      token="test"
      tasks={[task as any]}
      task={task as any}
      onClose={() => undefined}
      onUnauthorized={() => undefined}
      onChanged={() => undefined}
      onNewTask={() => undefined}
      onExport={() => undefined}
    />,
  );
  await waitFor(() => expect(container.textContent).toContain("判决书"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(container.textContent?.match(/截止时间/g)).toHaveLength(1);
  expect(container.textContent).not.toContain("刷新");
  expect(container.querySelectorAll(".deadline-picker")).toHaveLength(1);
  fireEvent.click(
    container.querySelector(".deadline-picker .deadline-trigger")!,
  );
  await waitFor(() =>
    expect(screen.getByRole("dialog", { name: "选择截止时间" })).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "选择截止时间" })).toBeNull(),
  );
  expect(
    container.querySelectorAll(".progress-entry button.face-stack"),
  ).toHaveLength(2);
  fireEvent.click(screen.getByLabelText("任务更多操作"));
  await waitFor(() =>
    expect(screen.getByRole("menuitem", { name: "结束任务提交" })).toBeTruthy(),
  );
  expect(container.textContent?.match(/结束任务提交/g)).toHaveLength(1);
  fireEvent.click(screen.getByLabelText("任务更多操作"));
  await waitFor(() =>
    expect(screen.queryByRole("menuitem", { name: "结束任务提交" })).toBeNull(),
  );
  const peopleTab = [
    ...container.querySelectorAll('nav[aria-label="任务管理"] button'),
  ].find((button) => button.textContent?.startsWith("参与者"))!;
  fireEvent.click(peopleTab);
  await waitFor(() => expect(container.textContent).toContain("邀请成员"));
  await waitFor(() => expect(container.textContent).toContain("还没有参与者"));
  expect(container.querySelector('input[type="datetime-local"]')).toBeNull();
  expect(container.textContent).not.toContain("刷新参与者");
});

it("keeps a failed notification available for retry and respects later navigation", async () => {
  const item = {
    id: "n1",
    taskId: "t1",
    kind: "accepted",
    createdAt: "2026-01-01T00:00:00Z",
    read: true,
  };
  let finish: ((value: Response) => void) | undefined;
  let attempts = 0;
  const { fetchMock } = signedInFetch({
    "GET /api/notifications": () => Response.json([item]),
    "GET /api/notifications/n1": () => {
      if (++attempts === 1) throw new Error("offline");
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    },
  });
  window.history.replaceState(null, "", "#/notifications");
  const { container } = mountApp(fetchMock, {
    session: { "arg.session.token": "session-token" },
  });
  const row = () =>
    container.querySelector(".notice-item") as HTMLButtonElement | null;
  await waitFor(() => expect(row()).toBeTruthy());
  fireEvent.click(row()!);
  await waitFor(() => expect(attempts).toBe(1));
  await waitFor(() => expect(row()?.getAttribute("aria-busy")).toBe("false"));
  fireEvent.click(row()!);
  fireEvent.click(row()!);
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(attempts).toBe(2);
  fireEvent.click(buttonByLabel("我的文书", container)!);
  finish!(Response.json(item));
  await waitFor(() =>
    expect(container.querySelector(".search-box")).toBeTruthy(),
  );
});
