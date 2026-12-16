import { once } from "node:events";
import { expect, test } from "vitest";
import { createMock } from "../scripts/mock.mts";
import {
  acceptWithRecheck,
  listAssignments,
  previewInvitation,
} from "../apps/miniprogram/miniprogram/services/api";
import {
  ApiError,
  type Client,
  callApi,
} from "../apps/miniprogram/miniprogram/services/client";
import type { Transport } from "../apps/miniprogram/miniprogram/services/transport";
import { describeError } from "../apps/miniprogram/miniprogram/services/view";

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
    space: "个人",
  });
  expect(await listAssignments(client)).toEqual([]);

  let dropNext = true;
  const lossy = mockClient(url, "demo-student", (transport) => async (req) => {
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
