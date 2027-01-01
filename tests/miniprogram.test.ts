import { once } from "node:events";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createMock } from "../scripts/mock.mts";
import {
  type AcceptedParticipant,
  type Assignment,
  type Invitation,
  type Notification,
  type Participant,
  type PendingInvitation,
  type ShareableInvitation,
  type TaskParticipation,
  type TaskProgressItem,
  acceptWithRecheck,
  currentUser,
  declineInvitation,
  listAssignments,
  listDocuments,
  listMyTasks,
  listPendingInvitations,
  listShareableInvitations,
  listTaskParticipants,
  listTaskProgress,
  openAssignment,
  previewInvitation,
  readSubscriptionConfig,
  retainCopy,
  updateSubscription,
} from "../apps/miniprogram/miniprogram/services/api";
import {
  ApiError,
  type Client,
} from "../apps/miniprogram/miniprogram/services/client";
import {
  ENVS,
  client as envClient,
  env,
  selectEnv,
} from "../apps/miniprogram/miniprogram/services/env";
import * as session from "../apps/miniprogram/miniprogram/services/session";
import type {
  RawRequest,
  RawResponse,
  Transport,
} from "../apps/miniprogram/miniprogram/services/transport";
import {
  buildNoticeItems,
  deadlineView,
  describeCreatorTask,
  describeDeviceError,
  describeDocumentInfo,
  describeError,
  describeInvitation,
  describeInvitationError,
  describeLibraryError,
  describeLoginError,
  describeMyAssignment,
  describeNotice,
  describeNoticeError,
  describePendingInvitation,
  describePrivateShareCleanupError,
  describePrivateShareError,
  describeShareListError,
  describeShareableInvitation,
  describeTaskError,
  documentLabel,
  formatDateTime,
  formatNoticeTime,
  formatTime,
  groupParticipatingTasks,
  initialOf,
  invitationHint,
  isExpiredAt,
  isNoticeGone,
  libraryAssignmentIds,
  noticeKindText,
  roleText,
  stageStageText,
  stageText,
  submissionView,
  summarizeDeadlines,
  unreadCount,
} from "../apps/miniprogram/miniprogram/services/view";

type MockOptions = Parameters<typeof createMock>[0];
type Workspace = Awaited<ReturnType<typeof openAssignment>>;

async function mockUrl(
  onTestFinished: (fn: () => void) => void,
  options: MockOptions = {},
) {
  const app = createMock(options).listen(0, "127.0.0.1");
  onTestFinished(() => {
    app.close();
  });
  await once(app, "listening");
  const addr = app.address();
  if (!addr || typeof addr === "string") throw Error("missing port");
  return "http://127.0.0.1:" + addr.port;
}

function nodeTransport(): Transport {
  return async (req) => {
    const res = await fetch(req.url, {
      method: req.method,
      headers: {
        "Content-Type": "application/json",
        ...(req.token ? { authorization: "Bearer " + req.token } : {}),
      },
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
    });
    return { status: res.status, body: await res.json() };
  };
}

function mockClient(
  baseUrl: string,
  token: string | null = "demo-student",
  wrap: (transport: Transport) => Transport = (transport) => transport,
): Client {
  return {
    baseUrl,
    getToken: () => token,
    transport: wrap(nodeTransport()),
  };
}

const sampleSource = JSON.parse(
  readFileSync(
    new URL("../packages/contracts/examples/labor.json", import.meta.url),
    "utf8",
  ),
) as Workspace["document"];

function invitationFixture(overrides: Partial<Invitation> = {}): Invitation {
  return {
    taskId: "task-1",
    title: "劳务合同案练习",
    item: null,
    creatorId: "teacher",
    creator: "王老师",
    inviter: "王老师",
    role: "annotator",
    deadline: null,
    stage: "annotation",
    closed: false,
    status: "pending",
    allocation: "pending",
    assignments: [],
    canAccept: true,
    restricted: false,
    expiresAt: "2099-01-01T00:00:00Z",
    ...overrides,
  };
}

function pendingFixture(
  overrides: Partial<PendingInvitation> = {},
): PendingInvitation {
  return {
    id: "inv-1",
    item: "doc-item-1",
    task: "task-1",
    title: "劳务合同案练习",
    creatorId: "teacher",
    inviter: "王老师",
    role: "annotator",
    restricted: false,
    expiresAt: "2099-01-01T00:00:00Z",
    ...overrides,
  };
}

function participantRow(overrides: Partial<Participant> = {}): Participant {
  return { ...assignmentFixture(), actor: "student-a", ...overrides };
}

function assignmentFixture(overrides: Partial<Assignment> = {}): Assignment {
  return {
    taskId: "task-1",
    title: "劳务合同案练习",
    creatorId: "teacher",
    creator: "王老师",
    inviter: "王老师",
    role: "annotator",
    deadline: null,
    stage: "annotation",
    closed: false,
    id: "assign-1",
    documentId: "doc-labor-1",
    taskDocumentId: "doc-item-1",
    versionId: "ver-07",
    submittedVersionId: null,
    epoch: 0,
    actions: { save: true, submit: true, compare: false, decide: false },
    workflow: false,
    finalized: false,
    reviewReady: false,
    assignedCount: 1,
    submittedCount: 0,
    effectiveSubmittedCount: 0,
    exported: false,
    ...overrides,
  };
}

function workspaceFixture(
  assignment: Partial<Assignment> = {},
  document: Partial<Workspace["document"]> = {},
): Workspace {
  return {
    assignment: assignmentFixture(assignment),
    document: { ...sampleSource, ...document },
  };
}

function taskFixture(
  overrides: Partial<TaskParticipation> = {},
): TaskParticipation {
  const capabilities = {
    isCreator: false,
    manage: false,
    manageManagers: false,
    invite: false,
    addDocuments: false,
    allocate: false,
    manageReviewers: false,
    manageSchedule: false,
    manageSubmissions: false,
    removeParticipants: false,
    review: false,
  };
  return {
    id: "task-1",
    title: "劳务合同案练习",
    creatorAvatar: null,
    creatorId: "teacher",
    creator: "王老师",
    participating: true,
    canManage: false,
    created: false,
    teaching: false,
    workflow: false,
    targeted: false,
    deadline: null,
    submissionClosed: false,
    expired: false,
    capabilities,
    ...overrides,
  };
}

function progressFixture(
  overrides: Partial<TaskProgressItem> = {},
): TaskProgressItem {
  const base = assignmentFixture();
  return {
    id: "doc-item-1",
    stage: "annotation",
    epoch: 0,
    deadline: null,
    closed: false,
    final: null,
    participants: [participantRow({ ...base, actor: "student-a" })],
    documentId: "doc-labor-1",
    kind: "原始判决书",
    metadata: { kind: "原始判决书" },
    assigned: 1,
    submitted: 0,
    effectiveSubmitted: 0,
    reviewers: 0,
    reviewReady: false,
    progress: {
      phase: "annotate",
      detail: "annotating",
      detailLabel: "结构化标注",
      statusText: "进行中",
      steps: [
        { key: "annotate", label: "结构化标注", state: "active" },
        { key: "review", label: "审核定稿", state: "pending" },
        { key: "output", label: "成果输出", state: "pending" },
      ],
      activeStep: 0,
    },
    exported: false,
    lesson: null,
    ...overrides,
  };
}

function participantFixture(
  overrides: Partial<AcceptedParticipant> = {},
): AcceptedParticipant {
  return {
    avatar: null,
    taskReviewer: false,
    reviewer: false,
    manager: false,
    creator: false,
    annotator: true,
    roles: ["annotator"],
    invitation: "inv-1",
    actor: "student-a",
    display: "李同学",
    role: "annotator",
    assignments: ["assign-1"],
    canToggleManager: false,
    canToggleReviewer: true,
    canRemove: true,
    ...overrides,
  };
}

function notificationFixture(
  overrides: Partial<Notification> = {},
): Notification {
  const merged: Notification = {
    id: "notice-1",
    kind: "assigned",
    taskId: "task-1",
    taskTitle: "",
    assignmentId: "assign-1",
    invitationId: null,
    read: false,
    count: 1,
    initiator: null,
    deadline: null,
    resolved: false,
    createdAt: "2026-12-25T08:00:00Z",
    updatedAt: "2026-12-25T08:00:00Z",
    target: { type: "assignment", id: "assign-1" },
    ...overrides,
  };
  if (overrides.updatedAt === undefined)
    merged.updatedAt = overrides.createdAt ?? merged.createdAt;
  if (!overrides.target) {
    merged.target = merged.invitationId
      ? { type: "invitation", id: merged.invitationId }
      : merged.assignmentId
        ? { type: "assignment", id: merged.assignmentId }
        : { type: "task", id: merged.taskId };
  }
  return merged;
}

// ---------- Services and view model ----------

test("client maps contract errors, network failures and acceptance recovery", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  const client = mockClient(url);
  await expect(
    previewInvitation(mockClient(url, null), "demo"),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED", status: 401 });
  await expect(
    previewInvitation(mockClient(url, "other"), "demo"),
  ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
  const expired = await acceptWithRecheck(client, "expired");
  expect(expired).toMatchObject({
    kind: "rejected",
    error: { code: "UNAVAILABLE", status: 410 },
  });
  expect(
    describeInvitationError(
      expired.kind === "rejected" ? expired.error : null,
      "load",
    ),
  ).toContain("过期");
  const closed = await acceptWithRecheck(client, "closed");
  expect(closed).toMatchObject({
    kind: "rejected",
    error: { code: "CLOSED", status: 409 },
  });
  expect(
    describeInvitationError(
      closed.kind === "rejected" ? closed.error : null,
      "accept",
    ),
  ).toBe("任务已结束，当前无法接受邀请。");

  const first = await acceptWithRecheck(client, "demo");
  expect(first).toMatchObject({ kind: "accepted", recovered: false });
  const second = await acceptWithRecheck(client, "demo");
  expect(second).toMatchObject({ kind: "accepted" });
  expect(await listAssignments(client)).toHaveLength(1);
  expect((await currentUser(client))?.displayName).toBe("学生");
  expect(describeError(new ApiError("UNKNOWN"))).not.toContain("服务端");
  expect(describeError(new ApiError("NETWORK"))).toContain("网络");

  const offline = mockClient(url, "demo-student", () => async () => {
    throw Error("socket hang up");
  });
  await expect(listMyTasks(offline)).rejects.toMatchObject({
    code: "NETWORK",
  });
  const broken = mockClient(url, "demo-student", (transport) => async (req) => {
    const res = await transport(req);
    return res.status === 200 ? { status: 502, body: "<html>" } : res;
  });
  await expect(listMyTasks(broken)).rejects.toMatchObject({
    code: "UNKNOWN",
    status: 502,
  });
});

test("a routing failure after an accepted write is recovered by rechecking", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  let failNext = true;
  const client = mockClient(url, "demo-student", (transport) => async (req) => {
    const response = await transport(req);
    if (failNext && req.method === "POST" && req.url.endsWith("/accept")) {
      failNext = false;
      throw Error("connection reset");
    }
    return response;
  });
  const result = await acceptWithRecheck(client, "demo");
  expect(result).toMatchObject({ kind: "accepted", recovered: true });
  expect(await listAssignments(client)).toHaveLength(1);
});

test("declining an invitation persists in the mock and blocks later acceptance", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  const client = mockClient(url);
  expect(await listPendingInvitations(client)).toHaveLength(1);
  expect(await declineInvitation(client, "demo")).toEqual({ ok: true });
  expect(await declineInvitation(client, "demo")).toEqual({ ok: true });
  expect(await listPendingInvitations(client)).toEqual([]);
  await expect(previewInvitation(client, "demo")).rejects.toMatchObject({
    code: "UNAVAILABLE",
  });
  await expect(acceptWithRecheck(client, "demo")).resolves.toMatchObject({
    kind: "rejected",
    error: { code: "UNAVAILABLE" },
  });
  expect(await listAssignments(client)).toEqual([]);
  await expect(declineInvitation(client, "expired")).rejects.toMatchObject({
    code: "UNAVAILABLE",
  });
});

test("putting a task copy into the personal library uses the existing save-as endpoint", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  const client = mockClient(url);
  await acceptWithRecheck(client, "demo");
  expect(await listDocuments(client)).toEqual([]);
  const copy = await retainCopy(client, "a1", "ver-07");
  expect(copy.documentId).toBe("lib-1");
  const documents = await listDocuments(client);
  expect(libraryAssignmentIds(documents).has("a1")).toBe(true);
  expect(documents[0]?.origin).toMatchObject({
    task: "t1",
    assignment: "a1",
  });
});

test("deadline, submission and document helpers use readable status without ids", () => {
  const now = Date.parse("2026-12-25T10:00:00+08:00");
  const soon = deadlineView("2026-12-27T10:00:00+08:00", now);
  expect(soon.relative).toBe("明天截止");
  expect(soon.tone).toBe("warning");
  expect(soon.text).toMatch(/12月27日/);
  expect(deadlineView("2026-12-25T09:00:00+08:00", now)).toMatchObject({
    relative: "已截止",
    tone: "danger",
    overdue: true,
  });
  expect(deadlineView(null, now)).toMatchObject({
    text: "未设截止时间",
    relative: "由创建者手动结束",
  });
  expect(deadlineView("2026-12-26T10:00:00+08:00", now, true)).toMatchObject({
    relative: "已结束",
    ended: true,
  });
  expect(summarizeDeadlines([{ deadline: null, closed: true }], now)).toEqual({
    text: "已结束",
    relative: "提交已关闭",
    tone: "muted",
    ended: true,
  });
  expect(
    summarizeDeadlines(
      [
        { deadline: "2026-12-27T10:00:00+08:00", closed: false },
        { deadline: "2026-12-30T10:00:00+08:00", closed: false },
      ],
      now,
    ).relative,
  ).toBe("明天截止");

  expect(submissionView(assignmentFixture())).toEqual({
    label: "待提交",
    detail: "",
    tone: "default",
    submitted: false,
  });
  expect(
    submissionView(
      assignmentFixture({ submittedVersionId: "ver-07", versionId: "ver-07" }),
    ),
  ).toMatchObject({ label: "已提交", detail: "" });
  expect(
    submissionView(
      assignmentFixture({
        submittedVersionId: "ver-07",
        versionId: "ver-08",
      }),
    ),
  ).toMatchObject({ label: "已提交", detail: "提交后又有新修改" });
  expect(submissionView(assignmentFixture({ closed: true }))).toMatchObject({
    label: "未提交",
    detail: "提交已截止",
  });
  expect(
    submissionView({
      ...assignmentFixture({
        role: "reviewer",
        actions: { save: true, submit: false, compare: true, decide: true },
      }),
    }),
  ).toMatchObject({ label: "可裁定" });

  const workspace = workspaceFixture();
  const info = describeDocumentInfo(workspace);
  expect(info.label).toContain("原始判决书");
  expect(info.fields.map((field) => field.label)).toEqual(
    expect.arrayContaining(["文书类型", "案号", "法院", "案由"]),
  );
  expect(info.notation).toMatch(/^规范版本 /);
  expect(info.contentSummary).toMatch(/命题 \d+ 个 · 关系 \d+ 个/);
  expect(JSON.stringify(info)).not.toContain("doc-labor-1");
  expect(
    documentLabel({ kind: "原始判决书", caseNumber: "(2023)苏01号" }),
  ).toBe("原始判决书 · (2023)苏01号");
  expect(documentLabel(undefined, 2)).toBe("任务文书 2");
  expect(roleText("reviewer")).toBe("裁定者");
  expect(stageText("annotation")).toBe("标注");
  expect(stageStageText("annotation")).toBe("标注阶段");
  expect(formatTime("2026-12-25T08:05:00Z")).toMatch(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
  );
  expect(formatDateTime("invalid")).toBe("时间待确认");
  expect(formatNoticeTime("2026-12-25T08:00:00Z", now)).toContain("今天");
  expect(initialOf("李同学")).toBe("李");
  expect(initialOf("")).toBe("·");
});

