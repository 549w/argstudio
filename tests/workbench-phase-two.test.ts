import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { workbenchApi, type ApiResult } from "../apps/workbench/src/api";
import { createWorkbenchStore } from "../apps/workbench/src/state/workbenchStore";

beforeEach(() => {
  vi.stubEnv("VITE_ARG_API_BASE_URL", "");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each(["web", "electron"] as const)(
  "starts %s confirmation without a session or a token in the URL",
  async (client) => {
    const send = vi.fn(async () =>
      Response.json({ code: "PROVIDER_UNAVAILABLE" }, { status: 503 }),
    );
    vi.stubGlobal("fetch", send);
    await expect(
      workbenchApi("").startDeviceLogin(client),
    ).rejects.toMatchObject({
      status: 503,
      code: "PROVIDER_UNAVAILABLE",
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      "/api/sessions/device",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client }),
      }),
    );
  },
);

const session = { id: "student", token: "device-session" };

function deviceWorkspace(identity: string, logout?: () => Promise<Response>) {
  const readLibrary = vi.fn(async () => "[]");
  vi.stubGlobal("window", { argDesktop: { readLibrary } });
  const send = vi.fn(async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("Authorization")).toBe(
      `Bearer ${session.token}`,
    );
    switch (url) {
      case "/api/me":
        return Response.json({ id: identity });
      case "/api/tasks":
      case "/api/assignments":
      case "/api/invitations":
      case "/api/documents":
        return Response.json([]);
      case "/api/sessions/logout":
        return logout ? logout() : Response.json({ ok: true });
      default:
        throw new Error(`Unexpected request ${url}`);
    }
  });
  vi.stubGlobal("fetch", send);
  return { workbench: createWorkbenchStore(), readLibrary, send };
}

it("rejects a device approval whose identity differs without opening a session", async () => {
  const { workbench } = deviceWorkspace("different-student");
  await workbench.signInDevice(session);
  expect(workbench.owner.value).toBe("");
  expect(workbench.token.value).toBe("");
  expect(workbench.notice.value).toContain("设备会话身份不一致");
});

it("opens a cloud workspace after device approval and clears it on logout", async () => {
  const { workbench, send } = deviceWorkspace(session.id);
  await workbench.signInDevice(session);
  expect(workbench.owner.value).toBe(session.id);
  expect(workbench.token.value).toBe(session.token);
  expect(workbench.initialized.value).toBe(false);
  await workbench.signOut();
  expect(send.mock.calls.at(-1)?.[0]).toBe("/api/sessions/logout");
  expect(workbench.owner.value).toBe("");
  expect(workbench.token.value).toBe("");
  expect(workbench.library.value).toEqual([]);
  expect(workbench.notice.value).toBe("");
});

it("closes the signed-in workspace when offline logout cannot reach the server", async () => {
  let clearedAtLogout = false;
  const { workbench } = deviceWorkspace(session.id, async () => {
    clearedAtLogout = workbench.token.value === "";
    throw new TypeError("offline");
  });
  await workbench.signInDevice(session);
  await workbench.signOut();
  expect(clearedAtLogout).toBe(true);
  expect(workbench.notice.value).toContain("服务端会话注销未确认");
});

const submission: ApiResult<"assignmentHistory">["submissions"][number] = {
  id: "submission-8",
  version: "version-8",
  operationId: "confirmed-operation/8",
  stage: "annotation",
  created: "2026-01-01T00:00:00Z",
};
const receipt = {
  id: submission.id,
  versionId: submission.version,
  assignmentId: "assignment-1",
};

it("recovers the original V8 receipt using its historical operation ID", async () => {
  const send = vi.fn(async () => Response.json(receipt));
  vi.stubGlobal("fetch", send);
  await expect(
    workbenchApi(session.token).submissionReceipt(
      receipt.assignmentId,
      submission,
    ),
  ).resolves.toEqual(receipt);
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "/api/operations/confirmed-operation%2F8",
    expect.objectContaining({ method: "GET" }),
  );
});

