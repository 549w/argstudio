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
import { CloudTaskManagement } from "../src/features/tasks/CloudTaskManagement";
import { TaskPage } from "../src/features/tasks/TaskPage";
import { CloudTeaching } from "../src/features/teaching/CloudTeaching";
import { DeviceLogin } from "../src/features/settings/DeviceLogin";

const { DOMException, Headers, Response } = globalThis;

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
  const select = container.querySelector("select") as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "t1" } });
  await waitFor(() =>
    expect(container.textContent).toContain("服务暂时不可用"),
  );
  expect(select.disabled).toBe(false);
  expect(selectTasks).toHaveLength(1);
  expect(findButton("重试", container)).toBeDefined();
  fireEvent.change(select, { target: { value: "other-task" } });
  await waitFor(() => expect(container.textContent).toContain("另一任务文书"));
  fireEvent.change(select, { target: { value: "t1" } });
  await waitFor(() =>
    expect(container.textContent).toContain("服务暂时不可用"),
  );
  expect(select.disabled).toBe(false);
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
    await waitFor(() =>
      expect(
        screen.getByLabelText("任务更多操作") as HTMLButtonElement,
      ).toBeTruthy(),
    );
    fireEvent.click(screen.getByLabelText("任务更多操作"));
    await waitFor(() =>
      expect(
        screen.getByRole("menuitem", { name: "结束任务提交" }),
      ).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "结束任务提交" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "确认结束" })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "确认结束" }));
    await waitFor(() =>
      expect(container.textContent).toContain("最新状态加载失败"),
    );
    const expected = {
      success: "已结束任务提交",
      conflict: "任务安排已由其他人更新",
      lost: "结束提交结果未确认",
    }[outcome];
    expect(container.textContent).toContain(expected);
    expect(changed).toHaveBeenCalledTimes(outcome === "success" ? 1 : 0);
    expect(findButton("确认结束")).toBeUndefined();
    expect(screen.queryByRole("dialog", { name: "结束任务提交" })).toBeNull();
    expect(writes).toEqual([{ expectedEpoch: 7, action: "close" }]);
    reads.fail = false;
    fireEvent.click(requireButton("重试", container));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "重试" })).toBeNull(),
    );
    if (outcome === "lost") {
      // The unconfirmed result remains visible until a later write or read
      // settles, so a retry is required before trusting the action result.
      expect(container.textContent).toContain("结束提交结果未确认");
    }
    fireEvent.click(screen.getByLabelText("任务更多操作"));
    const nextLabel = outcome === "conflict" ? "结束任务提交" : "重开任务提交";
    const nextAction = await waitFor(() =>
      screen.getByRole("menuitem", { name: nextLabel }),
    );
    if (outcome !== "lost")
      expect((nextAction as HTMLButtonElement).disabled).toBe(false);
    view.unmount();

    reads.denied = true;
    const deniedView = render(<TaskPage {...props} />);
    await waitFor(() =>
      expect(deniedView.container.textContent).toContain("当前用户无权操作"),
    );
    expect(deniedView.container.textContent).not.toContain(
      "private-invitation",
    );
    expect(findButton("结束任务提交", deniedView.container)).toBeUndefined();
    expect(findButton("重开任务提交", deniedView.container)).toBeUndefined();
    fireEvent.click(screen.getByLabelText("任务更多操作"));
    const blocked = await waitFor(() =>
      screen.getByRole("menuitem", { name: "重开任务提交" }),
    );
    expect((blocked as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("menuitem", { name: "结束任务提交" })).toBeNull();
  },
);

