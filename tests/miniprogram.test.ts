import { once } from "node:events";
import { expect, test } from "vitest";
import { createMock } from "../scripts/mock.mts";
import {
  type Assignment,
  type Invitation,
  type PendingInvitation,
  acceptWithRecheck,
  createPrivateActivity,
  currentUser,
  listAssignments,
  listMyTasks,
  listNotifications,
  listPendingInvitations,
  listShareableInvitations,
  markNoticeRead,
  openAssignment,
  openNotice,
  previewInvitation,
  readSubscription,
  readSubscriptionConfig,
  updateSubscription,
} from "../apps/miniprogram/miniprogram/services/api";
import {
  loginWithWechat,
  logout,
} from "../apps/miniprogram/miniprogram/services/auth";
import {
  ApiError,
  type Client,
  callApi,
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
  actionsText,
  deadlineText,
  describeAssignmentChoice,
  describeAssignmentItem,
  describeDeviceError,
  describeError,
  describeInvitationFailure,
  describeInvitationItem,
  describeLoginError,
  describeManagedTasks,
  describeNotice,
  describeNoticeError,
  describePrivateShareCleanupError,
  describePrivateShareError,
  describeProgress,
  describeShareListError,
  describeShareableInvitation,
  describeTask,
  describeWaitingTask,
  describeWaitingTasks,
  deviceClientText,
  formatTime,
  identityText,
  invitationHint,
  isExpiredAt,
  isNoticeGone,
  noticeKindText,
  unreadCount,
} from "../apps/miniprogram/miniprogram/services/view";

type MockOptions = Parameters<typeof createMock>[0];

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

function invitationFixture(overrides: Partial<Invitation> = {}): Invitation {
  return {
    taskId: "t1",
    title: "劳务合同案练习",
    creatorId: "teacher",
    creator: "teacher",
    inviter: "teacher",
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
    id: "demo",
    item: "td1",
    task: "t1",
    title: "劳务合同案练习",
    creatorId: "teacher",
    inviter: "teacher",
    role: "annotator",
    restricted: false,
    expiresAt: "2099-01-01T00:00:00Z",
    ...overrides,
  };
}

function assignmentFixture(overrides: Partial<Assignment> = {}): Assignment {
  return {
    taskId: "t1",
    title: "劳务合同案练习",
    creatorId: "teacher",
    creator: "teacher",
    inviter: "teacher",
    role: "annotator",
    deadline: null,
    stage: "annotation",
    closed: false,
    id: "a1",
    documentId: "doc-labor",
    taskDocumentId: "td1",
    versionId: "ver-07",
    submittedVersionId: null,
    epoch: 0,
    actions: { save: true, submit: true, compare: false, decide: false },
    ...overrides,
  };
}

test("miniprogram client maps contract errors and network failures", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);

  await expect(
    previewInvitation(mockClient(url, null), "demo"),
  ).rejects.toMatchObject({ code: "UNAUTHENTICATED", status: 401 });
  await expect(
    previewInvitation(mockClient(url, "other"), "demo"),
  ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
  const expired = await acceptWithRecheck(mockClient(url), "expired");
  expect(expired.kind).toBe("rejected");
  const expiredError = expired.kind === "rejected" ? expired.error : null;
  expect(expiredError).toMatchObject({ code: "UNAVAILABLE", status: 410 });
  expect(describeError(expiredError)).toContain("失效");

  const closed = await acceptWithRecheck(mockClient(url), "closed");
  expect(closed).toMatchObject({
    kind: "rejected",
    error: { code: "CLOSED", status: 409 },
  });
  const closedError = closed.kind === "rejected" ? closed.error : null;
  expect(describeError(closedError)).toBe("该文书已关闭，当前无法接受邀请。");

  const futureCode = mockClient(
    url,
    "demo-student",
    (transport) => async (req) => {
      if (req.method === "GET" && req.url.endsWith("/me")) {
        return { status: 409, body: { code: "FUTURE_CODE" } };
      }
      return transport(req);
    },
  );
  await expect(callApi(futureCode, "GET", "/me")).rejects.toMatchObject({
    code: "UNKNOWN",
    status: 409,
  });
  expect(describeError(new ApiError("UNKNOWN"))).not.toContain("关闭");

  const offline = mockClient(url, "demo-student", () => async () => {
    throw Error("socket hang up");
  });
  await expect(callApi(offline, "GET", "/assignments")).rejects.toMatchObject({
    code: "NETWORK",
  });
  const broken = mockClient(url, "demo-student", (transport) => async (req) => {
    const res = await transport(req);
    return res.status === 200 ? { status: 502, body: "<html>" } : res;
  });
  await expect(callApi(broken, "GET", "/assignments")).rejects.toMatchObject({
    code: "UNKNOWN",
    status: 502,
  });
});

test("accepting twice yields one assignment and a lost response is rechecked", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  const client = mockClient(url);
  expect(await previewInvitation(client, "demo")).toMatchObject({
    status: "pending",
    title: "劳务合同案练习",
    inviter: "teacher",
    creator: "teacher",
    role: "annotator",
    stage: "annotation",
    deadline: null,
    closed: false,
    allocation: "pending",
    assignments: [],
    canAccept: true,
    restricted: false,
  });
  expect((await listAssignments(client)).map((item) => item.id)).toEqual([]);
  expect(await listPendingInvitations(client)).toEqual([
    {
      id: "demo",
      item: "td1",
      task: "t1",
      title: "劳务合同案练习",
      creatorId: "teacher",
      inviter: "teacher",
      role: "annotator",
      restricted: false,
      expiresAt: "2099-01-01T00:00:00Z",
    },
  ]);

  let dropNext = true;
  const seen: string[] = [];
  const lossy = mockClient(url, "demo-student", (transport) => async (req) => {
    seen.push(req.method + " " + new URL(req.url).pathname);
    const res = await transport(req);
    if (req.method === "POST" && dropNext) {
      dropNext = false;
      throw Error("response lost");
    }
    return res;
  });
  let rechecks = 0;
  const lost = await acceptWithRecheck(lossy, "demo", () => {
    rechecks++;
  });
  expect(lost).toMatchObject({
    kind: "accepted",
    recovered: true,
    invitation: {
      status: "accepted",
      allocation: "assigned",
      canAccept: false,
      assignments: [
        { id: "a1", taskId: "t1", taskDocumentId: "td1", versionId: "ver-07" },
      ],
    },
  });
  expect(rechecks).toBe(1);
  expect(seen).toEqual([
    "POST /invitations/demo/accept",
    "GET /invitations/demo",
  ]);

  const [again, again2] = await Promise.all([
    acceptWithRecheck(client, "demo"),
    acceptWithRecheck(client, "demo"),
  ]);
  expect(again).toMatchObject({
    kind: "accepted",
    recovered: false,
    invitation: {
      status: "accepted",
      allocation: "assigned",
      assignments: [{ id: "a1", taskId: "t1", versionId: "ver-07" }],
    },
  });
  expect(again2).toEqual(again);
  expect((await listAssignments(client)).map((item) => item.id)).toEqual([
    "a1",
  ]);
  expect(await previewInvitation(client, "demo")).toMatchObject({
    status: "accepted",
    allocation: "assigned",
    assignments: [{ id: "a1" }],
  });
  expect(await listPendingInvitations(client)).toEqual([]);
  expect(await listMyTasks(client)).toEqual([
    expect.objectContaining({ id: "t1", participating: true }),
  ]);
});

test("acceptance checks identity and freshness before applying a success", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  let token = "demo-student";
  const switching: Client = {
    baseUrl: url,
    getToken: () => token,
    transport: async (req) => {
      const res = await nodeTransport()(req);
      if (
        req.method === "POST" &&
        new URL(req.url).pathname === "/invitations/demo/accept"
      ) {
        token = "other";
      }
      return res;
    },
  };
  const switched = await acceptWithRecheck(switching, "demo");
  expect(switched).toMatchObject({
    kind: "rejected",
    error: { code: "UNAUTHENTICATED" },
  });

  const stale = await acceptWithRecheck(
    mockClient(url, "demo-student"),
    "demo",
    undefined,
    () => false,
  );
  expect(stale).toMatchObject({
    kind: "rejected",
    error: { code: "UNKNOWN" },
  });
});

test("a transient failure without a server write stays rejected", async () => {
  const offline: Client = {
    baseUrl: "http://127.0.0.1:1",
    getToken: () => "demo-student",
    transport: async () => {
      throw Error("offline");
    },
  };
  const result = await acceptWithRecheck(offline, "demo");
  expect(result).toEqual({
    kind: "rejected",
    error: expect.objectContaining({ code: "NETWORK" }),
  });
  expect(result.kind === "rejected" && result.error).toBeInstanceOf(ApiError);
});

test("waiting, multi-choice and closed invitations follow allocation and canAccept", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  const client = mockClient(url);

  const waiting = await acceptWithRecheck(client, "group");
  if (waiting.kind !== "accepted") throw Error("group accept failed");
  expect(waiting.invitation).toMatchObject({
    taskId: "t2",
    stage: "task",
    status: "accepted",
    allocation: "waiting",
    canAccept: false,
    assignments: [],
  });
  expect(describeTask(waiting.invitation)).toEqual({
    title: "劳务合同案练习",
    statusText: "待分派",
    statusTheme: "warning",
    inviter: "teacher",
    creator: "teacher",
    role: "标注者",
    stage: "任务级",
    deadline: "未设置（由发起人手动结束）",
    closed: false,
    waiting: true,
    canAccept: false,
    restricted: false,
  });
  expect(invitationHint(describeTask(waiting.invitation))).toContain("待分派");
  expect(await listAssignments(client)).toEqual([]);
  expect(await listMyTasks(client)).toEqual([
    expect.objectContaining({ id: "t2", participating: true }),
  ]);
  expect((await listPendingInvitations(client)).map((item) => item.id)).toEqual(
    ["demo"],
  );

  const multi = await acceptWithRecheck(client, "multi");
  if (multi.kind !== "accepted") throw Error("multi accept failed");
  expect(multi.invitation).toMatchObject({
    taskId: "t3",
    stage: "task",
    status: "accepted",
    allocation: "assigned",
    canAccept: false,
  });
  expect(multi.invitation.assignments.map((item) => item.id)).toEqual([
    "b1",
    "b2",
  ]);
  expect(multi.invitation.assignments.map(describeAssignmentChoice)).toEqual([
    { id: "b1", label: "文书 part0 · 分派 b1" },
    { id: "b2", label: "文书 part1 · 分派 b2" },
  ]);
  expect((await listAssignments(client)).map((item) => item.id)).toEqual([
    "b1",
    "b2",
  ]);
  expect((await listMyTasks(client)).map((task) => task.id)).toEqual([
    "t2",
    "t3",
  ]);
  const opened = await openAssignment(client, "b2");
  expect(opened.assignment).toMatchObject({
    id: "b2",
    taskId: "t3",
    taskDocumentId: "part1",
  });
  expect(await previewInvitation(client, "multi")).toEqual(multi.invitation);

  await expect(previewInvitation(client, "closed")).resolves.toMatchObject({
    closed: true,
    status: "pending",
    allocation: "pending",
    canAccept: false,
    assignments: [],
  });
  const closed = await previewInvitation(client, "closed");
  expect(describeTask(closed)).toMatchObject({
    statusText: "已关闭",
    statusTheme: "warning",
    waiting: false,
    canAccept: false,
    closed: true,
  });
  expect(invitationHint(describeTask(closed))).toBe(
    "该文书已关闭，当前无法接受邀请。",
  );
});

test("restricted invitations show verification guidance and keep the entry when verification is unavailable", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  const client = mockClient(url);
  expect(await previewInvitation(client, "restricted")).toMatchObject({
    restricted: true,
    status: "pending",
    allocation: "pending",
    canAccept: true,
    assignments: [],
  });
  const restricted = await previewInvitation(client, "restricted");
  expect(invitationHint(describeTask(restricted))).toContain("身份核验");

  const seen: string[] = [];
  const recording = mockClient(
    url,
    "demo-student",
    (transport) => async (req) => {
      seen.push(req.method + " " + new URL(req.url).pathname);
      return transport(req);
    },
  );
  const result = await acceptWithRecheck(recording, "restricted");
  expect(result).toMatchObject({
    kind: "rejected",
    error: { code: "PROVIDER_UNAVAILABLE", status: 503 },
  });
  expect(seen).toEqual([
    "POST /invitations/restricted/accept",
    "GET /invitations/restricted",
  ]);
  const error = result.kind === "rejected" ? result.error : null;
  expect(describeError(error)).toContain("身份核验");
  expect(describeError(error)).toContain("保留");
  expect(await previewInvitation(client, "restricted")).toMatchObject({
    status: "pending",
    canAccept: true,
  });
});

