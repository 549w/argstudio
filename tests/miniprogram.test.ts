import { once } from "node:events";
import { expect, test } from "vitest";
import { createMock } from "../scripts/mock.mts";
import {
  acceptWithRecheck,
  currentUser,
  listAssignments,
  openAssignment,
  previewInvitation,
} from "../apps/miniprogram/miniprogram/services/api";
import {
  ApiError,
  type Client,
  callApi,
} from "../apps/miniprogram/miniprogram/services/client";
import type { Transport } from "../apps/miniprogram/miniprogram/services/transport";
import {
  deadlineText,
  describeAssignmentItem,
  describeError,
  describeProgress,
  describeTask,
  identityText,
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
  expect(await listAssignments(client)).toEqual([]);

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
  expect(await listAssignments(client)).toHaveLength(1);
  expect(await previewInvitation(client, "demo")).toMatchObject({
    status: "accepted",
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
    description: "学生 · 标注",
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
