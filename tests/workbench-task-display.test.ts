import { describe, expect, it } from "vitest";
import {
  deadlineView,
  describeCreatorTask,
  describeParticipatingTask,
  roleLabel,
  stageLabel,
  summarizeDeadlines,
  type AcceptedParticipant,
  type TaskProgressItem,
} from "../apps/workbench/src/taskDisplay";
import type { Assignment } from "../apps/workbench/src/taskParticipation";

const task = {
  id: "t1",
  title: "劳务案练习",
  creatorAvatar: null,
  creatorId: "teacher",
  creator: "张老师",
  participating: false,
  canManage: true,
  created: true,
  teaching: true,
  workflow: false,
};

const progressRow = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "case-1",
    stage: "annotation",
    epoch: 0,
    deadline: "2026-12-27T10:00:00+08:00",
    closed: false,
    final: null,
    participants: [
      {
        id: "a1",
        actor: "student-a",
        role: "annotator",
        submittedVersionId: "v1",
        closed: false,
      },
      {
        id: "a2",
        actor: "student-b",
        role: "annotator",
        submittedVersionId: null,
        closed: false,
      },
      {
        id: "a3",
        actor: "reviewer-a",
        role: "reviewer",
        submittedVersionId: null,
        closed: false,
      },
    ],
    documentId: "d1",
    kind: "原始判决书",
    assigned: 2,
    submitted: 1,
    reviewers: 1,
    ...overrides,
  }) as unknown as TaskProgressItem;

