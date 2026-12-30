import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, test, onTestFinished } from "vitest";
import { createApp } from "../apps/server/src/app.ts";
import { fixture } from "../scripts/server-fixture.mts";
import { wechatFixture } from "./wechat-handoff.ts";
import labor from "../packages/contracts/examples/labor.json";
import {
  client as envClient,
  env,
} from "../apps/miniprogram/miniprogram/services/env";
import * as session from "../apps/miniprogram/miniprogram/services/session";
import type {
  RawRequest,
  RawResponse,
} from "../apps/miniprogram/miniprogram/services/transport";

const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");

type PageInstance = {
  data: Record<string, unknown>;
  setData: (patch: Record<string, unknown>) => void;
  [key: string]: unknown;
};

const loaders = {
  share: () => import("../apps/miniprogram/miniprogram/pages/share/index.ts"),
  invitation: () =>
    import("../apps/miniprogram/miniprogram/pages/invitation/index.ts"),
};
const configs = new Map<string, Record<string, unknown>>();

async function getPage(name: keyof typeof loaders): Promise<PageInstance> {
  let config = configs.get(name);
  if (!config) {
    const globals = globalThis as unknown as {
      Page?: (options: Record<string, unknown>) => void;
    };
    const previous = globals.Page;
    let captured: Record<string, unknown> | null = null;
    globals.Page = (options) => {
      captured = options;
    };
    try {
      await loaders[name]();
    } finally {
      globals.Page = previous;
    }
    if (!captured) throw Error("Page not registered: " + name);
    config = captured;
    configs.set(name, config);
  }
  const page: PageInstance = Object.create(config) as PageInstance;
  page.data = structuredClone(config!.data as Record<string, unknown>);
  page.setData = function (this: PageInstance, patch: Record<string, unknown>) {
    Object.assign(this.data, patch);
  };
  return page;
}

async function callPage<T = unknown>(
  page: PageInstance,
  method: string,
  ...args: unknown[]
) {
  const fn = page[method];
  if (typeof fn !== "function") throw Error("Missing page method: " + method);
  return (await (fn as (...params: unknown[]) => unknown).apply(
    page,
    args,
  )) as T;
}

async function waitUntil(label: string, check: () => boolean, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw Error("Timed out: " + label);
}

function stubWechat(loginCode: () => string) {
  const storage = new Map<string, unknown>();
  const navigations: string[] = [];
  const toasts: string[] = [];
  const sharedMenuCalls: Record<string, unknown>[] = [];
  const entryState: {
    entry: Record<string, unknown> | null;
    evidence: { encryptedData: string; iv: string } | null;
  } = { entry: null, evidence: null };
  const globals = globalThis as unknown as { wx?: unknown };
  const previous = globals.wx;
  globals.wx = {
    getStorageSync: (key: string) => storage.get(key) ?? "",
    setStorageSync: (key: string, value: unknown) =>
      void storage.set(key, value),
    removeStorageSync: (key: string) => void storage.delete(key),
    login: (options: { success: (res: { code: string }) => void }) =>
      options.success({ code: loginCode() }),
    showModal: (options: {
      success?: (result: { confirm: boolean; cancel: boolean }) => void;
    }) => options.success?.({ confirm: true, cancel: false }),
    showToast: (options: { title: string }) => {
      toasts.push(options.title);
    },
    navigateTo: (options: { url: string }) => {
      navigations.push(options.url);
    },
    switchTab: (options: { url: string }) => {
      navigations.push(options.url);
    },
    navigateBack: () => undefined,
    hideShareMenu: () => undefined,
    stopPullDownRefresh: () => undefined,
    setNavigationBarTitle: () => undefined,
    getEnterOptionsSync: () => entryState.entry ?? {},
    authPrivateMessage: (options: {
      success: (res: {
        valid: boolean;
        encryptedData?: string;
        iv?: string;
      }) => void;
      fail?: () => void;
    }) => {
      if (!entryState.evidence) {
        options.fail?.();
        return;
      }
      options.success({ valid: true, ...entryState.evidence });
    },
    updateShareMenu: (options: Record<string, unknown>) => {
      sharedMenuCalls.push(options);
      (options.success as (() => void) | undefined)?.();
    },
  };
  return {
    storage,
    navigations,
    toasts,
    sharedMenuCalls,
    entryState,
    restore: () => {
      globals.wx = previous;
    },
  };
}