test("invitation views explain pending, accepted, waiting, closed and restricted states", () => {
  const pending = describeInvitation(invitationFixture());
  expect(pending).toMatchObject({
    statusKind: "pending",
    statusText: "待接受",
    canAccept: true,
    accepted: false,
    inviter: "王老师",
    role: "标注者",
  });
  expect(invitationHint(pending)).toBe("");
  expect(
    invitationHint(
      describeInvitation(invitationFixture({ restricted: true })),
      true,
    ),
  ).toContain("原始邀请卡片");
  expect(
    invitationHint(
      describeInvitation(invitationFixture({ closed: true, canAccept: false })),
    ),
  ).toContain("任务已结束");

  const accepted = describeInvitation(
    invitationFixture({
      status: "accepted",
      allocation: "assigned",
      assignments: [assignmentFixture()],
    }),
    { "assign-1": "原始判决书 · 案号" },
  );
  expect(accepted).toMatchObject({
    statusKind: "accepted",
    statusText: "已接受",
    accepted: true,
    canAccept: false,
  });
  expect(accepted.assignments[0]).toMatchObject({
    label: "原始判决书 · 案号",
    statusText: "待提交",
  });
  expect(visibleText(accepted)).not.toContain("assign-1");

  const waiting = describeInvitation(
    invitationFixture({
      status: "accepted",
      allocation: "waiting",
      assignments: [],
    }),
  );
  expect(waiting).toMatchObject({
    statusKind: "waiting",
    statusText: "已接受 · 待分派",
  });
  expect(invitationHint(waiting)).toContain("等待创建者分派文书");

  const card = describePendingInvitation(
    pendingFixture({ restricted: true }),
    invitationFixture({
      restricted: true,
      deadline: "2026-12-27T10:00:00+08:00",
    }),
    Date.parse("2026-12-25T10:00:00+08:00"),
  );
  expect(card).toMatchObject({
    title: "劳务合同案练习",
    restricted: true,
    restrictedLabel: "需从聊天卡片打开",
  });
  expect(card.meta).toBe("邀请方 王老师 · 标注者");
  expect(visibleText(card)).not.toContain("inv-1");
  expect(
    describePendingInvitation(pendingFixture(), null).failedText,
  ).toContain("暂时无法读取");
});

test("my assignment view exposes document basics, status, library and reminder defaults", () => {
  const workspace = workspaceFixture();
  const item = describeMyAssignment(
    workspace.assignment,
    workspace,
    1,
    Date.parse("2026-12-25T10:00:00+08:00"),
  );
  expect(item.label).toContain("原始判决书");
  expect(item.documentFields.length).toBeGreaterThan(0);
  expect(item.statusText).toBe("待提交");
  expect(item.deadline.text).toBe("未设截止时间");
  expect(item.canPutLibrary).toBe(true);
  expect(item.libraryState).toBe("idle");
  expect(item.canRemind).toBe(false);
  expect(visibleText(item)).not.toContain("assign-1");
  expect(visibleText(item)).not.toContain("doc-labor-1");

  const noDoc = describeMyAssignment(
    assignmentFixture({
      deadline: "2026-12-27T10:00:00+08:00",
      role: "annotator",
    }),
    null,
    2,
    Date.parse("2026-12-25T10:00:00+08:00"),
  );
  expect(noDoc.label).toBe("任务文书 2");
  expect(noDoc.documentError).toContain("暂时无法读取");
  expect(noDoc.canRemind).toBe(true);
});

test("participating tasks group active, waiting and ended assignments by task", () => {
  const now = Date.parse("2026-12-25T10:00:00+08:00");
  const tasks = [
    taskFixture(),
    taskFixture({
      id: "task-2",
      title: "待分派任务",
      participating: true,
    }),
    taskFixture({
      id: "task-3",
      title: "已结束任务",
      creator: "李老师",
      participating: true,
    }),
    taskFixture({
      id: "task-4",
      title: "只创建不参与",
      participating: false,
      created: true,
      canManage: true,
    }),
  ];
  const assignments = [
    assignmentFixture({
      id: "assign-1",
      taskId: "task-1",
      submittedVersionId: "ver-07",
      versionId: "ver-08",
      deadline: "2026-12-27T10:00:00+08:00",
    }),
    assignmentFixture({
      id: "assign-2",
      taskId: "task-3",
      closed: true,
      deadline: "2026-12-20T10:00:00+08:00",
    }),
  ];
  const groups = groupParticipatingTasks(tasks, assignments, now);
  expect(groups.active.map((group) => group.title)).toEqual([
    "劳务合同案练习",
    "待分派任务",
  ]);
  expect(groups.ended.map((group) => group.title)).toEqual(["已结束任务"]);
  const first = groups.active[0]!;
  expect(first.meta).toBe("创建者 王老师 · 我的职责 标注者");
  expect(first.rows[0]).toMatchObject({
    label: "标注阶段",
    statusText: "已提交",
    statusDetail: "提交后又有新修改",
  });
  expect(first.deadlineRelative).toBe("明天截止");
  const waiting = groups.active[1]!;
  expect(waiting.waiting).toBe(true);
  expect(waiting.statusText).toBe("已接受 · 待分派");
  expect(waiting.meta).not.toContain("task-2");
  expect(visibleText(groups)).not.toContain("assign-1");
  expect(visibleText(groups)).not.toContain("task-1");
});

test("creator task summary reports participants, submission states and deadlines", () => {
  const now = Date.parse("2026-12-25T10:00:00+08:00");
  const task = taskFixture({
    created: true,
    canManage: true,
    participating: false,
  });
  const progress = [
    progressFixture({
      participants: [
        participantRow({
          id: "assign-1",
          actor: "student-a",
          submittedVersionId: "ver-07",
        }),
        participantRow({
          id: "assign-2",
          actor: "student-b",
          versionId: "ver-02",
          submittedVersionId: null,
        }),
      ],
      deadline: "2026-12-27T10:00:00+08:00",
      assigned: 2,
      submitted: 1,
    }),
  ];
  const participants = [
    participantFixture({ actor: "student-a", display: "李同学" }),
    participantFixture({
      invitation: "inv-2",
      actor: "student-b",
      display: "陈同学",
      assignments: ["assign-2"],
    }),
    participantFixture({
      invitation: "inv-3",
      actor: "student-c",
      display: "周同学",
      role: "reviewer",
      annotator: false,
      reviewer: true,
      taskReviewer: true,
      roles: ["reviewer"],
      assignments: [],
    }),
  ];
  const view = describeCreatorTask(task, progress, participants, now);
  expect(view).toMatchObject({
    title: "劳务合同案练习",
    managerLabel: "创建者",
    statusText: "进行中",
    deadlineRelative: "明天截止",
    documentCountLabel: "1 份文书",
  });
  expect(
    view.participants.map((person) => [person.name, person.statusText]),
  ).toEqual([
    ["李同学", "已提交"],
    ["陈同学", "待提交"],
    ["周同学", "裁定者"],
  ]);
  expect(view.documents[0]).toMatchObject({
    label: "原始判决书",
    statusText: "进行中",
    assignedCount: 2,
    submittedCount: 1,
    finalText: "未定稿",
  });

  const closed = describeCreatorTask(
    task,
    [
      progressFixture({
        closed: true,
        deadline: "2026-12-20T10:00:00+08:00",
        participants: [
          participantRow({
            id: "assign-1",
            actor: "student-a",
            closed: true,
            submittedVersionId: null,
          }),
        ],
      }),
    ],
    [participantFixture()],
    now,
  );
  expect(closed).toMatchObject({
    statusText: "已结束",
    deadlineText: "已结束",
    deadlineRelative: "提交已关闭",
  });
  expect(closed.participants[0]).toMatchObject({
    statusText: "未提交",
    statusDetail: "提交已截止",
  });

  const withoutNames = describeCreatorTask(
    task,
    progress,
    [],
    now,
    "参与者名单暂时无法读取，请稍后重试。",
  );
  expect(withoutNames.participants).toEqual([]);
  expect(withoutNames.participantsError).toContain("参与者名单");
  expect(visibleText(view)).not.toContain("student-a");
  expect(visibleText(view)).not.toContain("assign-1");
});

test("notifications map all server kinds, resolve task titles and keep ids out of text", () => {
  const kinds = [
    "accepted",
    "invited",
    "assigned",
    "submitted",
    "review-ready",
    "due",
    "closed",
    "aligned",
    "finalized",
    "released",
    "close",
    "reopen",
    "reschedule",
  ];
  for (const kind of kinds) {
    expect(noticeKindText(kind)).not.toBe("任务通知");
  }
  expect(noticeKindText("future-event")).toBe("任务通知");
  const now = Date.parse("2026-12-25T10:00:00+08:00");
  const notices = [
    notificationFixture({
      id: "n-old",
      createdAt: "2026-12-24T08:00:00Z",
      read: true,
    }),
    notificationFixture({
      id: "n-new",
      kind: "submitted",
      assignmentId: null,
      createdAt: "2026-12-25T09:00:00Z",
    }),
    notificationFixture({
      id: "n-invite",
      kind: "invited",
      taskId: "task-2",
      assignmentId: null,
      invitationId: "invite-x",
      createdAt: "2026-12-25T09:30:00Z",
    }),
  ];
  const items = buildNoticeItems(
    notices,
    [taskFixture({ id: "task-1", title: "劳务合同案练习" })],
    [pendingFixture({ id: "invite-x", task: "task-2", title: "判决书练习" })],
    now,
  );
  expect(items.map((item) => item.id)).toEqual(["n-invite", "n-new", "n-old"]);
  expect(items[0]).toMatchObject({
    kindLabel: "任务邀请",
    taskTitle: "判决书练习",
    targetType: "invitation",
  });
  expect(items[1]).toMatchObject({
    kindLabel: "有新提交",
    taskTitle: "劳务合同案练习",
    targetType: "task",
    read: false,
  });
  expect(items[2]).toMatchObject({
    targetType: "assignment",
    read: true,
  });
  expect(unreadCount(items)).toBe(2);
  expect(visibleText(items)).not.toContain("task-1");
  expect(visibleText(items)).not.toContain("invite-x");
  const single = describeNotice(notificationFixture(), {}, now);
  expect(single.taskTitle).toBe("任务通知");
  expect(single.timeText).toMatch(/今天|12月25日/);
  expect(describeNoticeError(new ApiError("NOT_FOUND"))).toContain("已失效");
  expect(isNoticeGone(new ApiError("FORBIDDEN"))).toBe(true);
  expect(isNoticeGone(new ApiError("NETWORK"))).toBe(false);
});

test("notifications show initiator, aggregate count, detail and hide resolved todos", () => {
  const now = Date.parse("2026-12-25T10:00:00+08:00");
  const items = buildNoticeItems(
    [
      notificationFixture({
        id: "n-ready",
        kind: "review-ready",
        taskId: "task-1",
        taskTitle: "科研任务",
        assignmentId: null,
        count: 3,
        resolved: false,
        createdAt: "2026-12-25T09:00:00Z",
      }),
      notificationFixture({
        id: "n-assigned",
        kind: "assigned",
        taskId: "task-2",
        taskTitle: "教学任务",
        assignmentId: "assign-2",
        count: 2,
        initiator: { id: "u-other", displayName: "小陈", avatar: null },
        createdAt: "2026-12-25T08:30:00Z",
      }),
      notificationFixture({
        id: "n-due",
        kind: "due",
        taskId: "task-3",
        taskTitle: "截止任务",
        assignmentId: null,
        count: 2,
        deadline: "2026-12-25T20:00:00Z",
        createdAt: "2026-12-25T08:00:00Z",
      }),
      notificationFixture({
        id: "n-resolved",
        kind: "review-ready",
        taskId: "task-1",
        taskTitle: "科研任务",
        assignmentId: null,
        count: 0,
        read: true,
        resolved: true,
        createdAt: "2026-12-24T08:00:00Z",
      }),
    ],
    [],
    [],
    now,
  );
  expect(items.map((item) => item.id)).toEqual([
    "n-ready",
    "n-assigned",
    "n-due",
  ]);
  expect(items.find((item) => item.id === "n-ready")).toMatchObject({
    kindLabel: "待裁定",
    detail: "有 3 份文书等待你裁定",
    taskTitle: "科研任务",
    read: false,
  });
  expect(items.find((item) => item.id === "n-assigned")).toMatchObject({
    detail: "小陈为你分配了 2 份工作",
    targetType: "assignment",
    targetId: "assign-2",
  });
  expect(items.find((item) => item.id === "n-due")?.detail).toContain(
    "2 份文书临近截止",
  );
  expect(unreadCount(items)).toBe(3);
  expect(describeInvitation(invitationFixture({ item: null })).scope).toBe(
    "整个任务",
  );
  expect(
    describeInvitation(invitationFixture({ item: "doc-item-1" })).scope,
  ).toBe("指定文书");
});

test("shareable invitations, device and error copy avoid internal mechanics", () => {
  const now = Date.parse("2026-12-25T10:00:00+08:00");
  const progress = [progressFixture()];
  const normal = describeShareableInvitation(
    {
      id: "inv-share-1",
      task: "task-1",
      item: null,
      actor: null,
      role: "annotator",
      restricted: false,
      expiresAt: "2026-12-31T10:00:00+08:00",
    } satisfies ShareableInvitation,
    progress,
    now,
  );
  expect(normal).toMatchObject({
    title: "标注者 · 整个任务",
    restricted: false,
  });
  expect(normal.description).toContain("可转发给多人");
  expect(normal.description).toContain("可在微信内转发");
  expect(normal.expiresText).toContain("12月31日");
  expect(visibleText(normal)).not.toContain("inv-share-1");
  const restricted = describeShareableInvitation(
    {
      id: "inv-share-2",
      task: "task-1",
      item: "doc-item-1",
      actor: "student-b",
      role: "annotator",
      restricted: true,
      expiresAt: "2026-12-31T10:00:00+08:00",
    },
    progress,
    now,
  );
  expect(restricted.title).toBe("标注者 · 文书 · 原始判决书");
  expect(restricted.description).toContain("指定成员");
  expect(restricted.restrictedNote).toContain("不可二次转发");
  expect(visibleText(restricted)).not.toContain("student-b");
  expect(isExpiredAt("2020-01-01T00:00:00Z", now)).toBe(true);
  expect(isExpiredAt("not-a-date", now)).toBe(true);

  expect(describeDeviceError(new ApiError("UNAVAILABLE"))).not.toContain("web");
  expect(describeDeviceError(new ApiError("FORBIDDEN"))).toContain("本人微信");
  expect(describeShareListError(new ApiError("FORBIDDEN"))).toContain("无权");
  expect(
    describePrivateShareError(new ApiError("PROVIDER_UNAVAILABLE")),
  ).toContain("邀请已保留");
  expect(describePrivateShareCleanupError()).toContain("清理完成前");
  expect(describeLibraryError(new ApiError("UNAVAILABLE"))).toContain("不可用");
  expect(describeTaskError(new ApiError("NOT_FOUND"))).toContain("没有找到");
  expect(describeLoginError(new ApiError("FORBIDDEN"))).not.toContain("绑定");
  expect(describeLoginError(new ApiError("PROVIDER_UNAVAILABLE"))).toContain(
    "稍后重试",
  );
  expect(selectEnv(undefined, "devtools")).toBe("test");
  expect(selectEnv("develop", undefined)).toBe("test");
  expect(selectEnv("develop", "devtools")).toBe("mock");
  expect(selectEnv("release", "devtools")).toBe("test");
  expect(selectEnv("trial", "ios")).toBe("test");
});

