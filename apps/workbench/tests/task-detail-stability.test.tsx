// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskPage } from "../src/features/tasks/TaskPage";

const { Response } = globalThis;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const response = (body: unknown, status = 200) =>
  Response.json(body, { status });

const capabilities = {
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

function assignmentFields(
  actor: string,
  role: string,
  submitted: string | null = null,
) {
  return {
    id: "copy-" + actor,
    actor,
    role,
    taskId: "t1",
    title: "项目",
    creator: "老师",
    creatorId: "teacher",
    inviter: "老师",
    stage: "annotation",
    closed: false,
    deadline: null,
    documentId: "doc-" + actor,
    taskDocumentId: "item-1",
    versionId: "v1",
    submittedVersionId: submitted,
    epoch: 0,
    workflow: false,
    finalized: false,
    reviewReady: false,
    assignedCount: 1,
    submittedCount: submitted ? 1 : 0,
    effectiveSubmittedCount: submitted ? 1 : 0,
    exported: false,
    actions: { save: true, submit: true, compare: false, decide: false },
  };
}

function progressRow(id: string, title: string, participants: unknown[] = []) {
  return {
    id,
    stage: "annotation",
    epoch: 0,
    deadline: null,
    closed: false,
    final: null,
    participants,
    documentId: "doc-" + id,
    kind: "原始判决书",
    metadata: { title, kind: "原始判决书" },
    assigned: 1,
    submitted: 1,
    effectiveSubmitted: 1,
    reviewers: 0,
    exported: false,
    lesson: null,
  };
}

function makeTask(teaching = false) {
  return {
    id: "t1",
    title: "项目",
    created: true,
    canManage: true,
    participating: false,
    teaching,
    workflow: false,
    creator: "老师",
    creatorId: "teacher",
  };
}

describe("TaskPage stability and workspace entry", () => {
  it("keeps tab counts stable, never shows unknown counts as zero and avoids refetching on tab switches", async () => {
    let resolveParticipants: ((value: Response) => void) | undefined;
    const requests: string[] = [];
    const rows = [
      progressRow("item-1", "劳动合同纠纷判决书", [
        assignmentFields("u1", "annotator", "submitted-1"),
      ]),
      progressRow("item-2", "买卖合同纠纷判决书"),
    ];
    const schedule = {
      taskId: "t1",
      deadline: null,
      submissionClosed: false,
      expired: false,
      open: true,
      epoch: 0,
      capabilities,
    };
    vi.stubGlobal("fetch", (url: string) => {
      requests.push(url);
      if (url.endsWith("/progress")) return response(rows);
      if (url.endsWith("/schedule")) return response(schedule);
      if (url.endsWith("/participants"))
        return new Promise<Response>((resolve) => {
          resolveParticipants = resolve;
        });
      if (url.endsWith("/managers")) return response([]);
      throw new Error("Unexpected " + url);
    });
    const task = makeTask();
    const { container } = render(
      <TaskPage
        token="teacher"
        task={task as any}
        tasks={[task as any]}
        documents={[] as any}
        onClose={() => undefined}
        onUnauthorized={() => undefined}
        onChanged={() => undefined}
        onNewTask={() => undefined}
        onExport={() => undefined}
      />,
    );
    const nav = () => container.querySelector('nav[aria-label="任务管理"]')!;
    const tab = (prefix: string) =>
      [...nav().querySelectorAll("button")].find((button) =>
        button.textContent?.startsWith(prefix),
      )!;
    await waitFor(() =>
      expect(tab("文书").querySelector(".tab-count")?.textContent).toBe("2"),
    );
    // Participants are still loading: the unknown count is not rendered as 0.
    expect(tab("参与者").querySelector(".tab-count")).toBeNull();
    fireEvent.click(tab("参与者"));
    await waitFor(() =>
      expect(container.querySelector(".member-list")).not.toBeNull(),
    );
    expect(container.querySelector(".member-toolbar")?.textContent).toContain(
      "参与者",
    );
    expect(tab("参与者").querySelector(".tab-count")).toBeNull();
    resolveParticipants!(
      response([
        {
          invitation: "i1",
          actor: "u1",
          display: "小陈",
          avatar: null,
          taskReviewer: false,
          role: "annotator",
          assignments: ["copy-u1"],
        },
        {
          invitation: "i2",
          actor: "u2",
          display: "小周",
          avatar: null,
          taskReviewer: false,
          role: "annotator",
          assignments: [],
        },
      ]),
    );
    await waitFor(() =>
      expect(tab("参与者").querySelector(".tab-count")?.textContent).toBe("2"),
    );
    // Switching tabs keeps the already loaded data and does not refetch.
    fireEvent.click(tab("文书"));
    await waitFor(() =>
      expect(container.querySelector(".doc-rows")).not.toBeNull(),
    );
    fireEvent.click(tab("参与者"));
    await waitFor(() =>
      expect(container.querySelector(".member-list")?.textContent).toContain(
        "小陈",
      ),
    );
    expect(requests.filter((url) => url.endsWith("/participants")).length).toBe(
      1,
    );
    expect(requests.filter((url) => url.endsWith("/progress")).length).toBe(1);
  });

  it("opens a matching workspace from the document title without misclicking controls", async () => {
    const rows = [
      progressRow("item-1", "劳动合同纠纷判决书", [
        assignmentFields("u1", "annotator", "submitted-1"),
      ]),
    ];
    const schedule = {
      taskId: "t1",
      deadline: null,
      submissionClosed: false,
      expired: false,
      open: true,
      epoch: 0,
      capabilities,
    };
    vi.stubGlobal("fetch", (url: string) => {
      if (url.endsWith("/progress")) return response(rows);
      if (url.endsWith("/schedule")) return response(schedule);
      if (url.endsWith("/participants")) return response([]);
      if (url.endsWith("/managers")) return response([]);
      throw new Error("Unexpected " + url);
    });
    const openedDocuments = vi.fn();
    const openedAssignments = vi.fn();
    const openedReview = vi.fn();
    const task = makeTask();
    const props = {
      token: "teacher",
      task: task as any,
      tasks: [task as any],
      documents: [] as any,
      onClose: () => undefined,
      onUnauthorized: () => undefined,
      onChanged: () => undefined,
      onNewTask: () => undefined,
      onExport: () => undefined,
      onOpenTaskDocument: openedDocuments,
      onOpenAssignment: openedAssignments,
      onOpenReview: openedReview,
    };
    const view = render(<TaskPage {...props} />);
    const { container } = view;
    const openButton = await waitFor(() => {
      const button = container.querySelector(
        'button[aria-label="打开 劳动合同纠纷判决书"]',
      );
      expect(button).not.toBeNull();
      return button!;
    });
    // Checkbox and annotator button never trigger navigation.
    fireEvent.click(
      container.querySelector('input[aria-label="选择 劳动合同纠纷判决书"]')!,
    );
    fireEvent.click(
      container.querySelector(
        'button[aria-label="劳动合同纠纷判决书标注人员"]',
      )!,
    );
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(openedDocuments).not.toHaveBeenCalled();
    expect(openedAssignments).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "关闭" }),
    );
    fireEvent.click(openButton);
    expect(openedDocuments).toHaveBeenCalledWith("item-1");
    openedDocuments.mockClear();
    // With an own annotator assignment, the same click opens that workspace.
    const annotatorAssignment = {
      id: "a1",
      taskId: "t1",
      taskDocumentId: "item-1",
      title: "项目",
      documentId: "doc-a1",
      versionId: "v1",
      role: "annotator",
    };
    view.rerender(
      <TaskPage {...props} assignments={[annotatorAssignment as any]} />,
    );
    fireEvent.click(
      within(container).getByRole("button", {
        name: "打开 劳动合同纠纷判决书",
      }),
    );
    expect(openedAssignments).toHaveBeenCalledWith(annotatorAssignment);
    expect(openedDocuments).not.toHaveBeenCalled();
    // A reviewer-only manager opens the reviewer workspace.
    openedAssignments.mockClear();
    const reviewerAssignment = {
      ...annotatorAssignment,
      id: "a2",
      role: "reviewer",
    };
    view.rerender(
      <TaskPage {...props} assignments={[reviewerAssignment as any]} />,
    );
    fireEvent.click(
      within(container).getByRole("button", {
        name: "打开 劳动合同纠纷判决书",
      }),
    );
    expect(openedAssignments).toHaveBeenCalledWith(reviewerAssignment);
    view.unmount();

    // Teaching task with a submitted student opens the review workspace.
    const teachingTask = makeTask(true);
    const teachingView = render(
      <TaskPage
        {...props}
        task={teachingTask as any}
        tasks={[teachingTask as any]}
      />,
    );
    const openTeaching = await waitFor(() => {
      const button = teachingView.container.querySelector(
        'button[aria-label="打开 劳动合同纠纷判决书"]',
      );
      expect(button).not.toBeNull();
      return button!;
    });
    fireEvent.click(openTeaching);
    expect(openedReview).toHaveBeenCalledWith({
      itemId: "item-1",
      submission: "submitted-1",
    });
  });
});
