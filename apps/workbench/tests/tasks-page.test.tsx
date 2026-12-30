// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TasksPage } from "../src/features/tasks/TasksPage";

const { Response } = globalThis;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function progressRow(final: string | null) {
  return {
    id: "item-1",
    stage: "annotation",
    epoch: 0,
    deadline: null,
    closed: true,
    final,
    participants: [],
    documentId: "doc-1",
    kind: "原始判决书",
    metadata: {},
    assigned: 1,
    submitted: 1,
    effectiveSubmitted: 1,
    reviewers: 1,
    reviewReady: true,
    exported: false,
    lesson: null,
    progress: {
      phase: "review",
      detail: "reviewing",
      detailLabel: "审核定稿",
      statusText: "待定稿",
      activeStep: 2,
      steps: [],
    },
  };
}

function mount(options: {
  final: string | null;
  submissionClosed?: boolean;
  assignments?: Record<string, unknown>[];
}) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === "/api/tasks/t1/progress")
      return Response.json([progressRow(options.final)]);
    if (url === "/api/tasks/t1/participants") return Response.json([]);
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const openedTasks: string[] = [];
  const openedAssignments: string[] = [];
  const task = {
    id: "t1",
    title: "民事裁判中的证据推理研究",
    creatorId: "teacher",
    creator: "林老师",
    creatorAvatar: null,
    participating: false,
    canManage: true,
    created: true,
    teaching: false,
    workflow: false,
    submissionClosed: options.submissionClosed ?? true,
    deadline: null,
    expired: false,
  };
  const view = render(
    <TasksPage
      token="session"
      tasks={[task as never]}
      assignments={(options.assignments ?? []) as never}
      onOpenAssignment={(assignment) => openedAssignments.push(assignment.id)}
      onOpenTask={(target) => openedTasks.push(target.id)}
      onRefreshTasks={async () => undefined}
      onUnauthorized={() => undefined}
    />,
  );
  return { ...view, openedTasks, openedAssignments };
}

it("keeps closed submissions ongoing until every research document is finalized", async () => {
  const page = mount({ final: null, submissionClosed: true });
  await waitFor(() => expect(page.container.textContent).toContain("待定稿"));
  const ongoing = page.container.querySelector(
    '.tasks-group[aria-label="进行中"]',
  )!;
  expect(ongoing.textContent).toContain("民事裁判中的证据推理研究");
  expect(
    page.container.querySelector('.tasks-group[aria-label="已完成"]'),
  ).toBeNull();
  expect(page.container.querySelector(".tasks-completed")).toBeNull();
  // The whole card opens the managed task detail.
  fireEvent.click(ongoing.querySelector(".arg-task-card-title h3")!);
  expect(page.openedTasks).toEqual(["t1"]);
  // Internal action does not trigger the card handler twice.
  const manage = [...page.container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("管理任务"),
  )!;
  fireEvent.click(manage);
  expect(page.openedTasks).toEqual(["t1", "t1"]);
  expect(page.container.textContent).toContain("林老师");
  expect(page.container.textContent).not.toContain("林老师创建");
});

it("groups finalized research documents into the same-level completed section", async () => {
  const page = mount({
    final: "decision-1",
    submissionClosed: true,
  });
  await waitFor(() =>
    expect(
      page.container.querySelector('.tasks-group[aria-label="已完成"]'),
    ).not.toBeNull(),
  );
  const completed = page.container.querySelector(
    '.tasks-group[aria-label="已完成"]',
  )!;
  expect(completed.textContent).toContain("民事裁判中的证据推理研究");
  expect(completed.querySelectorAll(".arg-task-card")).toHaveLength(1);
});

it("does not count a closed teaching task as completed while personal work remains", async () => {
  // Non-manager annotator with an open assignment: not completed and clicking
  // the card opens the assignment rather than silently doing nothing.
  const { container, openedAssignments } = (() => {
    const fetchMock = vi.fn(async () => Response.json([]));
    vi.stubGlobal("fetch", fetchMock);
    const openedAssignments: string[] = [];
    const task = {
      id: "t2",
      title: "教学练习",
      creatorId: "teacher",
      creator: "林老师",
      creatorAvatar: null,
      participating: true,
      canManage: false,
      created: false,
      teaching: true,
      workflow: false,
      submissionClosed: false,
      deadline: null,
      expired: false,
    };
    const assignment = {
      id: "copy-1",
      taskId: "t2",
      role: "annotator",
      closed: false,
      finalized: false,
      submittedVersionId: null,
      actions: { save: true, submit: true, compare: false, decide: false },
      stage: "annotation",
      deadline: null,
      workflow: false,
      title: "教学练习",
    };
    const view = render(
      <TasksPage
        token="session"
        tasks={[task as never]}
        assignments={[assignment as never]}
        onOpenAssignment={(item) => openedAssignments.push(item.id)}
        onOpenTask={() => undefined}
        onRefreshTasks={async () => undefined}
        onUnauthorized={() => undefined}
      />,
    );
    return { ...view, openedAssignments };
  })();
  await waitFor(() => expect(container.textContent).toContain("教学练习"));
  const card = container.querySelector(".arg-task-card") as HTMLElement;
  expect(card.classList.contains("clickable")).toBe(true);
  fireEvent.click(card.querySelector(".arg-task-card-title h3")!);
  expect(openedAssignments).toEqual(["copy-1"]);
});