test("identity, invitation and progress views use the new contract fields", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  const client = mockClient(url);
  const me = await currentUser(client);
  expect(me).toEqual({ id: "demo-student", displayName: "学生" });
  expect(identityText({ id: "student", displayName: "student" }, false)).toBe(
    "student",
  );
  expect(identityText(me, true)).toBe(
    "学生（demo-student） · 本机模拟身份，不是正式登录",
  );
  expect(identityText(me, false)).toBe("学生（demo-student）");

  const invitation = await previewInvitation(client, "demo");
  expect(describeTask(invitation)).toEqual({
    title: "劳务合同案练习",
    statusText: "待确认",
    statusTheme: "default",
    inviter: "teacher",
    creator: "teacher",
    role: "标注者",
    stage: "标注",
    deadline: "未设置（由发起人手动结束）",
    closed: false,
    waiting: false,
    canAccept: true,
    restricted: false,
  });
  expect(invitationHint(describeTask(invitation))).toBe("");
  expect(describeInvitationItem(pendingFixture(), invitation)).toEqual({
    id: "demo",
    title: "劳务合同案练习",
    description: "标注者 · 标注 · 邀请方 teacher",
  });
  expect(
    describeInvitationItem(
      pendingFixture({ restricted: true }),
      invitationFixture({ restricted: true }),
    ),
  ).toEqual({
    id: "demo",
    title: "劳务合同案练习",
    description: "标注者 · 标注 · 邀请方 teacher · 需身份核验",
  });
  expect(
    describeInvitationFailure(
      pendingFixture({
        id: "gone",
        item: null,
        task: "t9",
        title: "已撤销的任务",
      }),
      new ApiError("UNAVAILABLE"),
    ),
  ).toEqual({
    id: "gone",
    title: "已撤销的任务",
    description:
      "标注者 · 邀请方 teacher · 暂时无法读取这份邀请：这份邀请已失效，无法接受。",
  });
  expect(
    describeInvitationFailure(
      pendingFixture({ id: "gone2", task: "t9", title: "", restricted: true }),
      new ApiError("PROVIDER_UNAVAILABLE"),
    ),
  ).toEqual({
    id: "gone2",
    title: "任务 t9",
    description:
      "标注者 · 邀请方 teacher · 需身份核验 · 暂时无法读取这份邀请：身份核验暂时不可用，请稍后重新核验，邀请入口会保留。",
  });
  expect(
    invitationHint(
      describeTask(invitationFixture({ canAccept: false, restricted: true })),
    ),
  ).toContain("身份核验");
  expect(
    invitationHint(
      describeTask(invitationFixture({ canAccept: true, restricted: true })),
    ),
  ).toContain("身份核验");
  expect(
    invitationHint(describeTask(invitationFixture({ canAccept: false }))),
  ).toContain("暂时无法接受");

  const accepted = await acceptWithRecheck(client, "demo");
  if (accepted.kind !== "accepted") throw Error("accept failed");
  expect(describeTask(accepted.invitation)).toMatchObject({
    statusText: "已接受",
    statusTheme: "success",
    waiting: false,
    canAccept: false,
    inviter: "teacher",
    creator: "teacher",
    role: "标注者",
  });

  const workspace = await openAssignment(client, "a1");
  const progress = describeProgress(workspace);
  expect(progress).toEqual({
    title: "劳务合同案练习",
    inviter: "teacher",
    creator: "teacher",
    role: "标注者",
    stage: "标注",
    deadline: "未设置（由发起人手动结束）",
    closed: false,
    versionId: "ver-07",
    submission: "未提交",
    assignmentId: "a1",
    taskDocumentId: "td1",
    actions: "保存、提交",
    epoch: 0,
    canSubscribeDeadline: false,
  });
  expect(JSON.stringify(progress)).not.toContain("个人");
  expect(describeAssignmentItem(workspace.assignment)).toEqual({
    id: "a1",
    title: "劳务合同案练习",
    description: "标注者 · 标注 · 邀请方 teacher · 分派 a1",
  });

  const closedAssignment: Assignment = {
    ...workspace.assignment,
    id: "a4",
    creator: "coordinator",
    closed: true,
    submittedVersionId: "ver-08",
    actions: { save: false, submit: false, compare: true, decide: false },
  };
  expect(
    describeProgress({
      assignment: closedAssignment,
      document: workspace.document,
    }),
  ).toMatchObject({
    closed: true,
    submission: "已提交（版本 ver-08）",
    actions: "比对",
  });
  expect(describeAssignmentItem(closedAssignment)).toEqual({
    id: "a4",
    title: "劳务合同案练习",
    description:
      "标注者 · 标注 · 邀请方 teacher · 创建者 coordinator · 分派 a4 · 已结束",
  });
  expect(
    actionsText({ save: false, submit: false, compare: false, decide: false }),
  ).toBe("无");
  expect(
    describeWaitingTask({
      id: "t2",
      title: "劳务合同案练习",
      creator: "teacher",
      creatorId: "teacher",
      participating: true,
      canManage: false,
      created: false,
      teaching: false,
      workflow: false,
    }),
  ).toEqual({
    id: "t2",
    title: "劳务合同案练习",
    description: "待分派 · 创建者 teacher · 任务 t2",
  });
  expect(
    describeWaitingTasks(
      [
        {
          id: "t1",
          title: "劳务合同案练习",
          creator: "teacher",
          creatorId: "teacher",
          participating: true,
          canManage: false,
          created: false,
          teaching: false,
          workflow: false,
        },
        {
          id: "t2",
          title: "劳务合同案练习",
          creator: "teacher",
          creatorId: "teacher",
          participating: true,
          canManage: false,
          created: false,
          teaching: false,
          workflow: false,
        },
        {
          id: "t9",
          title: "未参与",
          creator: "teacher",
          creatorId: "teacher",
          participating: false,
          canManage: false,
          created: false,
          teaching: false,
          workflow: false,
        },
      ],
      [workspace.assignment],
    ).map((item) => item.id),
  ).toEqual(["t2"]);

  await callApi(client, "POST", "/assignments/a1/submissions", {
    operationId: "submit7",
    versionId: "ver-07",
  });
  expect(await callApi(client, "GET", "/operations/submit7")).toMatchObject({
    assignmentId: "a1",
    versionId: "ver-07",
  });
  const afterSubmit = describeProgress(await openAssignment(client, "a1"));
  expect(afterSubmit.submission).toBe("已提交（版本 ver-07）");

  expect(deadlineText(null)).toBe("未设置（由发起人手动结束）");
  expect(deadlineText("2026-12-20T10:05:00Z")).toMatch(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
  );
});

test("notifications can be opened, marked read and subscribed", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  const client = mockClient(url);
  expect(await listNotifications(client)).toEqual([]);
  const accepted = await acceptWithRecheck(client, "demo");
  expect(accepted.kind).toBe("accepted");

  const notices = await listNotifications(client);
  expect(notices.map((notice) => notice.id)).toEqual(["n1"]);
  expect(describeNotice(notices[0]!)).toMatchObject({
    id: "n1",
    title: "新任务",
    read: false,
    assignmentId: "a1",
    invitationId: null,
  });
  expect(describeNotice(notices[0]!).description).toMatch(
    /^任务 t1 · \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
  );
  expect(unreadCount(notices)).toBe(1);
  expect(await openNotice(client, "n1")).toEqual(notices[0]);
  await expect(openNotice(client, "missing")).rejects.toMatchObject({
    code: "FORBIDDEN",
    status: 403,
  });
  expect(describeNoticeError(new ApiError("FORBIDDEN", 403))).toContain(
    "已失效",
  );
  expect(isNoticeGone(new ApiError("FORBIDDEN", 403))).toBe(true);
  expect(isNoticeGone(new ApiError("NETWORK"))).toBe(false);
  expect(describeNoticeError(new ApiError("NETWORK"))).toContain("网络");
  expect(noticeKindText("due")).toBe("即将截止");
  expect(noticeKindText("something-new")).toBe("任务更新");

  await markNoticeRead(client, "n1");
  expect(unreadCount(await listNotifications(client))).toBe(0);
  expect(await openNotice(client, "n1")).toMatchObject({ read: true });
  await expect(markNoticeRead(client, "missing")).rejects.toMatchObject({
    code: "FORBIDDEN",
    status: 403,
  });

  expect(await readSubscriptionConfig(client)).toEqual({
    templateId: null,
    field: null,
  });
  expect(await readSubscription(client)).toEqual({ allowed: false });
  await expect(
    readSubscription(mockClient(url, "other")),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await updateSubscription(client, true)).toEqual({ allowed: true });
  expect(await readSubscription(client)).toEqual({ allowed: true });
  expect(await updateSubscription(client, false)).toEqual({ allowed: false });
  expect(await readSubscription(client)).toEqual({ allowed: false });
  await expect(
    updateSubscription(mockClient(url, "other"), true),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("wechat login stores the session token and logout clears it even offline", async ({
  onTestFinished,
}) => {
  const storage = new Map<string, unknown>();
  const globals = globalThis as unknown as { wx?: unknown };
  const previous = globals.wx;
  globals.wx = {
    getStorageSync: (key: string) => storage.get(key) ?? "",
    setStorageSync: (key: string, value: unknown) =>
      void storage.set(key, value),
    removeStorageSync: (key: string) => void storage.delete(key),
    login: (options: { success: (res: { code: string }) => void }) =>
      options.success({ code: "wx-code-123" }),
  };
  onTestFinished(() => {
    globals.wx = previous;
  });

  const calls: Array<{
    method: string;
    path: string;
    token: string | null;
    body: unknown;
  }> = [];
  const authClient: Client = {
    baseUrl: "https://auth.example.invalid",
    getToken: () => session.getToken(),
    transport: async (req) => {
      const path = new URL(req.url).pathname;
      calls.push({
        method: req.method,
        path,
        token: req.token,
        body: req.body,
      });
      if (req.method === "POST" && path === "/sessions/wechat") {
        return { status: 200, body: { token: "tok-1", id: "demo-student" } };
      }
      if (req.method === "POST" && path === "/sessions/logout") {
        return { status: 200, body: { ok: true } };
      }
      return { status: 404, body: { code: "NOT_FOUND" } };
    },
  };

  expect(session.getToken()).toBeNull();
  const result = await loginWithWechat(authClient);
  expect(result).toEqual({ token: "tok-1", id: "demo-student" });
  expect(session.getToken()).toBe("tok-1");
  expect(calls[0]).toMatchObject({
    method: "POST",
    path: "/sessions/wechat",
    token: null,
    body: { code: "wx-code-123" },
  });

  await logout(authClient);
  expect(session.getToken()).toBeNull();
  expect(calls[1]).toMatchObject({
    method: "POST",
    path: "/sessions/logout",
    token: "tok-1",
  });

  session.setToken("tok-2");
  const offline: Client = {
    baseUrl: "http://127.0.0.1:1",
    getToken: () => session.getToken(),
    transport: async () => {
      throw Error("offline");
    },
  };
  await logout(offline);
  expect(session.getToken()).toBeNull();
  expect(describeLoginError(new ApiError("FORBIDDEN"))).toBe(
    "当前微信身份无法登录，请核对微信账号后再试。",
  );
  expect(describeLoginError(new ApiError("FORBIDDEN"))).not.toContain("绑定");
  expect(describeLoginError(new ApiError("PROVIDER_UNAVAILABLE"))).toContain(
    "稍后重试",
  );
  expect(describeLoginError(new ApiError("PROVIDER_UNAVAILABLE"))).toContain(
    "保留",
  );
});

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
  invitation: () =>
    import("../apps/miniprogram/miniprogram/pages/invitation/index.ts"),
  assignments: () =>
    import("../apps/miniprogram/miniprogram/pages/assignments/index.ts"),
  assignment: () =>
    import("../apps/miniprogram/miniprogram/pages/assignment/index.ts"),
  notifications: () =>
    import("../apps/miniprogram/miniprogram/pages/notifications/index.ts"),
  deviceLogin: () =>
    import("../apps/miniprogram/miniprogram/pages/device-login/index.ts"),
  share: () => import("../apps/miniprogram/miniprogram/pages/share/index.ts"),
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

function stubWx(onTestFinished: (fn: () => void) => void) {
  const storage = new Map<string, unknown>();
  const navigations: string[] = [];
  const relaunches: string[] = [];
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
    reLaunch: (options: { url: string }) => {
      relaunches.push(options.url);
    },
    hideShareMenu: () => undefined,
    stopPullDownRefresh: () => undefined,
  };
  onTestFinished(() => {
    globals.wx = previousWx;
  });
  return { storage, navigations, relaunches };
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
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (check()) return;
    await flush();
  }
  throw Error("等待超时：" + label);
}

test("welcome page clears previous account data on logout and ignores stale responses", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let finishLogout!: () => void;
  const loggingOut = new Promise<void>((resolve) => {
    finishLogout = resolve;
  });
  let releasePreview!: (res: RawResponse) => void;
  const previewPending = new Promise<RawResponse>((resolve) => {
    releasePreview = resolve;
  });
  let previewStarted = false;
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/me") {
      return req.token === "token-a"
        ? { status: 200, body: { id: "student-a", displayName: "甲" } }
        : { status: 401, body: { code: "UNAUTHENTICATED" } };
    }
    if (req.method === "GET" && path === "/notifications") {
      return { status: 200, body: [] };
    }
    if (req.method === "GET" && path === "/invitations") {
      return {
        status: 200,
        body: [pendingFixture()],
      };
    }
    if (req.method === "GET" && path === "/invitations/demo") {
      previewStarted = true;
      return previewPending;
    }
    if (req.method === "POST" && path === "/sessions/logout") {
      return loggingOut.then(() => ({ status: 200, body: { ok: true } }));
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-a");
  const page = await getPage("index");
  const refreshing = callPage(page, "refresh");
  await waitUntil("等待旧邀请预览请求", () => previewStarted);
  expect(page.data).toMatchObject({
    identity: "甲（student-a）",
    invitationsState: "loading",
  });

  const signingOut = callPage(page, "logout");
  await callPage(page, "onShow");
  await flush();
  expect(page.data.invitationsState).toBe("idle");
  finishLogout();
  await signingOut;
  expect(page.data.busy).toBe(false);
  expect(session.getToken()).toBeNull();
  expect(page.data).toMatchObject({
    identity: "未登录，请先用微信登录。",
    identityFailed: true,
    needsLogin: true,
    unread: 0,
    invitations: [],
    invitationsState: "idle",
    invitationsError: "",
    noticeHint: "",
  });

  releasePreview({ status: 200, body: invitationFixture() });
  await refreshing;
  await flush();
  expect(page.data.invitations).toEqual([]);
  expect(page.data.invitationsState).toBe("idle");
  expect(page.data.identity).toBe("未登录，请先用微信登录。");
});