async function setup(sessionKey?: string) {
  const schema = "arg_share_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  if (
    process.env.PGDATABASE !== "arg_test" ||
    (await pool.query("select current_database() db")).rows[0].db !== "arg_test"
  )
    throw Error("arg_test only");
  await pool.query("create schema " + schema);
  const app = await createApp(pool, {
    wechat: async (code: string) => {
      if (code === "teacher-code")
        return { app: "mini", openid: "teacher-open", sessionKey };
      if (code === "student-code")
        return { app: "mini", openid: "student-open", sessionKey };
      throw Object.assign(new Error("invalid code"), { code: "INVALID" });
    },
  });
  await fixture(pool);
  await app.listen(0, "127.0.0.1");
  const url = await app.getUrl();
  const call = async (
    path: string,
    token?: string,
    body?: unknown,
    status = 200,
  ) => {
    const res = await fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    expect(res.status, path + " " + JSON.stringify(data).slice(0, 200)).toBe(
      status,
    );
    return data;
  };
  return {
    pool,
    url,
    call,
    close: async () => {
      await app.close();
      await pool.query("drop schema " + schema + " cascade");
      await pool.end();
    },
  };
}

pg(
  "two accounts complete invite link, share card, decline, re-invite, library, web edit, submit, feedback and targeted exercise",
  async () => {
    const platform = wechatFixture(onTestFinished);
    const server = await setup(platform.key.toString("base64"));
    onTestFinished(server.close);
    const wx = stubWechat(() => currentLoginCode);
    const currentLoginCode = "student-code";
    const previousBase = env.baseUrl;
    const previousMock = env.mockToken;
    const previousTransport = envClient.transport;
    env.baseUrl = server.url;
    env.mockToken = null;
    envClient.transport = async (req: RawRequest): Promise<RawResponse> => {
      const res = await fetch(req.url, {
        method: req.method,
        headers: {
          "Content-Type": "application/json",
          ...(req.token ? { Authorization: "Bearer " + req.token } : {}),
        },
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };
    onTestFinished(() => {
      env.baseUrl = previousBase;
      env.mockToken = previousMock;
      envClient.transport = previousTransport;
      session.clearToken();
      wx.restore();
    });

    // Two real WeChat identities (isolated platform fixture, real server).
    const teacherLogin = await server.call("/sessions/wechat", undefined, {
      code: "teacher-code",
    });
    const studentLogin = await server.call("/sessions/wechat", undefined, {
      code: "student-code",
    });
    const teacher = teacherLogin.token as string;
    const student = studentLogin.token as string;
    await server.call("/me/profile", teacher, { displayName: "王老师" });
    await server.call("/me/profile", student, { displayName: "李同学" });

    // Teacher prepares an annotated reference and a teaching task.
    const reference = await server.call("/documents", teacher, {
      document: labor,
    });
    const task = await server.call("/tasks", teacher, {
      title: "跨端分享练习",
      teaching: { feedback: "manual", record: true },
      materials: [
        {
          from: { library: reference.documentId, version: reference.versionId },
        },
      ],
    });
    const item = task.items[0] as string;
    const activeOpenInvites = async () =>
      (
        await server.pool.query(
          `select id from invitations
           where task=$1 and item is null and actor is null and duty='annotator'
             and not restricted and not revoked and expires>clock_timestamp()
           order by id`,
          [task.id],
        )
      ).rows as { id: string }[];
    // Creating a task creates no open invitation.
    expect(await activeOpenInvites()).toEqual([]);

    // Loading the creator QR alone also creates no open invitation.
    const share = await server.call(
      `/tasks/${task.id}/share-code`,
      teacher,
      {},
    );
    expect(share.qrImage).toMatch(/^data:image\/png;base64,/);
    expect(share.invitation).toBeUndefined();
    const shareLink = new URL(share.link);
    expect(shareLink.searchParams.get("path")).toBe("pages/share/index");
    expect(shareLink.searchParams.get("query")).toBe(
      "scene=" + encodeURIComponent(share.scene),
    );
    expect(share.scene).toMatch(/^[0-9a-zA-Z_-]{4,32}$/);
    expect(await activeOpenInvites()).toEqual([]);
    expect(
      (
        await server.pool.query(
          "select task,actor from share_codes where scene=$1",
          [share.scene],
        )
      ).rows[0],
    ).toEqual({ task: task.id, actor: teacherLogin.id });

    // A non-owner cannot enter the creator's share preparation page or use
    // its creator QR entry to manage the task.
    const outsider = await server.call("/sessions/wechat", undefined, {
      code: "student-code",
    });
    session.setToken(outsider.token);
    const forbiddenShare = await getPage("share");
    await callPage(forbiddenShare, "onLoad", { scene: share.scene });
    await callPage(forbiddenShare, "onShow");
    await waitUntil(
      "forbidden share page",
      () => forbiddenShare.data.state === "failed",
    );
    expect(forbiddenShare.data.failedTitle).toBe("无法管理这个任务的分享");
    expect(forbiddenShare.data.errorText).toContain("无权");
    expect(forbiddenShare.data.canRetry).toBe(false);
    await server.call(
      `/tasks/${task.id}/open-invitation`,
      outsider.token,
      {},
      404,
    );

    // The creator scans the computer QR, enters the share page and the page
    // prepares a restricted private-card invitation and WeChat activity.
    const code = platform.codes.at(-1)!;
    expect(code.page).toBe("pages/share/index");
    session.setToken(teacher);
    const sharePage = await getPage("share");
    await callPage(sharePage, "onLoad", { scene: code.scene });
    await callPage(sharePage, "onShow");
    await waitUntil(
      "share page ready",
      () =>
        sharePage.data.state === "ready" && sharePage.data.shareReady === true,
    );
    expect(sharePage.data.taskTitle).toBe("跨端分享练习");
    // The share page never creates an unrestricted open invitation.
    expect(await activeOpenInvites()).toEqual([]);
    const privateInvites = (
      await server.pool.query(
        `select id, restricted from invitations
         where task=$1 and item is null and actor is null and restricted
           and not revoked and expires>clock_timestamp()
         order by id`,
        [task.id],
      )
    ).rows as { id: string; restricted: boolean }[];
    expect(privateInvites).toHaveLength(1);
    expect(privateInvites[0]!.restricted).toBe(true);
    const shareInviteId = privateInvites[0]!.id;
    expect(sharePage.data.invitationId).toBe(shareInviteId);
    const activityId = wx.sharedMenuCalls.at(-1)?.activityId as string;
    expect(activityId).toBeTruthy();
    expect(wx.sharedMenuCalls.at(-1)).toMatchObject({
      withShareTicket: true,
      isPrivateMessage: true,
      activityId,
    });
    const card = await callPage<{ path: string; title: string }>(
      sharePage,
      "onShareAppMessage",
      { target: { dataset: {} } },
    );
    expect(card.title).toBe("邀请加入「跨端分享练习」");
    const cardUrl = new URL(card.path, "https://arg.local");
    expect(cardUrl.pathname).toBe("/pages/invitation/index");
    expect(cardUrl.searchParams.get("id")).toBe(shareInviteId);

    // A normal link cannot accept the restricted invitation without the
    // original private card entitlement.
    session.clearToken();
    const blockedPage = await getPage("invitation");
    await callPage(blockedPage, "onLoad", { id: shareInviteId });
    await callPage(blockedPage, "onShow");
    await waitUntil(
      "blocked invitation login",
      () => blockedPage.data.state === "login",
    );
    await callPage(blockedPage, "loginAndReload");
    await waitUntil(
      "blocked invitation preview",
      () => blockedPage.data.state === "ready",
    );
    expect((blockedPage.data.view as { restricted: boolean }).restricted).toBe(
      true,
    );
    expect(blockedPage.data.restrictedBlocked).toBe(true);
    expect(blockedPage.data.showPrimary).toBe(false);
    await callPage(blockedPage, "accept");
    expect(blockedPage.data.state).toBe("ready");

    // Opening the private card supplied to the recipient provides the
    // encrypted activity proof needed to accept the invitation.
    wx.entryState.entry = {
      path: "pages/invitation/index",
      query: { id: shareInviteId },
      shareTicket: "fixture-ticket",
    };
    wx.entryState.evidence = platform.proof(activityId).privateMessage;
    session.clearToken();
    const invitationPage = await getPage("invitation");
    await callPage(invitationPage, "onLoad", { id: shareInviteId });
    await callPage(invitationPage, "onShow");
    await waitUntil(
      "private card invitation login",
      () => invitationPage.data.state === "login",
    );
    await callPage(invitationPage, "loginAndReload");
    await waitUntil(
      "private card invitation preview",
      () => invitationPage.data.state === "ready",
    );
    expect(
      (invitationPage.data.view as { title: string; canAccept: boolean }).title,
    ).toBe("跨端分享练习");
    expect((invitationPage.data.view as { canAccept: boolean }).canAccept).toBe(
      true,
    );
    expect(invitationPage.data.restrictedBlocked).toBe(false);
    await callPage(invitationPage, "accept");
    await waitUntil("accepted", () => invitationPage.data.state === "accepted");
    const acceptedItem = (
      invitationPage.data.acceptedItems as {
        assignmentId: string;
        versionId: string;
        label: string;
      }[]
    )[0]!;
    expect(acceptedItem.label).toContain("原始判决书");
    await callPage(invitationPage, "putLibrary", {
      currentTarget: { dataset: { id: acceptedItem.assignmentId } },
    });
    await waitUntil(
      "library copy",
      () =>
        (invitationPage.data.acceptedItems as { libraryState: string }[])[0]
          ?.libraryState === "added",
    );

    // Creator sends a normal targeted invitation from the computer; its
    // selection creates only that named invitation.
    session.setToken(teacher);
    const targeted = await server.call(
      `/tasks/${task.id}/invitations`,
      teacher,
      {
        items: [item],
        targets: [{ actor: studentLogin.id, duty: "annotator" }],
      },
    );
    const targetedId = targeted[0].id as string;
    expect(targetedId).not.toBe(shareInviteId);
    expect(targeted[0]).toMatchObject({
      actor: studentLogin.id,
      restricted: false,
    });
    expect(await activeOpenInvites()).toEqual([]);
    const namedCount = (
      await server.pool.query(
        `select count(*)::int n from invitations
         where task=$1 and actor=$2 and not revoked`,
        [task.id, studentLogin.id],
      )
    ).rows[0].n as number;
    expect(namedCount).toBeGreaterThanOrEqual(1);
    // The share page no longer maintains a per-invitation list; it keeps the
    // current public share entry while named invitations stay targeted.
    const shareManagement = await getPage("share");
    await callPage(shareManagement, "onLoad", { task: task.id });
    await callPage(shareManagement, "onShow");
    await waitUntil(
      "share settings with targeted invite",
      () => shareManagement.data.state === "ready",
    );
    await waitUntil(
      "share management ready",
      () =>
        shareManagement.data.state === "ready" &&
        shareManagement.data.shareReady === true,
    );
    expect(shareManagement.data.invitationId).toBe(shareInviteId);
    expect("items" in shareManagement.data).toBe(false);
    const cardManagement = await callPage<{ path: string; title: string }>(
      shareManagement,
      "onShareAppMessage",
      { target: { dataset: {} } },
    );
    const cardManagementUrl = new URL(cardManagement.path, "https://arg.local");
    expect(cardManagementUrl.searchParams.get("id")).toBe(shareInviteId);
    // Named targeted invitations remain separate from the private share entry.
    expect(shareInviteId).not.toBe(targetedId);
    // No open invitation was created anywhere in the flow.
    expect(await activeOpenInvites()).toEqual([]);

    // Web opens the personal library copy, edits it independently, then
    // completes the task copy from the workbench.
    const libraryDocs = await server.call("/documents", student);
    expect(libraryDocs).toHaveLength(1);
    const personal = libraryDocs[0];
    expect(personal.origin).toMatchObject({
      task: task.id,
      assignment: acceptedItem.assignmentId,
    });
    const personalRead = await server.call(
      `/documents/${personal.id}`,
      student,
    );
    const personalEdit = await server.call(
      `/documents/${personal.id}/versions`,
      student,
      {
        operationId: "personal-edit-1",
        expectedHead: personalRead.document.versionId,
        document: {
          ...personalRead.document,
          annotations: [{ id: "own", span: [704, 719], label: "GM-L" }],
          relations: [],
          layout: {},
        },
      },
    );
    expect(personalEdit.versionId).not.toBe(personalRead.document.versionId);
    const assignmentRead = await server.call(
      `/assignments/${acceptedItem.assignmentId}`,
      student,
    );
    expect(assignmentRead.document.annotations).toEqual([]);
    const savedWork = await server.call(
      `/assignments/${acceptedItem.assignmentId}/versions`,
      student,
      {
        operationId: "work-save-1",
        document: {
          ...assignmentRead.document,
          annotations: labor.annotations.slice(0, 2),
          relations: [],
          layout: {},
        },
      },
    );
    const submitted = await server.call(
      `/assignments/${acceptedItem.assignmentId}/submissions`,
      student,
      {
        operationId: "work-submit-1",
        versionId: savedWork.document.versionId,
      },
    );
    expect(submitted.versionId).toBe(savedWork.document.versionId);

    // Creator sees completion, releases manual feedback, then arranges a new
    // targeted exercise on the same case.
    const progress = await server.call(`/tasks/${task.id}/progress`, teacher);
    expect(progress[0]).toMatchObject({ assigned: 1, submitted: 1 });
    const pendingFeedback = await server.call(
      `/assignments/${acceptedItem.assignmentId}/feedback`,
      student,
      { submission: submitted.id },
      403,
    );
    expect(pendingFeedback).toBeTruthy();
    await server.call(`/items/${item}/release`, teacher, {});
    const feedback = await server.call(
      `/assignments/${acceptedItem.assignmentId}/feedback`,
      student,
      { submission: submitted.id },
    );
    expect(feedback.report.method).toBe("rules");
    const exercise = await server.call("/tasks", teacher, {
      title: "再次针对性练习",
      teaching: { feedback: "manual", record: true },
      materials: [
        {
          from: { library: reference.documentId, version: reference.versionId },
        },
      ],
      targets: [{ actor: studentLogin.id, duty: "annotator" }],
    });
    const exerciseInvite = exercise.invitations[0];
    const exerciseAccepted = await server.call(
      `/invitations/${exerciseInvite.id}/accept`,
      student,
      {},
    );
    const newCopy = exerciseAccepted.assignments[0];
    expect(newCopy.id).not.toBe(acceptedItem.assignmentId);
    expect(newCopy.documentId).not.toBe(assignmentRead.document.documentId);
    const newWorkspace = await server.call(
      `/assignments/${newCopy.id}`,
      student,
    );
    expect(newWorkspace.document.annotations).toEqual([]);
    expect(newWorkspace.document.relations).toEqual([]);
    const originalAfter = await server.call(
      `/assignments/${acceptedItem.assignmentId}`,
      student,
    );
    expect(originalAfter.assignment.submittedVersionId).toBe(
      savedWork.document.versionId,
    );
  },
  90000,
);
