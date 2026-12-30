// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NotificationsPage } from "../src/features/notifications/NotificationsPage";

const { Response } = globalThis;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function response(body: unknown, status = 200) {
  return Response.json(body, { status });
}

const noop = () => undefined;

function renderPage(fetchMock: any) {
  vi.stubGlobal("fetch", fetchMock);
  return render(
    <NotificationsPage
      token="session"
      tasks={[]}
      assignments={[]}
      onOpenAssignment={noop}
      onOpenManagedTask={noop}
      onGoTasks={noop}
      onRefreshTasks={async () => undefined}
      onAuthorizedError={noop}
    />,
  );
}

it("groups notifications by time, shows the real initiator and maps kinds to human copy", async () => {
  const now = new Date();
  const today = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    12,
    0,
  ).toISOString();
  const yesterday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
    10,
    0,
  ).toISOString();
  const earlier = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 3,
    10,
    0,
  ).toISOString();
  const rows = [
    {
      id: "n-today",
      kind: "invited",
      taskId: "t1",
      taskTitle: "劳务练习",
      read: false,
      count: 1,
      initiator: { id: "u1", displayName: "林老师", avatar: null },
      createdAt: today,
      updatedAt: today,
    },
    {
      id: "n-assigned",
      kind: "assigned",
      taskId: "t1",
      taskTitle: "劳务练习",
      read: false,
      count: 2,
      initiator: { id: "u2", displayName: "张老师", avatar: null },
      createdAt: yesterday,
      updatedAt: yesterday,
    },
    {
      id: "n-review",
      kind: "review-ready",
      taskId: "t2",
      taskTitle: "民事裁判说理研究",
      read: true,
      count: 3,
      initiator: null,
      createdAt: earlier,
      updatedAt: earlier,
    },
    {
      id: "n-due",
      kind: "due",
      taskId: "t2",
      taskTitle: "民事裁判说理研究",
      read: true,
      count: 1,
      initiator: null,
      createdAt: earlier,
      updatedAt: earlier,
    },
  ];
  const calls: any[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url === "/api/me/confirmations" && method === "GET")
      return response([]);
    if (url === "/api/notifications" && method === "GET") return response(rows);
    if (url === "/api/notifications/read-all" && method === "POST")
      return response({ ok: true, count: 2 });
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  const { container } = renderPage(fetchMock);
  await waitFor(() => expect(container.textContent).toContain("林老师"));
  const groups = [...container.querySelectorAll(".notice-group")];
  expect(
    groups.map((group) => ({
      title: group.querySelector(".notice-group-title")?.textContent,
      items: [...group.querySelectorAll(".notice-item")].map(
        (item) => item.textContent,
      ),
    })),
  ).toMatchObject([
    {
      title: "今天",
      items: [expect.stringContaining("林老师邀请你加入「劳务练习」")],
    },
    {
      title: "昨天",
      items: [expect.stringContaining("张老师为你分配了2份文书")],
    },
    {
      title: "更早",
      items: [
        expect.stringContaining("有3份文书等待你裁定"),
        expect.stringContaining("任务临近截止时间"),
      ],
    },
  ]);
  const todayGroup = groups.find(
    (group) =>
      group.querySelector(".notice-group-title")?.textContent === "今天",
  )!;
  const name = todayGroup.querySelector(".user-name");
  expect(name).not.toBeNull();
  expect(name?.textContent).toBe("林老师");
  for (const raw of [
    "invited",
    "assigned",
    "review-ready",
    "due",
    "accepted",
    "closed",
    "reopen",
    "reschedule",
    "aligned",
    "finalized",
    "released",
  ])
    expect(container.textContent).not.toContain(raw);
  expect(container.textContent).not.toContain('"kind"');
});

it("marks all unread notifications through the read-all endpoint", async () => {
  const now = new Date().toISOString();
  const rows = [
    {
      id: "n1",
      kind: "assigned",
      taskId: "t1",
      taskTitle: "任务甲",
      read: false,
      count: 1,
      initiator: { id: "u1", displayName: "林老师", avatar: null },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "n2",
      kind: "review-ready",
      taskId: "t2",
      taskTitle: "任务乙",
      read: false,
      count: 2,
      initiator: null,
      createdAt: now,
      updatedAt: now,
    },
  ];
  const calls: any[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url === "/api/me/confirmations") return response([]);
    if (url === "/api/notifications" && method === "GET") return response(rows);
    if (url === "/api/notifications/read-all" && method === "POST")
      return response({ ok: true, count: 2 });
    if (url.endsWith("/read") && method === "POST")
      return response({ ok: true });
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  const { container } = renderPage(fetchMock);
  const readAll = await waitFor(() =>
    screen.getByRole("button", { name: "全部已读" }),
  );
  expect(container.querySelectorAll(".notice-item.unread")).toHaveLength(2);
  fireEvent.click(readAll);
  await waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.method === "POST" && call.url === "/api/notifications/read-all",
      ),
    ).toBe(true),
  );
  await waitFor(() =>
    expect(container.querySelectorAll(".notice-item.unread")).toHaveLength(0),
  );
  expect(screen.queryByRole("button", { name: "全部已读" })).toBeNull();
  expect(calls.some((call) => call.url.endsWith("/read"))).toBe(false);
});

it("falls back to per-item read requests when batch read-all is unavailable", async () => {
  const now = new Date().toISOString();
  const rows = [
    {
      id: "n1",
      kind: "assigned",
      taskId: "t1",
      taskTitle: "任务甲",
      read: false,
      count: 1,
      initiator: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "n2",
      kind: "closed",
      taskId: "t2",
      taskTitle: "任务乙",
      read: false,
      count: 1,
      initiator: null,
      createdAt: now,
      updatedAt: now,
    },
  ];
  const reads: string[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url === "/api/me/confirmations") return response([]);
    if (url === "/api/notifications" && method === "GET") return response(rows);
    if (url === "/api/notifications/read-all" && method === "POST")
      return response({ code: "NOT_FOUND" }, 404);
    if (url === "/api/notifications/n1/read" && method === "POST") {
      reads.push("n1");
      return response({ ok: true });
    }
    if (url === "/api/notifications/n2/read" && method === "POST") {
      reads.push("n2");
      return response({ code: "INTERNAL_ERROR" }, 500);
    }
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  const { container } = renderPage(fetchMock);
  const readAll = await waitFor(() =>
    screen.getByRole("button", { name: "全部已读" }),
  );
  fireEvent.click(readAll);
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain(
      "部分通知未能标记为已读",
    ),
  );
  expect(reads).toEqual(["n1", "n2"]);
  const items = [...container.querySelectorAll(".notice-item")];
  const first = items.find((item) => item.textContent?.includes("任务甲"))!;
  const second = items.find((item) => item.textContent?.includes("任务乙"))!;
  expect(first.classList.contains("unread")).toBe(false);
  expect(second.classList.contains("unread")).toBe(true);
  await within(container).findByText("任务乙");
});