test("welcome page distinguishes invitation loading failure from an empty list", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let mode: "ok" | "fail" | "empty" = "ok";
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/me") {
      return { status: 200, body: { id: "student-b", displayName: "乙" } };
    }
    if (req.method === "GET" && path === "/notifications") {
      return { status: 200, body: [] };
    }
    if (req.method === "GET" && path === "/invitations") {
      if (mode === "fail") {
        return { status: 500, body: { code: "INTERNAL_ERROR" } };
      }
      if (mode === "empty") return { status: 200, body: [] };
      return {
        status: 200,
        body: [pendingFixture()],
      };
    }
    if (req.method === "GET" && path === "/invitations/demo") {
      return { status: 200, body: invitationFixture() };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-b");
  const page = await getPage("index");
  await callPage(page, "refresh");
  expect(page.data.invitationsState).toBe("ready");
  expect(page.data.invitations).toEqual([
    {
      id: "demo",
      title: "劳务合同案练习",
      description: "标注者 · 标注 · 邀请方 teacher",
    },
  ]);

  mode = "fail";
  await callPage(page, "refresh");
  expect(page.data).toMatchObject({
    invitations: [],
    invitationsState: "failed",
    invitationsError: "服务暂时不可用，请稍后重试。",
  });

  mode = "empty";
  await callPage(page, "retryInvitations");
  await waitUntil(
    "等待重试加载待接受邀请",
    () => page.data.invitationsState === "ready",
  );
  expect(page.data.invitations).toEqual([]);
  expect(page.data.invitationsError).toBe("");
});

test("welcome page shows per-item failure reason with pending invitation fields", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/me") {
      return { status: 200, body: { id: "student-c", displayName: "丙" } };
    }
    if (req.method === "GET" && path === "/notifications") {
      return { status: 200, body: [] };
    }
    if (req.method === "GET" && path === "/invitations") {
      return {
        status: 200,
        body: [
          pendingFixture({
            id: "gone",
            task: "t9",
            title: "已结束的任务",
            restricted: true,
          }),
        ],
      };
    }
    if (req.method === "GET" && path === "/invitations/gone") {
      return { status: 410, body: { code: "UNAVAILABLE" } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-c");
  const page = await getPage("index");
  await callPage(page, "refresh");
  expect(page.data.invitations).toEqual([
    {
      id: "gone",
      title: "已结束的任务",
      description:
        "标注者 · 邀请方 teacher · 需身份核验 · 暂时无法读取这份邀请：这份邀请已失效，无法接受。",
    },
  ]);
});

test("invitation page follows waiting, closed, multi-choice and reopened assignments", async ({
  onTestFinished,
}) => {
  const stub = stubWx(onTestFinished);
  let acceptCalls = 0;
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/invitations/closed") {
      return {
        status: 200,
        body: invitationFixture({
          taskId: "t4",
          closed: true,
          canAccept: false,
        }),
      };
    }
    if (req.method === "GET" && path === "/invitations/group") {
      return {
        status: 200,
        body: invitationFixture({
          taskId: "t2",
          stage: "task",
          status: "accepted",
          allocation: "waiting",
          canAccept: false,
        }),
      };
    }
    if (req.method === "GET" && path === "/invitations/multi") {
      return {
        status: 200,
        body: invitationFixture({
          taskId: "t3",
          stage: "task",
          status: "accepted",
          allocation: "assigned",
          canAccept: false,
          assignments: [
            assignmentFixture({
              taskId: "t3",
              id: "b1",
              taskDocumentId: "part0",
            }),
            assignmentFixture({
              taskId: "t3",
              id: "b2",
              taskDocumentId: "part1",
            }),
          ],
        }),
      };
    }
    if (req.method === "GET" && path === "/invitations/demo") {
      return {
        status: 200,
        body: invitationFixture({
          status: "accepted",
          allocation: "assigned",
          canAccept: false,
          assignments: [assignmentFixture()],
        }),
      };
    }
    if (req.method === "POST" && path === "/invitations/closed/accept") {
      acceptCalls += 1;
      return { status: 409, body: { code: "CLOSED" } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-inv");

  const closed = await getPage("invitation");
  await callPage(closed, "onLoad", { id: "closed" });
  await callPage(closed, "load");
  expect(closed.data.state).toBe("ready");
  expect(closed.data.view).toMatchObject({
    statusText: "已关闭",
    statusTheme: "warning",
    canAccept: false,
    closed: true,
  });
  expect(closed.data.hint).toBe("该文书已关闭，当前无法接受邀请。");
  await callPage(closed, "accept");
  expect(acceptCalls).toBe(0);
  expect(stub.navigations).toEqual([]);

  const group = await getPage("invitation");
  await callPage(group, "onLoad", { id: "group" });
  await callPage(group, "load");
  expect(group.data.state).toBe("accepted");
  expect(group.data.view).toMatchObject({
    statusText: "待分派",
    waiting: true,
    canAccept: false,
  });
  expect(group.data.assignmentId).toBe("");
  expect(group.data.choices).toEqual([]);
  expect(group.data.hint).toContain("待分派");
  await callPage(group, "openAssignment");
  expect(stub.navigations).toEqual([]);

  const multi = await getPage("invitation");
  await callPage(multi, "onLoad", { id: "multi" });
  await callPage(multi, "load");
  expect(multi.data.state).toBe("accepted");
  expect(multi.data.assignmentId).toBe("");
  expect(multi.data.choices).toEqual([
    { id: "b1", label: "文书 part0 · 分派 b1" },
    { id: "b2", label: "文书 part1 · 分派 b2" },
  ]);
  await callPage(multi, "openChoice", {
    currentTarget: { dataset: { id: "b2" } },
  });
  expect(stub.navigations).toEqual(["/pages/assignment/index?id=b2"]);

  const reopened = await getPage("invitation");
  await callPage(reopened, "onLoad", { id: "demo" });
  await callPage(reopened, "load");
  expect(reopened.data.state).toBe("accepted");
  expect(reopened.data.assignmentId).toBe("a1");
  expect(reopened.data.choices).toEqual([]);
  await callPage(reopened, "openAssignment");
  expect(stub.navigations).toEqual([
    "/pages/assignment/index?id=b2",
    "/pages/assignment/index?id=a1",
  ]);
});

test("invitation page discards stale accept success after a newer rejection", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let forbidden = false;
  let startAccept!: () => void;
  let releaseAccept!: (res: RawResponse) => void;
  const acceptGate = new Promise<RawResponse>((resolve) => {
    releaseAccept = resolve;
  });
  const acceptStarted = new Promise<void>((resolve) => {
    startAccept = resolve;
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/invitations/demo") {
      return forbidden
        ? { status: 403, body: { code: "FORBIDDEN" } }
        : { status: 200, body: invitationFixture() };
    }
    if (req.method === "POST" && path === "/invitations/demo/accept") {
      startAccept();
      return acceptGate;
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-stale");
  const page = await getPage("invitation");
  await callPage(page, "onLoad", { id: "demo" });
  await callPage(page, "load");
  expect(page.data.state).toBe("ready");

  const accepting = callPage(page, "accept");
  await acceptStarted;
  expect(page.data.state).toBe("accepting");

  forbidden = true;
  await callPage(page, "load");
  expect(page.data.state).toBe("failed");
  expect(page.data.errorText).toBe(
    "当前账号无权查看或接受这份任务，请核对是否用了另一个账号。",
  );

  releaseAccept({
    status: 200,
    body: invitationFixture({
      status: "accepted",
      allocation: "assigned",
      canAccept: false,
      assignments: [assignmentFixture()],
    }),
  });
  await accepting;
  await flush();
  expect(page.data.state).toBe("failed");
  expect(page.data.errorText).toBe(
    "当前账号无权查看或接受这份任务，请核对是否用了另一个账号。",
  );
  expect(page.data.assignmentId).toBe("");
  expect(page.data.view).toBeNull();
});

test("invitation page retains the invitation through wechat login without auto accepting", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const calls: string[] = [];
  let acceptCalls = 0;
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat") {
      expect(req.body).toEqual({ code: "wx-code-page" });
      return {
        status: 200,
        body: { token: "tok-login", id: "demo-student" },
      };
    }
    if (req.method === "GET" && path === "/invitations/demo") {
      calls.push("preview " + String(req.token));
      return req.token === "tok-login"
        ? { status: 200, body: invitationFixture() }
        : { status: 401, body: { code: "UNAUTHENTICATED" } };
    }
    if (req.method === "POST" && path === "/invitations/demo/accept") {
      acceptCalls += 1;
      return { status: 200, body: invitationFixture() };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  const page = await getPage("invitation");
  await callPage(page, "onLoad", { id: "demo" });
  await callPage(page, "load");
  expect(page.data.state).toBe("login");
  expect(page.data.view).toBeNull();

  await callPage(page, "loginAndReload");
  expect(session.getToken()).toBe("tok-login");
  expect(page.data.state).toBe("ready");
  expect(page.data.view).toMatchObject({
    statusText: "待确认",
    canAccept: true,
  });
  expect(calls).toEqual(["preview null", "preview tok-login"]);
  expect(acceptCalls).toBe(0);
});

test("notifications and welcome notice landings recheck the notification before navigating", async ({
  onTestFinished,
}) => {
  const stub = stubWx(onTestFinished);
  let n1Read = false;
  const n1 = {
    id: "n1",
    kind: "assigned",
    taskId: "t1",
    assignmentId: "a1",
    invitationId: null,
    createdAt: "2026-12-14T00:00:00Z",
  };
  const ni = {
    id: "ni",
    kind: "assigned",
    taskId: "t2",
    assignmentId: null,
    invitationId: "group",
    read: false,
    createdAt: "2026-12-14T00:00:00Z",
  };
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/me") {
      return { status: 200, body: { id: "demo-student", displayName: "学生" } };
    }
    if (req.method === "GET" && path === "/invitations") {
      return { status: 200, body: [] };
    }
    if (req.method === "GET" && path === "/notifications") {
      return { status: 200, body: [{ ...n1, read: n1Read }] };
    }
    if (req.method === "GET" && path === "/notifications/n1") {
      return { status: 200, body: { ...n1, read: n1Read } };
    }
    if (req.method === "GET" && path === "/notifications/ni") {
      return { status: 200, body: ni };
    }
    if (req.method === "GET" && path === "/notifications/missing") {
      return { status: 404, body: { code: "NOT_FOUND" } };
    }
    if (req.method === "POST" && path === "/notifications/n1/read") {
      n1Read = true;
      return { status: 200, body: { ok: true } };
    }
    if (req.method === "POST" && path === "/notifications/ni/read") {
      return { status: 200, body: { ok: true } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-notice");

  const notices = await getPage("notifications");
  await callPage(notices, "load");
  expect(notices.data.items).toMatchObject([
    {
      id: "n1",
      title: "新任务",
      read: false,
      assignmentId: "a1",
      invitationId: null,
    },
  ]);
  await callPage(notices, "open", {
    currentTarget: { dataset: { id: "missing" } },
  });
  expect(notices.data.openError).toContain("已失效");
  expect(stub.navigations).toEqual([]);

  await callPage(notices, "open", {
    currentTarget: { dataset: { id: "n1" } },
  });
  expect(n1Read).toBe(true);
  expect(stub.navigations).toEqual(["/pages/assignment/index?id=a1"]);

  await callPage(notices, "open", {
    currentTarget: { dataset: { id: "ni" } },
  });
  expect(stub.navigations).toEqual([
    "/pages/assignment/index?id=a1",
    "/pages/invitation/index?id=group",
  ]);

  const home = await getPage("index");
  await callPage(home, "onLoad", { notice: "missing" });
  await callPage(home, "refresh");
  expect(home.data.noticeHint).toContain("已失效");

  await callPage(home, "onLoad", { notice: "ni" });
  await callPage(home, "refresh");
  expect(stub.navigations).toContain("/pages/invitation/index?id=group");
});

test("invitation page keeps the entry when restricted verification is unavailable", async ({
  onTestFinished,
}) => {
  const stub = stubWx(onTestFinished);
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/invitations/restricted") {
      return {
        status: 200,
        body: invitationFixture({ restricted: true, canAccept: true }),
      };
    }
    if (req.method === "POST" && path === "/invitations/restricted/accept") {
      return { status: 503, body: { code: "PROVIDER_UNAVAILABLE" } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-restricted");
  const page = await getPage("invitation");
  await callPage(page, "onLoad", { id: "restricted" });
  await callPage(page, "load");
  expect(page.data.state).toBe("ready");
  expect(page.data.hint).toContain("身份核验");
  expect(page.data.showPrimary).toBe(true);

  await callPage(page, "accept");
  expect(page.data.state).toBe("ready");
  expect(page.data.errorText).toContain("身份核验");
  expect(page.data.errorText).toContain("保留");
  expect(page.data.view).toMatchObject({ canAccept: true, restricted: true });
  expect(page.data.showPrimary).toBe(true);
  expect(page.data.primaryText).toBe("确认接受任务");
  expect(stub.navigations).toEqual([]);
});

test("notifications page clears a vanished notice from its local list", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/notifications") {
      return {
        status: 200,
        body: [
          {
            id: "n1",
            kind: "assigned",
            taskId: "t1",
            assignmentId: "a1",
            invitationId: null,
            read: false,
            createdAt: "2026-12-14T00:00:00Z",
          },
          {
            id: "gone",
            kind: "assigned",
            taskId: "t2",
            assignmentId: null,
            invitationId: "group",
            read: false,
            createdAt: "2026-12-14T00:00:00Z",
          },
        ],
      };
    }
    if (req.method === "GET" && path === "/notifications/gone") {
      return { status: 403, body: { code: "FORBIDDEN" } };
    }
    if (req.method === "GET" && path === "/notifications/n1") {
      return { status: 500, body: { code: "INTERNAL_ERROR" } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-gone");
  const page = await getPage("notifications");
  await callPage(page, "load");
  expect(
    (page.data.items as Array<{ id: string }>).map((item) => item.id),
  ).toEqual(["n1", "gone"]);

  await callPage(page, "open", {
    currentTarget: { dataset: { id: "gone" } },
  });
  expect(page.data.openError).toContain("已失效");
  expect(
    (page.data.items as Array<{ id: string }>).map((item) => item.id),
  ).toEqual(["n1"]);

  await callPage(page, "open", {
    currentTarget: { dataset: { id: "n1" } },
  });
  expect(page.data.openError).not.toContain("已失效");
  expect(
    (page.data.items as Array<{ id: string }>).map((item) => item.id),
  ).toEqual(["n1"]);
});

test("assignments page lists waiting tasks separately from assignments", async ({
  onTestFinished,
}) => {
  const stub = stubWx(onTestFinished);
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/tasks") {
      return {
        status: 200,
        body: ["t1", "t2", "t9"].map((id) => ({
          id,
          title: id === "t9" ? "未参与" : "劳务合同案练习",
          creatorId: "teacher",
          creator: "teacher",
          participating: id !== "t9",
          canManage: id === "t9",
          created: false,
          teaching: false,
          workflow: false,
        })),
      };
    }
    if (req.method === "GET" && path === "/assignments") {
      return { status: 200, body: [assignmentFixture()] };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-list");
  const page = await getPage("assignments");
  await callPage(page, "load");
  expect(page.data.state).toBe("ready");
  expect(page.data.items).toEqual([
    {
      id: "a1",
      title: "劳务合同案练习",
      description: "标注者 · 标注 · 邀请方 teacher · 分派 a1",
    },
  ]);
  expect(page.data.waiting).toEqual([
    {
      id: "t2",
      title: "劳务合同案练习",
      description: "待分派 · 创建者 teacher · 任务 t2",
    },
  ]);
  expect(page.data.managed).toEqual([
    {
      id: "t9",
      title: "未参与",
      description: "管理邀请 · 创建者 teacher · 任务 t9",
    },
  ]);
  await callPage(page, "open", {
    currentTarget: { dataset: { id: "a1" } },
  });
  await callPage(page, "openShare", {
    currentTarget: { dataset: { id: "t9" } },
  });
  expect(stub.navigations).toEqual([
    "/pages/assignment/index?id=a1",
    "/pages/share/index?task=t9",
  ]);
});

test("expired session pages clear the stale token and offer WeChat login", async ({
  onTestFinished,
}) => {
  const stub = stubWx(onTestFinished);
  let loginCalls = 0;
  const notice = {
    id: "n1",
    kind: "accepted",
    taskId: "t1",
    assignmentId: null,
    invitationId: null,
    read: false,
    createdAt: "2026-01-01T00:00:00Z",
  };
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat") {
      loginCalls += 1;
      expect(req.body).toEqual({ code: "wx-code-page" });
      return { status: 200, body: { token: "tok-fresh", id: "demo-student" } };
    }
    if (req.token !== "tok-fresh")
      return { status: 401, body: { code: "UNAUTHENTICATED" } };
    if (req.method === "GET" && path === "/assignments/d1")
      return {
        status: 200,
        body: {
          assignment: assignmentFixture({
            id: "d1",
            taskId: "t4",
            taskDocumentId: "td4",
          }),
          document: {},
        },
      };
    if (req.method === "GET" && path === "/subscriptions/config")
      return { status: 200, body: { templateId: null, field: null } };
    if (req.method === "GET" && path === "/tasks")
      return { status: 200, body: [] };
    if (req.method === "GET" && path === "/assignments")
      return { status: 200, body: [assignmentFixture()] };
    if (req.method === "GET" && path === "/notifications")
      return { status: 200, body: [notice] };
    if (req.method === "GET" && path === "/subscriptions")
      return { status: 200, body: { allowed: false } };
    return { status: 404, body: { code: "NOT_FOUND" } };
  });

  session.setToken("expired-token");
  const detail = await getPage("assignment");
  await callPage(detail, "onLoad", { id: "d1" });
  await callPage(detail, "load");
  expect(detail.data).toMatchObject({ state: "login", progress: null });
  expect(session.getToken()).toBeNull();
  await callPage(detail, "loginAndReload");
  expect(detail.data).toMatchObject({ state: "ready" });
  expect(detail.data.progress).toMatchObject({ assignmentId: "d1" });
  expect(session.getToken()).toBe("tok-fresh");

  session.setToken("expired-token");
  const list = await getPage("assignments");
  await callPage(list, "load");
  expect(list.data).toMatchObject({ state: "login", items: [] });
  expect(session.getToken()).toBeNull();
  await callPage(list, "loginAndReload");
  expect(list.data.state).toBe("ready");
  expect((list.data.items as unknown[]).length).toBe(1);

  session.setToken("expired-token");
  const notices = await getPage("notifications");
  await callPage(notices, "load");
  expect(notices.data).toMatchObject({ state: "login", items: [] });
  expect(session.getToken()).toBeNull();
  await callPage(notices, "loginAndReload");
  expect(notices.data.state).toBe("ready");
  expect(notices.data.items).toMatchObject([{ id: "n1", title: "成员已接受" }]);
  await waitUntil(
    "等待提醒配置加载完成",
    () => notices.data.reminderBusy === false,
  );
  expect(loginCalls).toBe(3);
  expect(stub.navigations).toEqual([]);
});