test("mock exposes creator progress, task participants, library and decline fixtures", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished, {
    templateId: "tmpl-1",
    manageableTask: true,
    dueInvitation: true,
  });
  const client = mockClient(url);
  expect(await readSubscriptionConfig(client)).toEqual({
    templateId: "tmpl-1",
    field: "thing1",
  });
  const shareable = await listShareableInvitations(client, "t9");
  expect(shareable.map((item) => item.id)).toEqual([
    "task-open",
    "task-doc",
    "restricted-ok",
    "restricted-fail",
  ]);
  const progress = await listTaskProgress(client, "t9");
  expect(progress).toHaveLength(1);
  expect(progress[0]).toMatchObject({
    assigned: 1,
    submitted: 0,
    kind: "原始判决书",
  });
  const participants = await listTaskParticipants(client, "t9");
  expect(participants.map((item) => item.display)).toEqual([
    "学生乙",
    "学生丙",
  ]);
  await expect(
    listTaskParticipants(mockClient(url, "other"), "t9"),
  ).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(listTaskProgress(client, "missing")).rejects.toMatchObject({
    code: "FORBIDDEN",
  });

  const due = await acceptWithRecheck(client, "due");
  expect(due.kind).toBe("accepted");
  expect(
    await updateSubscription(client, true, {
      assignmentId: "d1",
      epoch: 2,
      templateId: "tmpl-1",
    }),
  ).toEqual({ allowed: true });
  await expect(
    updateSubscription(client, true, {
      assignmentId: "d1",
      epoch: 1,
      templateId: "tmpl-1",
    }),
  ).rejects.toMatchObject({ code: "VERSION_CONFLICT", status: 409 });
  expect(env).toMatchObject({
    name: "mock",
    baseUrl: "http://127.0.0.1:4310",
    mockToken: "demo-student",
  });
  expect(ENVS.test.baseUrl).toBe("https://arg.example.com/api");
});

// ---------- Page harness ----------

type PageConfig = Record<string, unknown> & {
  data: Record<string, unknown>;
};
interface PageInstance {
  data: Record<string, unknown>;
  setData: (patch: Record<string, unknown>) => void;
  [key: string]: unknown;
}

const pageLoaders = {
  index: () => import("../apps/miniprogram/miniprogram/pages/index/index.ts"),
  notifications: () =>
    import("../apps/miniprogram/miniprogram/pages/notifications/index.ts"),
  me: () => import("../apps/miniprogram/miniprogram/pages/me/index.ts"),
  task: () => import("../apps/miniprogram/miniprogram/pages/task/index.ts"),
  invitation: () =>
    import("../apps/miniprogram/miniprogram/pages/invitation/index.ts"),
  share: () => import("../apps/miniprogram/miniprogram/pages/share/index.ts"),
  deviceLogin: () =>
    import("../apps/miniprogram/miniprogram/pages/device-login/index.ts"),
  about: () => import("../apps/miniprogram/miniprogram/pages/about/index.ts"),
  assignment: () =>
    import("../apps/miniprogram/miniprogram/pages/assignment/index.ts"),
};
type PageName = keyof typeof pageLoaders;
const pageConfigs = new Map<PageName, PageConfig>();

async function getPage(name: PageName): Promise<PageInstance> {
  let config = pageConfigs.get(name);
  if (!config) {
    const globals = globalThis as unknown as {
      Page?: (options: PageConfig) => void;
    };
    const previousPage = globals.Page;
    let captured: PageConfig | null = null;
    globals.Page = (options: PageConfig) => {
      captured = options;
    };
    try {
      await pageLoaders[name]();
    } finally {
      globals.Page = previousPage;
    }
    if (!captured) throw Error("Page not registered: " + name);
    config = captured;
    pageConfigs.set(name, config);
  }
  const page: PageInstance = Object.create(config) as PageInstance;
  page.data = structuredClone(config.data);
  page.setData = function (this: PageInstance, patch: Record<string, unknown>) {
    Object.assign(this.data, patch);
  };
  return page;
}

async function callPage<T = unknown>(
  page: PageInstance,
  method: string,
  ...args: unknown[]
): Promise<T> {
  const fn = page[method];
  if (typeof fn !== "function") throw Error("Missing page method: " + method);
  return (await (fn as (...params: unknown[]) => unknown).apply(
    page,
    args,
  )) as T;
}

interface WxState {
  modalConfirm: boolean;
  avatarType: string;
  avatarBytes: ArrayBuffer;
  subscribeResult: string;
  privateValid: boolean;
  enterOptions: Record<string, unknown>;
  shareMenuFail: boolean;
  sharedMenuCalls: Record<string, unknown>[];
  authPrivateCalls: string[];
  subscribeCalls: string[];
}

function stubWx(onTestFinished: (fn: () => void) => void) {
  const storage = new Map<string, unknown>();
  const navigations: string[] = [];
  const redirects: string[] = [];
  const switchTabs: string[] = [];
  const relaunches: string[] = [];
  const backCalls: number[] = [];
  const toasts: string[] = [];
  const badges: Array<string | null> = [];
  const titles: string[] = [];
  let modalCount = 0;
  const state: WxState = {
    modalConfirm: true,
    avatarType: "png",
    avatarBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer,
    subscribeResult: "accept",
    privateValid: true,
    enterOptions: {},
    shareMenuFail: false,
    sharedMenuCalls: [],
    authPrivateCalls: [],
    subscribeCalls: [],
  };
  const globals = globalThis as unknown as { wx?: unknown };
  const previousWx = globals.wx;
  globals.wx = {
    getStorageSync: (key: string) => storage.get(key) ?? "",
    setStorageSync: (key: string, value: unknown) =>
      void storage.set(key, value),
    removeStorageSync: (key: string) => void storage.delete(key),
    login: (options: { success: (res: { code: string }) => void }) =>
      options.success({ code: "wx-code-page" }),
    navigateTo: (options: { url: string }) => {
      navigations.push(options.url);
    },
    redirectTo: (options: { url: string }) => {
      redirects.push(options.url);
    },
    switchTab: (options: { url: string }) => {
      switchTabs.push(options.url);
    },
    reLaunch: (options: { url: string }) => {
      relaunches.push(options.url);
    },
    navigateBack: (options?: { delta?: number }) => {
      backCalls.push(options?.delta ?? 1);
    },
    showToast: (options: { title: string }) => {
      toasts.push(options.title);
    },
    showModal: (options: {
      success?: (result: { confirm: boolean; cancel: boolean }) => void;
    }) => {
      modalCount += 1;
      options.success?.({
        confirm: state.modalConfirm,
        cancel: !state.modalConfirm,
      });
    },
    setTabBarBadge: (options: { text: string }) => {
      badges.push(options.text);
    },
    removeTabBarBadge: () => {
      badges.push(null);
    },
    setNavigationBarTitle: (options: { title: string }) => {
      titles.push(options.title);
    },
    hideShareMenu: () => undefined,
    stopPullDownRefresh: () => undefined,
    getEnterOptionsSync: () => state.enterOptions,
    chooseImage: (options: {
      success: (res: { tempFilePaths: string[] }) => void;
    }) => {
      options.success({ tempFilePaths: ["wxfile://avatar.png"] });
    },
    getImageInfo: (options: {
      src: string;
      success: (res: { type: string; path: string }) => void;
    }) => {
      options.success({ type: state.avatarType, path: options.src });
    },
    getFileSystemManager: () => ({
      readFile: (options: {
        filePath: string;
        success: (res: { data: ArrayBuffer; errMsg: string }) => void;
      }) => {
        options.success({ data: state.avatarBytes, errMsg: "readFile:ok" });
      },
    }),
    arrayBufferToBase64: (buffer: ArrayBuffer) =>
      Buffer.from(buffer).toString("base64"),
    authPrivateMessage: (options: {
      shareTicket: string;
      success: (res: {
        valid: boolean;
        encryptedData?: string;
        iv?: string;
      }) => void;
      fail?: () => void;
    }) => {
      state.authPrivateCalls.push(options.shareTicket);
      options.success({
        valid: state.privateValid,
        encryptedData: state.privateValid ? "encrypted" : undefined,
        iv: state.privateValid ? "vector" : undefined,
      });
    },
    updateShareMenu: (options: Record<string, unknown>) => {
      state.sharedMenuCalls.push(options);
      if (state.shareMenuFail) {
        (options.fail as (() => void) | undefined)?.();
      } else {
        (options.success as (() => void) | undefined)?.();
      }
    },
    requestSubscribeMessage: (options: {
      tmplIds: string[];
      success: (res: Record<string, string>) => void;
    }) => {
      state.subscribeCalls.push(options.tmplIds.join(","));
      const result: Record<string, string> = {};
      for (const id of options.tmplIds) result[id] = state.subscribeResult;
      options.success(result);
    },
  };
  onTestFinished(() => {
    globals.wx = previousWx;
  });
  return {
    storage,
    navigations,
    redirects,
    switchTabs,
    relaunches,
    backCalls,
    toasts,
    badges,
    titles,
    state,
    modalCount: () => modalCount,
  };
}

type Handler = (req: RawRequest) => Promise<RawResponse> | RawResponse;

function usePageClient(
  onTestFinished: (fn: () => void) => void,
  handler: Handler,
) {
  const previousTransport = envClient.transport;
  const previousMockToken = env.mockToken;
  env.mockToken = null;
  envClient.transport = async (req) => handler(req);
  onTestFinished(() => {
    envClient.transport = previousTransport;
    env.mockToken = previousMockToken;
  });
}

const flush = () => new Promise((done) => setTimeout(done, 0));

async function waitUntil(label: string, check: () => boolean) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (check()) return;
    await flush();
  }
  throw Error("等待超时：" + label);
}

function tapEvent(dataset: Record<string, unknown> = {}) {
  return { currentTarget: { dataset }, target: { dataset } };
}

const INTERNAL_KEYS = new Set([
  "id",
  "taskId",
  "assignmentId",
  "versionId",
  "documentId",
  "taskDocumentId",
  "submittedVersionId",
  "key",
  "targetId",
  "expiresAt",
  "createdAt",
  "preparedId",
  "preparedExpiresAt",
  "itemErrorId",
  "templateId",
  "taskIdInternal",
  "queryTask",
  "queryAssignment",
]);

function visibleText(value: unknown): string {
  const parts: string[] = [];
  const walk = (node: unknown, key?: string) => {
    if (typeof node === "string") {
      if (!key || !INTERNAL_KEYS.has(key)) parts.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry);
      return;
    }
    if (node && typeof node === "object") {
      for (const [childKey, child] of Object.entries(node)) {
        walk(child, childKey);
      }
    }
  };
  walk(value);
  return parts.join(" | ");
}

function json(status: number, body: unknown): RawResponse {
  return { status, body };
}

function shareFor(page: PageInstance, id: string) {
  const fn = page.onShareAppMessage as (event?: unknown) => unknown;
  return fn.call(page, { target: { dataset: { id } } }) as {
    title: string;
    path: string;
  };
}

const unauthorized = () => json(401, { code: "UNAUTHENTICATED" });
const forbidden = () => json(403, { code: "FORBIDDEN" });

function pageHandler(routes: {
  [key: string]: (req: RawRequest) => RawResponse | Promise<RawResponse>;
}): Handler {
  return (req) => {
    const path = new URL(req.url).pathname;
    const key = req.method + " " + path;
    const handler = routes[key];
    if (!handler) return json(404, { code: "NOT_FOUND" });
    return handler(req);
  };
}

// Placeholder to keep the file split readable; page tests follow below.

// ---------- Task tab (pages/index) ----------

test("task tab prioritizes pending invitations and groups joined and created tasks", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const times: string[] = [];
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /invitations": () => json(200, [pendingFixture()]),
      "GET /invitations/inv-1": () =>
        json(200, invitationFixture({ deadline: "2026-12-27T10:00:00+08:00" })),
      "GET /tasks": () =>
        json(200, [
          taskFixture({ id: "task-1", participating: true }),
          taskFixture({
            id: "task-2",
            title: "待分派任务",
            participating: true,
          }),
          taskFixture({
            id: "task-3",
            title: "已结束任务",
            creator: "李老师",
            participating: true,
          }),
          taskFixture({
            id: "task-9",
            title: "我创建的练习",
            created: true,
            canManage: true,
            participating: false,
          }),
        ]),
      "GET /assignments": () =>
        json(200, [
          assignmentFixture({
            id: "assign-1",
            taskId: "task-1",
            deadline: "2099-01-01T00:00:00Z",
          }),
          assignmentFixture({
            id: "assign-2",
            taskId: "task-3",
            closed: true,
            deadline: "2026-12-20T10:00:00+08:00",
          }),
        ]),
      "GET /notifications": () =>
        json(200, [
          notificationFixture({ id: "n1", read: false }),
          notificationFixture({ id: "n2", read: true }),
        ]),
      "GET /tasks/task-9/progress": () =>
        json(200, [
          progressFixture({
            id: "doc-item-9",
            participants: [
              participantRow({
                id: "assign-9",
                taskId: "task-9",
                actor: "student-a",
                submittedVersionId: "ver-07",
              }),
              participantRow({
                id: "assign-10",
                taskId: "task-9",
                actor: "student-b",
                versionId: "ver-02",
              }),
            ],
            assigned: 2,
            submitted: 1,
            deadline: "2099-01-02T00:00:00Z",
          }),
        ]),
      "GET /tasks/task-9/participants": () =>
        json(200, [
          participantFixture({ actor: "student-a", display: "李同学" }),
          participantFixture({
            invitation: "inv-2",
            actor: "student-b",
            display: "陈同学",
            assignments: ["assign-10"],
          }),
        ]),
    }),
  );
  session.setToken("token-a");
  const page = await getPage("index");
  await callPage(page, "onLoad", {});
  await callPage(page, "onShow");
  await waitUntil(
    "任务页与创建任务进度加载",
    () =>
      page.data.state === "ready" &&
      (page.data.createdTasks as Array<{ progressState: string }>)[0]
        ?.progressState === "ready",
  );
  const pending = page.data.pending as Array<Record<string, unknown>>;
  expect(pending).toHaveLength(1);
  expect(pending[0]).toMatchObject({
    id: "inv-1",
    title: "劳务合同案练习",
    restricted: false,
  });
  expect(pending[0]!.meta).toBe("邀请方 王老师 · 标注者");
  expect(visibleText(pending)).not.toContain("task-1");
  const active = page.data.joinedActive as Array<Record<string, unknown>>;
  expect(active.map((item) => item.title)).toEqual([
    "劳务合同案练习",
    "待分派任务",
  ]);
  expect(active[1]).toMatchObject({ waiting: true });
  expect(page.data.joinedEnded).toHaveLength(1);
  expect(page.data.joinedCount).toBe(4);
  expect(page.data.createdCount).toBe(1);
  const created = (
    page.data.createdTasks as Array<Record<string, unknown>>
  )[0] as {
    title: string;
    participants: Array<{ name: string; statusText: string }>;
    deadlineRelative: string;
    participantsSummary: string;
  };
  expect(created.title).toBe("我创建的练习");
  expect(
    created.participants.map((person) => [person.name, person.statusText]),
  ).toEqual([
    ["李同学", "已提交"],
    ["陈同学", "待提交"],
  ]);
  expect(created.participantsSummary).toContain("参与者 2 人");
  expect(created.deadlineRelative).toContain("天后截止");
  expect(wx.badges[wx.badges.length - 1]).toBe("1");
  expect(visibleText(page.data.createdTasks)).not.toContain("task-9");
  expect(visibleText(page.data.createdTasks)).not.toContain("assign-9");
  expect(times).toEqual([]);

  await callPage(page, "switchSegment", tapEvent({ segment: "created" }));
  expect(page.data.activeSegment).toBe("created");
  await callPage(page, "openTask", tapEvent({ id: "task-9" }));
  expect(wx.navigations).toContain("/pages/task/index?task=task-9");
  expect(page.openShare).toBeUndefined();
  await callPage(page, "openInvitation", tapEvent({ id: "inv-1" }));
  expect(wx.navigations).toContain("/pages/invitation/index?id=inv-1");
});

