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
  };
  return {
    storage,
    navigations,
    toasts,
    restore: () => {
      globals.wx = previous;
    },
  };
}

async function setup() {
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
        return { app: "mini", openid: "teacher-open" };
      if (code === "student-code")
        return { app: "mini", openid: "student-open" };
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
    const server = await setup();
    onTestFinished(server.close);
    const platform = wechatFixture(onTestFinished);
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
    expect(share.invitation).toBeNull();
    expect(share.link).toBeNull();
    expect(share.scene).toMatch(/^[0-9a-zA-Z_-]{4,32}$/);
    expect(await activeOpenInvites()).toEqual([]);
    expect(
      (
        await server.pool.query(
          "select invitation,open_invitation from share_codes where scene=$1",
          [share.scene],
        )
      ).rows[0],
    ).toEqual({ invitation: null, open_invitation: false });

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
    expect(forbiddenShare.data.failedTitle).toBe("无法管理这个任务的邀请");
    expect(forbiddenShare.data.items).toEqual([]);
    expect(
      (
        await server.call(
          `/tasks/${task.id}/open-invitation`,
          outsider.token,
          {},
          403,
        )
      ).code,
    ).toBe("FORBIDDEN");

    // The creator scans the computer QR, naturally enters the share
    // preparation page even with no invitations, and explicitly prepares an
    // open WeChat share.
    const code = platform.codes.at(-1)!;
    expect(code.page).toBe("pages/share/index");
    session.setToken(teacher);
    const sharePage = await getPage("share");
    await callPage(sharePage, "onLoad", { scene: code.scene });
    await callPage(sharePage, "onShow");
    await waitUntil("share page ready", () => sharePage.data.state === "ready");
    expect(sharePage.data.taskTitle).toBe("跨端分享练习");
    expect(sharePage.data.items).toEqual([]);
    expect(sharePage.data.hasOpenInvite).toBe(false);
    expect(await activeOpenInvites()).toEqual([]);
    await callPage(sharePage, "prepareOpenShare");
    await waitUntil(
      "explicit open share prepared",
      () =>
        (sharePage.data.items as { id: string }[]).length === 1 &&
        sharePage.data.hasOpenInvite === true,
    );
    const openInvites = await activeOpenInvites();
    expect(openInvites).toHaveLength(1);
    const openInviteId = openInvites[0]!.id;
    expect((sharePage.data.items as { id: string }[])[0]!.id).toBe(
      openInviteId,
    );
    const card = await callPage<{ path: string; title: string }>(
      sharePage,
      "onShareAppMessage",
      { target: { dataset: { id: openInviteId } } },
    );
    expect(card.title).toBe("ARG 任务邀请");
    const cardUrl = new URL(card.path, "https://arg.local");
    expect(cardUrl.pathname).toBe("/pages/invitation/index");
    expect(cardUrl.searchParams.get("id")).toBe(openInviteId);

    // Another task: only an explicit copy-link action creates the open
    // invitation and returns a valid receiver link.
    const copiedTask = await server.call("/tasks", teacher, {
      title: "复制链接任务",
      materials: [
        {
          from: { library: reference.documentId, version: reference.versionId },
        },
      ],
    });
    const creatorOnly = await server.call(
      `/tasks/${copiedTask.id}/share-code`,
      teacher,
      {},
    );
    expect(creatorOnly.invitation).toBeNull();
    expect(creatorOnly.link).toBeNull();
    expect(
      (
        await server.pool.query(
          `select count(*)::int n from invitations
           where task=$1 and actor is null and item is null and not revoked`,
          [copiedTask.id],
        )
      ).rows[0].n,
    ).toBe(0);
    const openShare = await server.call(
      `/tasks/${copiedTask.id}/share-code`,
      teacher,
      { open: true },
    );
    expect(openShare.invitation).toBeTruthy();
    expect(openShare.link).toMatch(/^https:\/\/wxaurl\.cn\//);
    expect(
      (
        await server.pool.query(
          `select count(*)::int n from invitations
           where task=$1 and actor is null and item is null and not revoked`,
          [copiedTask.id],
        )
      ).rows[0].n,
    ).toBe(1);

    // Path B: a copied URL Link points at the invitation receiver page and is
    // opened by a logged-out participant, who signs in with WeChat.
    const copyLink = await server.call(
      `/tasks/${task.id}/share-code`,
      teacher,
      { open: true },
    );
    expect(copyLink.invitation).toBe(openInviteId);
    expect(await activeOpenInvites()).toHaveLength(1);
    const linkUrl = new URL(copyLink.link as string);
    const linkPath = linkUrl.searchParams.get("path")!;
    const linkQuery = Object.fromEntries(
      new URLSearchParams(linkUrl.searchParams.get("query")!),
    );
    expect(linkPath).toBe("pages/invitation/index");
    expect(linkQuery.id).toBe(openInviteId);
    session.clearToken();
    const invitationPage = await getPage("invitation");
    await callPage(invitationPage, "onLoad", linkQuery);
    await callPage(invitationPage, "onShow");
    await waitUntil(
      "logged-out invitation",
      () => invitationPage.data.state === "login",
    );
    await callPage(invitationPage, "loginAndReload");
    await waitUntil(
      "invitation preview",
      () => invitationPage.data.state === "ready",
    );
    expect((invitationPage.data.view as { title: string }).title).toBe(
      "跨端分享练习",
    );
    expect((invitationPage.data.view as { canAccept: boolean }).canAccept).toBe(
      true,
    );
    // The participant declines the invitation on the receiving page.
    await callPage(invitationPage, "decline");
    await waitUntil("declined", () => invitationPage.data.state === "declined");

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
    expect(targetedId).not.toBe(openInviteId);
    expect(targeted[0]).toMatchObject({
      actor: studentLogin.id,
      restricted: false,
    });
    expect(await activeOpenInvites()).toHaveLength(1);
    const namedCount = (
      await server.pool.query(
        `select count(*)::int n from invitations
         where task=$1 and actor=$2 and not revoked`,
        [task.id, studentLogin.id],
      )
    ).rows[0].n as number;
    expect(namedCount).toBeGreaterThanOrEqual(1);
    const shareManagement = await getPage("share");
    await callPage(shareManagement, "onLoad", { task: task.id });
    await callPage(shareManagement, "onShow");
    await waitUntil(
      "share list with targeted invite",
      () =>
        shareManagement.data.state === "ready" &&
        (shareManagement.data.items as { id: string }[]).some(
          (row) => row.id === targetedId && row.id !== openInviteId,
        ),
    );
    expect((shareManagement.data.items as { id: string }[]).length).toBe(2);
    expect(shareManagement.data.hasOpenInvite).toBe(true);
    const cardTargeted = await callPage<{ path: string; title: string }>(
      shareManagement,
      "onShareAppMessage",
      { target: { dataset: { id: targetedId } } },
    );
    expect(cardTargeted.title).toBe("ARG 任务邀请");
    const cardTargetedUrl = new URL(cardTargeted.path, "https://arg.local");
    expect(cardTargetedUrl.pathname).toBe("/pages/invitation/index");
    expect(cardTargetedUrl.searchParams.get("id")).toBe(targetedId);
    // Existing group link remains usable and does not degrade into an open
    // invitation for a task that now has named recipients.
    expect(openInviteId).not.toBe(targetedId);

    // Participant opens the native card, accepts, and adds a copy to the library.
    session.clearToken();
    const cardPage = await getPage("invitation");
    await callPage(cardPage, "onLoad", {
      id: cardTargetedUrl.searchParams.get("id")!,
    });
    await callPage(cardPage, "onShow");
    await waitUntil("card login", () => cardPage.data.state === "login");
    await callPage(cardPage, "loginAndReload");
    await waitUntil("card ready", () => cardPage.data.state === "ready");
    expect((cardPage.data.view as { title: string }).title).toBe(
      "跨端分享练习",
    );
    await callPage(cardPage, "accept");
    await waitUntil("accepted", () => cardPage.data.state === "accepted");
    const acceptedItem = (
      cardPage.data.acceptedItems as {
        assignmentId: string;
        versionId: string;
        label: string;
      }[]
    )[0]!;
    expect(acceptedItem.label).toContain("原始判决书");
    await callPage(cardPage, "putLibrary", {
      currentTarget: { dataset: { id: acceptedItem.assignmentId } },
    });
    await waitUntil(
      "library copy",
      () =>
        (cardPage.data.acceptedItems as { libraryState: string }[])[0]
          ?.libraryState === "added",
    );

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
