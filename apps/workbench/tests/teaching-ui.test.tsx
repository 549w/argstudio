// @vitest-environment happy-dom
import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { defaultNotation } from "../../../packages/annotation-engine/src/index";
import type { ArgumentDocument } from "@arg/annotation-engine";

vi.mock("../src/features/documents/DocumentEditor", () => ({
  DocumentEditor: (props: {
    doc: ArgumentDocument;
    title: string;
    focusTarget?: { id: string; token: number } | null;
  }) => (
    <div
      className="editor-stub"
      data-focus={props.focusTarget?.id ?? ""}
      data-doc={props.doc.source.text}
    >
      <span className="stub-title">{props.title}</span>
      <span className="stub-text">{props.doc.source.text}</span>
    </div>
  ),
}));

import { CloudTeaching } from "../src/features/teaching/CloudTeaching";
import { TeachingReviewWorkspace } from "../src/features/teaching/TeachingReviewWorkspace";
import { chooseByLabel } from "./selectHelpers";

const { Response } = globalThis;

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

function response(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function makeDoc(
  text: string,
  versionId: string,
  annotations: ArgumentDocument["annotations"],
): ArgumentDocument {
  return {
    formatVersion: "draft-02",
    documentId: "doc-1",
    versionId,
    source: { revisionId: "rev", text, reasoningSpan: [0, text.length] },
    metadata: { kind: "原始判决书" },
    notation: defaultNotation,
    annotations,
    relations: [
      {
        id: "r1",
        kind: "S",
        args: [annotations[0]!.id, annotations[1]!.id],
      },
    ],
    layout: {},
  } as unknown as ArgumentDocument;
}

const workDoc = makeDoc("甲乙丙丁戊己", "work-1", [
  { id: "w1", span: [0, 2], label: "SF" },
  { id: "w2", span: [2, 4], label: "SM" },
]);
const answerDoc = makeDoc("甲乙丙丁戊己", "answer-1", [
  { id: "a1", span: [0, 2], label: "SF" },
  { id: "a2", span: [2, 4], label: "SM" },
]);

const historicalEarly = makeDoc("甲乙丙", "hist-1", [
  { id: "w1", span: [0, 2], label: "SF" },
  { id: "w2", span: [2, 3], label: "SM" },
]);
const historicalLate = makeDoc("甲乙丙丁戊己", "hist-2", [
  { id: "w1", span: [0, 2], label: "SF" },
  { id: "w2", span: [2, 4], label: "SM" },
]);

function gradeReport(review?: string) {
  return {
    method: "rules",
    answerVersion: "answer-1",
    answerRef: "ref-1",
    workVersion: "work-1",
    reference: answerDoc,
    differences: {
      boundaries: {
        matched: [],
        missing: ["a1"],
        review: [],
        extra: ["w1"],
      },
      labels: {
        matched: 0,
        different: [{ answer: "a1", work: "w2", label: false }],
      },
      relations: { matched: [], missing: [], extra: ["r1"], unresolved: [] },
      metrics: {
        boundaries: {
          rate: 0.5,
          matched: 1,
          answerCount: 2,
          workCount: 2,
          sampleSize: 4,
          missing: 1,
          extra: 1,
          review: 0,
          basis: "按文本区间匹配",
        },
        labels: {
          rate: 0.5,
          matched: 1,
          different: 1,
          sampleSize: 2,
          basis: "按标签一致",
        },
        relations: {
          rate: 0.5,
          matched: 1,
          answerCount: 2,
          workCount: 2,
          sampleSize: 4,
          missing: 1,
          extra: 1,
          unresolved: 0,
          basis: "按关系结构",
        },
        assumptions: ["按参考答案版本比对"],
      },
      assumptions: [],
    },
    ...(review ? { review } : {}),
  };
}

function learningRow() {
  return {
    item: "item-1",
    stage: "annotation",
    metadata: { title: "练习一" },
    submitted: 2,
    graded: 1,
    students: [
      {
        actor: "u1",
        copy: "copy-1",
        submission: "sub-1",
        version: "work-1",
        report: gradeReport(),
      },
      {
        actor: "u2",
        copy: "copy-2",
        submission: null,
        version: null,
        report: null,
      },
      {
        actor: "u3",
        copy: "copy-3",
        submission: "sub-3",
        version: "work-3",
        report: null,
      },
    ],
  };
}

const participants = [
  {
    invitation: "i1",
    actor: "u1",
    display: "小陈",
    avatar: null,
    role: "annotator",
    taskReviewer: false,
    reviewer: false,
    manager: false,
    creator: false,
    annotator: true,
    roles: ["annotator"],
    assignments: ["copy-1"],
    canToggleManager: false,
    canToggleReviewer: true,
    canRemove: true,
  },
  {
    invitation: "i2",
    actor: "u2",
    display: "小周",
    avatar: null,
    role: "annotator",
    taskReviewer: false,
    reviewer: false,
    manager: false,
    creator: false,
    annotator: true,
    roles: ["annotator"],
    assignments: ["copy-2"],
    canToggleManager: false,
    canToggleReviewer: true,
    canRemove: true,
  },
  {
    invitation: "i3",
    actor: "u3",
    display: "小吴",
    avatar: null,
    role: "annotator",
    taskReviewer: false,
    reviewer: false,
    manager: false,
    creator: false,
    annotator: true,
    roles: ["annotator"],
    assignments: ["copy-3"],
    canToggleManager: false,
    canToggleReviewer: true,
    canRemove: true,
  },
];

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

it("shows a real learning table, filters, settings and opens the review workspace", async () => {
  const requests: { url: string; method: string; body: any }[] = [];
  let policy = { feedback: "manual", record: true };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method, body });
    if (url === "/api/tasks/t1/learning/query")
      return response([learningRow()]);
    if (url === "/api/tasks/t1/participants") return response(participants);
    if (url === "/api/documents") return response([]);
    if (url === "/api/items/item-1/policy") {
      if (method === "POST") {
        policy = body;
        return response(body);
      }
      return response({ policy, released: false });
    }
    if (url === "/api/items/item-1/answer")
      return response({ answerRef: "ref-1", answer: answerDoc });
    if (url === "/api/items/item-1/submissions/sub-1")
      return response({
        id: "sub-1",
        stage: "annotation",
        version: "work-1",
        actor: "u1",
        copy: "copy-1",
        body: workDoc,
        created: "2026-01-01T10:00:00Z",
      });
    if (url === "/api/items/item-1/grades/sub-1")
      return response({
        work: workDoc,
        answer: answerDoc,
        grades: [
          {
            id: "g1",
            submission: "sub-1",
            report: gradeReport(),
            by_actor: "teacher",
            created: "2026-01-01T11:00:00Z",
          },
        ],
      });
    return response([]);
  });
  vi.stubGlobal("fetch", fetchMock);
  const openReview = vi.fn();
  const { container } = render(
    <CloudTeaching
      token="teacher"
      tasks={[task as never]}
      onOpenReview={openReview}
    />,
  );
  chooseByLabel(container, "教学任务", "审查任务");
  await waitFor(() => expect(container.textContent).toContain("小陈"));
  expect(container.textContent).not.toContain("元数据字段");
  expect(container.textContent).toContain("已提交2/3");
  expect(container.textContent).toContain("待批阅1");
  expect(container.textContent).toContain("已批阅1");
  expect(container.textContent).toContain("命题边界 50%");
  const rows = [...container.querySelectorAll(".learning-table tbody tr")];
  expect(rows).toHaveLength(3);
  const chen = rows.find((row) => row.textContent?.includes("小陈"))!;
  const zhou = rows.find((row) => row.textContent?.includes("小周"))!;
  const wu = rows.find((row) => row.textContent?.includes("小吴"))!;
  expect(chen.textContent).toContain("已批阅");
  expect(zhou.textContent).toContain("未提交");
  expect(zhou.textContent).toContain("—");
  expect(zhou.classList.contains("unsubmitted")).toBe(true);
  expect(wu.textContent).toContain("待批阅");

  // Search and status filter.
  fireEvent.change(screen.getByLabelText("搜索学生"), {
    target: { value: "小吴" },
  });
  await waitFor(() =>
    expect(container.querySelectorAll(".learning-table tbody tr")).toHaveLength(
      1,
    ),
  );
  fireEvent.change(screen.getByLabelText("搜索学生"), {
    target: { value: "" },
  });
  chooseByLabel(container, "按状态筛选学生", "待批阅");
  await waitFor(() =>
    expect(container.querySelectorAll(".learning-table tbody tr")).toHaveLength(
      1,
    ),
  );
  chooseByLabel(container, "按状态筛选学生", "全部");
  await waitFor(() =>
    expect(container.querySelectorAll(".learning-table tbody tr")).toHaveLength(
      3,
    ),
  );

  // Lesson settings keep reference version and feedback policy usable.
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "练习设置",
    )!,
  );
  await waitFor(() =>
    expect(container.textContent).toContain("当前状态：反馈未发布"),
  );
  chooseByLabel(container, "既有题目反馈时机", "提交后立即反馈");
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "保存设置",
    )!,
  );
  await waitFor(() => expect(container.textContent).toContain("已保存设置"));
  expect(
    requests.find(
      (item) =>
        item.url === "/api/items/item-1/policy" && item.method === "POST",
    )?.body,
  ).toMatchObject({ feedback: "submitted" });

  // Clicking a submitted row navigates to the standalone review workspace;
  // unsubmitted rows do nothing.
  const liveRows = [...container.querySelectorAll(".learning-table tbody tr")];
  const liveChen = liveRows.find((row) => row.textContent?.includes("小陈"))!;
  const liveZhou = liveRows.find((row) => row.textContent?.includes("小周"))!;
  fireEvent.click(liveZhou);
  expect(openReview).not.toHaveBeenCalled();
  expect(container.querySelector(".teaching-review-workspace")).toBeNull();
  fireEvent.click(liveChen);
  expect(openReview).toHaveBeenCalledWith({
    itemId: "item-1",
    submission: "sub-1",
  });
  expect(container.querySelector(".teaching-review-workspace")).toBeNull();
});