test("task tab shows login guidance when signed out and recovers through WeChat login", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let loginMode: "ok" | "fail" = "ok";
  let accepted = false;
  usePageClient(
    onTestFinished,
    pageHandler({
      "POST /sessions/wechat": () => {
        if (loginMode === "fail")
          return json(503, { code: "PROVIDER_UNAVAILABLE" });
        accepted = true;
        return json(200, { id: "user-1", token: "token-new" });
      },
      "GET /invitations": () => json(200, []),
      "GET /tasks": () => json(200, []),
      "GET /assignments": () => json(200, []),
      "GET /notifications": () => json(200, []),
    }),
  );
  const page = await getPage("index");
  await callPage(page, "onLoad", {});
  await callPage(page, "onShow");
  expect(page.data.state).toBe("login");
  expect(page.data.errorText).toBe("");

  loginMode = "fail";
  await callPage(page, "login");
  expect(page.data.state).toBe("login");
  expect(page.data.loginBusy).toBe(false);
  expect(page.data.errorText).toContain("稍后重试");
  expect(accepted).toBe(false);

  loginMode = "ok";
  await callPage(page, "login");
  await waitUntil("登录后加载任务", () => page.data.state === "ready");
  expect(session.getToken()).toBe("token-new");
  expect(page.data.joinedEmpty).toBe(true);
  expect(page.data.createdEmpty).toBe(true);
  expect(page.data.pending).toEqual([]);
});

test("task tab clears data when session expires and ignores stale responses", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let releasePreview!: (res: RawResponse) => void;
  const previewPending = new Promise<RawResponse>((resolve) => {
    releasePreview = resolve;
  });
  let previewStarted = false;
  let failAll = false;
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /invitations": () => json(200, [pendingFixture()]),
      "GET /invitations/inv-1": () => {
        previewStarted = true;
        return previewPending;
      },
      "GET /tasks": () => (failAll ? unauthorized() : json(200, [])),
      "GET /assignments": () => json(200, []),
      "GET /notifications": () => json(200, []),
    }),
  );
  session.setToken("token-a");
  const page = await getPage("index");
  await callPage(page, "onLoad", {});
  const firstRefresh = callPage(page, "refresh");
  await waitUntil("等待邀请预览", () => previewStarted);
  session.clearToken();
  await callPage(page, "refresh");
  expect(page.data.state).toBe("login");
  expect(page.data.pending).toEqual([]);
  releasePreview(json(200, invitationFixture()));
  await firstRefresh;
  await flush();
  expect(page.data.state).toBe("login");
  expect(page.data.pending).toEqual([]);
  expect(wx.badges[wx.badges.length - 1]).toBeNull();

  session.setToken("token-b");
  failAll = true;
  await callPage(page, "refresh");
  expect(page.data.state).toBe("login");
  expect(session.getToken()).toBeNull();
});

test("task tab reports unreadable submit status per created task and recovers on retry", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let progressFails = true;
  let participantsFail = false;
  let coreFail = false;
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /invitations": () => json(200, []),
      "GET /tasks": () =>
        coreFail
          ? json(500, { code: "INTERNAL_ERROR" })
          : json(200, [
              taskFixture({
                id: "task-9",
                title: "我创建的练习",
                created: true,
                canManage: true,
                participating: false,
              }),
            ]),
      "GET /assignments": () => json(200, []),
      "GET /notifications": () => json(200, []),
      "GET /tasks/task-9/progress": () =>
        progressFails
          ? json(500, { code: "INTERNAL_ERROR" })
          : json(200, [progressFixture()]),
      "GET /tasks/task-9/participants": () =>
        participantsFail
          ? json(500, { code: "INTERNAL_ERROR" })
          : json(200, [
              participantFixture({ actor: "student-a", display: "李同学" }),
            ]),
    }),
  );
  session.setToken("token-a");
  const page = await getPage("index");
  await callPage(page, "onLoad", {});
  await callPage(page, "onShow");
  await waitUntil(
    "创建任务进度失败",
    () =>
      page.data.state === "ready" &&
      (page.data.createdTasks as Array<{ progressState: string }>)[0]
        ?.progressState === "failed",
  );
  const failed = (
    page.data.createdTasks as Array<Record<string, unknown>>
  )[0] as { progressError: string; participants: unknown[] };
  expect(failed.progressError).toContain("提交状态暂时无法读取");
  expect(failed.participants).toEqual([]);

  progressFails = false;
  await callPage(page, "retry");
  await waitUntil(
    "重试后读取进度",
    () =>
      (page.data.createdTasks as Array<{ progressState: string }>)[0]
        ?.progressState === "ready",
  );
  const ready = (
    page.data.createdTasks as Array<{
      participants: Array<{ name: string; statusText: string }>;
    }>
  )[0]!;
  expect(ready.participants[0]).toMatchObject({
    name: "李同学",
    statusText: "待提交",
  });

  participantsFail = true;
  await callPage(page, "retry");
  await waitUntil("参与者读取失败", () =>
    Boolean(
      (
        page.data.createdTasks as Array<{
          participantsError?: string;
        }>
      )[0]?.participantsError,
    ),
  );
  expect(
    (page.data.createdTasks as Array<{ participantsError: string }>)[0]!
      .participantsError,
  ).toContain("参与者名单暂时无法读取");

  coreFail = true;
  await callPage(page, "refresh");
  expect(page.data.state).toBe("ready");
  expect(page.data.refreshFailed).toContain("暂时无法完成操作");
  expect((page.data.createdTasks as unknown[]).length).toBe(1);
  expect(page.data.createdEmpty).toBe(false);
});

test("task tab opens notification landings after rechecking permission and reading", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let readCalls = 0;
  let noticeMode: "ok" | "gone" = "ok";
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /invitations": () => json(200, []),
      "GET /tasks": () => json(200, []),
      "GET /assignments": () => json(200, []),
      "GET /notifications": () => json(200, []),
      "GET /notifications/n1": () => {
        if (noticeMode === "gone") return json(410, { code: "UNAVAILABLE" });
        return json(200, notificationFixture({ id: "n1" }));
      },
      "POST /notifications/n1/read": () => {
        readCalls += 1;
        return json(200, { ok: true });
      },
    }),
  );
  session.setToken("token-a");
  const page = await getPage("index");
  await callPage(page, "onLoad", { notice: "n1" });
  await callPage(page, "onShow");
  await waitUntil("通知落地跳转", () =>
    wx.navigations.includes(
      "/pages/task/index?task=task-1&assignment=assign-1",
    ),
  );
  expect(readCalls).toBe(1);
  expect(page.data.noticeHint).toBe("");

  const gone = await getPage("index");
  noticeMode = "gone";
  await callPage(gone, "onLoad", { notice: "n1" });
  await callPage(gone, "onShow");
  await waitUntil("失效通知提示", () =>
    String(gone.data.noticeHint).includes("已失效"),
  );
  expect(wx.navigations.filter((url) => url.includes("task-1"))).toHaveLength(
    1,
  );
  expect(readCalls).toBe(1);
});

test("task tab keeps a notification landing through login without auto navigation", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let token: string | null = null;
  usePageClient(onTestFinished, (req) => {
    if (req.method === "POST" && req.url.endsWith("/sessions/wechat"))
      return json(200, { id: "u1", token: "token-login" });
    if (req.token !== "token-login") return unauthorized();
    token = "token-login";
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/invitations") return json(200, []);
    if (req.method === "GET" && path === "/tasks") return json(200, []);
    if (req.method === "GET" && path === "/assignments") return json(200, []);
    if (req.method === "GET" && path === "/notifications") return json(200, []);
    if (req.method === "GET" && path === "/notifications/n1")
      return json(
        200,
        notificationFixture({ id: "n1", assignmentId: null, taskId: "task-1" }),
      );
    if (req.method === "POST" && path === "/notifications/n1/read")
      return json(200, { ok: true });
    return json(404, { code: "NOT_FOUND" });
  });
  const page = await getPage("index");
  await callPage(page, "onLoad", { notice: "n1" });
  await callPage(page, "onShow");
  expect(page.data.state).toBe("login");
  expect(page.data.noticeId).toBe("n1");
  expect(wx.navigations).toEqual([]);
  await callPage(page, "login");
  await waitUntil("登录后处理通知落地", () =>
    wx.navigations.includes("/pages/task/index?task=task-1"),
  );
  expect(token).toBe("token-login");
  expect(page.data.noticeId).toBe("");
});

// ---------- Notifications tab ----------

test("notifications tab lists unread notices, marks all read and opens targets", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const readIds: string[] = [];
  const readAllCalls: unknown[] = [];
  let noticeGone = false;
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /notifications": () =>
        json(200, [
          notificationFixture({
            id: "n1",
            taskId: "task-1",
            assignmentId: "assign-1",
            createdAt: "2026-12-25T09:00:00Z",
            read: false,
          }),
          notificationFixture({
            id: "n2",
            kind: "submitted",
            taskId: "task-2",
            assignmentId: null,
            createdAt: "2026-12-25T10:00:00Z",
            read: false,
          }),
          notificationFixture({
            id: "n3",
            kind: "invited",
            taskId: "task-3",
            assignmentId: null,
            invitationId: "invite-3",
            createdAt: "2026-12-24T10:00:00Z",
            read: true,
          }),
        ]),
      "GET /tasks": () =>
        json(200, [
          taskFixture({ id: "task-1", title: "劳务合同案练习" }),
          taskFixture({ id: "task-2", title: "我创建的练习", created: true }),
        ]),
      "GET /invitations": () =>
        json(200, [
          pendingFixture({
            id: "invite-3",
            task: "task-3",
            title: "判决书练习",
          }),
        ]),
      "GET /notifications/n1": () => {
        if (noticeGone) return forbidden();
        return json(
          200,
          notificationFixture({
            id: "n1",
            taskId: "task-1",
            assignmentId: "assign-1",
            read: false,
          }),
        );
      },
      "GET /notifications/n2": () =>
        json(
          200,
          notificationFixture({
            id: "n2",
            kind: "submitted",
            taskId: "task-2",
            assignmentId: null,
            read: readIds.includes("/notifications/n2/read"),
          }),
        ),
      "GET /notifications/n3": () => json(403, { code: "FORBIDDEN" }),
      "POST /notifications/n1/read": (req) => {
        readIds.push(new URL(req.url).pathname);
        return json(200, { ok: true });
      },
      "POST /notifications/read-all": (req) => {
        readAllCalls.push(req.body);
        return json(200, { ok: true, count: 2 });
      },
    }),
  );
  session.setToken("token-a");
  const page = await getPage("notifications");
  await callPage(page, "onShow");
  await waitUntil("通知加载", () => page.data.state === "ready");
  const items = page.data.items as Array<Record<string, unknown>>;
  expect(items.map((item) => item.id)).toEqual(["n2", "n1", "n3"]);
  expect(items[0]).toMatchObject({
    kindLabel: "有新提交",
    taskTitle: "我创建的练习",
    read: false,
  });
  expect(items[2]).toMatchObject({
    kindLabel: "任务邀请",
    taskTitle: "判决书练习",
    read: true,
  });
  expect(String((items[0] as { detail?: string }).detail || "")).not.toContain(
    "assign-1",
  );
  expect(page.data.unread).toBe(2);
  expect(wx.badges[wx.badges.length - 1]).toBe("2");
  expect(visibleText(items)).not.toContain("task-1");

  await callPage(page, "open", tapEvent({ id: "n1" }));
  await waitUntil("打开通知", () =>
    wx.navigations.includes(
      "/pages/task/index?task=task-1&assignment=assign-1",
    ),
  );
  expect(readIds).toEqual(["/notifications/n1/read"]);
  expect(page.data.unread).toBe(1);
  expect(wx.badges[wx.badges.length - 1]).toBe("1");

  await callPage(page, "markAllRead");
  await waitUntil(
    "全部已读",
    () => page.data.markingAll === false && page.data.unread === 0,
  );
  expect(readAllCalls).toEqual([{}]);
  expect(readIds).toEqual(["/notifications/n1/read"]);
  expect(wx.badges[wx.badges.length - 1]).toBeNull();

  await callPage(page, "open", tapEvent({ id: "n2" }));
  await waitUntil("打开创建者通知", () =>
    wx.navigations.includes("/pages/task/index?task=task-2"),
  );

  noticeGone = true;
  await callPage(page, "open", tapEvent({ id: "n3" }));
  await waitUntil("失效通知移除", () =>
    String(page.data.openError).includes("已失效"),
  );
  expect(page.data.openErrorGone).toBe(true);
  expect(
    (page.data.items as unknown[]).map((item) => (item as { id: string }).id),
  ).toEqual(["n2", "n1"]);
});

test("notifications tab handles login, session expiry and open failures with an exit", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let mode: "login" | "ok" | "fail" = "login";
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat")
      return mode === "fail"
        ? json(503, { code: "PROVIDER_UNAVAILABLE" })
        : json(200, { id: "u1", token: "token-login" });
    if (req.token !== "token-login") return unauthorized();
    if (path === "/notifications") return json(200, []);
    if (path === "/tasks" || path === "/invitations") return json(200, []);
    return json(404, { code: "NOT_FOUND" });
  });
  const page = await getPage("notifications");
  await callPage(page, "onShow");
  expect(page.data.state).toBe("login");
  mode = "fail";
  await callPage(page, "loginAndReload");
  expect(page.data.state).toBe("login");
  expect(page.data.loginBusy).toBe(false);
  expect(page.data.errorText).toContain("稍后重试");
  mode = "ok";
  await callPage(page, "loginAndReload");
  await waitUntil("通知页登录后加载", () => page.data.state === "ready");
  expect(page.data.items).toEqual([]);
  await callPage(page, "openTasks");
  expect(wx.switchTabs).toContain("/pages/index/index");
});

// ---------- Me tab ----------

test("me tab shows account state, device help, legal pages and confirmed logout", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let logoutCalls = 0;
  let meFail = false;
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /me": () =>
        meFail
          ? json(500, { code: "INTERNAL_ERROR" })
          : json(200, {
              id: "internal-user-id",
              displayName: "林同学",
              avatar: null,
            }),
      "GET /notifications": () => json(200, [notificationFixture()]),
      "POST /sessions/logout": () => {
        logoutCalls += 1;
        return json(200, { ok: true });
      },
      "POST /sessions/wechat": () =>
        json(200, { id: "u1", token: "token-new" }),
    }),
  );
  session.setToken("token-a");
  const page = await getPage("me");
  await callPage(page, "onShow");
  await waitUntil("我的页面加载", () => page.data.state === "ready");
  await waitUntil("同步未读角标", () => wx.badges.includes("1"));
  expect(page.data.displayName).toBe("林同学");
  expect(page.data.initial).toBe("林");
  expect(JSON.stringify(page.data)).not.toContain("internal-user-id");

  await callPage(page, "toggleDeviceHelp");
  expect(page.data.showDeviceHelp).toBe(true);
  await callPage(page, "openAbout");
  expect(wx.navigations).toContain("/pages/about/index");

  wx.state.modalConfirm = false;
  await callPage(page, "logout");
  expect(logoutCalls).toBe(0);
  expect(page.data.state).toBe("ready");
  expect(wx.modalCount()).toBe(1);

  wx.state.modalConfirm = true;
  await callPage(page, "logout");
  await waitUntil("退出登录", () => page.data.state === "login");
  expect(logoutCalls).toBe(1);
  expect(session.getToken()).toBeNull();
  expect(page.data.displayName).toBe("");
  expect(wx.badges[wx.badges.length - 1]).toBeNull();
  expect(wx.toasts).toContain("已退出登录");

  meFail = true;
  await callPage(page, "login");
  await waitUntil("登录后读取账号", () => page.data.state === "failed");
  expect(page.data.errorText).toContain("暂时无法完成操作");
  meFail = false;
  await callPage(page, "retry");
  await waitUntil("重试读取账号", () => page.data.state === "ready");
  expect(page.data.displayName).toBe("林同学");
});