test("private cards bind encrypted evidence to the current invitation and never reshare it", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const { privateProof } =
    await import("../apps/miniprogram/miniprogram/services/wechat");
  let valid = true;
  Object.assign(wx, {
    getEnterOptionsSync: () => ({
      path: "pages/invitation/index",
      query: { id: "secret" },
      shareTicket: "ticket",
    }),
    authPrivateMessage: ({
      success,
      shareTicket,
    }: WechatMiniprogram.AuthPrivateMessageOption) => {
      expect(shareTicket).toBe("ticket");
      success!({
        valid,
        encryptedData: "encrypted",
        iv: "vector",
        errMsg: "ok",
      });
    },
  });
  expect(await privateProof("unrelated")).toBeUndefined();
  const posts: unknown[] = [];
  usePageClient(onTestFinished, (req) => {
    if (req.method === "POST") posts.push(req.body);
    return {
      status: 200,
      body: invitationFixture({
        restricted: true,
        canAccept: req.method === "GET",
        status: req.method === "GET" ? "pending" : "accepted",
        allocation: req.method === "GET" ? "pending" : "waiting",
      }),
    };
  });
  session.setToken("test");
  const page = await getPage("invitation");
  await callPage(page, "onLoad", { id: "secret" });
  await callPage(page, "load");
  expect(await callPage(page, "onShareAppMessage")).toMatchObject({
    path: "/pages/index/index",
  });
  await callPage(page, "accept");
  expect(posts).toEqual([
    { proof: JSON.stringify({ encryptedData: "encrypted", iv: "vector" }) },
  ]);
  valid = false;
  await expect(privateProof("secret")).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});

