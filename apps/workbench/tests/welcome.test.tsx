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
  onNewAction: () => undefined,
  onOpenAssignment: () => undefined,
  onOpenManagedTask: () => undefined,
  onOpenMcpGuide: () => undefined,
};

it("presents a quiet welcome overview with real start actions instead of a hero block", () => {
  const calls: string[] = [];
  const { container } = render(
    <WelcomePage
      {...baseProps}
      onNewAction={(key) => calls.push(key)}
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
  const start = screen.getByRole("region", { name: "开始" });
  for (const label of ["新建文书", "新建任务"])
    expect(start.textContent).toContain(label);
  for (const label of ["粘贴原文", "导入文书", "科研任务", "教学任务"])
    fireEvent.click(screen.getByText(label));
  fireEvent.click(screen.getByText("连接智能体（MCP）"));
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

it("offers copyable real client configurations and reports layered MCP status", async () => {
  const fetched: string[] = [];
  const origin = window.location.origin;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      fetched.push(url);
      if (url === "/api/me/connections")
        return Response.json([
          {
            id: "conn-1",
            clientName: "Claude Code",
            scopes: ["arg:read"],
            createdAt: "2026-01-01T00:00:00Z",
          },
        ]);
      if (url === origin + "/.well-known/oauth-protected-resource")
        return Response.json({
          resource: origin + "/mcp",
          authorization_servers: [origin],
          scopes_supported: ["arg:read", "arg:write"],
          bearer_methods_supported: ["header"],
        });
      if (url === origin + "/mcp" && init?.method === "POST")
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: {
            "WWW-Authenticate":
              'Bearer resource_metadata="' +
              origin +
              '/.well-known/oauth-protected-resource"',
          },
        });
      throw new Error("Unexpected request " + url);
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
  await waitFor(() =>
    expect(container.textContent).toContain("codex mcp add arg --url"),
  );
  expect(container.textContent).toContain(origin + "/mcp");
  expect(container.textContent).not.toContain("<ARG 域名>");
  expect(container.textContent).not.toMatch(/本机已|本机未|不伪造/);
  expect(container.textContent).toContain("可以这样对智能体说");
  expect(container.textContent).toContain("帮我查看最近的科研任务");
  fireEvent.click(screen.getByRole("tab", { name: "WorkBuddy" }));
  expect(container.textContent).toContain("~/.workbuddy/mcp.json");
  expect(container.textContent).toContain(
    "请选择支持远程 HTTP MCP 和 OAuth 授权的版本",
  );
  fireEvent.click(screen.getByRole("tab", { name: "豆包" }));
  expect(container.textContent).toContain(
    "需要支持远程 MCP 和 OAuth 动态注册的版本",
  );
  fireEvent.click(screen.getByRole("tab", { name: "Cursor" }));
  expect(container.textContent).toContain('"mcpServers"');
  expect(container.textContent).toContain('"url"');
  fireEvent.click(screen.getByRole("tab", { name: "VS Code" }));
  expect(container.textContent).toContain('"servers"');
  expect(container.textContent).toContain('"type": "http"');
  fireEvent.click(screen.getByRole("tab", { name: "Qoder" }));
  expect(container.textContent).toContain("~/.qoder/settings.json");
  fireEvent.click(screen.getByRole("tab", { name: "Claude Code" }));
  expect(container.textContent).toContain(
    "claude mcp add --transport http arg",
  );
  await waitFor(() =>
    expect(container.textContent).toContain("OAuth 保护资源元数据可访问"),
  );
  await waitFor(() =>
    expect(container.textContent).toContain("MCP 端点已响应标准 OAuth 挑战"),
  );
  await waitFor(() =>
    expect(container.textContent).toContain("已有 1 个已授权应用"),
  );
  expect(container.textContent).toContain("尚未复制配置");
  expect(
    fetched.filter((url) => url.startsWith(origin + "/mcp")).length,
  ).toBeGreaterThanOrEqual(1);
  fireEvent.click(screen.getByRole("tab", { name: "VS Code" }));
  fireEvent.click(screen.getByRole("button", { name: "复制配置" }));
  await waitFor(() => expect(writeText).toHaveBeenCalled());
  expect(String(writeText.mock.calls[0]?.[0])).toContain('"type": "http"');
  await waitFor(() => expect(container.textContent).toContain("配置已复制"));
});

it("uses the real desktop API origin for the MCP endpoint", async () => {
  const previous = window.argDesktop;
  window.argDesktop = {
    readLibrary: async () => null,
    writeLibrary: async () => undefined,
    apiBase: async () => "https://studio.example.org/api",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 503 })),
  );
  try {
    const { container } = render(
      <McpGuide
        token="session"
        onClose={() => undefined}
        onManageConnections={() => undefined}
      />,
    );
    await waitFor(() =>
      expect(container.textContent).toContain("https://studio.example.org/mcp"),
    );
    expect(container.textContent).not.toContain("<ARG 域名>");
  } finally {
    if (previous) window.argDesktop = previous;
    else delete window.argDesktop;
  }
});