test("me tab keeps login retryable after login failure and shows login state when signed out", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let loginFails = true;
  usePageClient(onTestFinished, (req) => {
    if (req.method === "POST" && req.url.endsWith("/sessions/wechat"))
      return loginFails
        ? json(503, { code: "PROVIDER_UNAVAILABLE" })
        : json(200, { id: "u1", token: "token-new" });
    if (req.token !== "token-new") return unauthorized();
    if (new URL(req.url).pathname === "/me")
      return json(200, { id: "u1", displayName: "微信用户", avatar: null });
    return json(200, []);
  });
  const page = await getPage("me");
  await callPage(page, "onShow");
  expect(page.data.state).toBe("login");
  await callPage(page, "login");
  expect(page.data.state).toBe("login");
  expect(page.data.errorText).toContain("稍后重试");
  loginFails = false;
  await callPage(page, "login");
  await waitUntil("登录成功", () => page.data.state === "ready");
  expect(page.data.displayName).toBe("微信用户");
});

// ---------- About page and legacy redirect ----------

test("about page shows about, privacy and terms content without internal ids", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const page = await getPage("about");
  await callPage(page, "onLoad", { section: "privacy" });
  expect(page.data.title).toBe("隐私政策");
  expect((page.data.blocks as unknown[]).length).toBeGreaterThan(2);
  expect(wx.titles[wx.titles.length - 1]).toBe("隐私政策");
  await callPage(page, "switchDoc", tapEvent({ section: "terms" }));
  expect(page.data.title).toBe("用户协议");
  const text = JSON.stringify(page.data);
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
  expect(text).toContain("微信登录");
  await callPage(page, "switchDoc", tapEvent({ section: "unknown" }));
  expect(page.data.title).toBe("用户协议");
  await callPage(page, "switchDoc", tapEvent({ section: "licenses" }));
  expect(JSON.stringify(page.data)).toContain("tdesign-miniprogram@");
  expect(JSON.stringify(page.data)).toContain("Apache License");
  const fallback = await getPage("about");
  await callPage(fallback, "onLoad", {});
  expect(fallback.data.section).toBe("about");
});

test("legacy assignment links redirect to task detail and missing ids return to tasks", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const page = await getPage("assignment");
  await callPage(page, "onLoad", { id: "assign-1" });
  expect(wx.redirects).toEqual(["/pages/task/index?assignment=assign-1"]);
  await callPage(page, "onLoad", {});
  expect(wx.switchTabs).toEqual(["/pages/index/index"]);
});

// ---------- Invitation page ----------

test("invitation page keeps context through login and never accepts automatically", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let acceptCalls = 0;
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat")
      return json(200, { id: "u1", token: "token-login" });
    if (req.token !== "token-login") return unauthorized();
    if (req.method === "GET" && path === "/invitations/inv-1")
      return json(200, invitationFixture());
    if (req.method === "POST" && path === "/invitations/inv-1/accept") {
      acceptCalls += 1;
      return json(200, invitationFixture({ status: "accepted" }));
    }
    return json(404, { code: "NOT_FOUND" });
  });
  const page = await getPage("invitation");
  await callPage(page, "onLoad", { id: "inv-1" });
  await callPage(page, "onShow");
  expect(page.data.state).toBe("login");
  await callPage(page, "loginAndReload");
  await waitUntil("登录后展示邀请", () => page.data.state === "ready");
  expect(acceptCalls).toBe(0);
  expect(page.data.view).toMatchObject({
    title: "劳务合同案练习",
    statusText: "待接受",
    canAccept: true,
  });
  expect(page.data.showPrimary).toBe(true);
  expect(page.data.primaryText).toBe("接受邀请");
  expect(wx.navigations).toEqual([]);
});

test("invitation page accepts, enriches document labels and puts a copy in the library", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let accepted = false;
  let saveAsFails = true;
  let saveAsCalls = 0;
  const documents: Array<{
    id: string;
    head: string;
    origin: Record<string, string>;
    metadata: Record<string, unknown>;
  }> = [];
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /invitations/inv-1": () =>
        json(
          200,
          accepted
            ? invitationFixture({
                status: "accepted",
                allocation: "assigned",
                assignments: [assignmentFixture({ id: "assign-1" })],
              })
            : invitationFixture(),
        ),
      "POST /invitations/inv-1/accept": () => {
        accepted = true;
        return json(
          200,
          invitationFixture({
            status: "accepted",
            allocation: "assigned",
            assignments: [assignmentFixture({ id: "assign-1" })],
          }),
        );
      },
      "GET /assignments/assign-1": () =>
        json(200, workspaceFixture({ id: "assign-1" })),
      "GET /documents": () => json(200, documents),
      "POST /assignments/assign-1/save-as": () => {
        saveAsCalls += 1;
        if (saveAsFails) return json(500, { code: "INTERNAL_ERROR" });
        documents.push({
          id: "lib-1",
          head: "lib-ver-1",
          origin: { task: "task-1", assignment: "assign-1", inviter: "王老师" },
          metadata: sampleSource.metadata,
        });
        return json(200, {
          ...sampleSource,
          documentId: "lib-1",
          versionId: "lib-ver-1",
        });
      },
    }),
  );
  session.setToken("token-a");
  const page = await getPage("invitation");
  await callPage(page, "onLoad", { id: "inv-1" });
  await callPage(page, "onShow");
  await waitUntil("邀请加载", () => page.data.state === "ready");
  await callPage(page, "primaryAction");
  await waitUntil(
    "接受后加载文书标签",
    () =>
      page.data.state === "accepted" &&
      (page.data.acceptedItems as Array<{ label: string }>)[0]?.label.includes(
        "原始判决书",
      ) === true,
  );
  expect(page.data.assignmentId).toBe("assign-1");
  const items = page.data.acceptedItems as Array<Record<string, unknown>>;
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    assignmentId: "assign-1",
    statusText: "待提交",
    libraryState: "idle",
  });
  expect(visibleText(items)).not.toContain("assign-1");

  await callPage(page, "putLibrary", tapEvent({ id: "assign-1" }));
  expect(
    (page.data.acceptedItems as Array<{ libraryState: string }>)[0]!
      .libraryState,
  ).toBe("error");
  expect(
    (page.data.acceptedItems as Array<{ libraryHint: string }>)[0]!.libraryHint,
  ).toContain("稍后重试");
  saveAsFails = false;
  await callPage(page, "putLibrary", tapEvent({ id: "assign-1" }));
  expect(
    (page.data.acceptedItems as Array<{ libraryState: string }>)[0]!
      .libraryState,
  ).toBe("added");
  expect(wx.toasts).toContain("已放入我的文书库");
  await callPage(page, "putLibrary", tapEvent({ id: "assign-1" }));
  expect(saveAsCalls).toBe(2);

  await callPage(page, "primaryAction");
  expect(wx.navigations).toContain("/pages/task/index?task=task-1");
});

test("invitation page shows waiting and multi-document accepted states", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let mode: "waiting" | "multi" = "waiting";
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /invitations/inv-1": () =>
        json(
          200,
          invitationFixture({
            status: "accepted",
            allocation: mode === "waiting" ? "waiting" : "assigned",
            assignments:
              mode === "waiting"
                ? []
                : [
                    assignmentFixture({ id: "assign-b1" }),
                    assignmentFixture({ id: "assign-b2" }),
                  ],
          }),
        ),
      "GET /assignments/assign-b1": () =>
        json(
          200,
          workspaceFixture(
            { id: "assign-b1" },
            {
              metadata: {
                ...sampleSource.metadata,
                kind: "判决书甲",
              },
            },
          ),
        ),
      "GET /assignments/assign-b2": () =>
        json(
          200,
          workspaceFixture(
            { id: "assign-b2" },
            {
              metadata: {
                ...sampleSource.metadata,
                kind: "判决书乙",
              },
            },
          ),
        ),
      "GET /documents": () => json(200, []),
    }),
  );
  session.setToken("token-a");
  const waiting = await getPage("invitation");
  await callPage(waiting, "onLoad", { id: "inv-1" });
  await callPage(waiting, "onShow");
  await waitUntil("待分派邀请", () => waiting.data.state === "accepted");
  expect(waiting.data.view).toMatchObject({
    waiting: true,
    statusText: "已接受 · 待分派",
  });
  expect(waiting.data.hint).toContain("等待创建者分派文书");
  expect(waiting.data.acceptedItems).toEqual([]);
  expect(waiting.data.showPrimary).toBe(true);

  mode = "multi";
  const multi = await getPage("invitation");
  await callPage(multi, "onLoad", { id: "inv-1" });
  await callPage(multi, "onShow");
  await waitUntil(
    "多份已接受邀请",
    () =>
      multi.data.state === "accepted" &&
      (multi.data.acceptedItems as Array<{ label: string }>).some((item) =>
        item.label.includes("判决书甲"),
      ),
  );
  expect(
    (multi.data.acceptedItems as Array<{ label: string }>).map(
      (item) => item.label.split(" · ")[0],
    ),
  ).toEqual(["判决书甲", "判决书乙"]);
  expect(multi.data.assignmentId).toBe("");
});

test("invitation page explains closed, expired, forbidden and incomplete links", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /invitations/closed": () =>
        json(200, invitationFixture({ closed: true, canAccept: false })),
      "GET /invitations/expired": () => json(410, { code: "UNAVAILABLE" }),
      "GET /invitations/foreign": () => json(403, { code: "FORBIDDEN" }),
    }),
  );
  session.setToken("token-a");
  const closed = await getPage("invitation");
  await callPage(closed, "onLoad", { id: "closed" });
  await callPage(closed, "onShow");
  await waitUntil("关闭邀请", () => closed.data.state === "ready");
  expect(closed.data.hint).toContain("任务已结束");
  expect(closed.data.showPrimary).toBe(false);
  await callPage(closed, "primaryAction");
  expect(closed.data.state).toBe("ready");

  const missing = await getPage("invitation");
  await callPage(missing, "onLoad", {});
  expect(missing.data.state).toBe("failed");
  expect(missing.data.canRetry).toBe(false);
  expect(missing.data.errorText).toContain("链接不完整");
  await callPage(missing, "openTasks");
  expect(wx.switchTabs).toContain("/pages/index/index");

  const expired = await getPage("invitation");
  await callPage(expired, "onLoad", { id: "expired" });
  await callPage(expired, "onShow");
  await waitUntil("过期邀请", () => expired.data.state === "failed");
  expect(expired.data.failedTitle).toBe("邀请已失效");
  expect(expired.data.canRetry).toBe(false);
  expect(expired.data.errorText).toContain("过期");

  const foreign = await getPage("invitation");
  await callPage(foreign, "onLoad", { id: "foreign" });
  await callPage(foreign, "onShow");
  await waitUntil("无权邀请", () => foreign.data.state === "failed");
  expect(foreign.data.failedTitle).toBe("无法查看这份邀请");
  expect(foreign.data.errorText).toContain("核对");
});

test("restricted invitations require the original chat card and keep the entry on verification failure", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const proofBodies: unknown[] = [];
  let acceptCalls = 0;
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /invitations/inv-r": () =>
        json(200, invitationFixture({ restricted: true, canAccept: true })),
      "POST /invitations/inv-r/accept": (req) => {
        acceptCalls += 1;
        proofBodies.push(req.body);
        return json(
          200,
          invitationFixture({
            restricted: true,
            status: "accepted",
            allocation: "assigned",
            assignments: [assignmentFixture()],
          }),
        );
      },
      "GET /assignments/assign-1": () => json(200, workspaceFixture()),
      "GET /documents": () => json(200, []),
    }),
  );
  session.setToken("token-a");
  const blocked = await getPage("invitation");
  await callPage(blocked, "onLoad", { id: "inv-r" });
  await callPage(blocked, "onShow");
  await waitUntil("受限邀请加载", () => blocked.data.state === "ready");
  expect(blocked.data.restrictedBlocked).toBe(true);
  expect(blocked.data.hint).toContain("原始邀请卡片");
  expect(blocked.data.showPrimary).toBe(false);
  await callPage(blocked, "primaryAction");
  expect(acceptCalls).toBe(0);

  wx.state.enterOptions = {
    shareTicket: "share-ticket-1",
    path: "pages/invitation/index",
    query: { id: "inv-r" },
  };
  await callPage(blocked, "retry");
  await waitUntil(
    "受限邀请可核验",
    () => blocked.data.restrictedBlocked === false,
  );
  await callPage(blocked, "primaryAction");
  await waitUntil("受限邀请接受", () => blocked.data.state === "accepted");
  expect(acceptCalls).toBe(1);
  expect(
    JSON.parse(String((proofBodies[0] as { proof?: string }).proof)),
  ).toEqual({
    encryptedData: "encrypted",
    iv: "vector",
  });
  expect(wx.state.authPrivateCalls).toEqual(["share-ticket-1"]);

  wx.state.privateValid = false;
  const invalid = await getPage("invitation");
  await callPage(invalid, "onLoad", { id: "inv-r" });
  await callPage(invalid, "onShow");
  await waitUntil("受限邀请重新加载", () => invalid.data.state === "ready");
  expect(invalid.data.restrictedBlocked).toBe(false);
  await callPage(invalid, "accept");
  expect(invalid.data.state).toBe("failed");
  expect(invalid.data.errorText).toContain("核对");
  expect(acceptCalls).toBe(1);
});

test("invitation page keeps the entry when verification is unavailable and recovers after recheck", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let phase: "provider" | "lost-response" | "accepted" = "provider";
  let accepted = false;
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/invitations/inv-1") {
      return json(
        200,
        accepted
          ? invitationFixture({
              status: "accepted",
              allocation: "assigned",
              assignments: [assignmentFixture()],
            })
          : invitationFixture(),
      );
    }
    if (req.method === "POST" && path === "/invitations/inv-1/accept") {
      if (phase === "provider")
        return json(503, { code: "PROVIDER_UNAVAILABLE" });
      if (phase === "lost-response") {
        accepted = true;
        throw Error("connection reset");
      }
      return json(200, invitationFixture({ status: "accepted" }));
    }
    if (path === "/assignments/assign-1") return json(200, workspaceFixture());
    if (path === "/documents") return json(200, []);
    return json(404, { code: "NOT_FOUND" });
  });
  session.setToken("token-a");
  const page = await getPage("invitation");
  await callPage(page, "onLoad", { id: "inv-1" });
  await callPage(page, "onShow");
  await waitUntil("邀请加载", () => page.data.state === "ready");
  await callPage(page, "accept");
  expect(page.data.state).toBe("ready");
  expect(page.data.errorText).toContain("稍后");
  expect(page.data.showPrimary).toBe(true);

  phase = "lost-response";
  await callPage(page, "accept");
  await waitUntil("重查后接受", () => page.data.state === "accepted");
  expect(page.data.view).toMatchObject({ title: "劳务合同案练习" });
});

test("invitation page ignores stale accept results after the session changes", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let releaseAccept!: (res: RawResponse) => void;
  const pendingAccept = new Promise<RawResponse>((resolve) => {
    releaseAccept = resolve;
  });
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /invitations/inv-1": () => json(200, invitationFixture()),
      "POST /invitations/inv-1/accept": () => pendingAccept,
    }),
  );
  session.setToken("token-a");
  const page = await getPage("invitation");
  await callPage(page, "onLoad", { id: "inv-1" });
  await callPage(page, "onShow");
  await waitUntil("邀请加载", () => page.data.state === "ready");
  const accepting = callPage(page, "accept");
  await waitUntil("等待接受响应", () => page.data.state === "accepting");
  await callPage(page, "enterLogin");
  releaseAccept(json(200, invitationFixture({ status: "accepted" })));
  await accepting;
  expect(page.data.state).toBe("login");
  expect(page.data.view).toBeNull();
});