test("mock exposes device, share and reminder fixtures only when enabled", async ({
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
  expect(describeShareableInvitation(shareable[0]!)).toMatchObject({
    id: "task-open",
    title: "标注者 · 任务级",
    restricted: false,
  });
  expect(shareable[0]).toBeDefined();
  expect(describeShareableInvitation(shareable[0]!).description).toContain(
    "群邀请（可复用） · 普通邀请 · 到期 ",
  );
  expect(describeShareableInvitation(shareable[1]!)).toMatchObject({
    id: "task-doc",
    title: "标注者 · 文书 td9",
  });
  expect(describeShareableInvitation(shareable[1]!).description).toContain(
    "定向 student-b · 普通邀请",
  );
  expect(describeShareableInvitation(shareable[2]!)).toMatchObject({
    id: "restricted-ok",
    title: "标注者 · 文书 td9",
  });
  expect(describeShareableInvitation(shareable[2]!).description).toContain(
    "受限邀请（需私密分享）",
  );
  await expect(
    listShareableInvitations(mockClient(url, "other"), "t9"),
  ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

  expect(await createPrivateActivity(client, "restricted-ok")).toEqual({
    activityId: "private-1",
    expiresAt: "2099-01-01T00:00:00Z",
  });
  await expect(
    createPrivateActivity(client, "restricted-fail"),
  ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", status: 503 });
  await expect(
    createPrivateActivity(client, "task-open"),
  ).rejects.toMatchObject({ code: "INVALID_REQUEST", status: 400 });

  expect(describeManagedTasks(await listMyTasks(client))).toEqual([
    {
      id: "t9",
      title: "邀请分享练习",
      description: "管理邀请 · 创建者 teacher · 任务 t9",
    },
  ]);

  expect(await previewInvitation(client, "due")).toMatchObject({
    status: "pending",
    canAccept: true,
    closed: false,
    deadline: expect.any(String),
  });
  const accepted = await acceptWithRecheck(client, "due");
  if (accepted.kind !== "accepted") throw Error("due accept failed");
  const due = accepted.invitation.assignments[0];
  expect(due).toMatchObject({
    id: "d1",
    taskId: "t4",
    taskDocumentId: "td4",
    epoch: 2,
    submittedVersionId: null,
    actions: { save: true, submit: true },
    deadline: expect.any(String),
  });
  expect((await listAssignments(client)).map((item) => item.id)).toEqual([
    "d1",
  ]);
  expect((await listMyTasks(client)).map((item) => item.id)).toEqual([
    "t4",
    "t9",
  ]);

  expect(
    await updateSubscription(client, true, {
      assignmentId: "d1",
      epoch: 2,
      templateId: "tmpl-1",
    }),
  ).toEqual({ allowed: true });
  expect(await readSubscription(client)).toEqual({ allowed: true });
  await expect(
    updateSubscription(client, true, {
      assignmentId: "d1",
      epoch: 1,
      templateId: "tmpl-1",
    }),
  ).rejects.toMatchObject({ code: "VERSION_CONFLICT", status: 409 });
  await expect(
    updateSubscription(client, true, {
      assignmentId: "d1",
      epoch: 2,
      templateId: "other",
    }),
  ).rejects.toMatchObject({ code: "VERSION_CONFLICT", status: 409 });
  expect(await updateSubscription(client, false)).toEqual({ allowed: false });
  expect(await readSubscription(client)).toEqual({ allowed: false });

  expect(env).toMatchObject({
    name: "mock",
    baseUrl: "http://127.0.0.1:4310",
    mockToken: "demo-student",
  });
  expect(ENVS.test).toMatchObject({
    name: "test",
    label: "ARG 测试服务",
    baseUrl: "https://arg.imjhy.com/api",
    mockToken: null,
  });
});

test("assignment page registers a deadline reminder only after template accept", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let configMode: "ready" | "missing" | "error" = "ready";
  let subscribeCalls = 0;
  const writes: unknown[] = [];
  const dueAssignment = assignmentFixture({
    id: "d1",
    taskId: "t4",
    title: "截止提醒练习",
    taskDocumentId: "td4",
    epoch: 2,
    deadline: "2099-01-01T00:00:00Z",
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/assignments/d1")
      return { status: 200, body: { assignment: dueAssignment, document: {} } };
    if (req.method === "GET" && path === "/subscriptions/config") {
      if (configMode === "error")
        return { status: 500, body: { code: "INTERNAL_ERROR" } };
      return {
        status: 200,
        body: {
          templateId: configMode === "missing" ? null : "tmpl-1",
          field: configMode === "missing" ? null : "thing1",
        },
      };
    }
    if (req.method === "POST" && path === "/subscriptions") {
      writes.push(req.body);
      return { status: 200, body: { allowed: true } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  let choice: "accept" | "reject" | "fail" = "reject";
  Object.assign(wx, {
    requestSubscribeMessage: ({
      success,
      fail,
      tmplIds,
    }: WechatMiniprogram.RequestSubscribeMessageOption) => {
      subscribeCalls += 1;
      expect(tmplIds).toEqual(["tmpl-1"]);
      if (choice === "fail") fail?.({ errMsg: "fail", errCode: -1 });
      else {
        const result: Record<string, string> = { errMsg: "ok" };
        result["tmpl-1"] = choice;
        success?.(result as never);
      }
    },
  });
  session.setToken("token-remind");
  const page = await getPage("assignment");
  await callPage(page, "onLoad", { id: "d1" });
  await callPage(page, "load");
  expect(page.data.state).toBe("ready");
  expect(page.data.progress).toMatchObject({
    assignmentId: "d1",
    epoch: 2,
    canSubscribeDeadline: true,
  });
  expect(page.data.templateId).toBe("tmpl-1");
  expect(page.data.subscribeHint).toBe("");

  choice = "reject";
  await callPage(page, "subscribeDeadline");
  expect(subscribeCalls).toBe(1);
  expect(writes).toEqual([]);
  expect(page.data).toMatchObject({ subscribed: false, subscribeBusy: false });
  expect(page.data.subscribeHint).toContain("未登记");

  choice = "fail";
  await callPage(page, "subscribeDeadline");
  expect(subscribeCalls).toBe(2);
  expect(writes).toEqual([]);
  expect(page.data.subscribeHint).toContain("未完成");

  choice = "accept";
  await callPage(page, "subscribeDeadline");
  expect(writes).toEqual([
    {
      allowed: true,
      deadline: { assignmentId: "d1", epoch: 2, templateId: "tmpl-1" },
    },
  ]);
  expect(page.data).toMatchObject({ subscribed: true, subscribeBusy: false });
  expect(page.data.subscribeHint).toContain("已登记");

  await callPage(page, "subscribeDeadline");
  expect(subscribeCalls).toBe(3);
  expect(writes).toHaveLength(1);

  configMode = "missing";
  const missing = await getPage("assignment");
  await callPage(missing, "onLoad", { id: "d1" });
  await callPage(missing, "load");
  expect(missing.data.templateId).toBe("");
  expect(missing.data.subscribeHint).toContain("尚未配置");
  await callPage(missing, "subscribeDeadline");
  expect(subscribeCalls).toBe(3);

  configMode = "error";
  const failed = await getPage("assignment");
  await callPage(failed, "onLoad", { id: "d1" });
  await callPage(failed, "load");
  expect(failed.data.state).toBe("ready");
  expect(failed.data.subscribeHint).toContain("无法读取订阅配置");

  const progressOf = (assignment: Assignment) =>
    describeProgress({
      assignment,
      document: {},
    } as unknown as Parameters<typeof describeProgress>[0]);
  expect(
    progressOf(assignmentFixture({ deadline: "2099-01-01T00:00:00Z" })),
  ).toMatchObject({ epoch: 0, canSubscribeDeadline: true });
  expect(progressOf(assignmentFixture({ deadline: null }))).toMatchObject({
    canSubscribeDeadline: false,
  });
  expect(
    progressOf(
      assignmentFixture({
        actions: { ...dueAssignment.actions, submit: false },
      }),
    ),
  ).toMatchObject({ canSubscribeDeadline: false });
  expect(
    progressOf(
      assignmentFixture({
        deadline: "2099-01-01T00:00:00Z",
        submittedVersionId: "ver-08",
        versionId: "ver-09",
      }),
    ),
  ).toMatchObject({
    versionId: "ver-09",
    submission: "已提交（版本 ver-08）",
    canSubscribeDeadline: false,
  });
});

test("deadline subscription clears details on 403 and reloads without resubscribing on 409", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let mode: "conflict" | "forbidden" = "conflict";
  let assignmentCalls = 0;
  let configCalls = 0;
  let postCalls = 0;
  let promptCalls = 0;
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/assignments/d1") {
      assignmentCalls += 1;
      return {
        status: 200,
        body: {
          assignment: assignmentFixture({
            id: "d1",
            taskId: "t4",
            title: "截止提醒练习",
            taskDocumentId: "td4",
            epoch: 2,
            deadline: "2099-01-01T00:00:00Z",
          }),
          document: {},
        },
      };
    }
    if (req.method === "GET" && path === "/subscriptions/config") {
      configCalls += 1;
      return {
        status: 200,
        body: { templateId: "tmpl-1", field: "thing1" },
      };
    }
    if (req.method === "POST" && path === "/subscriptions") {
      postCalls += 1;
      return mode === "forbidden"
        ? { status: 403, body: { code: "FORBIDDEN" } }
        : { status: 409, body: { code: "VERSION_CONFLICT" } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  Object.assign(wx, {
    requestSubscribeMessage: ({
      success,
      tmplIds,
    }: WechatMiniprogram.RequestSubscribeMessageOption) => {
      promptCalls += 1;
      const result: Record<string, string> = { errMsg: "ok" };
      const tmpl = tmplIds[0];
      if (tmpl) result[tmpl] = "accept";
      success?.(result as never);
    },
  });
  session.setToken("token-remind-errors");
  const page = await getPage("assignment");
  await callPage(page, "onLoad", { id: "d1" });
  await callPage(page, "load");
  expect(assignmentCalls).toBe(1);
  expect(configCalls).toBe(1);

  mode = "conflict";
  await callPage(page, "subscribeDeadline");
  expect(postCalls).toBe(1);
  expect(promptCalls).toBe(1);
  expect(assignmentCalls).toBe(2);
  expect(configCalls).toBe(2);
  expect(page.data).toMatchObject({
    state: "ready",
    subscribed: false,
    subscribeBusy: false,
    templateId: "tmpl-1",
  });
  expect(page.data.subscribeHint).toContain("重新订阅");

  mode = "forbidden";
  await callPage(page, "subscribeDeadline");
  expect(postCalls).toBe(2);
  expect(page.data).toMatchObject({
    state: "failed",
    progress: null,
    templateId: "",
    subscribed: false,
    subscribeBusy: false,
    subscribeHint: "",
  });
  expect(page.data.errorText).toContain("已清除本地详情");
});

test("notifications page keeps station notices when template is missing and closes all reminders with one false write", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let configMode: "missing" | "ready" | "error" = "missing";
  let prefMode: "ok" | "fail" = "ok";
  let writeMode: "ok" | "fail" = "ok";
  let allowed = false;
  let promptCalls = 0;
  const writes: unknown[] = [];
  Object.assign(wx, {
    requestSubscribeMessage: () => {
      promptCalls += 1;
    },
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/notifications")
      return {
        status: 200,
        body: [
          {
            id: "n1",
            kind: "assigned",
            taskId: "t1",
            assignmentId: "a1",
            invitationId: null,
            read: false,
            createdAt: "2026-12-14T00:00:00Z",
          },
        ],
      };
    if (req.method === "GET" && path === "/subscriptions/config") {
      if (configMode === "error")
        return { status: 500, body: { code: "INTERNAL_ERROR" } };
      return {
        status: 200,
        body:
          configMode === "missing"
            ? { templateId: null, field: null }
            : { templateId: "tmpl-1", field: "thing1" },
      };
    }
    if (req.method === "GET" && path === "/subscriptions") {
      if (prefMode === "fail")
        return { status: 500, body: { code: "INTERNAL_ERROR" } };
      return { status: 200, body: { allowed } };
    }
    if (req.method === "POST" && path === "/subscriptions") {
      writes.push(req.body);
      if (writeMode === "fail")
        return { status: 500, body: { code: "INTERNAL_ERROR" } };
      const body = req.body as { allowed?: boolean };
      allowed = Boolean(body.allowed);
      return { status: 200, body: { allowed } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-pref");
  const page = await getPage("notifications");
  await callPage(page, "load");
  await callPage(page, "loadReminder");
  expect(page.data).toMatchObject({
    reminderAvailable: false,
    reminderEnabled: false,
    reminderBusy: false,
  });
  expect(page.data.reminderHint).toContain("尚未配置");
  expect(page.data.items).toHaveLength(1);
  await callPage(page, "disableAll");
  expect(writes).toEqual([]);
  expect(promptCalls).toBe(0);

  configMode = "ready";
  allowed = true;
  await callPage(page, "loadReminder");
  expect(page.data).toMatchObject({
    reminderAvailable: true,
    reminderEnabled: true,
    reminderBusy: false,
  });
  await callPage(page, "disableAll");
  expect(writes).toEqual([{ allowed: false }]);
  expect(page.data).toMatchObject({
    reminderEnabled: false,
    reminderBusy: false,
  });
  expect(page.data.reminderHint).toContain("已关闭全部提醒");
  expect(page.data.items).toHaveLength(1);
  expect(promptCalls).toBe(0);

  allowed = true;
  writeMode = "fail";
  await callPage(page, "loadReminder");
  expect(page.data.reminderEnabled).toBe(true);
  await callPage(page, "disableAll");
  expect(writes).toEqual([{ allowed: false }, { allowed: false }]);
  expect(page.data).toMatchObject({
    reminderEnabled: true,
    reminderBusy: false,
  });
  expect(page.data.reminderHint).toContain("关闭提醒未完成");

  configMode = "ready";
  prefMode = "fail";
  await callPage(page, "loadReminder");
  expect(page.data).toMatchObject({
    reminderAvailable: true,
    reminderEnabled: false,
    reminderBusy: false,
  });
  expect(page.data.reminderHint).toContain("无法读取提醒偏好");

  configMode = "error";
  await callPage(page, "loadReminder");
  expect(page.data).toMatchObject({
    reminderAvailable: false,
    reminderEnabled: false,
    reminderBusy: false,
  });
  expect(page.data.reminderHint).toContain("无法读取订阅配置");
});

test("device login page shows leading-zero code and only submits an explicit decision", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const posts: unknown[] = [];
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/sessions/device/req-1")
      return {
        status: 200,
        body: {
          client: "web",
          code: "000042",
          expiresAt: "2099-01-02T03:04:05Z",
        },
      };
    if (req.method === "POST" && path === "/sessions/device/req-1/decision") {
      posts.push(req.body);
      return { status: 200, body: { ok: true } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-device");
  const page = await getPage("deviceLogin");
  await callPage(page, "onLoad", { requestId: "req-1" });
  await callPage(page, "load");
  expect(page.data).toMatchObject({
    state: "ready",
    requestId: "req-1",
    clientText: "网页端（web）",
    code: "000042",
    decision: "",
  });
  expect(page.data.expiresAt).toBe(formatTime("2099-01-02T03:04:05Z"));
  expect(page.data.expiresAt).not.toBe("2099-01-02T03:04:05Z");
  expect(posts).toEqual([]);
  await callPage(page, "approve");
  expect(posts).toEqual([{ decision: "approve" }]);
  expect(page.data).toMatchObject({ state: "done", decision: "approve" });

  const second = await getPage("deviceLogin");
  await callPage(second, "onLoad", { id: "req-1" });
  await callPage(second, "load");
  await callPage(second, "reject");
  expect(posts[1]).toEqual({ decision: "reject" });
  expect(second.data).toMatchObject({ state: "done", decision: "reject" });

  const scanned = await getPage("deviceLogin");
  await callPage(scanned, "onLoad", { scene: encodeURIComponent("req-1") });
  expect(scanned.data).toMatchObject({
    state: "loading",
    requestId: "req-1",
  });
  await callPage(scanned, "load");
  expect(scanned.data).toMatchObject({
    state: "ready",
    requestId: "req-1",
    code: "000042",
  });

  const missing = await getPage("deviceLogin");
  await callPage(missing, "onLoad", {});
  expect(missing.data).toMatchObject({
    state: "failed",
    canRetry: false,
  });
  expect(missing.data.errorText).toContain("缺少电脑登录请求标识");
});

test("device login page requires wechat login without auto approving", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  session.clearToken();
  let decisions = 0;
  const tokens: Array<string | null> = [];
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat")
      return {
        status: 200,
        body: { token: "tok-device", id: "demo-student" },
      };
    if (req.method === "GET" && path === "/sessions/device/req-login") {
      tokens.push(req.token ?? null);
      return req.token === "tok-device"
        ? {
            status: 200,
            body: {
              client: "electron",
              code: "010203",
              expiresAt: "2099-01-02T03:04:05Z",
            },
          }
        : { status: 401, body: { code: "UNAUTHENTICATED" } };
    }
    if (
      req.method === "POST" &&
      path === "/sessions/device/req-login/decision"
    ) {
      decisions += 1;
      return { status: 200, body: { ok: true } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  const page = await getPage("deviceLogin");
  await callPage(page, "onLoad", { requestId: "req-login" });
  await callPage(page, "load");
  expect(page.data).toMatchObject({
    state: "login",
    requestId: "req-login",
    code: "",
    clientText: "",
  });
  expect(decisions).toBe(0);
  await callPage(page, "loginAndReload");
  expect(session.getToken()).toBe("tok-device");
  expect(page.data).toMatchObject({
    state: "ready",
    clientText: "桌面端（electron）",
    code: "010203",
  });
  expect(tokens).toEqual([null, "tok-device"]);
  expect(decisions).toBe(0);
});

test("device login failures never decide or fall back to a demo identity", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let mode: "forbidden" | "unavailable" | "provider" = "provider";
  let decisions = 0;
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/sessions/device/req-err") {
      if (mode === "forbidden")
        return { status: 403, body: { code: "FORBIDDEN" } };
      if (mode === "unavailable")
        return { status: 410, body: { code: "UNAVAILABLE" } };
      return { status: 503, body: { code: "PROVIDER_UNAVAILABLE" } };
    }
    if (req.method === "POST" && path.endsWith("/decision")) {
      decisions += 1;
      return { status: 200, body: { ok: true } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-device-err");
  const page = await getPage("deviceLogin");
  await callPage(page, "onLoad", { requestId: "req-err" });
  const cases = [
    ["forbidden", false, "无权确认"],
    ["unavailable", false, "已失效"],
    ["provider", true, "不会切换到演示账号"],
  ] as const;
  for (const [kind, canRetry, piece] of cases) {
    mode = kind;
    await callPage(page, "load");
    expect(page.data).toMatchObject({
      state: "failed",
      canRetry,
      code: "",
      clientText: "",
    });
    expect(String(page.data.errorText)).toContain(piece);
    await callPage(page, "approve");
    expect(decisions).toBe(0);
  }
  expect(describeDeviceError(new ApiError("UNAVAILABLE"))).toContain("已失效");
  expect(deviceClientText("unknown")).toBe("未知设备（unknown）");
});

test("device login discards inspect response after identity switch", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  session.setToken("token-a");
  usePageClient(onTestFinished, () => {
    session.setToken("token-b");
    return {
      status: 200,
      body: {
        client: "web",
        code: "123456",
        expiresAt: "2099-01-01T00:00:00Z",
      },
    };
  });
  const page = await getPage("deviceLogin");
  await callPage(page, "onLoad", { requestId: "req-switch" });
  await callPage(page, "load");
  expect(page.data).toMatchObject({
    state: "loading",
    code: "",
    clientText: "",
  });
});

test("share page lists task-level, document, group and restricted invitations and clears stale lists on 403", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let forbidden = false;
  usePageClient(onTestFinished, (req) => {
    if (
      req.method === "GET" &&
      new URL(req.url).pathname === "/tasks/t9/invitations"
    ) {
      return forbidden
        ? { status: 403, body: { code: "FORBIDDEN" } }
        : {
            status: 200,
            body: [
              {
                id: "task-open",
                task: "t9",
                item: null,
                actor: null,
                role: "annotator",
                restricted: false,
                expiresAt: "2099-01-01T00:00:00Z",
              },
              {
                id: "task-doc",
                task: "t9",
                item: "td9",
                actor: "student-b",
                role: "annotator",
                restricted: false,
                expiresAt: "2099-01-01T00:00:00Z",
              },
              {
                id: "restricted-ok",
                task: "t9",
                item: "td9",
                actor: null,
                role: "annotator",
                restricted: true,
                expiresAt: "2099-01-01T00:00:00Z",
              },
            ],
          };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-share-list");
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  expect(page.data.state).toBe("ready");
  expect(page.data.items).toEqual([
    {
      id: "task-open",
      title: "标注者 · 任务级",
      description:
        "群邀请（可复用） · 普通邀请 · 到期 " +
        formatTime("2099-01-01T00:00:00Z"),
      restricted: false,
      expiresAt: "2099-01-01T00:00:00Z",
    },
    {
      id: "task-doc",
      title: "标注者 · 文书 td9",
      description:
        "定向 student-b · 普通邀请 · 到期 " +
        formatTime("2099-01-01T00:00:00Z"),
      restricted: false,
      expiresAt: "2099-01-01T00:00:00Z",
    },
    {
      id: "restricted-ok",
      title: "标注者 · 文书 td9",
      description:
        "群邀请（可复用） · 受限邀请（需私密分享） · 到期 " +
        formatTime("2099-01-01T00:00:00Z"),
      restricted: true,
      expiresAt: "2099-01-01T00:00:00Z",
    },
  ]);
  expect(
    (page.data.items as Array<{ id: string }>).map((item) => item.id),
  ).toEqual(["task-open", "task-doc", "restricted-ok"]);

  forbidden = true;
  await callPage(page, "load");
  expect(page.data).toMatchObject({
    state: "failed",
    failedTitle: "无法管理该任务的邀请",
    items: [],
  });
  expect(page.data.errorText).toContain("旧列表已清除");

  const missing = await getPage("share");
  await callPage(missing, "onLoad", {});
  expect(missing.data).toMatchObject({
    state: "failed",
    failedTitle: "无法打开分享管理",
  });
  expect(missing.data.errorText).toContain("缺少任务标识");
});

test("share page prepares private activity only for restricted invitations and shares only the invitation id", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const posts: Array<{ path: string; body: unknown }> = [];
  const shareMenuCalls: Array<Record<string, unknown>> = [];
  Object.assign(wx, {
    updateShareMenu: (options: WechatMiniprogram.UpdateShareMenuOption) => {
      shareMenuCalls.push(options as unknown as Record<string, unknown>);
      options.success?.({ errMsg: "ok" });
    },
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/tasks/t9/invitations") {
      return {
        status: 200,
        body: [
          {
            id: "task-open",
            task: "t9",
            item: null,
            actor: null,
            role: "annotator",
            restricted: false,
            expiresAt: "2099-01-01T00:00:00Z",
          },
          {
            id: "restricted-ok",
            task: "t9",
            item: "td9",
            actor: null,
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
          {
            id: "restricted-2",
            task: "t9",
            item: "td9",
            actor: "student-b",
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        ],
      };
    }
    if (req.method === "POST" && path.endsWith("/private-activity")) {
      posts.push({ path, body: req.body });
      if (path === "/invitations/restricted-ok/private-activity")
        return {
          status: 200,
          body: {
            activityId: "act-1",
            expiresAt: "2099-01-02T00:00:00Z",
          },
        };
      return { status: 503, body: { code: "PROVIDER_UNAVAILABLE" } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-share-ok");
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  expect(page.data.state).toBe("ready");

  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "task-open" } },
    }),
  ).toEqual({
    title: "ARG 任务邀请",
    path: "/pages/invitation/index?id=task-open",
    imageUrl: "/assets/share-cover.png",
  });
  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "task-open" } },
  });
  expect(posts).toEqual([]);
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "restricted-ok" } },
    }),
  ).toMatchObject({ path: "/pages/index/index" });

  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-ok" } },
  });
  expect(posts).toEqual([
    { path: "/invitations/restricted-ok/private-activity", body: {} },
  ]);
  expect(page.data).toMatchObject({
    preparedId: "restricted-ok",
    prepareBusyId: "",
    itemErrorId: "",
    shareError: "",
  });
  expect(page.data.preparedExpiresText).toBe(
    formatTime("2099-01-02T00:00:00Z"),
  );
  expect(shareMenuCalls.at(-1)).toMatchObject({
    withShareTicket: true,
    isPrivateMessage: true,
    activityId: "act-1",
  });
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "restricted-ok" } },
    }),
  ).toEqual({
    title: "ARG 任务邀请（需身份核验）",
    path: "/pages/invitation/index?id=restricted-ok",
    imageUrl: "/assets/share-cover.png",
  });
  expect(await callPage(page, "onShareAppMessage")).toMatchObject({
    title: "ARG 任务邀请（需身份核验）",
    path: "/pages/invitation/index?id=restricted-ok",
  });

  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-2" } },
  });
  expect(posts[1]?.path).toBe("/invitations/restricted-2/private-activity");
  expect(page.data).toMatchObject({
    preparedId: "",
    preparedExpiresAt: "",
    preparedExpiresText: "",
    prepareBusyId: "",
    itemErrorId: "restricted-2",
  });
  expect(page.data.shareError).toContain("不会改为公开分享");
  expect(shareMenuCalls.at(-1)).toMatchObject({
    withShareTicket: false,
    isPrivateMessage: false,
  });
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "restricted-2" } },
    }),
  ).toEqual({
    title: "ARG",
    path: "/pages/index/index",
    imageUrl: "/assets/share-cover.png",
  });

  shareMenuCalls.length = 0;
  await callPage(page, "onUnload");
  expect(shareMenuCalls).toEqual([
    expect.objectContaining({
      withShareTicket: false,
      isPrivateMessage: false,
    }),
  ]);
  expect(describePrivateShareError(new ApiError("FORBIDDEN"))).toContain(
    "不会改为公开分享",
  );
  expect(describeShareListError(new ApiError("FORBIDDEN"))).toContain(
    "旧列表已清除",
  );
});