it("keeps a device session across reload and drops it on logout or expiry", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  const readLibrary = vi.fn(async () => "[]");
  vi.stubGlobal("window", {
    argDesktop: {
      readLibrary,
      writeLibrary: vi.fn(async () => undefined),
    },
  });
  const server = { expire: false };
  const send = vi.fn(async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("Authorization")).toBe(
      `Bearer ${session.token}`,
    );
    if (server.expire)
      return Response.json({ code: "UNAUTHENTICATED" }, { status: 401 });
    switch (url) {
      case "/api/me":
        return Response.json({ id: session.id });
      case "/api/tasks":
      case "/api/assignments":
      case "/api/invitations":
      case "/api/documents":
        return Response.json([]);
      case "/api/sessions/logout":
        return Response.json({ ok: true });
      default:
        throw new Error(`Unexpected request ${url}`);
    }
  });
  vi.stubGlobal("fetch", send);

  const first = createWorkbenchStore();
  await first.signInDevice(session);
  expect(storage.get("arg.session.token")).toBe(session.token);

  const restored = createWorkbenchStore();
  await restored.restore();
  expect(restored.owner.value).toBe(session.id);
  expect(restored.token.value).toBe(session.token);
  await restored.signOut();
  expect(storage.has("arg.session.token")).toBe(false);
  expect(restored.token.value).toBe("");
  expect(restored.owner.value).toBe("");

  storage.set("arg.session.token", session.token);
  server.expire = true;
  const expired = createWorkbenchStore();
  await expired.restore();
  expect(storage.has("arg.session.token")).toBe(false);
  expect(expired.token.value).toBe("");
  expect(expired.owner.value).toBe("");
});

it("stores an Electron session through the encrypted desktop bridge", async () => {
  vi.stubGlobal("sessionStorage", undefined);
  const calls: string[] = [];
  let stored: string | null = null;
  const readLibrary = vi.fn(async () => "[]");
  vi.stubGlobal("window", {
    argDesktop: {
      readLibrary,
      writeLibrary: vi.fn(async () => undefined),
      readSession: vi.fn(async () => {
        calls.push("read");
        return stored;
      }),
      writeSession: vi.fn(async (token: string) => {
        calls.push("write");
        stored = token;
        return true;
      }),
      clearSession: vi.fn(async () => {
        calls.push("clear");
        stored = null;
      }),
    },
  });
  const send = vi.fn(async (url: string) => {
    switch (url) {
      case "/api/me":
        return Response.json({ id: session.id });
      case "/api/tasks":
      case "/api/assignments":
      case "/api/invitations":
      case "/api/documents":
        return Response.json([]);
      case "/api/sessions/logout":
        return Response.json({ ok: true });
      default:
        throw new Error(`Unexpected request ${url}`);
    }
  });
  vi.stubGlobal("fetch", send);

  const first = createWorkbenchStore();
  await first.signInDevice(session);
  expect(stored).toBe(session.token);
  expect(calls).toContain("write");

  const restored = createWorkbenchStore();
  await restored.restore();
  expect(restored.owner.value).toBe(session.id);
  expect(restored.token.value).toBe(session.token);
  expect(calls).toContain("read");

  await restored.signOut();
  expect(stored).toBeNull();
  expect(calls).toContain("clear");
  expect(restored.token.value).toBe("");
});

it("does not request a receipt for an old submission with no operation ID", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  await expect(
    workbenchApi(session.token).submissionReceipt(receipt.assignmentId, {
      ...submission,
      operationId: null,
    }),
  ).resolves.toBeUndefined();
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ["assignment", { ...receipt, assignmentId: "other-assignment" }],
  ["submission", { ...receipt, id: "other-submission" }],
  ["version", { ...receipt, versionId: "version-9" }],
])("rejects a receipt with a mismatched %s", async (_field, response) => {
  vi.stubGlobal("fetch", async () => Response.json(response));
  await expect(
    workbenchApi(session.token).submissionReceipt(
      receipt.assignmentId,
      submission,
    ),
  ).rejects.toThrow("回执与历史提交不匹配");
});