test("invitation page supports declining with confirmation and handles state conflicts", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let declineCalls = 0;
  let accepted = false;
  let conflict = false;
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /invitations/inv-1": () =>
        json(
          200,
          accepted
            ? invitationFixture({
                status: "accepted",
                allocation: "assigned",
                assignments: [assignmentFixture()],
              })
            : invitationFixture(),
        ),
      "POST /invitations/inv-1/decline": () => {
        declineCalls += 1;
        if (conflict) {
          accepted = true;
          return json(409, { code: "VERSION_CONFLICT" });
        }
        return json(200, { ok: true });
      },
      "GET /assignments/assign-1": () => json(200, workspaceFixture()),
      "GET /documents": () => json(200, []),
    }),
  );
  session.setToken("token-a");
  const page = await getPage("invitation");
  await callPage(page, "onLoad", { id: "inv-1" });
  await callPage(page, "onShow");
  await waitUntil("邀请加载", () => page.data.state === "ready");

  wx.state.modalConfirm = false;
  await callPage(page, "decline");
  expect(declineCalls).toBe(0);
  expect(page.data.state).toBe("ready");

  wx.state.modalConfirm = true;
  await callPage(page, "decline");
  await waitUntil("拒绝邀请", () => page.data.state === "declined");
  expect(declineCalls).toBe(1);
  expect(page.data.view).toMatchObject({ title: "劳务合同案练习" });
  await callPage(page, "openTasks");
  expect(wx.switchTabs).toContain("/pages/index/index");

  const conflictPage = await getPage("invitation");
  conflict = true;
  await callPage(conflictPage, "onLoad", { id: "inv-1" });
  await callPage(conflictPage, "onShow");
  await waitUntil("冲突前加载", () => conflictPage.data.state === "ready");
  await callPage(conflictPage, "decline");
  await waitUntil("冲突后刷新", () => conflictPage.data.state === "accepted");
  expect(accepted).toBe(true);
});

// ---------- Task detail page ----------

test("task detail creator view shows participants, submission status, deadlines and sharing", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /tasks": () =>
        json(200, [
          taskFixture({
            id: "task-9",
            title: "我创建的练习",
            created: true,
            canManage: true,
            participating: false,
          }),
        ]),
      "GET /assignments": () => json(200, []),
      "GET /tasks/task-9/progress": () =>
        json(200, [
          progressFixture({
            id: "doc-item-9",
            deadline: "2099-01-02T00:00:00Z",
            assigned: 2,
            submitted: 1,
            participants: [
              participantRow({
                id: "assign-9",
                taskId: "task-9",
                actor: "student-a",
                submittedVersionId: "ver-07",
              }),
              participantRow({
                id: "assign-10",
                taskId: "task-9",
                actor: "student-b",
                versionId: "ver-02",
              }),
            ],
          }),
        ]),
      "GET /tasks/task-9/participants": () =>
        json(200, [
          participantFixture({ actor: "student-a", display: "李同学" }),
          participantFixture({
            invitation: "inv-2",
            actor: "student-b",
            display: "陈同学",
            assignments: ["assign-10"],
          }),
        ]),
    }),
  );
  session.setToken("token-a");
  const page = await getPage("task");
  await callPage(page, "onLoad", { task: "task-9" });
  await callPage(page, "onShow");
  await waitUntil("创建者任务详情", () => page.data.state === "ready");
  expect(page.data.viewRole).toBe("creator");
  const creator = page.data.creatorView as {
    title: string;
    managerLabel: string;
    documents: Array<Record<string, unknown>>;
    participants: Array<{ name: string; statusText: string }>;
    deadlineRelative: string;
    progressState: string;
  };
  expect(creator).toMatchObject({
    title: "我创建的练习",
    managerLabel: "创建者",
    progressState: "ready",
  });
  expect(
    creator.participants.map((person) => [person.name, person.statusText]),
  ).toEqual([
    ["李同学", "已提交"],
    ["陈同学", "待提交"],
  ]);
  expect(creator.documents[0]).toMatchObject({
    label: "原始判决书",
    assignedCount: 2,
    submittedCount: 1,
    finalText: "未定稿",
  });
  expect(creator.deadlineRelative).toContain("天后截止");
  expect(page.data.participantView).toBeNull();
  expect(visibleText(creator)).not.toContain("assign-9");
  expect(visibleText(creator)).not.toContain("student-a");
  // The task page no longer exposes the native share menu or creates open
  // invitations; the creator enters the private-card share page instead.
  expect(page.onShareAppMessage).toBeUndefined();
  expect(wx.navigations).toHaveLength(0);
  await callPage(page, "openPrivateShare");
  expect(wx.navigations).toContain(
    "/pages/share/index?task=task-9&title=" +
      encodeURIComponent("我创建的练习"),
  );
});

test("task detail creator view reports unreadable progress and participant names with retry", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let progressFails = true;
  let participantsFail = false;
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /tasks": () =>
        json(200, [
          taskFixture({
            id: "task-9",
            title: "我创建的练习",
            created: true,
            canManage: true,
            participating: false,
          }),
        ]),
      "GET /assignments": () => json(200, []),
      "GET /tasks/task-9/progress": () =>
        progressFails
          ? json(500, { code: "INTERNAL_ERROR" })
          : json(200, [progressFixture()]),
      "GET /tasks/task-9/participants": () =>
        participantsFail
          ? json(500, { code: "INTERNAL_ERROR" })
          : json(200, [
              participantFixture({ actor: "student-a", display: "李同学" }),
            ]),
    }),
  );
  session.setToken("token-a");
  const page = await getPage("task");
  await callPage(page, "onLoad", { task: "task-9" });
  await callPage(page, "onShow");
  await waitUntil("创建者进度失败", () => page.data.state === "ready");
  expect(page.data.creatorView).toMatchObject({
    progressState: "failed",
    progressError: expect.stringContaining("提交状态暂时无法读取"),
  });
  progressFails = false;
  await callPage(page, "retry");
  await waitUntil(
    "进度重试成功",
    () =>
      (page.data.creatorView as { progressState: string }).progressState ===
      "ready",
  );
  participantsFail = true;
  await callPage(page, "retry");
  await waitUntil("参与者失败提示", () =>
    Boolean(
      (page.data.creatorView as { participantsError?: string })
        .participantsError,
    ),
  );
  expect(
    (page.data.creatorView as { participantsError: string }).participantsError,
  ).toContain("参与者名单暂时无法读取");
});

test("task detail falls back to participant view when creator progress is forbidden", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /tasks": () =>
        json(200, [
          taskFixture({
            id: "task-1",
            created: true,
            canManage: true,
            participating: true,
          }),
        ]),
      "GET /assignments": () => json(200, [assignmentFixture()]),
      "GET /tasks/task-1/progress": () => forbidden(),
      "GET /tasks/task-1/participants": () => forbidden(),
      "GET /assignments/assign-1": () => json(200, workspaceFixture()),
      "GET /documents": () => json(200, []),
      "GET /subscriptions/config": () =>
        json(200, { templateId: null, field: null }),
    }),
  );
  session.setToken("token-a");
  const page = await getPage("task");
  await callPage(page, "onLoad", { task: "task-1" });
  await callPage(page, "onShow");
  await waitUntil("回退到参与者视角", () => page.data.state === "ready");
  expect(page.data.viewRole).toBe("participant");
  expect(page.data.creatorView).toBeNull();
  expect(
    (page.data.participantView as { items: unknown[] }).items,
  ).toHaveLength(1);
});

test("task detail participant view shows document basics, library and reminder flows", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let documents: Array<{
    id: string;
    head: string;
    origin: Record<string, string>;
    metadata: Record<string, unknown>;
  }> = [];
  let saveAsCalls = 0;
  const subscriptionBodies: unknown[] = [];
  let subscriptionMode: "ok" | "conflict" = "ok";
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /tasks": () => json(200, [taskFixture()]),
      "GET /assignments": () =>
        json(200, [
          assignmentFixture({
            id: "assign-1",
            deadline: "2099-01-01T00:00:00Z",
          }),
        ]),
      "GET /assignments/assign-1": () =>
        json(
          200,
          workspaceFixture({
            id: "assign-1",
            deadline: "2099-01-01T00:00:00Z",
          }),
        ),
      "GET /documents": () => json(200, documents),
      "POST /assignments/assign-1/save-as": () => {
        saveAsCalls += 1;
        documents = [
          ...documents,
          {
            id: "lib-1",
            head: "lib-ver-1",
            origin: {
              task: "task-1",
              assignment: "assign-1",
              inviter: "王老师",
            },
            metadata: sampleSource.metadata,
          },
        ];
        return json(200, {
          ...sampleSource,
          documentId: "lib-1",
          versionId: "lib-ver-1",
        });
      },
      "GET /subscriptions/config": () =>
        json(200, { templateId: "tmpl-1", field: "thing1" }),
      "POST /subscriptions": (req) => {
        subscriptionBodies.push(req.body);
        if (subscriptionMode === "conflict")
          return json(409, { code: "VERSION_CONFLICT" });
        return json(200, { allowed: true });
      },
    }),
  );
  session.setToken("token-a");
  const page = await getPage("task");
  await callPage(page, "onLoad", { task: "task-1" });
  await callPage(page, "onShow");
  await waitUntil("参与者任务详情", () => page.data.state === "ready");
  expect(page.data.viewRole).toBe("participant");
  const participant = page.data.participantView as {
    title: string;
    creator: string;
    role: string;
    statusText: string;
    waiting: boolean;
    items: Array<Record<string, unknown>>;
  };
  expect(participant).toMatchObject({
    title: "劳务合同案练习",
    creator: "王老师",
    role: "标注者",
    statusText: "进行中",
    waiting: false,
  });
  expect(page.data.templateId).toBe("tmpl-1");
  const item = participant.items[0] as unknown as {
    label: string;
    documentFields: unknown[];
    statusText: string;
    canRemind: boolean;
    libraryState: string;
    reminderState: string;
  };
  expect(item.label).toContain("原始判决书");
  expect(item.documentFields.length).toBeGreaterThan(0);
  expect(item.statusText).toBe("待提交");
  expect(item.canRemind).toBe(true);
  expect(item.libraryState).toBe("idle");
  expect(visibleText(participant)).not.toContain("assign-1");
  expect(visibleText(participant)).not.toContain("doc-labor-1");

  await callPage(page, "putLibrary", tapEvent({ id: "assign-1" }));
  expect(
    (
      (page.data.participantView as { items: Array<{ libraryState: string }> })
        .items[0] as { libraryState: string }
    ).libraryState,
  ).toBe("added");
  expect(saveAsCalls).toBe(1);
  expect(wx.toasts).toContain("已放入我的文书库");
  await callPage(page, "putLibrary", tapEvent({ id: "assign-1" }));
  expect(saveAsCalls).toBe(1);

  await callPage(page, "subscribeReminder", tapEvent({ id: "assign-1" }));
  expect(
    (
      (
        page.data.participantView as {
          items: Array<{ reminderState: string }>;
        }
      ).items[0] as { reminderState: string }
    ).reminderState,
  ).toBe("subscribed");
  expect(wx.state.subscribeCalls).toEqual(["tmpl-1"]);
  expect(subscriptionBodies).toEqual([
    {
      allowed: true,
      deadline: { assignmentId: "assign-1", epoch: 0, templateId: "tmpl-1" },
    },
  ]);

  const conflict = await getPage("task");
  subscriptionMode = "conflict";
  await callPage(conflict, "onLoad", { task: "task-1" });
  await callPage(conflict, "onShow");
  await waitUntil(
    "冲突前加载",
    () => conflict.data.state === "ready" && Boolean(conflict.data.templateId),
  );
  await callPage(conflict, "subscribeReminder", tapEvent({ id: "assign-1" }));
  await waitUntil("冲突后重新加载", () =>
    String(conflict.data.pageHint).includes("任务安排已更新"),
  );
  expect(conflict.data.state).toBe("ready");

  wx.state.subscribeResult = "reject";
  const rejected = await getPage("task");
  subscriptionMode = "ok";
  await callPage(rejected, "onLoad", { task: "task-1" });
  await callPage(rejected, "onShow");
  await waitUntil(
    "拒绝订阅前加载",
    () => rejected.data.state === "ready" && Boolean(rejected.data.templateId),
  );
  const before = subscriptionBodies.length;
  await callPage(rejected, "subscribeReminder", tapEvent({ id: "assign-1" }));
  expect(subscriptionBodies.length).toBe(before);
  const rejectedItem = (
    rejected.data.participantView as {
      items: Array<{ reminderState: string; reminderHint: string }>;
    }
  ).items[0]!;
  expect(rejectedItem.reminderState).toBe("error");
  expect(rejectedItem.reminderHint).toContain("未允许");
});

test("task detail participant view handles waiting, unreadable documents and assignment links", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let mode: "waiting" | "broken-doc" | "by-assignment" = "waiting";
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /tasks": () =>
        json(200, [
          taskFixture({
            id: "task-1",
            participating: true,
          }),
        ]),
      "GET /assignments": () =>
        json(200, mode === "waiting" ? [] : [assignmentFixture()]),
      "GET /assignments/assign-1": () => json(404, { code: "NOT_FOUND" }),
      "GET /documents": () => json(200, []),
      "GET /subscriptions/config": () =>
        json(200, { templateId: null, field: null }),
    }),
  );
  session.setToken("token-a");
  const waiting = await getPage("task");
  await callPage(waiting, "onLoad", { task: "task-1" });
  await callPage(waiting, "onShow");
  await waitUntil("等待分派详情", () => waiting.data.state === "ready");
  expect(waiting.data.participantView).toMatchObject({
    waiting: true,
    statusText: "已接受 · 待分派",
  });

  mode = "broken-doc";
  const broken = await getPage("task");
  await callPage(broken, "onLoad", { task: "task-1" });
  await callPage(broken, "onShow");
  await waitUntil("文书读取失败", () => broken.data.state === "ready");
  const brokenItem = (
    broken.data.participantView as {
      items: Array<{ label: string; documentError: string }>;
    }
  ).items[0]!;
  expect(brokenItem.label).toBe("任务文书 1");
  expect(brokenItem.documentError).toContain("暂时无法读取");

  mode = "by-assignment";
  const byAssignment = await getPage("task");
  await callPage(byAssignment, "onLoad", { assignment: "assign-1" });
  await callPage(byAssignment, "onShow");
  await waitUntil("按分派入口加载", () => byAssignment.data.state === "ready");
  expect(byAssignment.data.viewRole).toBe("participant");
  await callPage(byAssignment, "openTasks");
  expect(wx.switchTabs).toContain("/pages/index/index");
});

test("task detail shows own participation inside creator view and handles retryable errors", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let forbid = false;
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /tasks": () =>
        forbid
          ? forbidden()
          : json(200, [
              taskFixture({
                id: "task-1",
                created: true,
                canManage: true,
                participating: true,
              }),
            ]),
      "GET /assignments": () => json(200, [assignmentFixture()]),
      "GET /tasks/task-1/progress": () => json(200, [progressFixture()]),
      "GET /tasks/task-1/participants": () =>
        json(200, [
          participantFixture({ actor: "student-a", display: "李同学" }),
        ]),
      "GET /assignments/assign-1": () => json(200, workspaceFixture()),
      "GET /documents": () => json(200, []),
      "GET /subscriptions/config": () =>
        json(200, { templateId: null, field: null }),
    }),
  );
  session.setToken("token-a");
  const page = await getPage("task");
  await callPage(page, "onLoad", { task: "task-1" });
  await callPage(page, "onShow");
  await waitUntil(
    "创建者兼参与者详情",
    () =>
      page.data.state === "ready" &&
      (page.data.myItems as unknown[]).length === 1,
  );
  expect(page.data.viewRole).toBe("creator");
  expect(
    (page.data.creatorView as { participants: unknown[] }).participants,
  ).toHaveLength(1);
  expect((page.data.myItems as Array<{ label: string }>)[0]!.label).toContain(
    "原始判决书",
  );

  forbid = true;
  await callPage(page, "load");
  await waitUntil("失去权限后清理详情", () => page.data.state === "failed");
  expect(page.data.errorText).toContain("无权");
  expect(page.data.creatorView).toBeNull();
  expect(page.data.participantView).toBeNull();
  expect(page.data.myItems).toEqual([]);
});