test("expired prepared private share is cleared instead of downgraded to public", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const shareMenuCalls: Array<Record<string, unknown>> = [];
  Object.assign(wx, {
    updateShareMenu: (options: WechatMiniprogram.UpdateShareMenuOption) => {
      shareMenuCalls.push(options as unknown as Record<string, unknown>);
      options.success?.({ errMsg: "ok" });
    },
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/tasks/t9/invitations") {
      return {
        status: 200,
        body: [
          {
            id: "restricted-ok",
            task: "t9",
            item: "td9",
            actor: null,
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        ],
      };
    }
    if (
      req.method === "POST" &&
      path === "/invitations/restricted-ok/private-activity"
    ) {
      return {
        status: 200,
        body: { activityId: "act-old", expiresAt: "2099-01-01T00:00:00Z" },
      };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-share-expire");
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-ok" } },
  });
  expect(page.data.preparedId).toBe("restricted-ok");
  expect(isExpiredAt("2000-01-01T00:00:00Z")).toBe(true);

  page.setData({ preparedExpiresAt: "2000-01-01T00:00:00Z" });
  const share = await callPage(page, "onShareAppMessage", {
    target: { dataset: { id: "restricted-ok" } },
  });
  expect(share).toEqual({
    title: "ARG",
    path: "/pages/index/index",
    imageUrl: "/assets/share-cover.png",
  });
  expect(page.data).toMatchObject({
    preparedId: "",
    preparedExpiresAt: "",
    preparedExpiresText: "",
    itemErrorId: "restricted-ok",
  });
  expect(page.data.shareError).toContain("不会改为公开分享");
  expect(shareMenuCalls.at(-1)).toMatchObject({
    withShareTicket: false,
    isPrivateMessage: false,
  });
  expect(page.data.items).toHaveLength(1);
});

test("share page clears the list and blocks sharing when prepare returns 403", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  Object.assign(wx, {
    updateShareMenu: (options: WechatMiniprogram.UpdateShareMenuOption) => {
      options.success?.({ errMsg: "ok" });
    },
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/tasks/t9/invitations") {
      return {
        status: 200,
        body: [
          {
            id: "task-open",
            task: "t9",
            item: null,
            actor: null,
            role: "annotator",
            restricted: false,
            expiresAt: "2099-01-01T00:00:00Z",
          },
          {
            id: "restricted-ok",
            task: "t9",
            item: "td9",
            actor: null,
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        ],
      };
    }
    if (
      req.method === "POST" &&
      path === "/invitations/restricted-ok/private-activity"
    )
      return { status: 403, body: { code: "FORBIDDEN" } };
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-share-prepare-403");
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  expect(page.data.state).toBe("ready");
  expect(page.data.items).toHaveLength(2);

  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-ok" } },
  });
  expect(page.data).toMatchObject({
    state: "failed",
    failedTitle: "无法管理该任务的邀请",
    task: "t9",
    items: [],
    preparedId: "",
    preparedExpiresAt: "",
    preparedExpiresText: "",
    prepareBusyId: "",
    itemErrorId: "",
    shareError: "",
  });
  expect(page.data.errorText).toContain("旧列表已清除");
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "task-open" } },
    }),
  ).toEqual({
    title: "ARG",
    path: "/pages/index/index",
    imageUrl: "/assets/share-cover.png",
  });
});

test("share page clears prepared state and returns to login when prepare returns 401", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const shareMenuCalls: Array<Record<string, unknown>> = [];
  Object.assign(wx, {
    updateShareMenu: (options: WechatMiniprogram.UpdateShareMenuOption) => {
      shareMenuCalls.push(options as unknown as Record<string, unknown>);
      options.success?.({ errMsg: "ok" });
    },
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/tasks/t9/invitations") {
      return {
        status: 200,
        body: [
          {
            id: "task-open",
            task: "t9",
            item: null,
            actor: null,
            role: "annotator",
            restricted: false,
            expiresAt: "2099-01-01T00:00:00Z",
          },
          {
            id: "restricted-ok",
            task: "t9",
            item: "td9",
            actor: null,
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
          {
            id: "restricted-2",
            task: "t9",
            item: "td9",
            actor: "student-b",
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        ],
      };
    }
    if (
      req.method === "POST" &&
      path === "/invitations/restricted-ok/private-activity"
    )
      return {
        status: 200,
        body: { activityId: "act-1", expiresAt: "2099-01-02T00:00:00Z" },
      };
    if (
      req.method === "POST" &&
      path === "/invitations/restricted-2/private-activity"
    )
      return { status: 401, body: { code: "UNAUTHENTICATED" } };
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-share-prepare-401");
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-ok" } },
  });
  expect(page.data).toMatchObject({
    state: "ready",
    preparedId: "restricted-ok",
    shareMenuState: "private",
  });

  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-2" } },
  });
  expect(page.data).toMatchObject({
    state: "login",
    task: "t9",
    items: [],
    preparedId: "",
    preparedExpiresAt: "",
    preparedExpiresText: "",
    prepareBusyId: "",
    itemErrorId: "",
    shareError: "",
  });
  expect(page.data.errorText).toBe("");
  expect(shareMenuCalls.at(-1)).toMatchObject({
    withShareTicket: false,
    isPrivateMessage: false,
  });
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "task-open" } },
    }),
  ).toEqual({
    title: "ARG",
    path: "/pages/index/index",
    imageUrl: "/assets/share-cover.png",
  });
  expect(await callPage(page, "onShareAppMessage")).toMatchObject({
    path: "/pages/index/index",
  });
});

test("share page cleans the private menu before sharing a normal invitation", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const shareMenuCalls: Array<Record<string, unknown>> = [];
  Object.assign(wx, {
    updateShareMenu: (options: WechatMiniprogram.UpdateShareMenuOption) => {
      shareMenuCalls.push(options as unknown as Record<string, unknown>);
      options.success?.({ errMsg: "ok" });
    },
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/tasks/t9/invitations") {
      return {
        status: 200,
        body: [
          {
            id: "task-open",
            task: "t9",
            item: null,
            actor: null,
            role: "annotator",
            restricted: false,
            expiresAt: "2099-01-01T00:00:00Z",
          },
          {
            id: "restricted-ok",
            task: "t9",
            item: "td9",
            actor: null,
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        ],
      };
    }
    if (
      req.method === "POST" &&
      path === "/invitations/restricted-ok/private-activity"
    )
      return {
        status: 200,
        body: { activityId: "act-1", expiresAt: "2099-01-02T00:00:00Z" },
      };
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-share-switch-normal");
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-ok" } },
  });
  expect(page.data).toMatchObject({
    preparedId: "restricted-ok",
    shareMenuState: "private",
  });
  expect(shareMenuCalls.at(-1)).toMatchObject({
    withShareTicket: true,
    isPrivateMessage: true,
    activityId: "act-1",
  });

  const blocked = await callPage(page, "onShareAppMessage", {
    target: { dataset: { id: "task-open" } },
  });
  expect(blocked).toEqual({
    title: "ARG",
    path: "/pages/index/index",
    imageUrl: "/assets/share-cover.png",
  });
  await flush();
  expect(page.data).toMatchObject({
    state: "ready",
    preparedId: "",
    preparedExpiresAt: "",
    preparedExpiresText: "",
    shareMenuState: "clean",
    itemErrorId: "",
    shareError: "",
  });
  expect(page.data.items).toHaveLength(2);
  expect(shareMenuCalls.at(-1)).toMatchObject({
    withShareTicket: false,
    isPrivateMessage: false,
  });

  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "task-open" } },
    }),
  ).toEqual({
    title: "ARG 任务邀请",
    path: "/pages/invitation/index?id=task-open",
    imageUrl: "/assets/share-cover.png",
  });
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "restricted-ok" } },
    }),
  ).toMatchObject({ path: "/pages/index/index" });
  expect(shareMenuCalls.at(-1)).toMatchObject({
    withShareTicket: false,
    isPrivateMessage: false,
  });
});

