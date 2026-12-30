// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WelcomePage } from "../src/features/library/WelcomePage";
import { McpGuide } from "../src/features/settings/McpGuide";
import labor from "../../../packages/contracts/examples/labor.json";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const baseProps = {
  token: "session",
  recent: [],
  tasks: [],
  assignments: [],
  onOpen: () => undefined,
  onGoLibrary: () => undefined,
  onGoTasks: () => undefined,
  onPaste: () => undefined,
  onImport: () => undefined,
  onCreateResearch: () => undefined,
  onCreateTeaching: () => undefined,
  onOpenAssignment: () => undefined,
  onOpenManagedTask: () => undefined,
  onOpenMcpGuide: () => undefined,
};

it("presents a quiet welcome overview with real start actions instead of a hero block", () => {
  const calls: string[] = [];
  const { container } = render(
    <WelcomePage
      {...baseProps}
      onPaste={() => calls.push("paste")}
      onImport={() => calls.push("import")}
      onCreateResearch={() => calls.push("research")}
      onCreateTeaching={() => calls.push("teaching")}
      onOpenMcpGuide={() => calls.push("mcp")}
    />,
  );
  expect(container.textContent).not.toContain("法律论证工作台");
  expect(container.querySelector(".hero")).toBeNull();
  expect(
    screen.getByRole("heading", { name: "Argument Studio" }),
  ).toBeDefined();
  for (const label of ["开始", "最近打开", "进行中的任务", "指南"])
    expect(container.textContent).toContain(label);
  for (const label of ["粘贴原文", "导入文书", "新建科研任务", "新建教学任务"])
    fireEvent.click(screen.getByText(label));
  fireEvent.click(screen.getByText("接入 MCP"));
  expect(calls).toEqual(["paste", "import", "research", "teaching", "mcp"]);
  expect(container.textContent).toContain("还没有打开过文书");
  expect(container.textContent).toContain("还没有与你有关的任务");
});

it("shows recent documents, user-relevant todo tasks and opens their next step", () => {
  const doc = {
    ...labor,
    documentId: "cloud-1",
    versionId: "cloud-v1",
    metadata: { ...labor.metadata, title: "我的劳务案" },
  };
  const calls: string[] = [];
  const task = {
    id: "task-1",
    title: "劳务合同纠纷裁判说理研究",
    creator: "林老师",
    creatorAvatar: null,
    participating: true,
    canManage: false,
    created: false,
    teaching: false,
    workflow: false,
  };
  const assignment = {
    id: "copy-1",
    taskId: "task-1",
    title: "劳务合同纠纷裁判说理研究",
    role: "annotator",
    closed: false,
    finalized: false,
    submittedVersionId: null,
    actions: { save: true, submit: true, compare: false, decide: false },
    stage: "annotation",
    deadline: "2027-01-15T00:00:00Z",
    workflow: false,
  };
  const { container } = render(
    <WelcomePage
      {...baseProps}
      recent={[
        {
          id: "cloud-1",
          title: "我的劳务案",
          document: doc as never,
          updated: Date.now(),
          cloud: {
            id: "cloud-1",
            head: "cloud-v1",
            origin: null,
            metadata: doc.metadata,
            history: [],
          },
        },
      ]}
      tasks={[task as never]}
      assignments={[assignment as never]}
      onOpenAssignment={(item) => calls.push("open:" + item.id)}
      onOpen={(entry) => calls.push("doc:" + entry.id)}
    />,
  );
  fireEvent.click(screen.getByText("我的劳务案"));
  expect(calls).toContain("doc:cloud-1");
  expect(container.textContent).toContain("劳务合同纠纷裁判说理研究");
  expect(container.textContent).toContain("你还有 1 份文书需要标注");
  expect(container.textContent).toContain("林老师");
  expect(container.textContent).toContain("继续标注");
});

it("offers copyable real client configurations and reports MCP service status", async () => {
  const fetched: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      fetched.push(url);
      return Response.json({ resource: "http://localhost/mcp" });
    }),
  );
  const writeText = vi.fn(async (text: string) => {
    void text;
  });
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  const { container } = render(
    <McpGuide
      token="session"
      onClose={() => undefined}
      onManageConnections={() => undefined}
    />,
  );
  expect(container.textContent).toContain("/mcp");
  expect(container.textContent).toContain(
    "claude mcp add --transport http arg",
  );
  fireEvent.click(screen.getByRole("tab", { name: "Cursor" }));
  expect(container.textContent).toContain('"mcpServers"');
  expect(container.textContent).toContain('"url"');
  fireEvent.click(screen.getByRole("tab", { name: "VS Code" }));
  expect(container.textContent).toContain('"servers"');
  expect(container.textContent).toContain('"type": "http"');
  await waitFor(() =>
    expect(container.textContent).toContain("ARG MCP 服务可用"),
  );
  expect(fetched[0]).toContain("/.well-known/oauth-protected-resource");
  fireEvent.click(screen.getByRole("button", { name: "复制配置" }));
  await waitFor(() => expect(writeText).toHaveBeenCalled());
  expect(String(writeText.mock.calls[0]?.[0])).toContain('"type": "http"');
});
