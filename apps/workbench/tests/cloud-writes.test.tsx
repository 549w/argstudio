// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CloudTaskManagement } from "../src/features/tasks/CloudTaskManagement";
import { TaskPage } from "../src/features/tasks/TaskPage";
import { DeviceLogin } from "../src/features/settings/DeviceLogin";
import { chooseOption } from "./selectHelpers";

const { Headers, Response } = globalThis;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function response(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function requireButton(label: string, root: HTMLElement = document.body) {
  const element = [...root.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );
  expect(element, label).toBeDefined();
  return element as HTMLButtonElement;
}

function findButton(label: string, root: HTMLElement = document.body) {
  return [...root.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;
}

const task = {
  id: "t1",
  title: "审查任务",
  canManage: true,
  created: true,
  teaching: true,
  workflow: false,
  creator: "老师",
  creatorId: "teacher",
  participating: false,
};

const managementCapabilities = {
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
};

it("lets a manager switch tasks during persistent read failure without blocking selection", async () => {
  const other = { ...task, id: "other-task", title: "另一任务" };
  const selectTasks: { id: string }[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/participants") || url.endsWith("/managers"))
      return response([]);
    if (url.endsWith("/schedule"))
      return response({
        taskId: "other-task",
        deadline: null,
        submissionClosed: false,
        expired: false,
        open: true,
        epoch: 7,
        capabilities: managementCapabilities,
      });
    if (url.endsWith("/t1/progress")) {
      selectTasks.push({ id: "t1" });
      return response({ code: "PROVIDER_UNAVAILABLE" }, 503);
    }
    if (url.includes("/tasks/t1/"))
      return response({ code: "PROVIDER_UNAVAILABLE" }, 503);
    if (url.endsWith("/invitations")) return response([]);
    return response([
      {
        id: "other-item",
        stage: "cut",
        epoch: 7,
        closed: false,
        metadata: { title: "另一任务文书" },
        kind: "原始判决书",
        assigned: 0,
        submitted: 0,
        participants: [],
      },
    ]);
  });
  const { container } = render(
    <CloudTaskManagement
      token="teacher"
      tasks={[task, other] as any}
      onUnauthorized={() => undefined}
      onChanged={() => undefined}
      onExport={() => undefined}
    />,
  );
  const trigger = await waitFor(() => {
    const element = container.querySelector(
      '[role="combobox"]',
    ) as HTMLButtonElement | null;
    expect(element).not.toBeNull();
    return element!;
  });
  chooseOption(container, trigger, "审查任务");
  await waitFor(() =>
    expect(container.textContent).toContain("服务暂时不可用"),
  );
  expect(trigger.disabled).toBe(false);
  expect(selectTasks).toHaveLength(1);
  expect(findButton("重试", container)).toBeDefined();
  expect(findButton("重试", container)).toBeDefined();
  chooseOption(container, trigger, "另一任务");
  await waitFor(() => expect(container.textContent).toContain("另一任务文书"));
  chooseOption(container, trigger, "审查任务");
  await waitFor(() =>
    expect(container.textContent).toContain("服务暂时不可用"),
  );
  expect(trigger.disabled).toBe(false);
  expect(selectTasks).toHaveLength(2);
});

function progressRow(closed = false, epoch = 7) {
  return {
    id: "item",
    stage: "cut",
    epoch,
    deadline: null,
    closed,
    final: null,
    participants: [],
    documentId: "doc-1",
    kind: "原始判决书",
    metadata: { title: "项目文书", kind: "原始判决书" },
    assigned: 2,
    submitted: 1,
    effectiveSubmitted: 1,
    reviewers: 0,
    exported: false,
    lesson: null,
  };
}

function scheduleFor(row: ReturnType<typeof progressRow>, taskId = "t1") {
  return {
    taskId,
    deadline: null,
    submissionClosed: Boolean(row.closed),
    expired: false,
    open: !row.closed,
    epoch: row.epoch,
    capabilities: managementCapabilities,
  };
}

it.each(["success", "conflict", "lost"] as const)(
  "handles task schedule %s and reloads without submitting again",
  async (outcome) => {
    const reads = { fail: false, denied: false };
    const changed = vi.fn();
    const writes: unknown[] = [];
    const starting = progressRow();
    let row = starting;
    let progressReads = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/participants"))
        return response([
          {
            invitation: "private-invitation",
            actor: "u1",
            display: "成员",
            role: "annotator",
            assignments: [],
          },
        ]);
      if (url.endsWith("/managers")) return response([]);
      if (url.endsWith("/tasks/t1/schedule")) {
        if (method === "POST") {
          writes.push(JSON.parse(String(init?.body)));
          reads.fail = true;
          if (outcome === "conflict")
            return response({ code: "VERSION_CONFLICT" }, 409);
          row = progressRow(true, 8);
          if (outcome === "lost") throw new TypeError("connection lost");
          return response(scheduleFor(row));
        }
        if (reads.denied) return response({ code: "FORBIDDEN" }, 403);
        if (reads.fail) return response({ code: "PROVIDER_UNAVAILABLE" }, 503);
        return response(scheduleFor(row));
      }
      if (url.endsWith("/tasks/t1/progress")) {
        progressReads += 1;
        if (reads.denied) return response({ code: "FORBIDDEN" }, 403);
        if (reads.fail) return response({ code: "PROVIDER_UNAVAILABLE" }, 503);
        return response([row]);
      }
      if (reads.denied) return response({ code: "FORBIDDEN" }, 403);
      if (reads.fail) return response({ code: "PROVIDER_UNAVAILABLE" }, 503);
      return response([]);
    });
    const props = {
      token: "teacher",
      task: task as any,
      tasks: [task] as any,
      onClose: vi.fn(),
      onUnauthorized: vi.fn(),
      onChanged: changed,
      onNewTask: vi.fn(),
      onExport: vi.fn(),
    };
    const view = render(<TaskPage {...props} />);
    const { container } = view;
    await waitFor(() => expect(progressReads).toBeGreaterThanOrEqual(1));
    const openDeadlineMenu = async () => {
      fireEvent.click(
        container.querySelector(".deadline-pill") as HTMLButtonElement,
      );
      await waitFor(() =>
        expect(
          screen.getByRole("dialog", { name: "提交与截止时间" }),
        ).toBeTruthy(),
      );
    };
    await openDeadlineMenu();
    fireEvent.click(screen.getByRole("button", { name: "提前截止" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "确认提前截止" })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "确认提前截止" }));
    await waitFor(() =>
      expect(container.textContent).toContain("最新状态加载失败"),
    );
    const expected = {
      success: "已提前截止提交",
      conflict: "任务安排已由其他人更新",
      lost: "提前截止结果未确认",
    }[outcome];
    expect(container.textContent).toContain(expected);
    expect(changed).toHaveBeenCalledTimes(outcome === "success" ? 1 : 0);
    expect(findButton("确认提前截止")).toBeUndefined();
    expect(screen.queryByRole("dialog", { name: "提前截止提交" })).toBeNull();
    expect(writes).toEqual([{ expectedEpoch: 7, action: "close" }]);
    reads.fail = false;
    fireEvent.click(requireButton("重试", container));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "重试" })).toBeNull(),
    );
    if (outcome === "lost") {
      // The unconfirmed result remains visible until a later write or read
      // settles, so a retry is required before trusting the action result.
      expect(container.textContent).toContain("提前截止结果未确认");
    }
    const nextLabel = outcome === "conflict" ? "提前截止" : "重新开放提交";
    await openDeadlineMenu();
    const nextAction = await waitFor(() =>
      screen.getByRole("button", { name: nextLabel }),
    );
    if (outcome !== "lost")
      expect((nextAction as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "提交与截止时间" }),
      ).toBeNull(),
    );
    view.unmount();

    reads.denied = true;
    const deniedView = render(<TaskPage {...props} />);
    await waitFor(() =>
      expect(deniedView.container.textContent).toContain("当前用户无权操作"),
    );
    expect(deniedView.container.textContent).not.toContain(
      "private-invitation",
    );
    const deniedPill = deniedView.container.querySelector(
      ".deadline-pill",
    ) as HTMLButtonElement;
    await waitFor(() => expect(deniedPill).not.toBeNull());
    expect(deniedPill.disabled).toBe(true);
  },
);