test("share page cleans the previous private menu before preparing another restricted invitation", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const shareMenuCalls: Array<Record<string, unknown>> = [];
  Object.assign(wx, {
    updateShareMenu: (options: WechatMiniprogram.UpdateShareMenuOption) => {
      shareMenuCalls.push(options as unknown as Record<string, unknown>);
      options.success?.({ errMsg: "ok" });
    },
  });
  const posts: string[] = [];
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/tasks/t9/invitations") {
      return {
        status: 200,
        body: [
          {
            id: "restricted-ok",
            task: "t9",
            item: "td9",
            actor: null,
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
          {
            id: "restricted-2",
            task: "t9",
            item: "td9",
            actor: "student-b",
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        ],
      };
    }
    if (req.method === "POST" && path.endsWith("/private-activity")) {
      posts.push(path);
      if (path === "/invitations/restricted-ok/private-activity")
        return {
          status: 200,
          body: { activityId: "act-1", expiresAt: "2099-01-02T00:00:00Z" },
        };
      if (path === "/invitations/restricted-2/private-activity")
        return {
          status: 200,
          body: { activityId: "act-2", expiresAt: "2099-01-03T00:00:00Z" },
        };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-share-switch-private");
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-ok" } },
  });
  expect(page.data).toMatchObject({
    preparedId: "restricted-ok",
    shareMenuState: "private",
  });
  expect(shareMenuCalls.at(-1)).toMatchObject({
    withShareTicket: true,
    isPrivateMessage: true,
    activityId: "act-1",
  });

  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-2" } },
  });
  expect(posts).toEqual([
    "/invitations/restricted-ok/private-activity",
    "/invitations/restricted-2/private-activity",
  ]);
  expect(page.data).toMatchObject({
    preparedId: "restricted-2",
    shareMenuState: "private",
    prepareBusyId: "",
    itemErrorId: "",
    shareError: "",
  });
  expect(
    shareMenuCalls.map((call) => ({
      withShareTicket: call.withShareTicket,
      isPrivateMessage: call.isPrivateMessage,
      activityId: call.activityId ?? null,
    })),
  ).toEqual([
    { withShareTicket: true, isPrivateMessage: true, activityId: "act-1" },
    { withShareTicket: false, isPrivateMessage: false, activityId: null },
    { withShareTicket: true, isPrivateMessage: true, activityId: "act-2" },
  ]);
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "restricted-2" } },
    }),
  ).toEqual({
    title: "ARG 任务邀请（需身份核验）",
    path: "/pages/invitation/index?id=restricted-2",
    imageUrl: "/assets/share-cover.png",
  });
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "restricted-ok" } },
    }),
  ).toMatchObject({ path: "/pages/index/index" });
});

test("share page blocks sharing when private menu cleanup fails and recovers on retry", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const shareMenuCalls: Array<Record<string, unknown>> = [];
  let cleanupFails = false;
  Object.assign(wx, {
    updateShareMenu: (options: WechatMiniprogram.UpdateShareMenuOption) => {
      shareMenuCalls.push(options as unknown as Record<string, unknown>);
      if (
        options.withShareTicket === false &&
        options.isPrivateMessage === false &&
        cleanupFails
      ) {
        options.fail?.({ errMsg: "updateShareMenu:fail" });
        return;
      }
      options.success?.({ errMsg: "ok" });
    },
  });
  const posts: string[] = [];
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/tasks/t9/invitations") {
      return {
        status: 200,
        body: [
          {
            id: "task-open",
            task: "t9",
            item: null,
            actor: null,
            role: "annotator",
            restricted: false,
            expiresAt: "2099-01-01T00:00:00Z",
          },
          {
            id: "restricted-ok",
            task: "t9",
            item: "td9",
            actor: null,
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
          {
            id: "restricted-2",
            task: "t9",
            item: "td9",
            actor: "student-b",
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        ],
      };
    }
    if (req.method === "POST" && path.endsWith("/private-activity")) {
      posts.push(path);
      if (path === "/invitations/restricted-ok/private-activity")
        return {
          status: 200,
          body: { activityId: "act-1", expiresAt: "2099-01-02T00:00:00Z" },
        };
      if (path === "/invitations/restricted-2/private-activity")
        return {
          status: 200,
          body: { activityId: "act-2", expiresAt: "2099-01-03T00:00:00Z" },
        };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-share-cleanup-fail");
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-ok" } },
  });
  expect(page.data).toMatchObject({
    preparedId: "restricted-ok",
    shareMenuState: "private",
  });

  cleanupFails = true;
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "task-open" } },
    }),
  ).toEqual({
    title: "ARG",
    path: "/pages/index/index",
    imageUrl: "/assets/share-cover.png",
  });
  await flush();
  expect(page.data).toMatchObject({
    state: "ready",
    preparedId: "",
    shareMenuState: "unclean",
    itemErrorId: "task-open",
  });
  expect(page.data.shareError).toBe(describePrivateShareCleanupError());
  expect(page.data.items).toHaveLength(3);
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "task-open" } },
    }),
  ).toMatchObject({ path: "/pages/index/index" });
  await flush();
  expect(page.data.shareMenuState).toBe("unclean");

  cleanupFails = false;
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "task-open" } },
    }),
  ).toMatchObject({ path: "/pages/index/index" });
  await flush();
  expect(page.data).toMatchObject({
    shareMenuState: "clean",
    itemErrorId: "",
    shareError: "",
  });
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "task-open" } },
    }),
  ).toEqual({
    title: "ARG 任务邀请",
    path: "/pages/invitation/index?id=task-open",
    imageUrl: "/assets/share-cover.png",
  });

  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-ok" } },
  });
  expect(page.data).toMatchObject({
    preparedId: "restricted-ok",
    shareMenuState: "private",
  });
  cleanupFails = true;
  const beforePosts = posts.length;
  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-2" } },
  });
  expect(posts).toHaveLength(beforePosts);
  expect(page.data).toMatchObject({
    state: "ready",
    preparedId: "",
    prepareBusyId: "",
    shareMenuState: "unclean",
    itemErrorId: "restricted-2",
  });
  expect(page.data.shareError).toBe(describePrivateShareCleanupError());
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "restricted-2" } },
    }),
  ).toMatchObject({ path: "/pages/index/index" });
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "task-open" } },
    }),
  ).toMatchObject({ path: "/pages/index/index" });
  await flush();
  expect(page.data.shareMenuState).toBe("unclean");

  cleanupFails = false;
  await callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-2" } },
  });
  expect(posts.at(-1)).toBe("/invitations/restricted-2/private-activity");
  expect(page.data).toMatchObject({
    preparedId: "restricted-2",
    prepareBusyId: "",
    shareMenuState: "private",
    itemErrorId: "",
    shareError: "",
  });
  expect(shareMenuCalls.at(-1)).toMatchObject({
    withShareTicket: true,
    isPrivateMessage: true,
    activityId: "act-2",
  });
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "restricted-2" } },
    }),
  ).toEqual({
    title: "ARG 任务邀请（需身份核验）",
    path: "/pages/invitation/index?id=restricted-2",
    imageUrl: "/assets/share-cover.png",
  });
});

test("share page keeps the task after wechat login without showing a stale list", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  session.clearToken();
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat")
      return {
        status: 200,
        body: { token: "tok-share", id: "demo-student" },
      };
    if (req.method === "GET" && path === "/tasks/t9/invitations") {
      return req.token === "tok-share"
        ? {
            status: 200,
            body: [
              {
                id: "task-open",
                task: "t9",
                item: null,
                actor: null,
                role: "annotator",
                restricted: false,
                expiresAt: "2099-01-01T00:00:00Z",
              },
            ],
          }
        : { status: 401, body: { code: "UNAUTHENTICATED" } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  expect(page.data).toMatchObject({
    state: "login",
    task: "t9",
    items: [],
  });
  await callPage(page, "loginAndReload");
  expect(session.getToken()).toBe("tok-share");
  expect(page.data.state).toBe("ready");
  expect(page.data.items).toHaveLength(1);
});

test("miniprogram selects mock only for devtools and fails closed on invalid expiry", () => {
  expect(selectEnv("trial", "ios")).toBe("test");
  expect(selectEnv("release", "devtools")).toBe("test");
  expect(selectEnv("develop", "ios")).toBe("test");
  expect(selectEnv("develop", "android")).toBe("test");
  expect(selectEnv("develop", "devtools")).toBe("mock");
  expect(selectEnv("develop", undefined)).toBe("mock");
  expect(selectEnv(undefined, "ios")).toBe("mock");
  expect(isExpiredAt("not-a-date")).toBe(true);
  expect(isExpiredAt("2099-01-01T00:00:00Z")).toBe(false);
});

test("notifications page recovers reminder state after session expiry during parallel loads", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const notice = {
    id: "n1",
    kind: "assigned",
    taskId: "t1",
    assignmentId: "a1",
    invitationId: null,
    read: false,
    createdAt: "2026-12-14T00:00:00Z",
  };
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat")
      return {
        status: 200,
        body: { token: "tok-fresh", id: "demo-student" },
      };
    if (req.token !== "tok-fresh")
      return { status: 401, body: { code: "UNAUTHENTICATED" } };
    if (req.method === "GET" && path === "/notifications")
      return { status: 200, body: [notice] };
    if (req.method === "GET" && path === "/subscriptions/config")
      return {
        status: 200,
        body: { templateId: "tmpl-1", field: "thing1" },
      };
    if (req.method === "GET" && path === "/subscriptions")
      return { status: 200, body: { allowed: true } };
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("expired-token");
  const page = await getPage("notifications");
  await callPage(page, "onShow");
  await waitUntil(
    "等待过期会话回到登录",
    () => page.data.state === "login" && page.data.reminderBusy === false,
  );
  expect(session.getToken()).toBeNull();
  await callPage(page, "loginAndReload");
  await waitUntil(
    "等待提醒偏好恢复",
    () =>
      page.data.state === "ready" &&
      page.data.reminderBusy === false &&
      page.data.reminderAvailable === true,
  );
  expect(page.data).toMatchObject({
    reminderAvailable: true,
    reminderEnabled: true,
    reminderHint: "",
  });
  expect((page.data.items as unknown[]).length).toBe(1);
});

