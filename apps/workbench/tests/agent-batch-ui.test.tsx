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
import { VersionHistory } from "../src/features/documents/VersionHistory";
import { TaskCreateDialog } from "../src/features/tasks/TaskCreateDialog";
import { buildVersionHistory } from "../src/versionHistory";

const { Response } = globalThis;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function buttonByText(text: string) {
  return screen
    .queryAllByRole("button")
    .find((element) => element.textContent?.trim() === text);
}

function requireButton(text: string) {
  const element = buttonByText(text);
  expect(element, text).toBeDefined();
  return element!;
}

function sampleDoc(versionId: string) {
  return {
    ...labor,
    versionId,
    annotations: [],
    relations: [],
    layout: {},
  };
}

function history() {
  return [
    {
      id: "V1",
      parent: null,
      author: "student",
      created: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "V2",
      parent: "V1",
      author: "student",
      created: "2026-01-02T00:00:00.000Z",
    },
    {
      id: "V3",
      parent: "V2",
      author: "student",
      created: "2026-01-03T00:00:00.000Z",
    },
  ];
}

function batch(overrides: Record<string, unknown> = {}) {
  return {
    id: "batch-1",
    clientName: "外部标注应用",
    createdAt: "2026-01-02T00:00:00.000Z",
    previousVersion: "V1",
    resultVersion: "V2",
    undoneAt: null,
    undoVersion: null,
    summary: {
      annotations: { added: 2, updated: 1, removed: 0 },
      relations: { added: 1, updated: 0, removed: 0 },
      layoutChanged: true,
    },
    changes: [
      "新增命题：个别事实判断「甲向乙付款」",
      "修改命题标签：SF → SM「乙应履行」",
      "新增关系：S(P1, P2)",
      "调整了图示布局",
    ],
    ...overrides,
  };
}

function versionEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: "doc-1",
    title: "论证练习",
    document: sampleDoc("V2"),
    updated: Date.parse("2026-01-02T00:00:00.000Z"),
    savedVersion: "V2",
    dirty: false,
    sync: "saved",
    cloud: {
      id: "doc-1",
      head: "V2",
      origin: null,
      metadata: {},
      history: history().slice(0, 2),
    },
    ...overrides,
  };
}

function historyFetch(options: { batches?: unknown[] } = {}) {
  const calls: { url: string; method: string }[] = [];
  const allHistory = history();
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url === "/api/documents/doc-1" && method === "GET") {
      return Response.json({
        document: sampleDoc("V2"),
        history: allHistory.slice(0, 2),
      });
    }
    if (url === "/api/documents/doc-1/agent-batches" && method === "GET") {
      return Response.json(options.batches ?? [batch()]);
    }
    if (url === "/api/agent-batches/batch-1/undo" && method === "POST") {
      return Response.json({
        batchId: "batch-1",
        undone: true,
        restoredVersion: "V3",
        replayed: false,
      });
    }
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  return { fetchMock, calls };
}

it("shows agent batches with app identity, readable changes and one-click undo in unified history", async () => {
  const { fetchMock, calls } = historyFetch();
  vi.stubGlobal("fetch", fetchMock);
  const undone: any[] = [];
  const token = "session";
  const view = render(
    <VersionHistory
      entry={versionEntry() as any}
      token={token}
      onClose={() => undefined}
      onPreview={() => undefined}
      onRestore={() => undefined}
      onCopyVersion={() => undefined}
      onUndone={(value) => undone.push(value)}
      onUnauthorized={() => undefined}
    />,
  );
  const { container } = view;
  await waitFor(() => expect(container.textContent).toContain("外部标注应用"));
  expect(container.textContent).toContain("应用修改");
  expect(container.textContent).toContain("新增 2 个命题");
  expect(container.textContent).toContain("新增 1 条关系");
  expect(container.textContent).toContain("调整图示布局");
  expect(container.textContent).toContain("查看修改内容");
  expect(container.textContent).toContain("新增命题：个别事实判断");
  const undo = buttonByText("撤销该批修改") as HTMLButtonElement;
  expect(undo).toBeTruthy();
  expect(undo.disabled).toBe(false);
  fireEvent.click(undo);
  await waitFor(() => expect(undone).toHaveLength(1));
  expect(undone[0]).toMatchObject({
    id: "batch-1",
    clientName: "外部标注应用",
  });
  expect(
    calls.some(
      (call) =>
        call.method === "POST" &&
        call.url === "/api/agent-batches/batch-1/undo",
    ),
  ).toBe(true);
  await waitFor(() =>
    expect(container.textContent).toContain("已撤销该批修改"),
  );
  expect(token).toBe("session");
});

