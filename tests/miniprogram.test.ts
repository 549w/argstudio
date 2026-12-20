import { once } from "node:events";
import { expect, test } from "vitest";
import { createMock } from "../scripts/mock.mts";
import {
  type Assignment,
  type Invitation,
  type PendingInvitation,
  acceptWithRecheck,
  currentUser,
  listAssignments,
  listMyTasks,
  listNotifications,
  listPendingInvitations,
  markNoticeRead,
  openAssignment,
  openNotice,
  previewInvitation,
  readSubscription,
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
  client as envClient,
  env,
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
  describeError,
  describeInvitationFailure,
  describeInvitationItem,
  describeLoginError,
  describeNotice,
  describeNoticeError,
  describeProgress,
  describeTask,
  describeWaitingTask,
  describeWaitingTasks,
  identityText,
  invitationHint,
  isNoticeGone,
  noticeKindText,
  unreadCount,
} from "../apps/miniprogram/miniprogram/services/view";

async function mockUrl(onTestFinished: (fn: () => void) => void) {
  const app = createMock().listen(0, "127.0.0.1");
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
  notifications: () =>
    import("../apps/miniprogram/miniprogram/pages/notifications/index.ts"),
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
    stopPullDownRefresh: () => undefined,
  };
  onTestFinished(() => {
    globals.wx = previousWx;
  });
  return { storage, navigations };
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
          canManage: false,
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
  await callPage(page, "open", {
    currentTarget: { dataset: { id: "a1" } },
  });
  expect(stub.navigations).toEqual(["/pages/assignment/index?id=a1"]);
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

test("reminders require template consent and preserve in-app notifications on rejection", async ({
  onTestFinished,
}) => {
  stubWx(onTestFinished);
  let consent = "reject";
  Object.assign(wx, {
    requestSubscribeMessage: ({
      success,
    }: WechatMiniprogram.RequestSubscribeMessageOption) =>
      success!({ errMsg: "ok", sample: consent }),
  });
  const writes: unknown[] = [];
  usePageClient(onTestFinished, (req) => {
    writes.push(req.body);
    return { status: 200, body: req.body };
  });
  session.setToken("signed-in");
  const page = await getPage("notifications");
  page.setData({ template: "sample", items: [{ id: "notice" }] });
  await callPage(page, "changeReminder");
  expect(page.data).toMatchObject({
    reminderEnabled: false,
    items: [{ id: "notice" }],
  });
  consent = "accept";
  await callPage(page, "changeReminder");
  expect(page.data.reminderEnabled).toBe(true);
  await callPage(page, "changeReminder");
  expect(writes).toEqual([
    { allowed: false },
    { allowed: true },
    { allowed: false },
  ]);
});