test("notifications page updates local read state for a notice without a target", async ({
  onTestFinished,
}) => {
  const stub = stubWx(onTestFinished);
  let read = false;
  const notice = {
    id: "n1",
    kind: "accepted",
    taskId: "t1",
    assignmentId: null,
    invitationId: null,
    read: false,
    createdAt: "2026-12-14T00:00:00Z",
  };
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/notifications")
      return { status: 200, body: [{ ...notice, read }] };
    if (req.method === "GET" && path === "/notifications/n1")
      return { status: 200, body: { ...notice, read } };
    if (req.method === "POST" && path === "/notifications/n1/read") {
      read = true;
      return { status: 200, body: { ok: true } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-notice-local");
  const page = await getPage("notifications");
  await callPage(page, "load");
  await callPage(page, "open", {
    currentTarget: { dataset: { id: "n1" } },
  });
  expect(read).toBe(true);
  expect(stub.navigations).toEqual([]);
  expect(page.data.openError).toContain("没有对应的任务或邀请");
  expect(page.data.items).toMatchObject([{ id: "n1", read: true }]);
});

test("assignment page waits for subscription config and treats config 401 as session loss", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let configMode: "pending" | "unauthorized" | "ready" = "pending";
  let configStarted = false;
  let releaseConfig!: (res: RawResponse) => void;
  const configGate = new Promise<RawResponse>((resolve) => {
    releaseConfig = resolve;
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/assignments/d1")
      return {
        status: 200,
        body: {
          assignment: assignmentFixture({
            id: "d1",
            taskId: "t4",
            taskDocumentId: "td4",
            deadline: "2099-01-01T00:00:00Z",
          }),
          document: {},
        },
      };
    if (req.method === "GET" && path === "/subscriptions/config") {
      if (configMode === "pending") {
        configStarted = true;
        return configGate;
      }
      if (configMode === "unauthorized")
        return { status: 401, body: { code: "UNAUTHENTICATED" } };
      return {
        status: 200,
        body: { templateId: "tmpl-1", field: "thing1" },
      };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-detail");
  const page = await getPage("assignment");
  await callPage(page, "onLoad", { id: "d1" });
  const loading = callPage(page, "load");
  await waitUntil("等待订阅配置请求", () => configStarted);
  expect(page.data).toMatchObject({
    state: "loading",
    progress: null,
    templateId: "",
  });
  configMode = "ready";
  releaseConfig({
    status: 200,
    body: { templateId: "tmpl-1", field: "thing1" },
  });
  await loading;
  expect(page.data).toMatchObject({
    state: "ready",
    templateId: "tmpl-1",
    subscribeHint: "",
  });

  configMode = "unauthorized";
  session.setToken("token-expired-detail");
  const expired = await getPage("assignment");
  await callPage(expired, "onLoad", { id: "d1" });
  await callPage(expired, "load");
  expect(expired.data).toMatchObject({
    state: "login",
    progress: null,
    templateId: "",
    subscribeBusy: false,
    errorText: "",
  });
  expect(session.getToken()).toBeNull();
});

test("device login login failure stays retryable and forbidden decision is not retryable", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  session.clearToken();
  let loginMode: "fail" | "ok" = "fail";
  let decisionMode: "forbidden" | "ok" = "forbidden";
  const loginCalls: string[] = [];
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat") {
      loginCalls.push(String(req.body));
      return loginMode === "fail"
        ? { status: 503, body: { code: "PROVIDER_UNAVAILABLE" } }
        : { status: 200, body: { token: "tok-device", id: "demo-student" } };
    }
    if (req.method === "GET" && path === "/sessions/device/req-retry")
      return req.token === "tok-device"
        ? {
            status: 200,
            body: {
              client: "web",
              code: "000042",
              expiresAt: "2099-01-02T03:04:05Z",
            },
          }
        : { status: 401, body: { code: "UNAUTHENTICATED" } };
    if (
      req.method === "POST" &&
      path === "/sessions/device/req-retry/decision"
    ) {
      return decisionMode === "forbidden"
        ? { status: 403, body: { code: "FORBIDDEN" } }
        : { status: 200, body: { ok: true } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  const page = await getPage("deviceLogin");
  await callPage(page, "onLoad", { requestId: "req-retry" });
  await callPage(page, "load");
  expect(page.data.state).toBe("login");
  await callPage(page, "loginAndReload");
  expect(page.data).toMatchObject({
    state: "failed",
    failedTitle: "微信登录未完成",
    canRetry: true,
  });
  expect(String(page.data.errorText)).toContain("稍后重试");
  loginMode = "ok";
  await callPage(page, "load");
  expect(page.data.state).toBe("login");
  await callPage(page, "loginAndReload");
  expect(page.data).toMatchObject({
    state: "ready",
    code: "000042",
    canRetry: true,
  });
  await callPage(page, "decide", "approve");
  expect(page.data).toMatchObject({
    state: "failed",
    failedTitle: "无法确认电脑登录",
    canRetry: false,
    code: "",
  });
  expect(String(page.data.errorText)).toContain("无权确认");
  decisionMode = "ok";
  expect(loginCalls.length).toBe(2);
});

test("welcome page keeps WeChat login retryable after a failed login attempt", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  session.clearToken();
  let loginMode: "fail" | "ok" = "fail";
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat") {
      return loginMode === "fail"
        ? { status: 503, body: { code: "PROVIDER_UNAVAILABLE" } }
        : {
            status: 200,
            body: { token: "tok-index", id: "demo-student" },
          };
    }
    if (req.token !== "tok-index")
      return { status: 401, body: { code: "UNAUTHENTICATED" } };
    if (req.method === "GET" && path === "/me")
      return {
        status: 200,
        body: { id: "demo-student", displayName: "学生" },
      };
    if (req.method === "GET" && path === "/notifications")
      return { status: 200, body: [] };
    if (req.method === "GET" && path === "/invitations")
      return { status: 200, body: [] };
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  const page = await getPage("index");
  await callPage(page, "refresh");
  expect(page.data.needsLogin).toBe(true);
  await callPage(page, "login");
  expect(page.data).toMatchObject({
    busy: false,
    needsLogin: true,
    identityFailed: true,
  });
  expect(String(page.data.identity)).toContain("稍后重试");
  loginMode = "ok";
  await callPage(page, "login");
  expect(page.data).toMatchObject({
    busy: false,
    needsLogin: false,
    identityFailed: false,
    identity: "学生（demo-student）",
    unread: 0,
    invitationsState: "ready",
  });
});

test("welcome page clears token when list or preview loses the session", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let mode: "list" | "preview" = "list";
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/me")
      return { status: 200, body: { id: "demo-student", displayName: "学生" } };
    if (req.method === "GET" && path === "/notifications")
      return { status: 200, body: [] };
    if (req.method === "GET" && path === "/invitations") {
      if (mode === "list")
        return { status: 401, body: { code: "UNAUTHENTICATED" } };
      return { status: 200, body: [pendingFixture()] };
    }
    if (req.method === "GET" && path === "/invitations/demo")
      return { status: 401, body: { code: "UNAUTHENTICATED" } };
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-list-expired");
  const listPage = await getPage("index");
  await callPage(listPage, "refresh");
  expect(listPage.data).toMatchObject({
    needsLogin: true,
    identityFailed: true,
    unread: 0,
    invitations: [],
    invitationsState: "idle",
    invitationsError: "",
  });
  expect(session.getToken()).toBeNull();

  mode = "preview";
  session.setToken("token-preview-expired");
  const previewPage = await getPage("index");
  await callPage(previewPage, "refresh");
  expect(previewPage.data).toMatchObject({
    needsLogin: true,
    identityFailed: true,
    invitations: [],
    invitationsState: "idle",
  });
  expect(session.getToken()).toBeNull();
});

test("welcome page keeps notice landing across re-login and clears stale hints after refresh", async ({
  onTestFinished,
}) => {
  const stub = stubWx(onTestFinished);
  session.clearToken();
  let read = false;
  const notice = {
    id: "n1",
    kind: "assigned",
    taskId: "t1",
    assignmentId: "a1",
    invitationId: null,
    read: false,
    createdAt: "2026-12-14T00:00:00Z",
  };
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat")
      return {
        status: 200,
        body: { token: "tok-notice", id: "demo-student" },
      };
    if (req.method === "GET" && path === "/me") {
      if (req.token === "tok-notice" || req.token === "token-stale-notice")
        return {
          status: 200,
          body: { id: "demo-student", displayName: "学生" },
        };
      return { status: 401, body: { code: "UNAUTHENTICATED" } };
    }
    if (req.method === "GET" && path === "/notifications") {
      if (req.token === "tok-notice" && !read)
        return { status: 200, body: [{ ...notice, read: false }] };
      return { status: 200, body: [] };
    }
    if (req.method === "GET" && path === "/notifications/n1") {
      if (req.token !== "tok-notice")
        return { status: 401, body: { code: "UNAUTHENTICATED" } };
      return { status: 200, body: { ...notice, read } };
    }
    if (req.method === "GET" && path === "/notifications/n2")
      return { status: 401, body: { code: "UNAUTHENTICATED" } };
    if (req.method === "POST" && path === "/notifications/n1/read") {
      read = true;
      return { status: 200, body: { ok: true } };
    }
    if (req.method === "GET" && path === "/invitations")
      return { status: 200, body: [] };
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  const loggedOut = await getPage("index");
  await callPage(loggedOut, "onLoad", { notice: "n1" });
  await callPage(loggedOut, "refresh");
  expect(loggedOut.data).toMatchObject({
    needsLogin: true,
    noticeId: "n1",
  });
  expect(stub.navigations).toEqual([]);
  await callPage(loggedOut, "login");
  await waitUntil(
    "等待登录后通知落地跳转",
    () =>
      stub.navigations.includes("/pages/assignment/index?id=a1") &&
      loggedOut.data.unread === 0,
  );
  expect(read).toBe(true);
  await callPage(loggedOut, "refresh");
  expect(loggedOut.data.noticeHint).toBe("");

  session.setToken("token-stale-notice");
  const expired = await getPage("index");
  await callPage(expired, "onLoad", { notice: "n2" });
  await callPage(expired, "refresh");
  expect(expired.data).toMatchObject({
    needsLogin: true,
    noticeId: "n2",
  });
  expect(session.getToken()).toBeNull();
});

test("welcome page refreshes unread after marking a no-target landing notice and clears stale hint", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let read = false;
  let listCalls = 0;
  const notice = {
    id: "n1",
    kind: "accepted",
    taskId: "t1",
    assignmentId: null,
    invitationId: null,
    read: false,
    createdAt: "2026-12-14T00:00:00Z",
  };
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/me")
      return { status: 200, body: { id: "demo-student", displayName: "学生" } };
    if (req.method === "GET" && path === "/invitations")
      return { status: 200, body: [] };
    if (req.method === "GET" && path === "/notifications") {
      listCalls += 1;
      return { status: 200, body: read ? [] : [{ ...notice }] };
    }
    if (req.method === "GET" && path === "/notifications/n1")
      return { status: 200, body: { ...notice, read } };
    if (req.method === "POST" && path === "/notifications/n1/read") {
      read = true;
      return { status: 200, body: { ok: true } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-home-notice");
  const page = await getPage("index");
  await callPage(page, "onLoad", { notice: "n1" });
  await callPage(page, "refresh");
  await waitUntil("等待未读数按已读刷新", () => read && page.data.unread === 0);
  expect(listCalls).toBeGreaterThanOrEqual(2);
  expect(String(page.data.noticeHint)).toContain("没有对应的任务或邀请");
  await callPage(page, "refresh");
  expect(page.data.noticeHint).toBe("");
});

test("welcome page blocks navigation while logout is in flight", async ({
  onTestFinished,
}) => {
  const stub = stubWx(onTestFinished);
  session.setToken("token-logout-busy");
  let finishLogout!: (res: RawResponse) => void;
  const logoutGate = new Promise<RawResponse>((resolve) => {
    finishLogout = resolve;
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/logout") return logoutGate;
    if (req.method === "GET" && path === "/me")
      return req.token === "token-logout-busy"
        ? {
            status: 200,
            body: { id: "demo-student", displayName: "学生" },
          }
        : { status: 401, body: { code: "UNAUTHENTICATED" } };
    if (req.method === "GET" && path === "/notifications")
      return { status: 200, body: [] };
    if (req.method === "GET" && path === "/invitations")
      return { status: 200, body: [] };
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  const page = await getPage("index");
  await callPage(page, "refresh");
  const signingOut = callPage(page, "logout");
  await flush();
  expect(page.data.busy).toBe(true);
  await callPage(page, "openAssignments");
  await callPage(page, "openNotifications");
  expect(stub.navigations).toEqual([]);
  finishLogout({ status: 200, body: { ok: true } });
  await signingOut;
  expect(page.data).toMatchObject({
    busy: false,
    needsLogin: true,
    identityFailed: true,
  });
  expect(session.getToken()).toBeNull();
});

test("share page keeps stale private preparation from unblocking normal sharing", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  const shareMenuCalls: Array<Record<string, unknown>> = [];
  let pendingPrivate: WechatMiniprogram.UpdateShareMenuOption | null = null;
  Object.assign(wx, {
    updateShareMenu: (options: WechatMiniprogram.UpdateShareMenuOption) => {
      shareMenuCalls.push(options as unknown as Record<string, unknown>);
      if (options.isPrivateMessage === true) {
        pendingPrivate = options;
        return;
      }
      options.success?.({ errMsg: "ok" });
    },
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/tasks/t9/invitations")
      return {
        status: 200,
        body: [
          {
            id: "restricted-ok",
            task: "t9",
            item: "td9",
            actor: null,
            role: "annotator",
            restricted: true,
            expiresAt: "2099-01-01T00:00:00Z",
          },
          {
            id: "task-open",
            task: "t9",
            item: null,
            actor: null,
            role: "annotator",
            restricted: false,
            expiresAt: "2099-01-01T00:00:00Z",
          },
        ],
      };
    if (
      req.method === "POST" &&
      path === "/invitations/restricted-ok/private-activity"
    )
      return {
        status: 200,
        body: { activityId: "act-1", expiresAt: "2099-01-02T00:00:00Z" },
      };
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  session.setToken("token-share-race");
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  const preparing = callPage(page, "prepare", {
    currentTarget: { dataset: { id: "restricted-ok" } },
  });
  await waitUntil(
    "等待私密菜单准备请求",
    () =>
      page.data.prepareBusyId === "restricted-ok" && pendingPrivate !== null,
  );
  expect(page.data.shareMenuState).toBe("preparing");

  const reloading = callPage(page, "load");
  await waitUntil(
    "等待新列表读取完成",
    () => page.data.state === "ready" && page.data.prepareBusyId === "",
  );
  expect(page.data.shareMenuState).not.toBe("clean");
  const blocked = await callPage(page, "onShareAppMessage", {
    target: { dataset: { id: "task-open" } },
  });
  expect(blocked).toMatchObject({ path: "/pages/index/index" });

  const pending =
    pendingPrivate as WechatMiniprogram.UpdateShareMenuOption | null;
  if (!pending?.success) throw Error("missing private share callback");
  pending.success({ errMsg: "ok" });
  pendingPrivate = null;
  await preparing;
  await reloading;
  await waitUntil(
    "等待旧准备清理完成",
    () =>
      page.data.shareMenuState === "clean" &&
      page.data.preparedId === "" &&
      page.data.itemErrorId === "",
  );
  expect(shareMenuCalls.at(-1)).toMatchObject({
    withShareTicket: false,
    isPrivateMessage: false,
  });
  expect(
    await callPage(page, "onShareAppMessage", {
      target: { dataset: { id: "task-open" } },
    }),
  ).toEqual({
    title: "ARG 任务邀请",
    path: "/pages/invitation/index?id=task-open",
    imageUrl: "/assets/share-cover.png",
  });
});

test("share page ignores onShow while WeChat login is in flight", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  session.clearToken();
  let loginStarted = false;
  let listCalls = 0;
  let finishLogin!: (res: RawResponse) => void;
  const loginGate = new Promise<RawResponse>((resolve) => {
    finishLogin = resolve;
  });
  usePageClient(onTestFinished, (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "POST" && path === "/sessions/wechat") {
      loginStarted = true;
      return loginGate;
    }
    if (req.method === "GET" && path === "/tasks/t9/invitations") {
      listCalls += 1;
      return req.token === "tok-share-login"
        ? {
            status: 200,
            body: [
              {
                id: "task-open",
                task: "t9",
                item: null,
                actor: null,
                role: "annotator",
                restricted: false,
                expiresAt: "2099-01-01T00:00:00Z",
              },
            ],
          }
        : { status: 401, body: { code: "UNAUTHENTICATED" } };
    }
    return { status: 404, body: { code: "NOT_FOUND" } };
  });
  const page = await getPage("share");
  await callPage(page, "onLoad", { task: "t9" });
  await callPage(page, "load");
  expect(page.data.state).toBe("login");
  const logging = callPage(page, "loginAndReload");
  await waitUntil("等待登录请求", () => loginStarted);
  expect(page.data.state).toBe("loading");
  await callPage(page, "onShow");
  expect(listCalls).toBe(1);
  finishLogin({
    status: 200,
    body: { token: "tok-share-login", id: "demo-student" },
  });
  await logging;
  expect(page.data.state).toBe("ready");
  expect(page.data.items).toHaveLength(1);
  expect(listCalls).toBe(2);
});