it("does not undo a batch over unsaved edits or when later edits exist", async () => {
  const first = historyFetch();
  vi.stubGlobal("fetch", first.fetchMock);
  const firstView = render(
    <VersionHistory
      entry={
        versionEntry({
          dirty: true,
          pendingSave: { operationId: "op" },
        }) as any
      }
      token="session"
      onClose={() => undefined}
      onPreview={() => undefined}
      onRestore={() => undefined}
      onCopyVersion={() => undefined}
      onUndone={() => undefined}
      onUnauthorized={() => undefined}
    />,
  );
  await waitFor(() =>
    expect(firstView.container.textContent).toContain("外部标注应用"),
  );
  const disabledUndo = buttonByText("撤销该批修改") as HTMLButtonElement;
  expect(disabledUndo).toBeTruthy();
  expect(disabledUndo.disabled).toBe(true);
  expect(firstView.container.textContent).toContain(
    "请先保存或处理当前未保存的修改",
  );
  firstView.unmount();

  const second = historyFetch();
  vi.stubGlobal("fetch", second.fetchMock);
  const secondView = render(
    <VersionHistory
      entry={
        versionEntry({
          savedVersion: "V3",
          document: sampleDoc("V3"),
          cloud: {
            id: "doc-1",
            head: "V3",
            origin: null,
            metadata: {},
            history: history(),
          },
        }) as any
      }
      token="session"
      onClose={() => undefined}
      onPreview={() => undefined}
      onRestore={() => undefined}
      onCopyVersion={() => undefined}
      onUndone={() => undefined}
      onUnauthorized={() => undefined}
    />,
  );
  await waitFor(() =>
    expect(secondView.container.textContent).toContain("外部标注应用"),
  );
  expect(secondView.container.textContent).toContain(
    "此批次之后已有新的编辑，无法直接撤销",
  );
  expect(buttonByText("撤销该批修改")).toBeUndefined();
});

it("tags agent result and undo versions in the unified version model", () => {
  const versions = buildVersionHistory({
    current: sampleDoc("V3") as any,
    savedVersion: "V3",
    serverVersions: history(),
    batches: [
      batch({
        undoneAt: "2026-01-03T00:00:00.000Z",
        undoVersion: "V3",
      }) as any,
    ],
  });
  const result = versions.find((version) => version.versionId === "V2");
  expect(result?.tags).toContain("agent");
  expect(result?.batch?.clientName).toBe("外部标注应用");
  const undoneVersion = versions.find((version) => version.versionId === "V3");
  expect(undoneVersion?.tags).toContain("undone");
  expect(undoneVersion?.undoOf?.id).toBe("batch-1");
});

it("keeps targeted preset tasks from auto-creating an open invitation until chosen explicitly", async () => {
  const requests: { url: string; method: string; body: any }[] = [];
  const toasts: string[] = [];
  const writeText = vi.fn(async (text: string) => {
    toasts.push(text);
  });
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  let shareCalls = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method, body });
    if (method === "POST" && url === "/api/tasks")
      return Response.json({
        id: "task-9",
        items: ["item-9"],
        invitations: [],
      });
    if (method === "POST" && url === "/api/tasks/task-9/invitations")
      return Response.json([
        {
          id: "inv-1",
          item: "item-9",
          actor: "u1",
          role: "annotator",
          restricted: false,
        },
      ]);
    if (method === "POST" && url === "/api/tasks/task-9/share-code") {
      shareCalls += 1;
      if (body?.open === true)
        return Response.json({
          task: "task-9",
          invitation: "open-1",
          scene: "scene-open",
          qrImage: "data:image/png;base64,AAAA",
          link: "https://wxaurl.cn/open-link",
          expiresAt: "2099-01-01T00:00:00Z",
        });
      return Response.json({
        task: "task-9",
        invitation: null,
        scene: "scene-closed",
        qrImage: "data:image/png;base64,AAAA",
        link: null,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    }
    if (method === "GET" && url === "/api/me")
      return Response.json({ id: "teacher" });
    if (method === "GET" && url.startsWith("/api/collaborators"))
      return Response.json({
        people: [
          {
            actor: "u1",
            display: "张同学",
            avatar: null,
            lastCollaboratedAt: "2026-01-01T00:00:00Z",
            sharedTaskCount: 1,
          },
        ],
        nextCursor: null,
      });
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const annotated = {
    id: "doc-1",
    title: "已标注文书",
    document: labor,
    updated: 1,
    cloud: {
      id: "doc-1",
      head: "ver-1",
      origin: null,
      metadata: labor.metadata,
      history: [],
    },
  };
  const { container } = render(
    <TaskCreateDialog
      token="session"
      documents={[annotated as any]}
      preset={{
        type: "teaching",
        title: "定向练习",
        learners: ["u1"],
        material: "doc-1",
      }}
      onClose={() => undefined}
      onCreated={() => undefined}
      onRefreshed={() => undefined}
      onUnauthorized={() => undefined}
      onOpenDocument={() => undefined}
    />,
  );
  fireEvent.click(requireButton("创建任务"));
  await waitFor(() => expect(container.textContent).toContain("确认创建任务"));
  fireEvent.click(requireButton("确认创建"));
  await waitFor(() => expect(container.textContent).toContain("任务已创建"));
  // No share code is requested automatically for a targeted preset task.
  expect(shareCalls).toBe(0);
  expect(container.textContent).toContain("请先向下方选定的成员发送邀请");
  fireEvent.click(requireButton("发送邀请（1）"));
  await waitFor(() => expect(shareCalls).toBe(1));
  expect(
    requests.find(
      (row) =>
        row.url === "/api/tasks/task-9/invitations" && row.method === "POST",
    )?.body,
  ).toMatchObject({
    items: ["item-9"],
    targets: [{ actor: "u1", duty: "annotator" }],
  });
  expect(
    requests.filter((row) => row.url === "/api/tasks/task-9/share-code")[0]
      ?.body,
  ).toEqual({ open: false });
  await waitFor(() =>
    expect(container.textContent).toContain("未创建开放链接"),
  );
  const enable = requireButton("允许通过链接邀请并复制");
  fireEvent.click(enable);
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("https://wxaurl.cn/open-link"),
  );
  expect(
    requests.filter((row) => row.url === "/api/tasks/task-9/share-code")[1]
      ?.body,
  ).toEqual({ open: true });
  expect(container.textContent).toContain("已复制分享链接");
});

