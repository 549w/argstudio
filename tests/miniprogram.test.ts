import { once } from "node:events";
import { expect, test } from "vitest";
import { createMock } from "../scripts/mock.mts";
import {
  acceptWithRecheck,
  currentUser,
  listAssignments,
  listNotifications,
  listPendingInvitations,
  markNoticeRead,
  openAssignment,
  previewInvitation,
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
import * as session from "../apps/miniprogram/miniprogram/services/session";
import type { Transport } from "../apps/miniprogram/miniprogram/services/transport";
import {
  deadlineText,
  describeAssignmentItem,
  describeError,
  describeInvitationItem,
  describeLoginError,
  describeNotice,
  describeProgress,
  describeTask,
  identityText,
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

function mockClient(
  baseUrl: string,
  token: string | null = "demo-student",
  wrap: (transport: Transport) => Transport = (transport) => transport,
): Client {
  const node: Transport = async (req) => {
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
  return {
    baseUrl,
    getToken: () => token,
    transport: wrap(node),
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
    inviter: "demo-teacher",
    role: "student",
    stage: "annotation",
    deadline: null,
    closed: false,
  });
  expect((await listAssignments(client)).map((item) => item.id)).toEqual([
    "a2",
    "a3",
  ]);
  expect(await listPendingInvitations(client)).toEqual([
    { id: "demo", item: "td1" },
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
    assignment: { id: "a1", taskId: "t1", versionId: "ver-07" },
  });
  expect(rechecks).toBe(1);
  expect(seen).toEqual([
    "POST /invitations/demo/accept",
    "GET /invitations/demo",
    "POST /invitations/demo/accept",
  ]);

  const [again, again2] = await Promise.all([
    acceptWithRecheck(client, "demo"),
    acceptWithRecheck(client, "demo"),
  ]);
  expect(again).toMatchObject({
    kind: "accepted",
    recovered: false,
    assignment: { id: "a1", taskId: "t1", versionId: "ver-07" },
  });
  expect(again2).toEqual(again);
  expect((await listAssignments(client)).map((item) => item.id)).toEqual([
    "a1",
    "a2",
    "a3",
  ]);
  expect(await previewInvitation(client, "demo")).toMatchObject({
    status: "accepted",
  });
  expect(await listPendingInvitations(client)).toEqual([]);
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

test("identity, invitation and progress views use the new contract fields", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  const client = mockClient(url);
  const me = await currentUser(client);
  expect(me).toEqual({ id: "demo-student", displayName: "学生" });
  expect(identityText(me, true)).toBe(
    "学生（demo-student） · 本机模拟身份，不是正式登录",
  );
  expect(identityText(me, false)).toBe("学生（demo-student）");

  const invitation = await previewInvitation(client, "demo");
  expect(describeTask(invitation, false)).toEqual({
    title: "劳务合同案练习",
    statusText: "待确认",
    inviter: "demo-teacher",
    role: "学生",
    stage: "标注",
    deadline: "未设置（由发起人手动结束）",
    closed: false,
  });
  expect(describeInvitationItem("demo", invitation)).toEqual({
    id: "demo",
    title: "劳务合同案练习",
    description: "学生 · 标注 · 邀请方 demo-teacher",
  });

  const accepted = await acceptWithRecheck(client, "demo");
  if (accepted.kind !== "accepted") throw Error("accept failed");
  expect(describeTask(accepted.assignment, true)).toMatchObject({
    statusText: "已接受",
    inviter: "demo-teacher",
    role: "学生",
  });

  const workspace = await openAssignment(client, "a1");
  const progress = describeProgress(workspace);
  expect(progress).toMatchObject({
    title: "劳务合同案练习",
    inviter: "demo-teacher",
    role: "学生",
    stage: "标注",
    closed: false,
    versionId: "ver-07",
    submission: "未提交",
  });
  expect(JSON.stringify(progress)).not.toContain("个人");
  expect(describeAssignmentItem(workspace.assignment)).toEqual({
    id: "a1",
    title: "劳务合同案练习",
    description: "学生 · 标注 · 邀请方 demo-teacher · 分派 a1",
  });

  const review = await openAssignment(client, "a2");
  expect(describeProgress(review)).toMatchObject({
    title: "劳务合同案复核",
    inviter: "demo-teacher",
    role: "复核者",
    stage: "复核",
    closed: false,
    versionId: "ver-09",
    submission: "已提交（版本 ver-09）",
  });
  expect(describeProgress(review).deadline).toMatch(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
  );
  expect(describeAssignmentItem(review.assignment)).toEqual({
    id: "a2",
    title: "劳务合同案复核",
    description: "复核者 · 复核 · 邀请方 demo-teacher · 分派 a2",
  });

  const graph = await openAssignment(client, "a3");
  expect(describeProgress(graph)).toMatchObject({
    title: "劳务合同案论证图",
    inviter: "demo-reviewer",
    role: "标注者",
    stage: "论证图",
    closed: true,
    versionId: "ver-11",
    submission: "未提交",
  });
  expect(describeAssignmentItem(graph.assignment)).toEqual({
    id: "a3",
    title: "劳务合同案论证图",
    description: "标注者 · 论证图 · 邀请方 demo-reviewer · 分派 a3 · 已结束",
  });

  await callApi(client, "POST", "/assignments/a1/submissions", {
    operationId: "submit7",
    versionId: "ver-07",
  });
  const afterSubmit = describeProgress(await openAssignment(client, "a1"));
  expect(afterSubmit.submission).toBe("已提交（版本 ver-07）");

  expect(deadlineText(null)).toBe("未设置（由发起人手动结束）");
  expect(deadlineText("2026-12-20T10:05:00Z")).toMatch(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
  );
});

test("notifications can be listed, marked read and subscribed", async ({
  onTestFinished,
}) => {
  const url = await mockUrl(onTestFinished);
  const client = mockClient(url);
  const seeded = await listNotifications(client);
  expect(seeded.map((notice) => notice.id)).toEqual(["n2", "n3"]);
  expect(seeded.map(describeNotice)).toMatchObject([
    { id: "n2", title: "可复核", read: false, assignmentId: "a2" },
    { id: "n3", title: "已结束", read: true, assignmentId: "a3" },
  ]);
  expect(describeNotice(seeded[0]!).description).toContain("任务 t2");
  expect(unreadCount(seeded)).toBe(1);
  const accepted = await acceptWithRecheck(client, "demo");
  expect(accepted.kind).toBe("accepted");

  const notices = await listNotifications(client);
  expect(notices.map((notice) => notice.id)).toEqual(["n1", "n2", "n3"]);
  expect(describeNotice(notices[0]!)).toMatchObject({
    id: "n1",
    title: "新任务",
    read: false,
    assignmentId: "a1",
  });
  expect(describeNotice(notices[0]!).description).toContain("任务 t1");
  expect(unreadCount(notices)).toBe(2);
  expect(noticeKindText("due")).toBe("即将截止");
  expect(noticeKindText("something-new")).toBe("任务更新");

  await markNoticeRead(client, "n1");
  expect(unreadCount(await listNotifications(client))).toBe(1);
  await markNoticeRead(client, "n2");
  expect(unreadCount(await listNotifications(client))).toBe(0);
  await expect(markNoticeRead(client, "missing")).rejects.toMatchObject({
    code: "NOT_FOUND",
    status: 404,
  });

  await expect(
    callApi(mockClient(url, "other"), "POST", "/subscriptions", {
      allowed: true,
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(
    await callApi(client, "POST", "/subscriptions", { allowed: true }),
  ).toEqual({ allowed: true });
  expect(
    await callApi(client, "POST", "/subscriptions", { allowed: false }),
  ).toEqual({ allowed: false });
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
  expect(describeLoginError(new ApiError("FORBIDDEN"))).toContain("尚未绑定");
});