const reviewParticipants = [
  ...participants.filter((person) => person.actor !== "u2"),
  {
    ...participants[1]!,
    invitation: "i4",
    actor: "u4",
    display: "小何",
    assignments: ["copy-2"],
  },
];

function reviewLearningRow() {
  return {
    item: "item-1",
    stage: "annotation",
    metadata: { title: "练习一" },
    submitted: 2,
    graded: 1,
    students: [
      {
        actor: "u1",
        copy: "copy-1",
        submission: "sub-1",
        version: "work-1",
        report: gradeReport(),
      },
      {
        actor: "u4",
        copy: "copy-2",
        submission: "sub-2",
        version: "work-2",
        report: null,
      },
    ],
  };
}

function workspaceHarness(onNewTask = vi.fn()) {
  function Harness({ token = "teacher" }: { token?: string }) {
    const [target, setTarget] = useState({
      taskId: "t1",
      itemId: "item-1",
      submission: "sub-1",
    });
    return (
      <TeachingReviewWorkspace
        token={token}
        taskId={target.taskId}
        taskTitle="审查任务"
        itemId={target.itemId}
        submission={target.submission}
        onNavigate={(next) =>
          setTarget((current) => ({
            taskId: current.taskId,
            itemId: next.itemId,
            submission: next.submission,
          }))
        }
        onClose={() => undefined}
        onNewTask={onNewTask}
        onChanged={() => undefined}
        onUnauthorized={() => undefined}
      />
    );
  }
  return { Harness, onNewTask };
}

