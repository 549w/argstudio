// @vitest-environment happy-dom
import { createApp } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import labor from "../../../packages/contracts/examples/labor.json";

vi.mock("../src/DocumentEditor.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    __esModule: true,
    default: defineComponent({
      name: "DocumentEditorStub",
      props: [
        "doc",
        "title",
        "locked",
        "readonly",
        "readonlyHint",
        "allowReadonlyExport",
        "disableExport",
        "docKey",
      ],
      setup(props) {
        return () =>
          h("div", { class: "editor-stub" }, [
            h("span", { class: "stub-title" }, props.title),
            h(
              "span",
              { class: "stub-mode" },
              props.readonly
                ? "readonly"
                : props.disableExport
                  ? "trial"
                  : "editable",
            ),
          ]);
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

const { document, window, Response } = globalThis;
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

function cloudDocument() {
  return {
    ...labor,
    documentId: "cloud-1",
    versionId: "cloud-v1",
    metadata: { ...labor.metadata, title: "我的劳务案" },
  };
}

function mount(options = {}) {
  const fetchMock = options.fetch ?? vi.fn(async () => Response.json([]));
  vi.stubGlobal("localStorage", storage(options.local));
  vi.stubGlobal("sessionStorage", storage(options.session));
  vi.stubGlobal("fetch", fetchMock);
  window.argDesktop = {
    readLibrary: async () => "[]",
    writeLibrary: async () => undefined,
  };
  root = document.createElement("div");
  document.body.append(root);
  app = createApp(App);
  app.mount(root);
  return { root, fetchMock };
}

const buttonByText = (text) =>
  [...root.querySelectorAll("button")].find(
    (element) => element.textContent.trim() === text,
  );
const buttonByLabel = (label) =>
  root.querySelector(`button[aria-label="${label}"]`);

function signedInFetch(overrides = {}) {
  const doc = cloudDocument();
  const requests = [];
  const fetchMock = vi.fn(async (url, init) => {
    requests.push({ url, method: init?.method ?? "GET", init });
    if (overrides[url]) return overrides[url](url, init, requests);
    if (url === "/api/me")
      return Response.json({
        id: "student",
        displayName: "学生",
        avatar: null,
      });
    if (url === "/api/tasks") return Response.json([]);
    if (url === "/api/assignments") return Response.json([]);
    if (url === "/api/invitations") return Response.json([]);
    if (url === "/api/notifications") return Response.json([]);
    if (url === "/api/documents") return Response.json([]);
    throw new Error(`Unexpected request ${url}`);
  });
  return { fetchMock, requests, doc };
}

it("keeps unauthenticated visitors on the landing page with login and trial only", async () => {
  const fetchMock = vi.fn(async () => {
    throw new Error("guest landing must not call the API");
  });
  mount({ fetch: fetchMock });
  await vi.waitFor(() =>
    expect(root.textContent).toContain("体验内置劳务合同纠纷案例"),
  );
  expect(root.textContent).toContain("法律论证工作台");
  expect(root.textContent).toContain("微信扫码登录");
  expect(buttonByLabel("我的文书")).toBeNull();
  expect(buttonByLabel("我的任务")).toBeNull();
  expect(buttonByLabel("新建")).toBeNull();
  expect(root.textContent).not.toContain("继续本机使用");
  expect(root.textContent).not.toContain("本机文书");
  expect(root.textContent).not.toContain("最近打开");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("keeps guests out of formal workbench routes", async () => {
  const fetchMock = vi.fn(async () => {
    throw new Error("guest must not call the API");
  });
  window.history.replaceState(null, "", "#/library");
  mount({ fetch: fetchMock });
  await vi.waitFor(() =>
    expect(root.textContent).toContain("体验内置劳务合同纠纷案例"),
  );
  await vi.waitFor(() => expect(window.location.hash).toBe("#/"));
  expect(root.querySelector(".sidebar")).toBeNull();
  expect(root.querySelector(".page-content")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("opens the built-in trial case without login and without cloud writes", async () => {
  const fetchMock = vi.fn(async () => {
    throw new Error("trial must not call the API");
  });
  window.history.replaceState(null, "", "#/experience");
  mount({ fetch: fetchMock });
  await vi.waitFor(() =>
    expect(root.querySelector(".stub-title")?.textContent).toBe(
      "劳务合同纠纷案",
    ),
  );
  expect(root.querySelector(".stub-mode").textContent).toBe("trial");
  expect(root.querySelector(".trial-banner").textContent).toContain("体验模式");
  expect(root.textContent).toContain("不会写入任何账号");
  expect(buttonByLabel("我的文书")).toBeNull();
  expect(buttonByLabel("新建")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("shows cloud documents, floating create and a read-only detail dialog after login", async () => {
  const doc = cloudDocument();
  const { fetchMock } = signedInFetch({
    "/api/documents": () =>
      Response.json([
        {
          id: "cloud-1",
          head: "cloud-v1",
          origin: null,
          metadata: doc.metadata,
        },
      ]),
    "/api/documents/cloud-1": () =>
      Response.json({
        document: doc,
        history: [
          {
            id: "cloud-v1",
            parent: null,
            author: "student",
            created: "2026-01-01T00:00:00Z",
          },
        ],
      }),
  });
  window.history.replaceState(null, "", "#/library");
  mount({
    fetch: fetchMock,
    session: { "arg.session.token": "session-token" },
  });
  await vi.waitFor(() => expect(root.textContent).toContain("我的劳务案"));
  expect(buttonByLabel("我的文书")).not.toBeNull();
  const fab = buttonByLabel("新建");
  expect(fab).not.toBeNull();
  expect(fab.classList.contains("fab")).toBe(true);
  expect(root.querySelector(".workspace-bar .global-create")).toBeNull();
  expect(root.textContent).not.toContain("本机文书");
  expect(root.textContent).not.toContain("cloud-1");
  expect(root.textContent).not.toContain("cloud-v1");

  root.querySelector(".row-menu-btn").click();
  await vi.waitFor(() => expect(root.textContent).toContain("查看详情"));
  buttonByText("查看详情").click();
  await vi.waitFor(() =>
    expect(root.querySelector(".detail-dialog")).not.toBeNull(),
  );
  const detail = root.querySelector(".detail-dialog");
  expect(detail.textContent).toContain("我的劳务案");
  expect(detail.textContent).toContain("适用规范");
  expect(detail.textContent).toContain("创建时间");
  expect(detail.textContent).toContain("最近修改");
  expect(detail.textContent).toContain("标注内容");
  expect(detail.textContent).toContain("版本");
  expect(detail.textContent).not.toContain("文书标识");
  expect(detail.textContent).not.toContain("本机版本");
  expect(detail.textContent).not.toContain("cloud-1");
  expect(detail.textContent).not.toContain("cloud-v1");
  expect(buttonByText("删除文书")).toBeUndefined();
  expect(buttonByText("复制文书")).toBeUndefined();
  expect(buttonByText("打开文书")).toBeUndefined();
  expect(detail.querySelectorAll("button")).toHaveLength(2);
});

it("keeps export, copy, task and delete actions in the library row menu", async () => {
  const doc = cloudDocument();
  const requests = [];
  const fetchMock = vi.fn(async (url, init) => {
    const method = init?.method ?? "GET";
    requests.push({ url, method });
    if (url === "/api/me")
      return Response.json({
        id: "student",
        displayName: "学生",
        avatar: null,
      });
    if (
      url === "/api/tasks" ||
      url === "/api/assignments" ||
      url === "/api/invitations" ||
      url === "/api/notifications"
    )
      return Response.json([]);
    if (url === "/api/documents" && method === "GET")
      return Response.json([
        {
          id: "cloud-1",
          head: "cloud-v1",
          origin: null,
          metadata: doc.metadata,
        },
      ]);
    if (url === "/api/documents/cloud-1" && method === "GET")
      return Response.json({
        document: doc,
        history: [
          {
            id: "cloud-v1",
            parent: null,
            author: "student",
            created: "2026-01-01T00:00:00Z",
          },
        ],
      });
    if (url === "/api/documents/cloud-1" && method === "DELETE")
      return Response.json({ ok: true });
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  window.history.replaceState(null, "", "#/library");
  mount({
    fetch: fetchMock,
    session: { "arg.session.token": "session-token" },
  });
  await vi.waitFor(() => expect(root.textContent).toContain("我的劳务案"));
  root.querySelector(".row-menu-btn").click();
  await vi.waitFor(() => expect(root.textContent).toContain("删除文书"));
  for (const label of [
    "打开",
    "查看详情",
    "导出…",
    "复制文书",
    "用该文书创建任务",
    "删除文书",
  ])
    expect(buttonByText(label)).toBeDefined();
  buttonByText("删除文书").click();
  await vi.waitFor(() =>
    expect(root.querySelector('[aria-label="确认删除文书"]')).not.toBeNull(),
  );
  const confirm = root.querySelector('[aria-label="确认删除文书"] .danger');
  confirm.click();
  await vi.waitFor(() =>
    expect(
      requests.some(
        (item) =>
          item.url === "/api/documents/cloud-1" && item.method === "DELETE",
      ),
    ).toBe(true),
  );
  await vi.waitFor(() =>
    expect(root.querySelectorAll(".doc-row:not(.sample-row)")).toHaveLength(0),
  );
});

it("shows the floating create button on main workspace pages with document and task options", async () => {
  const { fetchMock } = signedInFetch();
  mount({
    fetch: fetchMock,
    session: { "arg.session.token": "session-token" },
  });
  await vi.waitFor(() => expect(buttonByLabel("新建")).not.toBeNull());
  for (const page of ["概览", "我的文书", "我的任务", "通知"]) {
    const nav = buttonByLabel(page);
    expect(nav).not.toBeNull();
    nav.click();
    await vi.waitFor(() => expect(buttonByLabel("新建")).not.toBeNull());
  }
  buttonByLabel("新建").click();
  await vi.waitFor(() => expect(root.textContent).toContain("新建文书"));
  expect(root.textContent).toContain("新建任务");
  [...root.querySelectorAll(".fab-menu button")]
    .find((element) => element.textContent.includes("新建任务"))
    .click();
  await vi.waitFor(() =>
    expect(root.querySelector(".task-create-dialog")).not.toBeNull(),
  );
  expect(root.querySelector('[aria-label="任务类型"]')).not.toBeNull();
  expect(root.textContent).toContain("科研");
  expect(root.textContent).toContain("教学");
});

it("renders the task center as participating and created task lists without internal ids", async () => {
  const assignment = {
    id: "a1",
    taskId: "t1",
    title: "劳务案练习",
    documentId: "d1",
    versionId: "v1",
    creator: "张老师",
    creatorId: "teacher",
    inviter: "张老师",
    role: "annotator",
    deadline: null,
    stage: "annotation",
    closed: false,
    epoch: 0,
    actions: { save: true, submit: true, compare: false, decide: false },
    submittedVersionId: null,
    taskDocumentId: "item-1",
  };
  const createdTask = {
    id: "t2",
    title: "教学练习",
    creatorId: "student",
    creator: "我",
    participating: false,
    canManage: true,
    created: true,
    teaching: true,
    workflow: false,
  };
  const participantRow = {
    ...assignment,
    id: "copy-b",
    taskId: "t2",
    title: "教学练习",
    actor: "student-b",
    role: "annotator",
    submittedVersionId: "v9",
  };
  const fetchMock = vi.fn(async (url) => {
    if (url === "/api/me")
      return Response.json({
        id: "student",
        displayName: "学生",
        avatar: null,
      });
    if (url === "/api/tasks")
      return Response.json([
        {
          id: "t1",
          title: "劳务案练习",
          creatorId: "teacher",
          creator: "张老师",
          participating: true,
          canManage: false,
          created: false,
          teaching: false,
          workflow: false,
        },
        createdTask,
      ]);
    if (url === "/api/assignments") return Response.json([assignment]);
    if (
      url === "/api/invitations" ||
      url === "/api/documents" ||
      url === "/api/notifications"
    )
      return Response.json([]);
    if (url === "/api/tasks/t2/progress")
      return Response.json([
        {
          id: "case-2",
          stage: "annotation",
          epoch: 0,
          deadline: null,
          closed: false,
          final: null,
          participants: [participantRow],
          documentId: "d2",
          kind: "原始判决书",
          assigned: 1,
          submitted: 1,
          reviewers: 0,
        },
      ]);
    if (url === "/api/tasks/t2/participants")
      return Response.json([
        {
          invitation: "i1",
          actor: "student-b",
          display: "李同学",
          role: "annotator",
          assignments: ["copy-b"],
        },
      ]);
    throw new Error(`Unexpected request ${url}`);
  });
  window.history.replaceState(null, "", "#/tasks");
  mount({
    fetch: fetchMock,
    session: { "arg.session.token": "session-token" },
  });
  await vi.waitFor(() => expect(root.textContent).toContain("我参与的任务"));
  await vi.waitFor(() => expect(root.textContent).toContain("劳务案练习"));
  expect(root.textContent).toContain("张老师");
  expect(root.textContent).toContain("不限期");
  buttonByText("我创建的任务").click();
  await vi.waitFor(() => expect(root.textContent).toContain("已提交"));
  expect(root.textContent).not.toContain("李同学");
  expect(root.textContent).not.toContain("原始判决书");
  expect(root.querySelectorAll(".creator-open")).toHaveLength(1);
  expect(root.textContent).not.toContain("云端教学");
  expect(buttonByText("创建科研任务")).toBeUndefined();
  expect(buttonByText("创建教学任务")).toBeUndefined();
  for (const secret of [
    "a1",
    "t1",
    "t2",
    "item-1",
    "case-2",
    "student-b",
    "copy-b",
  ])
    expect(root.textContent).not.toContain(secret);
});