it("requests open invitations only from the explicit copy-link action and keeps link-only sharing usable", async () => {
  const requests: { url: string; method: string; body: any }[] = [];
  const toasts: string[] = [];
  const writeText = vi.fn(async (text: string) => {
    toasts.push(text);
  });
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method, body });
    if (method === "POST" && url === "/api/tasks")
      return Response.json({
        id: "task-7",
        items: ["item-7"],
        invitations: [],
      });
    if (method === "POST" && url === "/api/tasks/task-7/share-code") {
      if (body?.open === true)
        return Response.json({
          task: "task-7",
          invitation: "open-7",
          scene: "scene-open-7",
          qrImage: null,
          link: "https://wxaurl.cn/link-only-7",
          expiresAt: "2099-01-01T00:00:00Z",
        });
      return Response.json({
        task: "task-7",
        invitation: null,
        scene: "scene-closed-7",
        qrImage: "data:image/png;base64,AAAA",
        link: null,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    }
    if (method === "GET" && url === "/api/me")
      return Response.json({ id: "teacher" });
    if (method === "GET" && url.startsWith("/api/collaborators"))
      return Response.json({ people: [], nextCursor: null });
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const annotated = {
    id: "doc-1",
    title: "已标注文书",
    document: labor,
    updated: 1,
    cloud: {
      id: "doc-1",
      head: "ver-1",
      origin: null,
      metadata: labor.metadata,
      history: [],
    },
  };
  const { container } = render(
    <TaskCreateDialog
      token="session"
      documents={[annotated as any]}
      preset={{ type: "research", title: "普通任务", material: "doc-1" }}
      onClose={() => undefined}
      onCreated={() => undefined}
      onRefreshed={() => undefined}
      onUnauthorized={() => undefined}
      onOpenDocument={() => undefined}
    />,
  );
  fireEvent.click(requireButton("创建任务"));
  await waitFor(() => expect(container.textContent).toContain("确认创建任务"));
  fireEvent.click(requireButton("确认创建"));
  await waitFor(() => expect(container.textContent).toContain("任务已创建"));
  await waitFor(() =>
    expect(container.querySelector('img[alt="ARG 小程序分享码"]')).toBeTruthy(),
  );
  // Only the creator QR was loaded automatically.
  expect(
    requests.filter((row) => row.url === "/api/tasks/task-7/share-code"),
  ).toEqual([
    {
      url: "/api/tasks/task-7/share-code",
      method: "POST",
      body: { open: false },
    },
  ]);
  expect(container.textContent).not.toContain("未创建开放链接");
  const copy = requireButton("复制邀请链接");
  fireEvent.click(copy);
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("https://wxaurl.cn/link-only-7"),
  );
  expect(container.textContent).toContain("已复制分享链接");
  expect(
    requests
      .filter((row) => row.url === "/api/tasks/task-7/share-code")
      .map((row) => row.body),
  ).toEqual([{ open: false }, { open: true }]);
  expect(container.querySelector('img[alt="ARG 小程序分享码"]')).toBeTruthy();
  expect(buttonByText("复制分享链接")).toBeTruthy();
});