it("reviews a student submission in the workspace with diffs, drafts, comments, regrade, release, replay and history", async () => {
  const requests: { url: string; method: string; body: any }[] = [];
  const gradesBySubmission: Record<string, any[]> = {
    "sub-1": [
      {
        id: "g1",
        submission: "sub-1",
        report: gradeReport(),
        by_actor: "teacher",
        created: "2026-01-01T11:00:00Z",
      },
    ],
    "sub-2": [],
  };
  let policy = { feedback: "manual", record: true };
  let released = false;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method, body });
    if (url === "/api/items/item-1/submissions/sub-1")
      return response({
        id: "sub-1",
        stage: "annotation",
        version: "work-1",
        actor: "u1",
        copy: "copy-1",
        body: workDoc,
        created: "2026-01-01T10:00:00Z",
      });
    if (url === "/api/items/item-1/submissions/sub-2")
      return response({
        id: "sub-2",
        stage: "annotation",
        version: "work-2",
        actor: "u4",
        copy: "copy-2",
        body: makeDoc("甲乙丙丁戊己", "work-2", [
          { id: "w1", span: [0, 2], label: "SF" },
          { id: "w2", span: [2, 4], label: "SM" },
        ]),
        created: "2026-01-01T10:05:00Z",
      });
    if (url === "/api/tasks/t1/learning/query")
      return response([reviewLearningRow()]);
    if (url === "/api/tasks/t1/participants")
      return response(reviewParticipants);
    if (url === "/api/items/item-1/grades/sub-1")
      return response({
        work: workDoc,
        answer: answerDoc,
        grades: gradesBySubmission["sub-1"],
      });
    if (url === "/api/items/item-1/grades/sub-2")
      return response({
        work: workDoc,
        answer: answerDoc,
        grades: gradesBySubmission["sub-2"],
      });
    if (url === "/api/items/item-1/policy")
      return response({ policy, released });
    if (url === "/api/items/item-1/grade" && method === "POST") {
      const grade = {
        id: `g-${(gradesBySubmission[body.submission]?.length ?? 0) + 1}`,
        submission: body.submission,
        report: gradeReport(body.review),
        by_actor: "teacher",
        created: "2026-01-01T12:00:00Z",
      };
      gradesBySubmission[body.submission]?.push(grade);
      policy = { ...policy };
      return response(grade);
    }
    if (url === "/api/items/item-1/release" && method === "POST") {
      released = true;
      return response({ released: true });
    }
    if (url === "/api/items/item-1/replay/copy-1")
      return response({
        events: [
          {
            seq: 1,
            atMs: 1767225600000,
            action: { kind: "checkpoint", version: "hist-1", changes: {} },
          },
          {
            seq: 2,
            atMs: 1767225660000,
            action: { kind: "checkpoint", version: "hist-2", changes: {} },
          },
        ],
        gaps: [],
        paused: [],
        versions: [historicalEarly, historicalLate],
      });
    if (url === "/api/items/item-1/replay/copy-2")
      return response({ events: [], gaps: [], paused: [], versions: [] });
    return response([]);
  });
  vi.stubGlobal("fetch", fetchMock);
  const { Harness } = workspaceHarness();
  const { container, rerender } = render(<Harness />);
  await waitFor(() =>
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "小陈",
    ),
  );
  // Main editor shows the student's original submission read-only.
  expect(container.querySelector(".stub-text")?.textContent).toBe(
    "甲乙丙丁戊己",
  );
  expect(container.textContent).toContain("只读查看学生原始提交");

  // Reference answer toggle reuses the workspace editor.
  fireEvent.click(screen.getByRole("tab", { name: "参考答案" }));
  await waitFor(() =>
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "参考答案",
    ),
  );
  fireEvent.click(screen.getByRole("tab", { name: "学生作答" }));

  // Diff items locate the object in the corresponding document.
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "差异",
    )!,
  );
  await waitFor(() =>
    expect(container.textContent).toContain("命题边界 · 参考答案有而作答缺少"),
  );
  expect(container.textContent).toContain("标签");
  fireEvent.click(
    [...container.querySelectorAll(".diff-item")].find((button) =>
      button.textContent?.includes("P1"),
    )!,
  );
  await waitFor(() =>
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.focus,
    ).toBe("a1"),
  );
  expect(container.querySelector(".stub-title")?.textContent).toContain(
    "参考答案",
  );
  fireEvent.click(screen.getByRole("tab", { name: "学生作答" }));
  fireEvent.click(
    [...container.querySelectorAll(".diff-item")].find((button) =>
      button.textContent?.includes("P1"),
    )!,
  );

  // Drafts survive switching to another student and back.
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "批阅",
    )!,
  );
  const textarea = await waitFor(
    () => container.querySelector("textarea") as HTMLTextAreaElement,
  );
  fireEvent.change(textarea, { target: { value: "仅原教师可见" } });
  for (const token of ["other-teacher", "teacher"]) {
    rerender(<Harness token={token} />);
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小陈",
      ),
    );
    await waitFor(() =>
      expect(container.querySelector("textarea")?.value).toBe(""),
    );
  }
  fireEvent.change(container.querySelector("textarea")!, {
    target: { value: "未保存的评语" },
  });
  fireEvent.click(screen.getByRole("button", { name: /下一位/ }));
  await waitFor(() =>
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "小何",
    ),
  );
  expect(
    (container.querySelector("textarea") as HTMLTextAreaElement).value,
  ).toBe("");
  fireEvent.click(screen.getByRole("button", { name: /上一位/ }));
  await waitFor(() =>
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "小陈",
    ),
  );
  await waitFor(() =>
    expect(
      (container.querySelector("textarea") as HTMLTextAreaElement).value,
    ).toBe("未保存的评语"),
  );

  // Save comment, regrade, release feedback, targeted practice.
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "保存评语",
    )!,
  );
  await waitFor(() =>
    expect(container.textContent).toContain("已保存教师评语"),
  );
  const commentPost = requests.find(
    (item) => item.url === "/api/items/item-1/grade" && item.method === "POST",
  );
  expect(commentPost?.body).toEqual({
    submission: "sub-1",
    review: "未保存的评语",
  });
  await waitFor(() =>
    expect(
      (container.querySelector("textarea") as HTMLTextAreaElement).value,
    ).toBe(""),
  );
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "使用当前参考版本重新批改",
    )!,
  );
  await waitFor(() =>
    expect(
      requests.filter(
        (item) =>
          item.url === "/api/items/item-1/grade" && item.method === "POST",
      ).length,
    ).toBe(2),
  );
  expect(
    requests.filter(
      (item) =>
        item.url === "/api/items/item-1/grade" && item.method === "POST",
    )[1]?.body,
  ).toEqual({ submission: "sub-1" });
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "发布本练习反馈",
    )!,
  );
  await waitFor(() =>
    expect(container.textContent).toContain("已发布本练习反馈"),
  );
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "布置针对性练习",
    )!,
  );
  expect(
    requests.some((item) => item.url === "/api/items/item-1/release"),
  ).toBe(true);

  // Replay drives the real workspace with historical saved versions.
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "回放",
    )!,
  );
  await waitFor(() =>
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "版本回放",
    ),
  );
  expect(container.querySelector(".replay-badge")?.textContent).toBe("回放中");
  expect(container.querySelector(".stub-text")?.textContent).toBe("甲乙丙");
  expect(container.textContent).toContain("1 / 2");
  expect(container.textContent).toContain("本版本变化的对象");
  // Stepping forward updates the main workspace to the next historical version.
  fireEvent.click(screen.getByRole("button", { name: "下一步" }));
  await waitFor(() =>
    expect(container.querySelector(".stub-text")?.textContent).toBe(
      "甲乙丙丁戊己",
    ),
  );
  await waitFor(() =>
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.focus,
    ).toBe("w2"),
  );
  expect(container.textContent).toContain("2 / 2");
  // Clicking a changed object locates it in the historical workspace.
  fireEvent.click(
    [...container.querySelectorAll(".replay-changes button")].find((button) =>
      button.textContent?.includes("P2"),
    )!,
  );
  await waitFor(() =>
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.focus,
    ).toBe("w2"),
  );
  fireEvent.click(screen.getByRole("button", { name: "上一步" }));
  await waitFor(() =>
    expect(container.querySelector(".stub-text")?.textContent).toBe("甲乙丙"),
  );
  expect(container.textContent).toContain("1 / 2");
  // Exiting replay restores the original review workspace.
  fireEvent.click(screen.getAllByRole("button", { name: "退出回放" })[0]!);
  await waitFor(() =>
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "小陈",
    ),
  );
  expect(container.querySelector(".stub-text")?.textContent).toBe(
    "甲乙丙丁戊己",
  );
  expect(container.querySelector(".replay-badge")).toBeNull();
  // Switching students stops replay and never leaks the previous replay state.
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "回放",
    )!,
  );
  await waitFor(() =>
    expect(container.querySelector(".replay-badge")).not.toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "播放" }));
  fireEvent.click(screen.getByRole("button", { name: /下一位/ }));
  await waitFor(() =>
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "小何",
    ),
  );
  expect(container.querySelector(".replay-badge")).toBeNull();
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "回放",
    )!,
  );
  await waitFor(() =>
    expect(container.textContent).toContain("此练习尚无可播放的版本记录"),
  );
  expect(
    container.querySelector(".stub-title")?.textContent ?? "",
  ).not.toContain("版本回放");
  // Return to the first student and verify history distinguishes evaluations.
  fireEvent.click(screen.getByRole("button", { name: /上一位/ }));
  await waitFor(() =>
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "小陈",
    ),
  );
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "历史",
    )!,
  );
  await waitFor(() => expect(container.textContent).toContain("当前有效评价"));
  expect(container.textContent).toContain("对应作答");
});

