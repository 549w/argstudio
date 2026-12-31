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
  function DocumentEditorStub(props: {
    title?: string;
    readonly?: boolean;
    disableExport?: boolean;
  }) {
    return (
      <div className="editor-stub">
        <span className="stub-title">{props.title}</span>
        <span className="stub-mode">
          {props.readonly
            ? "readonly"
            : props.disableExport
              ? "trial"
              : "editable"}
        </span>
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

function cloudDocument() {
  return {
    ...labor,
    documentId: "cloud-1",
    versionId: "cloud-v1",
    metadata: { ...labor.metadata, title: "我的劳务案" },
  };
}

function mount(
  options: {
    local?: Record<string, string>;
    session?: Record<string, string>;
    fetch?: any;
  } = {},
) {
  const fetchMock = options.fetch ?? vi.fn(async () => Response.json([]));
  vi.stubGlobal("localStorage", storage(options.local));
  vi.stubGlobal("sessionStorage", storage(options.session));
  vi.stubGlobal("fetch", fetchMock);
  window.argDesktop = {
    readLibrary: async () => "[]",
    writeLibrary: async () => undefined,
  } as any;
  const store = createWorkbenchStore();
  const view = render(
    <WorkbenchProvider store={store}>
      <App />
    </WorkbenchProvider>,
  );
  return { ...view, fetchMock, store };
}

const buttonByText = (text: string, root: ParentNode = document.body) =>
  [...root.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === text,
  ) as HTMLButtonElement | undefined;
const buttonByLabel = (label: string, root: ParentNode = document.body) =>
  root.querySelector(
    `button[aria-label="${label}"]`,
  ) as HTMLButtonElement | null;

function signedInFetch(
  overrides: Record<
    string,
    (url: string, init?: RequestInit, requests?: any[]) => any
  > = {},
) {
  const doc = cloudDocument();
  const requests: any[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? "GET", init });
    if (overrides[url]) return overrides[url]!(url, init, requests);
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
    if (url === "/api/me/confirmations") return Response.json([]);
    if (url === "/api/documents") return Response.json([]);
    throw new Error(`Unexpected request ${url}`);
  });
  return { fetchMock, requests, doc };
}