it("does not connect a late approval after cancellation and revokes its session", async () => {
  const connect = vi.fn();
  const cancel = vi.fn();
  const logout = vi.fn();
  let approve: ((value: Response) => void) | undefined;
  const proof = { requestId: "synthetic-request", pollToken: "poll-proof" };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/sessions/device"))
      return response({
        ...proof,
        expiresAt: "2099-01-01",
        qrImage: "data:image/png;base64,AAAA",
      });
    if (url.endsWith("/device/poll"))
      return new Promise<Response>((resolve) => {
        approve = resolve;
      });
    if (url.endsWith("/device/cancel")) cancel(JSON.parse(String(init?.body)));
    if (url.endsWith("/sessions/logout"))
      logout(new Headers(init?.headers).get("Authorization"));
    return response({ ok: true });
  });
  const view = render(
    <DeviceLogin client="electron" busy={false} connect={connect} />,
  );
  await waitFor(
    () =>
      expect(
        view.container
          .querySelector('img[alt="ARG 登录小程序码"]')
          ?.getAttribute("src"),
      ).toBe("data:image/png;base64,AAAA"),
    { timeout: 2500 },
  );
  await waitFor(() => expect(approve).toBeTypeOf("function"), {
    timeout: 2500,
  });
  view.unmount();
  approve!(
    response({
      status: "approved",
      session: { id: "student", token: "late-desktop" },
    }),
  );
  await waitFor(() =>
    expect(logout).toHaveBeenCalledExactlyOnceWith("Bearer late-desktop"),
  );
  expect(cancel).toHaveBeenCalledExactlyOnceWith(proof);
  expect(connect).not.toHaveBeenCalled();
});