test("task detail requires WeChat login and resumes after login or refresh", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let failLogin = true;
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat") {
      if (failLogin) return json(503, { code: "PROVIDER_UNAVAILABLE" });
      return json(200, { id: "u1", token: "token-login" });
    }
    if (req.token !== "token-login") return unauthorized();
    if (path === "/tasks") return json(200, [taskFixture()]);
    if (path === "/assignments") return json(200, [assignmentFixture()]);
    if (path === "/assignments/assign-1") return json(200, workspaceFixture());
    if (path === "/documents") return json(200, []);
    if (path === "/subscriptions/config")
      return json(200, { templateId: null, field: null });
    return json(404, { code: "NOT_FOUND" });
  });
  const page = await getPage("task");
  await callPage(page, "onLoad", { task: "task-1" });
  await callPage(page, "onShow");
  expect(page.data.state).toBe("login");
  await callPage(page, "loginAndReload");
  expect(page.data.state).toBe("login");
  expect(page.data.loginBusy).toBe(false);
  expect(page.data.errorText).toContain("稍后重试");
  failLogin = false;
  await callPage(page, "loginAndReload");
  await waitUntil("任务详情登录后加载", () => page.data.state === "ready");
  expect(page.data.viewRole).toBe("participant");
  await callPage(page, "openTasks");
  expect(wx.switchTabs).toContain("/pages/index/index");
});

test("missing task links fail with an exit instead of looping on retry", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const page = await getPage("task");
  await callPage(page, "onLoad", {});
  expect(page.data.state).toBe("failed");
  expect(page.data.canRetry).toBe(false);
  expect(page.data.errorText).toContain("链接不完整");
  await callPage(page, "openTasks");
  expect(wx.switchTabs).toContain("/pages/index/index");
});

// ---------- Share page ----------

test("share page prepares a private share card invitation without joining", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const requests: string[] = [];
  let mode: "create" | "reuse" = "create";
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /tasks/t9/share": () => {
        requests.push("GET share");
        return json(200, {
          taskId: "t9",
          title: "邀请分享练习",
          teaching: false,
          creator: "王老师",
          inviter: "王老师",
          deadline: "2099-01-01T00:00:00Z",
          closed: false,
          targeted: false,
          privateInvitation:
            mode === "reuse"
              ? { id: "priv-existing", expiresAt: "2099-01-02T00:00:00Z" }
              : null,
          shareActive: mode === "reuse",
        });
      },
      "POST /tasks/t9/private-share": () => {
        requests.push("POST private-share");
        return json(200, {
          id: "priv-1",
          task: "t9",
          item: null,
          actor: null,
          role: "annotator",
          restricted: true,
          expiresAt: "2099-01-02T00:00:00Z",
        });
      },
      "POST /invitations/priv-1/private-activity": () => {
        requests.push("POST private-activity");
        return json(200, {
          activityId: "activity-1",
          expiresAt: "2099-01-01T01:00:00Z",
        });
      },
      "POST /invitations/priv-existing/private-activity": () => {
        requests.push("POST reuse activity");
        return json(200, {
          activityId: "activity-2",
          expiresAt: "2099-01-01T01:00:00Z",
        });
      },
    }),
  );
  session.setToken("token-a");
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9", title: "邀请分享练习" });
  await callPage(page, "onShow");
  await waitUntil(
    "私密分享准备完成",
    () => page.data.state === "ready" && page.data.shareReady === true,
  );
  expect(page.data).toMatchObject({
    taskTitle: "邀请分享练习",
    taskCreator: "王老师",
    closed: false,
    targeted: false,
    shareReady: true,
    invitationId: "priv-1",
    shareError: "",
  });
  expect(requests).toEqual([
    "GET share",
    "POST private-share",
    "POST private-activity",
  ]);
  expect(wx.state.sharedMenuCalls.at(-1)).toMatchObject({
    withShareTicket: true,
    isPrivateMessage: true,
    activityId: "activity-1",
  });
  const card = shareFor(page, "");
  expect(card).toMatchObject({
    title: "邀请加入「邀请分享练习」",
    path: "/pages/invitation/index?id=priv-1",
  });
  expect(JSON.stringify(card)).not.toContain("taskId");
  expect(wx.state.authPrivateCalls).toEqual([]);

  // A previously prepared active private invitation is reused, not duplicated.
  mode = "reuse";
  const reused = await getPage("share");
  await callPage(reused, "onLoad", { task: "t9" });
  await callPage(reused, "onShow");
  await waitUntil(
    "复用私密分享",
    () => reused.data.state === "ready" && reused.data.shareReady === true,
  );
  expect(reused.data.invitationId).toBe("priv-existing");
  expect(wx.state.sharedMenuCalls.at(-1)).toMatchObject({
    isPrivateMessage: true,
    activityId: "activity-2",
  });
  expect(
    requests.filter((entry) => entry === "POST private-share"),
  ).toHaveLength(1);
});

test("share page handles login, forbidden management, provider failure and retry", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  let loginFails = true;
  let mode: "forbidden" | "error" | "provider" | "ok" = "forbidden";
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat") {
      return loginFails
        ? json(503, { code: "PROVIDER_UNAVAILABLE" })
        : json(200, { id: "u1", token: "token-login" });
    }
    if (req.token !== "token-login") return unauthorized();
    if (path === "/tasks/t9/share") {
      if (mode === "forbidden") return forbidden();
      if (mode === "error") return json(500, { code: "INTERNAL_ERROR" });
      return json(200, {
        taskId: "t9",
        title: "分享任务",
        creator: "老师",
        deadline: null,
        closed: false,
        targeted: false,
        privateInvitation: null,
        shareActive: false,
      });
    }
    if (path === "/tasks/t9/private-share") {
      if (mode === "provider")
        return json(503, { code: "PROVIDER_UNAVAILABLE" });
      return json(200, {
        id: "priv-1",
        task: "t9",
        item: null,
        actor: null,
        role: "annotator",
        restricted: true,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    }
    if (path === "/invitations/priv-1/private-activity") {
      if (mode === "provider")
        return json(503, { code: "PROVIDER_UNAVAILABLE" });
      return json(200, {
        activityId: "activity-1",
        expiresAt: "2099-01-01T00:00:00Z",
      });
    }
    return json(404, { code: "NOT_FOUND" });
  });
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "onShow");
  expect(page.data.state).toBe("login");
  await callPage(page, "loginAndReload");
  expect(page.data.state).toBe("login");
  expect(page.data.errorText).toContain("稍后重试");
  loginFails = false;
  await callPage(page, "loginAndReload");
  await waitUntil("无权分享页", () => page.data.state === "failed");
  expect(page.data.failedTitle).toBe("无法管理这个任务的分享");
  expect(page.data.errorText).toContain("无权");
  expect(page.data.canRetry).toBe(false);

  mode = "error";
  const retryPage = await getPage("share");
  await callPage(retryPage, "onLoad", { task: "t9" });
  await callPage(retryPage, "onShow");
  await waitUntil("暂时失败", () => retryPage.data.state === "failed");
  expect(retryPage.data.canRetry).toBe(true);
  mode = "ok";
  await callPage(retryPage, "retry");
  await waitUntil(
    "重试成功",
    () =>
      retryPage.data.state === "ready" && retryPage.data.shareReady === true,
  );
  expect(retryPage.data.invitationId).toBe("priv-1");

  // If WeChat private activity cannot be issued, the page explains the
  // failure and never falls back to an unrestricted link.
  mode = "provider";
  const providerPage = await getPage("share");
  await callPage(providerPage, "onLoad", { task: "t9" });
  await callPage(providerPage, "onShow");
  await waitUntil(
    "私密分享暂不可用",
    () =>
      providerPage.data.state === "ready" &&
      providerPage.data.shareReady === false &&
      Boolean(providerPage.data.shareError),
  );
  expect(providerPage.data.shareError).toContain("私密卡片暂不可用");
  expect(shareFor(providerPage, "").path).toBe("/pages/index/index");
  await callPage(providerPage, "openTasks");
  expect(wx.switchTabs).toContain("/pages/index/index");
});

test("share page respects targeted and closed tasks and prepares scanned scenes without joining", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const requests: string[] = [];
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    requests.push(req.method + " " + path);
    if (path === "/shares/scene-1")
      return json(200, {
        task: "task-1",
        title: "扫码分享任务",
        creator: "林老师",
        inviter: "王老师",
        deadline: "2099-01-01T00:00:00Z",
        closed: false,
        targeted: false,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    if (path === "/tasks/task-1/share")
      return json(200, {
        taskId: "task-1",
        title: "扫码分享任务",
        creator: "林老师",
        deadline: "2099-01-01T00:00:00Z",
        closed: false,
        targeted: false,
        privateInvitation: {
          id: "priv-scan",
          expiresAt: "2099-01-02T00:00:00Z",
        },
        shareActive: true,
      });
    if (path === "/invitations/priv-scan/private-activity")
      return json(200, {
        activityId: "activity-scan",
        expiresAt: "2099-01-01T01:00:00Z",
      });
    if (path === "/tasks/task-closed/share")
      return json(200, {
        taskId: "task-closed",
        title: "关闭任务",
        creator: "林老师",
        deadline: null,
        closed: true,
        targeted: false,
        privateInvitation: null,
        shareActive: false,
      });
    if (path === "/tasks/task-targeted/share")
      return json(200, {
        taskId: "task-targeted",
        title: "针对性练习",
        creator: "林老师",
        deadline: null,
        closed: false,
        targeted: true,
        privateInvitation: null,
        shareActive: false,
      });
    return json(404, { code: "NOT_FOUND" });
  });
  session.setToken("token-share");
  const scanned = await getPage("share");
  await callPage(scanned, "onLoad", { scene: "scene-1" });
  await callPage(scanned, "onShow");
  await waitUntil(
    "扫码分享页",
    () => scanned.data.state === "ready" && scanned.data.shareReady === true,
  );
  expect(scanned.data).toMatchObject({
    task: "task-1",
    taskTitle: "扫码分享任务",
    taskCreator: "林老师",
    invitationId: "priv-scan",
  });
  expect(wx.state.sharedMenuCalls.at(-1)).toMatchObject({
    isPrivateMessage: true,
    activityId: "activity-scan",
  });
  expect(requests).toEqual([
    "GET /shares/scene-1",
    "GET /tasks/task-1/share",
    "POST /invitations/priv-scan/private-activity",
  ]);
  expect(shareFor(scanned, "").path).toBe(
    "/pages/invitation/index?id=priv-scan",
  );

  const closed = await getPage("share");
  await callPage(closed, "onLoad", { task: "task-closed" });
  await callPage(closed, "onShow");
  await waitUntil("关闭任务分享页", () => closed.data.state === "ready");
  expect(closed.data).toMatchObject({
    closed: true,
    shareReady: false,
  });
  expect(shareFor(closed, "").path).toBe("/pages/index/index");

  const targeted = await getPage("share");
  await callPage(targeted, "onLoad", { task: "task-targeted" });
  await callPage(targeted, "onShow");
  await waitUntil("针对性分享页", () => targeted.data.state === "ready");
  expect(targeted.data).toMatchObject({
    targeted: true,
    shareReady: false,
  });
  expect(shareFor(targeted, "").path).toBe("/pages/index/index");
  expect(
    requests.filter(
      (entry) =>
        entry.includes("private-share") ||
        entry.includes("open-invitation") ||
        entry.includes("private-activity"),
    ),
  ).toEqual(["POST /invitations/priv-scan/private-activity"]);
});

test("share page without a task shows a dead-end-free error", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const missing = await getPage("share");
  await callPage(missing, "onLoad", {});
  expect(missing.data.state).toBe("failed");
  expect(missing.data.canRetry).toBe(false);
  expect(missing.data.errorText).toContain("任务信息");
  await callPage(missing, "openTasks");
  expect(wx.switchTabs).toContain("/pages/index/index");
});

// ---------- Device login page ----------

test("device login page shows the six-digit code and only submits explicit decisions", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const decisions: unknown[] = [];
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /sessions/device/req-1": () =>
        json(200, {
          client: "web",
          expiresAt: "2099-01-01T00:00:00Z",
        }),
      "POST /sessions/device/req-1/decision": (req) => {
        decisions.push(req.body);
        return json(200, { ok: true });
      },
    }),
  );
  session.setToken("token-a");
  const page = await getPage("deviceLogin");
  await callPage(page, "onLoad", { scene: "req-1" });
  await callPage(page, "onShow");
  await waitUntil("设备请求加载", () => page.data.state === "ready");
  expect(page.data).not.toHaveProperty("code");
  expect(page.data.clientText).toBe("网页端");

  expect(decisions).toEqual([]);
  await callPage(page, "approve");
  await waitUntil("同意登录完成", () => page.data.state === "done");
  expect(page.data.decision).toBe("approve");
  expect(decisions).toEqual([{ decision: "approve" }]);

  const rejectPage = await getPage("deviceLogin");
  await callPage(rejectPage, "onLoad", { requestId: "req-1" });
  await callPage(rejectPage, "onShow");
  await waitUntil("设备请求加载", () => rejectPage.data.state === "ready");
  await callPage(rejectPage, "reject");
  await waitUntil("拒绝登录完成", () => rejectPage.data.state === "done");
  expect(rejectPage.data.decision).toBe("reject");
  expect(decisions[1]).toEqual({ decision: "reject" });
  await callPage(rejectPage, "openTasks");
  expect(wx.switchTabs).toContain("/pages/index/index");
});

test("device login page requires login, never auto approves and keeps retryable failures", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let loginFails = true;
  let decisionCalls = 0;
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat") {
      return loginFails
        ? json(503, { code: "PROVIDER_UNAVAILABLE" })
        : json(200, { id: "u1", token: "token-login" });
    }
    if (req.token !== "token-login") return unauthorized();
    if (path === "/sessions/device/req-1")
      return json(200, {
        client: "electron",
        expiresAt: "2099-01-01T00:00:00Z",
      });
    if (path === "/sessions/device/req-1/decision") {
      decisionCalls += 1;
      return json(200, { ok: true });
    }
    return json(404, { code: "NOT_FOUND" });
  });
  const page = await getPage("deviceLogin");
  await callPage(page, "onLoad", { id: "req-1" });
  await callPage(page, "onShow");
  expect(page.data.state).toBe("login");
  expect(page.data).not.toHaveProperty("code");
  expect(decisionCalls).toBe(0);
  await callPage(page, "loginAndReload");
  expect(page.data.state).toBe("login");
  expect(page.data.errorText).toContain("稍后重试");
  loginFails = false;
  await callPage(page, "loginAndReload");
  await waitUntil("登录后加载设备请求", () => page.data.state === "ready");
  expect(page.data.clientText).toBe("桌面端");
  expect(page.data).not.toHaveProperty("code");
  expect(decisionCalls).toBe(0);
});