describe("task center display helpers", () => {
  it("maps stages and roles to readable business labels", () => {
    expect(stageLabel("cut")).toBe("命题划分");
    expect(stageLabel("annotation")).toBe("标注");
    expect(stageLabel("review")).toBe("复核");
    expect(stageLabel("graph")).toBe("论证图");
    expect(stageLabel("unknown")).toBe("当前阶段");
    expect(roleLabel("annotator")).toBe("标注者");
    expect(roleLabel("reviewer")).toBe("裁定者");
    expect(roleLabel("annotator")).toBe("标注者");
  });

  it("derives participant roles from effective duties instead of stale invitation role", () => {
    const view = describeCreatorTask(
      task,
      [progressRow()],
      [
        {
          invitation: "i1",
          actor: "teacher",
          display: "张老师",
          creator: true,
          manager: true,
          reviewer: false,
          annotator: false,
          roles: ["manager"],
          role: "reviewer",
          assignments: [],
        },
        {
          invitation: "i2",
          actor: "guest",
          display: "访客",
          creator: false,
          manager: false,
          reviewer: false,
          annotator: false,
          roles: [],
          role: null,
          assignments: [],
        },
      ] as unknown as AcceptedParticipant[],
      Date.parse("2026-12-25T10:00:00+08:00"),
    );
    expect(
      view.participants.map((person) => [
        person.name,
        person.role,
        person.statusText,
      ]),
    ).toEqual([
      ["张老师", "管理者", "创建者"],
      ["访客", "参与者", "参与者"],
    ]);
  });

  it("summarizes deadlines without exposing timestamps as ids", () => {
    const now = Date.parse("2026-12-25T10:00:00+08:00");
    expect(deadlineView(null, now)).toMatchObject({
      text: "未设截止时间",
      relative: "由创建者手动结束",
      tone: "muted",
    });
    expect(deadlineView("2026-12-27T10:00:00+08:00", now)).toMatchObject({
      relative: "明天截止",
      tone: "warning",
    });
    expect(
      summarizeDeadlines(
        [{ deadline: "2026-12-20T10:00:00+08:00", closed: true }],
        now,
      ),
    ).toMatchObject({ text: "已结束", relative: "提交已关闭", ended: true });
  });

  it("describes a created task with participants, submission states and deadlines", () => {
    const now = Date.parse("2026-12-25T10:00:00+08:00");
    const view = describeCreatorTask(
      task,
      [progressRow()],
      [
        {
          invitation: "i1",
          actor: "student-a",
          display: "李同学",
          role: "annotator",
          assignments: ["x1"],
        },
        {
          invitation: "i2",
          actor: "student-b",
          display: "陈同学",
          role: "annotator",
          assignments: ["x2"],
        },
        {
          invitation: "i3",
          actor: "reviewer-a",
          display: "周老师",
          role: "reviewer",
          assignments: ["x3"],
        },
      ] as unknown as AcceptedParticipant[],
      now,
    );
    expect(view.title).toBe("劳务案练习");
    expect(view.typeLabel).toBe("教学任务");
    expect(view.statusText).toBe("进行中");
    expect(view.deadlineRelative).toBe("明天截止");
    expect(view.documentCountLabel).toBe("1 份文书");
    expect(view.participantsSummary).toContain("参与者 3 人");
    expect(
      view.participants.map((person) => [person.name, person.statusText]),
    ).toEqual([
      ["李同学", "已提交"],
      ["陈同学", "待提交"],
      ["周老师", "裁定者"],
    ]);
    expect(view.documents[0]).toMatchObject({
      label: "原始判决书",
      stage: "标注",
      statusText: "进行中",
      assignedCount: 2,
      submittedCount: 1,
      finalText: "未定稿",
    });
    expect(view.documents[0]?.participants[0]).toMatchObject({
      name: "李同学",
      statusText: "已提交",
    });
  });

  it("disambiguates duplicate document kinds and shows closed state", () => {
    const now = Date.parse("2026-12-25T10:00:00+08:00");
    const view = describeCreatorTask(
      task,
      [
        progressRow({ id: "case-1", closed: true, final: "v9" }),
        progressRow({ id: "case-2", closed: true, final: null }),
      ],
      [],
      now,
    );
    expect(view.statusText).toBe("已结束");
    expect(view.documents.map((item) => item.label)).toEqual([
      "原始判决书 1",
      "原始判决书 2",
    ]);
    expect(view.documents.map((item) => item.finalText)).toEqual([
      "已定稿",
      "未定稿",
    ]);
  });

  it("describes a participating task with invitation and assignment states", () => {
    const now = Date.parse("2026-12-25T10:00:00+08:00");
    const base = {
      id: "a1",
      taskId: "t1",
      title: "劳务案练习",
      documentId: "d1",
      versionId: "v1",
      role: "annotator",
      deadline: "2026-12-27T10:00:00+08:00",
      stage: "annotation",
      closed: false,
      submittedVersionId: null,
      actions: { save: true, submit: true, compare: false, decide: false },
    } as unknown as Assignment;
    const pending = describeParticipatingTask(
      { ...task, created: false, participating: true },
      [base],
      now,
    );
    expect(pending).toMatchObject({
      title: "劳务案练习",
      creator: "张老师",
      invitationLabel: "已接受",
      statusText: "进行中",
      deadlineRelative: "明天截止",
    });
    expect(pending.documents[0]).toMatchObject({
      role: "标注者",
      stage: "标注",
      statusText: "待处理",
    });
    const submitted = describeParticipatingTask(
      { ...task, created: false, participating: true },
      [
        {
          ...base,
          submittedVersionId: "v2",
          deadline: null,
        },
      ],
      now,
    );
    expect(submitted.statusText).toBe("已全部提交");
    expect(submitted.documents[0]?.statusText).toBe("已提交");
    const waiting = describeParticipatingTask(
      { ...task, created: false, participating: true },
      [],
      now,
    );
    expect(waiting).toMatchObject({
      statusText: "待分派",
      deadlineText: "未设截止时间",
    });
  });

  it("shows priority continue actions for dual roles without duplicating cards", () => {
    const now = Date.parse("2026-12-25T10:00:00+08:00");
    const base = {
      taskId: "t1",
      title: "混合任务",
      versionId: "v1",
      deadline: null,
      stage: "annotation",
      closed: false,
      actions: { save: true, submit: true, compare: true, decide: true },
      submittedVersionId: null,
      workflow: true,
      finalized: false,
      reviewReady: false,
      assignedCount: 1,
      submittedCount: 0,
      effectiveSubmittedCount: 0,
      exported: false,
      creator: "张老师",
      creatorId: "teacher",
    } as unknown as Assignment;
    const pendingAnnotator = {
      ...base,
      id: "a1",
      documentId: "d1",
      role: "annotator",
    } as unknown as Assignment;
    const readyReviewer = {
      ...base,
      id: "a2",
      documentId: "d2",
      role: "reviewer",
      closed: true,
      submittedVersionId: null,
      reviewReady: true,
      actions: { save: true, submit: false, compare: true, decide: true },
    } as unknown as Assignment;
    const view = describeParticipatingTask(
      { ...task, teaching: false, created: false, participating: true },
      [pendingAnnotator, readyReviewer],
      now,
    );
    expect(view.annotator).toMatchObject({
      assigned: 1,
      completed: 0,
      remaining: 1,
    });
    expect(view.reviewer).toMatchObject({
      assigned: 1,
      completed: 0,
      remaining: 1,
    });
    expect(view.continueLabel).toBe("继续标注");
    expect(view.continueAssignment?.id).toBe("a1");
    expect(view.continueHint).toContain("待完成 1 份");
    const reviewOnly = describeParticipatingTask(
      { ...task, teaching: false, created: false, participating: true },
      [readyReviewer],
      now,
    );
    expect(reviewOnly.statusText).toBe("待裁定");
    expect(reviewOnly.continueLabel).toBe("继续裁定");
    expect(reviewOnly.continueAssignment?.id).toBe("a2");
  });
});