it("restores the saved learning filters and scroll position after returning from review", async () => {
  sessionStorage.setItem(
    "arg.teaching.view.t1",
    JSON.stringify({
      scopeItem: "item-1",
      query: "小吴",
      statusFilter: "pending",
      scrollTop: 140,
    }),
  );
  const fetchMock = vi.fn(async (url: string) => {
    if (url === "/api/tasks/t1/learning/query")
      return response([learningRow()]);
    if (url === "/api/tasks/t1/participants") return response(participants);
    if (url === "/api/documents") return response([]);
    return response([]);
  });
  vi.stubGlobal("fetch", fetchMock);
  const openReview = vi.fn();
  const { container } = render(
    <div className="page-content">
      <CloudTeaching
        token="teacher"
        tasks={[task as never]}
        focusTask="t1"
        onOpenReview={openReview}
      />
    </div>,
  );
  const page = container.querySelector(".page-content") as HTMLElement;
  await waitFor(() =>
    expect(container.querySelectorAll(".learning-table tbody tr")).toHaveLength(
      1,
    ),
  );
  expect(container.textContent).toContain("小吴");
  await waitFor(() => expect(page.scrollTop).toBe(140));
  const row = container.querySelector(".learning-table tbody tr")!;
  fireEvent.click(row);
  expect(openReview).toHaveBeenCalledWith({
    itemId: "item-1",
    submission: "sub-3",
  });
  expect(
    JSON.parse(sessionStorage.getItem("arg.teaching.view.t1") ?? "{}"),
  ).toMatchObject({
    scopeItem: "item-1",
    query: "小吴",
    statusFilter: "pending",
    scrollTop: 140,
  });
});