it.each(["success", "lost"] as const)(
  "handles regrade write %s and only reads on refresh",
  async (outcome) => {
    const graded = vi.fn();
    const writes: unknown[] = [];
    const work = { ...labor, versionId: "work-8" };
    const newGrade = {
      id: "grade-2",
      created: "2026-01-01",
      report: {
        method: "ai",
        workVersion: "work-8",
        answerVersion: "answer-2",
        answerRef: "ref-2",
      },
    };
    const history = {
      work,
      answer: { ...labor, versionId: "answer-2" },
      grades: [] as unknown[],
    };
    let failRead = false;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/learning/query"))
        return response([
          {
            item: "item",
            metadata: {},
            students: [
              {
                actor: "learner",
                copy: "copy-1",
                submission: "submitted-8",
              },
            ],
          },
        ]);
      if (url.endsWith("/grades/submitted-8")) {
        if (failRead) throw new DOMException("read timed out", "TimeoutError");
        return response(history);
      }
      if (url.endsWith("/grade")) {
        writes.push(JSON.parse(String(init?.body)));
        history.grades.push(newGrade);
        failRead = true;
        if (outcome === "lost") throw new TypeError("connection lost");
        return response(newGrade);
      }
      return response([]);
    });
    const { container } = render(
      <CloudTeaching token="teacher" tasks={[task as any]} onGraded={graded} />,
    );
    const select = container.querySelector(
      'select[aria-label="教学任务"]',
    ) as HTMLSelectElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    fireEvent.change(select, { target: { value: "t1" } });
    await waitFor(() =>
      expect(requireButton("筛选当前阶段学情", container).disabled).toBe(false),
    );
    fireEvent.click(requireButton("筛选当前阶段学情", container));
    await waitFor(() =>
      expect(requireButton("差异与评价", container).disabled).toBe(false),
    );
    fireEvent.click(requireButton("差异与评价", container));
    await waitFor(() =>
      expect(
        requireButton("使用当前参考版本重批此提交", container).disabled,
      ).toBe(false),
    );
    fireEvent.click(requireButton("使用当前参考版本重批此提交", container));
    await waitFor(() =>
      expect(container.textContent).toContain(
        outcome === "success" ? "已重批" : "重批结果未确认",
      ),
    );
    await waitFor(() =>
      expect(container.textContent).toContain("最新状态加载失败"),
    );
    expect(graded.mock.calls).toEqual(
      outcome === "success" ? [["grade-2"]] : [],
    );
    expect(
      requireButton("使用当前参考版本重批此提交", container).disabled,
    ).toBe(true);
    failRead = false;
    fireEvent.click(requireButton("刷新评价历史", container));
    await waitFor(() => expect(container.textContent).toContain("规则批改"));
    expect(container.textContent).not.toContain("ref-2");
    expect(writes).toEqual([{ submission: "submitted-8" }]);
    await waitFor(() =>
      expect(
        requireButton("使用当前参考版本重批此提交", container).disabled,
      ).toBe(outcome === "lost"),
    );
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

const storedPolicy = {
  feedback: "manual",
  record: true,
};

it("reads and updates the policy of an existing lesson item", async () => {
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/learning/query"))
      return response([
        {
          item: "item",
          metadata: { title: "劳务练习" },
          students: [],
          submitted: 0,
          graded: 0,
        },
      ]);
    if (url.endsWith("/items/item/policy")) {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        return response(body);
      }
      return response({ policy: storedPolicy, released: true });
    }
    return response([]);
  });
  const { container } = render(
    <CloudTeaching token="teacher" tasks={[task as any]} />,
  );
  const select = container.querySelector(
    'select[aria-label="教学任务"]',
  ) as HTMLSelectElement;
  await waitFor(() => expect(select.disabled).toBe(false));
  fireEvent.change(select, { target: { value: "t1" } });
  await waitFor(() =>
    expect(requireButton("筛选当前阶段学情", container).disabled).toBe(false),
  );
  fireEvent.click(requireButton("筛选当前阶段学情", container));
  await waitFor(() =>
    expect(requireButton("反馈设置", container).disabled).toBe(false),
  );
  fireEvent.click(requireButton("反馈设置", container));
  await waitFor(() =>
    expect(container.textContent).toContain("当前状态：反馈已发布"),
  );
  const feedback = container.querySelector(
    'select[aria-label="既有题目反馈时机"]',
  ) as HTMLSelectElement;
  expect(feedback.value).toBe("manual");
  fireEvent.change(feedback, { target: { value: "submitted" } });
  await waitFor(() =>
    expect(container.textContent).toContain("修改反馈时机将重置已发布状态"),
  );
  fireEvent.click(requireButton("保存设置", container));
  await waitFor(() => expect(container.textContent).toContain("已保存设置"));
  expect(writes).toEqual([{ ...storedPolicy, feedback: "submitted" }]);
});
