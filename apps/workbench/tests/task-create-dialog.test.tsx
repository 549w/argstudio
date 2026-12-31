// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskCreateDialog } from "../src/features/tasks/TaskCreateDialog";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDialog(
  overrides: Partial<Parameters<typeof TaskCreateDialog>[0]> = {},
) {
  const calls: string[] = [];
  const created: unknown[] = [];
  const requests: { url: string; method: string; body: any }[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method, body });
    if (method === "POST" && url === "/api/tasks")
      return Response.json({ id: "task-1", items: [], invitations: [] });
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const view = render(
    <TaskCreateDialog
      token="session"
      documents={[]}
      preset={null}
      onClose={() => calls.push("close")}
      onCreated={(task) => created.push(task)}
      onRefreshed={() => undefined}
      onUnauthorized={() => undefined}
      onOpenDocument={() => undefined}
      onPaste={() => calls.push("paste")}
      onImport={() => calls.push("import")}
      onNewDocument={() => calls.push("new-document")}
      {...overrides}
    />,
  );
  return { ...view, calls, created, requests };
}

describe("TaskCreateDialog", () => {
  it("keeps the create button clickable and explains a missing title", async () => {
    const { container, requests } = renderDialog();
    const create = screen.getByRole("button", { name: "创建任务" });
    expect((create as HTMLButtonElement).disabled).toBe(false);
    const input = container.querySelector(
      'input[placeholder="任务名称"]',
    ) as HTMLInputElement;
    fireEvent.click(create);
    await waitFor(() =>
      expect(container.querySelector(".field-error")?.textContent).toBe(
        "请填写任务名称",
      ),
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    expect(requests).toHaveLength(0);

    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(create);
    await waitFor(() =>
      expect(container.querySelector(".field-error")).not.toBeNull(),
    );
    expect(requests).toHaveLength(0);

    fireEvent.change(input, { target: { value: "裁判说理研究" } });
    await waitFor(() =>
      expect(container.querySelector(".field-error")).toBeNull(),
    );
    fireEvent.click(create);
    await waitFor(() =>
      expect(requests.some((request) => request.url === "/api/tasks")).toBe(
        true,
      ),
    );
  });

  it("offers document creation entry points when the library is empty", () => {
    const { calls, container } = renderDialog();
    expect(container.textContent).toContain("还没有个人文书");
    screen.getByRole("button", { name: "粘贴原文" });
    fireEvent.click(screen.getByRole("button", { name: "粘贴原文" }));
    fireEvent.click(screen.getByRole("button", { name: "导入文书" }));
    fireEvent.click(screen.getByRole("button", { name: "新建文书" }));
    expect(calls).toEqual(["paste", "import", "new-document"]);
  });

  it("keeps the task form values when returning with a newly created document", () => {
    const { container, getByRole, rerender } = renderDialog();
    const input = container.querySelector(
      'input[placeholder="任务名称"]',
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "教学练习一" } });
    fireEvent.click(getByRole("radio", { name: /教学任务/ }));
    const created = {
      id: "doc-new",
      title: "新建文书",
      document: {
        documentId: "doc-new",
        versionId: "v1",
        source: { revisionId: "r1", text: "甲" },
        annotations: [{ id: "a1", span: [0, 1], label: null }],
        relations: [],
        layout: {},
        notation: { version: "v1", labels: {}, relations: {} },
        metadata: {},
      },
      updated: 1,
      cloud: {
        id: "doc-new",
        head: "ver-1",
        origin: null,
        metadata: {},
        history: [],
      },
    };
    rerender(
      <TaskCreateDialog
        token="session"
        documents={[created as any]}
        preset={null}
        onClose={() => undefined}
        onCreated={() => undefined}
        onRefreshed={() => undefined}
        onUnauthorized={() => undefined}
        onOpenDocument={() => undefined}
        onPaste={() => undefined}
        onImport={() => undefined}
        onNewDocument={() => undefined}
      />,
    );
    expect(container.textContent).toContain("新建文书");
    expect(
      container.querySelector(
        'input[placeholder="任务名称"]',
      ) as HTMLInputElement,
    ).toBeTruthy();
  });
});