test("device login page explains missing, expired and forbidden requests without falling back", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let mode: "expired" | "forbidden" | "provider" | "ok" = "expired";
  let decideMode: "forbidden" | "provider" | "ok" = "forbidden";
  let decisions = 0;
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /sessions/device/req-1": () => {
        if (mode === "expired") return json(410, { code: "UNAVAILABLE" });
        if (mode === "forbidden") return json(403, { code: "FORBIDDEN" });
        return json(200, {
          client: "web",
          expiresAt: "2099-01-01T00:00:00Z",
        });
      },
      "POST /sessions/device/req-1/decision": () => {
        decisions += 1;
        if (decideMode === "forbidden") return json(403, { code: "FORBIDDEN" });
        if (decideMode === "provider")
          return json(503, { code: "PROVIDER_UNAVAILABLE" });
        return json(200, { ok: true });
      },
    }),
  );
  session.setToken("token-a");
  const missing = await getPage("deviceLogin");
  await callPage(missing, "onLoad", {});
  expect(missing.data.state).toBe("failed");
  expect(missing.data.canRetry).toBe(false);
  expect(missing.data.errorText).toContain("链接不完整");

  const expired = await getPage("deviceLogin");
  await callPage(expired, "onLoad", { scene: "req-1" });
  await callPage(expired, "onShow");
  await waitUntil("过期设备请求", () => expired.data.state === "failed");
  expect(expired.data.failedTitle).toBe("电脑登录请求已失效");
  expect(expired.data.canRetry).toBe(false);
  expect(expired.data.failedHint).toContain("重新发起");

  mode = "forbidden";
  const forbiddenPage = await getPage("deviceLogin");
  await callPage(forbiddenPage, "onLoad", { scene: "req-1" });
  await callPage(forbiddenPage, "onShow");
  await waitUntil("无权设备请求", () => forbiddenPage.data.state === "failed");
  expect(forbiddenPage.data.canRetry).toBe(false);

  mode = "ok";
  const page = await getPage("deviceLogin");
  await callPage(page, "onLoad", { scene: "req-1" });
  await callPage(page, "onShow");
  await waitUntil("设备请求加载", () => page.data.state === "ready");
  await callPage(page, "approve");
  await waitUntil("决定失败", () => page.data.state === "failed");
  expect(page.data.failedTitle).toBe("无法确认电脑登录");
  expect(page.data.canRetry).toBe(false);

  decideMode = "provider";
  const retryPage = await getPage("deviceLogin");
  await callPage(retryPage, "onLoad", { scene: "req-1" });
  await callPage(retryPage, "onShow");
  await waitUntil("设备请求加载", () => retryPage.data.state === "ready");
  await callPage(retryPage, "approve");
  expect(retryPage.data.state).toBe("ready");
  expect(retryPage.data.errorText).toContain("暂时不可用");
  decideMode = "ok";
  await callPage(retryPage, "approve");
  await waitUntil("重试同意完成", () => retryPage.data.state === "done");
  expect(decisions).toBeGreaterThanOrEqual(2);
});

test("device login discards stale inspect responses after identity changes", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let release!: (res: RawResponse) => void;
  const pending = new Promise<RawResponse>((resolve) => {
    release = resolve;
  });
  let started = false;
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/sessions/device/req-1") {
      started = true;
      return pending;
    }
    return json(404, { code: "NOT_FOUND" });
  });
  session.setToken("token-a");
  const page = await getPage("deviceLogin");
  await callPage(page, "onLoad", { scene: "req-1" });
  const loading = callPage(page, "load");
  await waitUntil("等待设备请求", () => started);
  await callPage(page, "enterLogin");
  release(
    json(200, {
      client: "web",
      expiresAt: "2099-01-01T00:00:00Z",
    }),
  );
  await loading;
  expect(page.data.state).toBe("login");
  expect(page.data).not.toHaveProperty("code");
});

// ---------- Static product and hygiene checks ----------

test("app config declares exactly three native tabs and keeps the notice landing route", () => {
  const app = JSON.parse(
    readFileSync(
      new URL("../apps/miniprogram/miniprogram/app.json", import.meta.url),
      "utf8",
    ),
  ) as {
    pages: string[];
    tabBar: {
      list: Array<{
        pagePath: string;
        text: string;
        iconPath: string;
        selectedIconPath: string;
      }>;
    };
  };
  expect(app.pages[0]).toBe("pages/index/index");
  expect(app.tabBar.list.map((item) => item.text)).toEqual([
    "任务",
    "通知",
    "我的",
  ]);
  expect(app.tabBar.list.map((item) => item.pagePath)).toEqual([
    "pages/index/index",
    "pages/notifications/index",
    "pages/me/index",
  ]);
  expect(app.tabBar.list.some((item) => item.text.includes("文书"))).toBe(
    false,
  );
  for (const item of app.tabBar.list) {
    expect(app.pages).toContain(item.pagePath);
    expect(
      existsSync(
        join(
          new URL("../apps/miniprogram/miniprogram/", import.meta.url).pathname,
          item.iconPath,
        ),
      ),
    ).toBe(true);
    expect(
      existsSync(
        join(
          new URL("../apps/miniprogram/miniprogram/", import.meta.url).pathname,
          item.selectedIconPath,
        ),
      ),
    ).toBe(true);
  }
  for (const page of app.pages) {
    const dir = join(
      new URL("../apps/miniprogram/miniprogram/", import.meta.url).pathname,
      page.replace(/\/index$/, ""),
    );
    expect(existsSync(join(dir, "index.wxml"))).toBe(true);
    expect(existsSync(join(dir, "index.json"))).toBe(true);
  }
});

test("every page declares the TDesign components it uses in WXML", () => {
  const pagesDir = new URL(
    "../apps/miniprogram/miniprogram/pages/",
    import.meta.url,
  ).pathname;
  for (const page of readdirSync(pagesDir)) {
    const wxml = readFileSync(join(pagesDir, page, "index.wxml"), "utf8");
    const json = JSON.parse(
      readFileSync(join(pagesDir, page, "index.json"), "utf8"),
    ) as { usingComponents?: Record<string, string> };
    const used = new Set(
      [...wxml.matchAll(/<(t-[a-z0-9-]+)/g)].map((match) => match[1]!),
    );
    const declared = new Set(Object.keys(json.usingComponents ?? {}));
    for (const component of used) {
      expect(
        declared.has(component),
        page + " missing component " + component,
      ).toBe(true);
    }
  }
});

test("user-visible WXML never renders internal ids, tokens or engineering wording", () => {
  const pagesDir = new URL(
    "../apps/miniprogram/miniprogram/pages/",
    import.meta.url,
  ).pathname;
  const forbidden = [
    /\b(taskId|assignmentId|documentId|taskDocumentId|versionId|submittedVersionId|creatorId|inviterId|actorId|requestId|pollToken|sessionId)\b/,
    /\.id\b/,
    /服务端/,
    /内部 ID/,
    /演示账号/,
    /总偏好/,
    /模板/,
    /UUID/,
  ];
  for (const page of readdirSync(pagesDir)) {
    const wxml = readFileSync(join(pagesDir, page, "index.wxml"), "utf8");
    const textOnly = wxml
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<[^>]+>/g, " ");
    for (const pattern of forbidden) {
      expect(
        pattern.test(textOnly),
        page + " visible text matches " + pattern,
      ).toBe(false);
    }
    expect(textOnly).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
  }
});

test("pages avoid in-miniprogram document editing or submission controls", () => {
  const pagesDir = new URL(
    "../apps/miniprogram/miniprogram/pages/",
    import.meta.url,
  ).pathname;
  for (const page of readdirSync(pagesDir)) {
    const wxml = readFileSync(join(pagesDir, page, "index.wxml"), "utf8");
    const textOnly = wxml
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<[^>]+>/g, " ");
    expect(textOnly).not.toMatch(
      /新建命题|标注编辑|提交成果|保存版本|裁定结果/,
    );
  }
});

// ---------- Hardening additions ----------

test("created task summary counts distinct people and full completion without fake zeros", () => {
  const task = taskFixture({ created: true, canManage: true, teaching: true });
  const other = "std" + "ent-b";
  const progress = [
    progressFixture({
      id: "item-1",
      assigned: 2,
      submitted: 1,
      participants: [
        participantRow({ actor: "student-a", submittedVersionId: "v1" }),
        participantRow({ actor: other, submittedVersionId: null }),
      ],
    }),
    progressFixture({
      id: "item-2",
      assigned: 2,
      submitted: 1,
      participants: [
        participantRow({ actor: "student-a", submittedVersionId: null }),
        participantRow({ actor: other, submittedVersionId: "v2" }),
      ],
    }),
  ];
  const participants = [
    participantFixture({ actor: "student-a", invitation: "inv-1" }),
    participantFixture({ actor: "student-a", invitation: "inv-2" }),
    participantFixture({
      actor: other,
      invitation: "inv-3",
      display: "赵同学",
    }),
    participantFixture({
      actor: "reviewer-1",
      invitation: "inv-4",
      role: "reviewer",
      display: "裁定者",
      annotator: false,
      reviewer: true,
      taskReviewer: true,
      roles: ["reviewer"],
    }),
  ];
  const view = describeCreatorTask(task, progress, participants, Date.now());
  expect(view.completionText).toBe("完成 0/2 人");
  expect(view.participants).toHaveLength(3);
  const allSubmitted = progress.map((item) => ({
    ...item,
    participants: item.participants.map((row) => ({
      ...row,
      submittedVersionId: "v-done",
    })),
  }));
  expect(
    describeCreatorTask(task, allSubmitted, participants, Date.now())
      .completionText,
  ).toBe("完成 2/2 人");
  expect(
    describeCreatorTask(task, progress, participants, Date.now(), "读取失败")
      .completionText,
  ).toBe("");
  expect(
    describeCreatorTask(task, [], participants, Date.now()).completionText,
  ).toBe("待分派");
});

test("only an unidentified WeChat account can confirm a native avatar and nickname once", async ({
  onTestFinished,
}) => {
  const wx = stubWx(onTestFinished);
  const bodies: unknown[] = [];
  const profile = {
    id: "internal-user",
    displayName: "微信用户",
    avatar: null as string | null,
  };
  usePageClient(
    onTestFinished,
    pageHandler({
      "GET /me": () => json(200, profile),
      "POST /me/profile": (req) => {
        bodies.push(req.body);
        const body = req.body as {
          displayName?: string;
          avatar?: string | null;
        };
        if (body.displayName !== undefined)
          profile.displayName = body.displayName;
        if (body.avatar !== undefined) profile.avatar = body.avatar;
        return json(200, profile);
      },
      "GET /notifications": () => json(200, []),
    }),
  );
  session.setToken("token-me");
  const page = await getPage("me");
  await callPage(page, "onShow");
  await waitUntil("我的页资料加载", () => page.data.state === "ready");
  expect(page.data.displayName).toBe("微信用户");
  expect(page.data.needsIdentity).toBe(true);
  const choose = () =>
    callPage(page, "acceptWechatAvatar", {
      detail: { avatarUrl: "wxfile://avatar.png" },
    });
  await callPage(page, "onNameInput", { detail: { value: "林同学" } });
  wx.state.avatarType = "gif";
  await choose();
  await waitUntil("头像类型校验", () => Boolean(page.data.profileError));
  expect(page.data.profileError).toContain("PNG、JPEG 或 WebP");
  wx.state.avatarType = "png";
  wx.state.avatarBytes = new Uint8Array(256 * 1024 + 1).buffer;
  await choose();
  await waitUntil("头像大小校验", () =>
    String(page.data.profileError).includes("256 KB"),
  );
  wx.state.avatarBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
  await choose();
  await waitUntil("头像预览", () =>
    String(page.data.editAvatar).startsWith("data:image/png;base64,"),
  );
  await callPage(page, "confirmIdentity");
  await waitUntil("保存头像", () => page.data.needsIdentity === false);
  expect(String((bodies.at(-1) as { avatar?: string }).avatar)).toMatch(
    /^data:image\/png;base64,/,
  );
  expect(String(page.data.avatar)).toMatch(/^data:image\/png;base64,/);
  expect(page.data.displayName).toBe("林同学");
  await callPage(page, "confirmIdentity");
  expect(bodies).toHaveLength(1);
  expect(page.startEdit).toBeUndefined();
  expect(page.removeAvatar).toBeUndefined();
  await callPage(page, "openAbout");
  expect(wx.navigations).toContain("/pages/about/index");
});

test("about page centralizes agreements and subpages do not repeat protocol footers", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const page = await getPage("about");
  await callPage(page, "onLoad", { section: "privacy" });
  expect(page.data.title).toBe("隐私政策");
  expect(JSON.stringify(page.data.blocks)).toContain("头像与显示名称");
  await callPage(page, "switchDoc", tapEvent({ section: "terms" }));
  expect(page.data.title).toBe("用户协议");
  const miniRoot = new URL("../apps/miniprogram/miniprogram/", import.meta.url);
  const meWxml = readFileSync(new URL("pages/me/index.wxml", miniRoot), "utf8");
  expect(meWxml).not.toContain("隐私政策");
  expect(meWxml).not.toContain("用户协议");
  expect(meWxml).not.toContain("me-footer");
  const aboutWxml = readFileSync(
    new URL("pages/about/index.wxml", miniRoot),
    "utf8",
  );
  expect(aboutWxml).toContain("隐私政策");
  expect(aboutWxml).toContain("用户协议");
  const appJson = JSON.parse(
    readFileSync(new URL("app.json", miniRoot), "utf8"),
  );
  expect(appJson.tabBar.list.map((tab: { text: string }) => tab.text)).toEqual([
    "任务",
    "通知",
    "我的",
  ]);
  expect(Object.keys(appJson)).toContain("tabBar");
  const appScss = readFileSync(new URL("app.scss", miniRoot), "utf8");
  expect(appScss).toContain("env(safe-area-inset-bottom)");
});

test("release date belongs to the installed WeChat version only", async () => {
  const { releaseLabel } =
    await import("../apps/miniprogram/miniprogram/services/release");
  const records = { "1.1.0": "2026-12-27T08:10:00+08:00" };
  expect(releaseLabel("1.1.0", records)).toBe(
    "上线时间 2026-12-27 08:10（北京时间）",
  );
  expect(releaseLabel("1.0.0", records)).toBe("");
  expect(releaseLabel("1.1.0", "offline")).toBe("");
});

test("task page delegates sharing to the private share page instead of native open cards", () => {
  const taskWxml = readFileSync(
    new URL(
      "../apps/miniprogram/miniprogram/pages/task/index.wxml",
      import.meta.url,
    ),
    "utf8",
  );
  expect(taskWxml).not.toContain('open-type="share"');
  expect(taskWxml).not.toContain("分享设置");
  const shareWxml = readFileSync(
    new URL(
      "../apps/miniprogram/miniprogram/pages/share/index.wxml",
      import.meta.url,
    ),
    "utf8",
  );
  expect(shareWxml).toContain('open-type="share"');
});

test("mini program uses unified workbench terminology and purposeful theme colors", () => {
  const miniRoot = new URL("../apps/miniprogram/miniprogram/", import.meta.url);
  expect(stageText("cut")).toBe("命题划分");
  expect(stageStageText("cut")).toBe("命题划分阶段");
  expect(noticeKindText("aligned")).toBe("命题划分已确认");
  expect(describeError(new ApiError("VERSION_CONFLICT"))).toBe(
    "内容已发生变化，请重试。",
  );
  const appScss = readFileSync(new URL("app.scss", miniRoot), "utf8");
  expect(appScss).toContain("--arg-accent: #2d4a77;");
  expect(appScss).toContain("--td-button-primary-bg-color: #2d4a77;");
  expect(appScss).toContain("--td-button-primary-color: #ffffff;");
  const accentIcon = readFileSync(
    new URL("assets/icons/calendar-accent.svg", miniRoot),
    "utf8",
  );
  expect(accentIcon).toContain('stroke="#2d4a77"');
  for (const page of ["tasks", "task", "invitation"]) {
    const wxml = readFileSync(
      new URL(
        page === "tasks"
          ? "pages/index/index.wxml"
          : `pages/${page}/index.wxml`,
        miniRoot,
      ),
      "utf8",
    );
    expect(wxml).not.toContain("关联文书");
    expect(wxml).not.toContain("切割");
    expect(wxml).not.toContain("刷新状态");
    if (page === "tasks") continue;
    expect(wxml).toContain("任务文书");
  }
});