it("keeps unauthenticated visitors on the landing page with login and trial only", async () => {
  const fetchMock = vi.fn(async () => {
    throw new Error("guest landing must not call the API");
  });
  const { container } = mount({ fetch: fetchMock });
  await waitFor(() =>
    expect(container.textContent).toContain("体验内置劳务合同纠纷案例"),
  );
  expect(container.textContent).toContain("法律论证工作台");
  expect(container.textContent).toContain("微信扫码登录");
  expect(buttonByLabel("我的文书", container)).toBeNull();
  expect(buttonByLabel("我的任务", container)).toBeNull();
  expect(buttonByLabel("新建", container)).toBeNull();
  expect(container.textContent).not.toContain("继续本机使用");
  expect(container.textContent).not.toContain("本机文书");
  expect(container.textContent).not.toContain("最近打开");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("keeps guests out of formal workbench routes", async () => {
  const fetchMock = vi.fn(async () => {
    throw new Error("guest must not call the API");
  });
  window.history.replaceState(null, "", "#/library");
  const { container } = mount({ fetch: fetchMock });
  await waitFor(() =>
    expect(container.textContent).toContain("体验内置劳务合同纠纷案例"),
  );
  await waitFor(() => expect(window.location.hash).toBe("#/"));
  expect(container.querySelector(".sidebar")).toBeNull();
  expect(container.querySelector(".page-content")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("opens the built-in trial case without login and without cloud writes", async () => {
  const fetchMock = vi.fn(async () => {
    throw new Error("trial must not call the API");
  });
  window.history.replaceState(null, "", "#/experience");
  const { container } = mount({ fetch: fetchMock });
  await waitFor(() =>
    expect(container.querySelector(".stub-title")?.textContent).toBe(
      "劳务合同纠纷案",
    ),
  );
  expect(container.querySelector(".stub-mode")?.textContent).toBe("trial");
  expect(container.querySelector(".trial-banner")?.textContent).toContain(
    "体验模式",
  );
  expect(container.textContent).toContain("不会写入任何账号");
  expect(buttonByLabel("我的文书", container)).toBeNull();
  expect(buttonByLabel("新建", container)).toBeNull();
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
  const { container } = mount({
    fetch: fetchMock,
    session: { "arg.session.token": "session-token" },
  });
  await waitFor(() => expect(container.textContent).toContain("我的劳务案"));
  expect(buttonByLabel("我的文书", container)).not.toBeNull();
  const fab = buttonByLabel("新建", container);
  expect(fab).not.toBeNull();
  expect(fab!.classList.contains("fab")).toBe(true);
  expect(container.querySelector(".workspace-bar .global-create")).toBeNull();
  expect(container.textContent).not.toContain("本机文书");
  expect(container.textContent).not.toContain("cloud-1");
  expect(container.textContent).not.toContain("cloud-v1");

  fireEvent.click(container.querySelector(".row-menu-btn")!);
  await waitFor(() => expect(container.textContent).toContain("查看详情"));
  fireEvent.click(buttonByText("查看详情", container)!);
  await waitFor(() =>
    expect(container.querySelector(".detail-dialog")).not.toBeNull(),
  );
  const detail = container.querySelector(".detail-dialog")!;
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
  expect(buttonByText("删除文书", detail)).toBeUndefined();
  expect(buttonByText("复制文书", detail)).toBeUndefined();
  expect(buttonByText("打开文书", detail)).toBeUndefined();
  expect(detail.querySelectorAll("button")).toHaveLength(2);
});

it("keeps export, copy, task and delete actions in the library row menu", async () => {
  const doc = cloudDocument();
  const requests: { url: string; method: string }[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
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
  const { container } = mount({
    fetch: fetchMock,
    session: { "arg.session.token": "session-token" },
  });
  await waitFor(() => expect(container.textContent).toContain("我的劳务案"));
  fireEvent.click(container.querySelector(".row-menu-btn")!);
  await waitFor(() => expect(container.textContent).toContain("删除文书"));
  for (const label of [
    "打开",
    "查看详情",
    "导出…",
    "复制文书",
    "用该文书创建任务",
    "删除文书",
  ])
    expect(buttonByText(label, container)).toBeDefined();
  fireEvent.click(buttonByText("删除文书", container)!);
  await waitFor(() =>
    expect(
      container.querySelector('[aria-label="确认删除文书"]'),
    ).not.toBeNull(),
  );
  const confirm = container.querySelector(
    '[aria-label="确认删除文书"] .danger',
  ) as HTMLButtonElement;
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(
      requests.some(
        (item) =>
          item.url === "/api/documents/cloud-1" && item.method === "DELETE",
      ),
    ).toBe(true),
  );
  await waitFor(() =>
    expect(
      container.querySelectorAll(".doc-row:not(.sample-row)"),
    ).toHaveLength(0),
  );
});

it("shows the floating create button on main workspace pages with document and task options", async () => {
  const { fetchMock } = signedInFetch();
  const { container } = mount({
    fetch: fetchMock,
    session: { "arg.session.token": "session-token" },
  });
  await waitFor(() => expect(buttonByLabel("新建", container)).not.toBeNull());
  for (const page of ["概览", "我的文书", "我的任务", "通知"]) {
    const nav = buttonByLabel(page, container);
    expect(nav).not.toBeNull();
    fireEvent.click(nav!);
    await waitFor(() =>
      expect(buttonByLabel("新建", container)).not.toBeNull(),
    );
  }
  fireEvent.click(buttonByLabel("新建", container)!);
  await waitFor(() => expect(container.textContent).toContain("新建文书"));
  expect(container.textContent).toContain("新建任务");
  for (const label of ["粘贴原文", "导入文书", "科研任务", "教学任务"])
    expect(container.querySelector(".fab-menu")?.textContent).toContain(label);
  const taskItem = [...container.querySelectorAll(".fab-menu button")].find(
    (element) => element.textContent?.includes("科研任务"),
  )!;
  fireEvent.click(taskItem);
  await waitFor(() =>
    expect(container.querySelector(".task-create-dialog")).not.toBeNull(),
  );
  expect(container.querySelector('[aria-label="任务类型"]')).not.toBeNull();
  expect(container.textContent).toContain("科研");
  expect(container.textContent).toContain("教学");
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
  const fetchMock = vi.fn(async (url: string) => {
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
    if (url === "/api/invitations") return Response.json([]);
    if (url === "/api/documents") return Response.json([]);
    if (url === "/api/notifications") return Response.json([]);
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
          metadata: { title: "教学文书" },
          assigned: 1,
          submitted: 1,
          effectiveSubmitted: 1,
          reviewers: 0,
          exported: false,
          lesson: null,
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
  const { container } = mount({
    fetch: fetchMock,
    session: { "arg.session.token": "session-token" },
  });
  await waitFor(() => expect(container.textContent).toContain("劳务案练习"));
  await waitFor(() => expect(container.textContent).toContain("张老师"));
  expect(container.textContent).toContain("不限期");
  expect(buttonByText("继续标注", container)).toBeDefined();
  await waitFor(() => expect(container.textContent).toContain("教学练习"));
  await waitFor(() => expect(container.textContent).toContain("已有 1 人参与"));
  fireEvent.click(buttonByText("筛选", container)!);
  const filterPanel = await waitFor(() =>
    screen.getByRole("dialog", { name: "筛选任务" }),
  );
  fireEvent.click(
    [...filterPanel.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("我管理的"))!
      .querySelector("input")!,
  );
  await waitFor(() =>
    expect(container.textContent).not.toContain("劳务案练习"),
  );
  expect(container.textContent).toContain("教学练习");
  expect(container.textContent).toContain("已有 1 人参与");
  expect(container.textContent).not.toContain("李同学");
  expect(container.textContent).not.toContain("原始判决书");
  expect(container.querySelectorAll(".arg-task-card")).toHaveLength(1);
  expect(container.textContent).not.toContain("云端教学");
  expect(buttonByText("创建科研任务", container)).toBeUndefined();
  expect(buttonByText("创建教学任务", container)).toBeUndefined();
  for (const secret of [
    "a1",
    "t1",
    "t2",
    "item-1",
    "case-2",
    "student-b",
    "copy-b",
  ])
    expect(container.textContent).not.toContain(secret);
});
