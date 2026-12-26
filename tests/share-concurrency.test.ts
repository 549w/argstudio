import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { test, expect, vi, onTestFinished } from "vitest";
import { createApp } from "../apps/server/src/app.ts";
import { fixture } from "../scripts/server-fixture.mts";
import { digest } from "../apps/server/src/db.ts";
import labor from "../packages/contracts/examples/labor.json";

const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");

type Response = { status: number; data: Record<string, unknown> };
type Outcome = "ok" | number | "throw";
type Handler = (body: Record<string, unknown>) => Promise<Outcome>;

function gate(outcome: Outcome) {
  let enteredResolve!: () => void;
  const entered = new Promise<void>((resolve) => {
    enteredResolve = resolve;
  });
  let releaseResolve!: () => void;
  const released = new Promise<void>((resolve) => {
    releaseResolve = resolve;
  });
  let seen: Record<string, unknown> | undefined;
  const handler: Handler = async (body) => {
    seen = body;
    enteredResolve();
    await released;
    return outcome;
  };
  return {
    handler,
    entered,
    release: () => releaseResolve(),
    get body() {
      return seen!;
    },
  };
}

function invitationIdFromLink(link: string | null) {
  expect(link).toBeTruthy();
  const url = new URL(link!);
  expect(url.searchParams.get("path")).toBe("pages/invitation/index");
  return new URLSearchParams(url.searchParams.get("query") ?? "").get("id")!;
}

async function setup() {
  const schema = "arg_share_race_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  if (
    process.env.PGDATABASE !== "arg_test" ||
    (await pool.query("select current_database() db")).rows[0].db !== "arg_test"
  )
    throw Error("arg_test only");
  await pool.query("create schema " + schema);
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
  vi.stubEnv("WECHAT_TOKEN_AUTO", "off");
  vi.stubEnv("WECHAT_APP_ID", "mini");
  vi.stubEnv("WECHAT_APP_SECRET", "test-only");
  const originalFetch = globalThis.fetch;
  const linkHandlers: Handler[] = [];
  const codeHandlers: Handler[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const raw =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const url = new URL(raw);
      if (url.hostname === "127.0.0.1") return originalFetch(input, init);
      if (url.origin !== "https://api.weixin.qq.com")
        throw new Error("unexpected host " + url.hostname);
      if (url.pathname === "/wxa/generate_urllink") {
        if (url.searchParams.get("access_token") !== "test-only")
          throw new Error("unknown token");
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const handler = linkHandlers.shift();
        const outcome = handler ? await handler(body) : "ok";
        if (outcome === "throw") throw new Error("link network failure");
        if (typeof outcome === "number")
          return Response.json({ errcode: outcome, errmsg: "fixture" });
        return Response.json({
          errcode: 0,
          url_link:
            "https://wxaurl.cn/fixture?path=" +
            encodeURIComponent(String(body.path)) +
            "&query=" +
            encodeURIComponent(String(body.query)),
        });
      }
      if (url.pathname === "/wxa/getwxacodeunlimit") {
        if (url.searchParams.get("access_token") !== "test-only")
          throw new Error("unknown token");
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const handler = codeHandlers.shift();
        const outcome = handler ? await handler(body) : "ok";
        if (outcome === "throw") throw new Error("code network failure");
        if (typeof outcome === "number")
          return Response.json({ errcode: outcome, errmsg: "fixture" });
        return new Response(Buffer.from("mini-code"), {
          headers: { "Content-Type": "image/png" },
        });
      }
      throw new Error("unexpected adapter " + url.pathname);
    },
  );
  const app = await createApp(pool);
  await fixture(pool);
  await app.listen(0, "127.0.0.1");
  const baseUrl = await app.getUrl();
  const request = async (
    path: string,
    token?: string,
    body?: unknown,
  ): Promise<Response> => {
    const res = await fetch(baseUrl + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: res.status,
      data: (await res.json()) as Record<string, unknown>,
    };
  };
  let seq = 0;
  const makeTask = async (title: string) => {
    const res = await request("/tasks", "teacher", {
      title: `并发分享-${title}-${++seq}`,
      materials: [{ from: { document: labor } }],
    });
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    return res.data as { id: string; items: string[] };
  };
  const activeOpenInvites = async (task: string) =>
    (
      await pool.query(
        `select id from invitations
         where task=$1 and item is null and actor is null and duty='annotator'
           and not restricted and not revoked and activated_at is not null
           and expires>clock_timestamp()
         order by id`,
        [task],
      )
    ).rows as { id: string }[];
  const allInvitations = async (task: string) =>
    (
      await pool.query(
        `select id,revoked,activated_at,restricted,actor,item from invitations
         where task=$1 order by id`,
        [task],
      )
    ).rows as Array<{
      id: string;
      revoked: boolean;
      activated_at: Date | null;
      restricted: boolean;
      actor: string | null;
      item: string | null;
    }>;
  const shareRows = async (task: string) =>
    (
      await pool.query(
        "select scene,invitation,open_invitation from share_codes where task=$1 order by scene",
        [task],
      )
    ).rows as Array<{
      scene: string;
      invitation: string | null;
      open_invitation: boolean;
    }>;
  const acceptLink = async (link: unknown, actor: string) => {
    const id = invitationIdFromLink(link as string | null);
    const preview = await request("/invitations/" + id, actor);
    expect(preview.status, JSON.stringify(preview.data)).toBe(200);
    expect(preview.data).toMatchObject({ canAccept: true, status: "pending" });
    const accepted = await request("/invitations/" + id + "/accept", actor, {});
    expect(accepted.status, JSON.stringify(accepted.data)).toBe(200);
    expect(accepted.data).toMatchObject({ status: "accepted" });
    const row = (
      await pool.query(
        "select revoked from acceptances where invitation=$1 and actor=$2",
        [id, actor],
      )
    ).rows[0];
    expect(row).toEqual({ revoked: false });
    return id;
  };
  const close = async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app.close();
    await pool.query("drop schema " + schema + " cascade");
    await pool.end();
  };
  return {
    pool,
    request,
    makeTask,
    activeOpenInvites,
    allInvitations,
    shareRows,
    acceptLink,
    linkHandlers,
    codeHandlers,
    close,
  };
}

pg(
  "concurrent share links keep successful invitations and only activate issued links",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    const { request, makeTask, activeOpenInvites, allInvitations, acceptLink } =
      server;

    // 1. A creates, B reuses, B succeeds, A fails: B's link must stay valid.
    {
      const task = await makeTask("一成一败");
      const linkA = gate("throw");
      const linkB = gate("ok");
      server.linkHandlers.push(linkA.handler, linkB.handler);
      const pendingA = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkA.entered;
      const pendingB = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkB.entered;
      linkB.release();
      const resB = await pendingB;
      expect(resB.status, JSON.stringify(resB.data)).toBe(200);
      expect(resB.data.link).toBeTruthy();
      expect(resB.data.qrImage).toBeTruthy();
      const idB = invitationIdFromLink(resB.data.link as string);
      expect(resB.data.invitation).toBe(idB);
      linkA.release();
      const resA = await pendingA;
      expect(resA.status, JSON.stringify(resA.data)).toBe(200);
      expect(resA.data.link).toBeNull();
      expect((await activeOpenInvites(task.id)).map((row) => row.id)).toEqual([
        idB,
      ]);
      expect(await server.allInvitations(task.id)).toHaveLength(1);
      expect(await acceptLink(resB.data.link, "demo-student")).toBe(idB);
    }

    // 2. A creates, B reuses, A fails before B succeeds.
    {
      const task = await makeTask("先败后成");
      const linkA = gate("throw");
      const linkB = gate("ok");
      server.linkHandlers.push(linkA.handler, linkB.handler);
      const pendingA = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkA.entered;
      const pendingB = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkB.entered;
      const before = await allInvitations(task.id);
      expect(before).toHaveLength(1);
      expect(before[0]).toMatchObject({ revoked: true, activated_at: null });
      linkA.release();
      const resA = await pendingA;
      expect(resA.status, JSON.stringify(resA.data)).toBe(200);
      expect(resA.data.invitation).toBeNull();
      expect(resA.data.link).toBeNull();
      expect(await activeOpenInvites(task.id)).toEqual([]);
      expect(await allInvitations(task.id)).toHaveLength(1);
      linkB.release();
      const resB = await pendingB;
      expect(resB.status, JSON.stringify(resB.data)).toBe(200);
      const idB = invitationIdFromLink(resB.data.link as string);
      expect((await activeOpenInvites(task.id)).map((row) => row.id)).toEqual([
        idB,
      ]);
      expect(await acceptLink(resB.data.link, "demo-student")).toBe(idB);
    }

    // 3. A succeeds, B fails: the failure must not revoke A's link.
    {
      const task = await makeTask("成功后失败");
      const linkA = gate("ok");
      const linkB = gate("throw");
      server.linkHandlers.push(linkA.handler, linkB.handler);
      const pendingA = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkA.entered;
      const pendingB = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkB.entered;
      linkA.release();
      const resA = await pendingA;
      expect(resA.status, JSON.stringify(resA.data)).toBe(200);
      const idA = invitationIdFromLink(resA.data.link as string);
      linkB.release();
      const resB = await pendingB;
      expect(resB.status, JSON.stringify(resB.data)).toBe(200);
      expect(resB.data.link).toBeNull();
      expect((await activeOpenInvites(task.id)).map((row) => row.id)).toEqual([
        idA,
      ]);
      expect(await acceptLink(resA.data.link, "demo-student")).toBe(idA);
    }

    // 4. A and B both succeed concurrently: reuse one open invitation, and
    // the pending invitation grants nothing while generation is in flight.
    {
      const task = await makeTask("均成功");
      const linkA = gate("ok");
      const linkB = gate("ok");
      server.linkHandlers.push(linkA.handler, linkB.handler);
      const pendingA = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkA.entered;
      const pendingId = new URLSearchParams(String(linkA.body.query)).get(
        "id",
      )!;
      expect(await activeOpenInvites(task.id)).toEqual([]);
      const pendingPreview = await request(
        "/invitations/" + pendingId,
        "demo-student",
      );
      expect(pendingPreview.status).toBe(410);
      const shareable = await request(
        `/tasks/${task.id}/invitations`,
        "teacher",
      );
      expect(shareable.data).toEqual([]);
      const pendingB = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkB.entered;
      expect(new URLSearchParams(String(linkB.body.query)).get("id")).toBe(
        pendingId,
      );
      linkA.release();
      linkB.release();
      const [resA, resB] = await Promise.all([pendingA, pendingB]);
      expect(resA.status, JSON.stringify(resA.data)).toBe(200);
      expect(resB.status, JSON.stringify(resB.data)).toBe(200);
      expect(resA.data.invitation).toBe(pendingId);
      expect(resB.data.invitation).toBe(pendingId);
      expect((await activeOpenInvites(task.id)).map((row) => row.id)).toEqual([
        pendingId,
      ]);
      expect(await allInvitations(task.id)).toHaveLength(1);
      expect(await acceptLink(resB.data.link as string, "demo-student")).toBe(
        pendingId,
      );
    }

    // 5. A and B both fail: no open qualification remains and the tentative
    // invitation is removed.
    {
      const task = await makeTask("均失败");
      const linkA = gate("throw");
      const linkB = gate("throw");
      server.linkHandlers.push(linkA.handler, linkB.handler);
      const pendingA = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkA.entered;
      const pendingB = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkB.entered;
      linkA.release();
      linkB.release();
      const [resA, resB] = await Promise.all([pendingA, pendingB]);
      expect(resA.status, JSON.stringify(resA.data)).toBe(200);
      expect(resB.status, JSON.stringify(resB.data)).toBe(200);
      expect(resA.data.invitation).toBeNull();
      expect(resB.data.invitation).toBeNull();
      expect(await activeOpenInvites(task.id)).toEqual([]);
      expect(await allInvitations(task.id)).toEqual([]);
      const rows = await server.shareRows(task.id);
      expect(rows.every((row) => row.invitation === null)).toBe(true);
    }

    // 6. Three requests, partial success: the successful link survives both
    // failures and no duplicate invitation is created.
    {
      const task = await makeTask("三请求部分成功");
      const linkA = gate("throw");
      const linkB = gate("ok");
      const linkC = gate("throw");
      server.linkHandlers.push(linkA.handler, linkB.handler, linkC.handler);
      const pendingA = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkA.entered;
      const pendingB = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkB.entered;
      const pendingC = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkC.entered;
      linkA.release();
      const resA = await pendingA;
      expect(resA.status, JSON.stringify(resA.data)).toBe(200);
      linkB.release();
      const resB = await pendingB;
      expect(resB.status, JSON.stringify(resB.data)).toBe(200);
      linkC.release();
      const resC = await pendingC;
      expect(resC.status, JSON.stringify(resC.data)).toBe(200);
      const idB = invitationIdFromLink(resB.data.link as string);
      expect((await activeOpenInvites(task.id)).map((row) => row.id)).toEqual([
        idB,
      ]);
      expect(await allInvitations(task.id)).toHaveLength(1);
      expect(await acceptLink(resB.data.link, "demo-student")).toBe(idB);
    }

    // 7. An existing valid open invitation is never broken by a failed retry.
    {
      const task = await makeTask("既有邀请");
      const created = await request(
        `/tasks/${task.id}/open-invitation`,
        "teacher",
        {},
      );
      expect(created.status, JSON.stringify(created.data)).toBe(200);
      const existing = String(created.data.id);
      const linkFail = gate("throw");
      server.linkHandlers.push(linkFail.handler);
      const failedLink = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await linkFail.entered;
      linkFail.release();
      const resFailedLink = await failedLink;
      expect(resFailedLink.status, JSON.stringify(resFailedLink.data)).toBe(
        200,
      );
      expect(resFailedLink.data.link).toBeNull();
      expect((await activeOpenInvites(task.id)).map((row) => row.id)).toEqual([
        existing,
      ]);

      const failLink = gate("throw");
      const failCode = gate("throw");
      server.linkHandlers.push(failLink.handler);
      server.codeHandlers.push(failCode.handler);
      const bothFail = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await failLink.entered;
      failLink.release();
      failCode.release();
      const resBoth = await bothFail;
      expect(resBoth.status).toBe(503);
      expect((await activeOpenInvites(task.id)).map((row) => row.id)).toEqual([
        existing,
      ]);
      const preview = await request("/invitations/" + existing, "demo-student");
      expect(preview.status).toBe(200);
      expect(preview.data.canAccept).toBe(true);
    }

    // 8. Task closed while the WeChat link is being generated.
    {
      const task = await makeTask("生成中关闭");
      const link = gate("ok");
      server.linkHandlers.push(link.handler);
      const pending = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await link.entered;
      const closed = await request(
        `/items/${task.items[0]}/schedule`,
        "teacher",
        { epoch: 0, action: "close" },
      );
      expect(closed.status, JSON.stringify(closed.data)).toBe(200);
      link.release();
      const res = await pending;
      expect(res.status).toBe(409);
      expect(res.data.code).toBe("CLOSED");
      expect(await activeOpenInvites(task.id)).toEqual([]);
      expect(await allInvitations(task.id)).toEqual([]);
      expect(await server.shareRows(task.id)).toEqual([]);
    }

    // 9. Task archived while generating.
    {
      const task = await makeTask("生成中归档");
      const link = gate("ok");
      server.linkHandlers.push(link.handler);
      const pending = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await link.entered;
      await server.pool.query("update tasks set archived=true where id=$1", [
        task.id,
      ]);
      link.release();
      const res = await pending;
      expect(res.status).toBe(403);
      expect(res.data.code).toBe("FORBIDDEN");
      expect(await activeOpenInvites(task.id)).toEqual([]);
      expect(await allInvitations(task.id)).toEqual([]);
      expect(await server.shareRows(task.id)).toEqual([]);
    }

    // 10. Creator ownership changes while generating.
    {
      const task = await makeTask("生成中失权");
      const link = gate("ok");
      server.linkHandlers.push(link.handler);
      const pending = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await link.entered;
      await server.pool.query("update tasks set owner_id='other' where id=$1", [
        task.id,
      ]);
      link.release();
      const res = await pending;
      expect(res.status).toBe(403);
      expect(res.data.code).toBe("FORBIDDEN");
      expect(await activeOpenInvites(task.id)).toEqual([]);
      expect(await allInvitations(task.id)).toEqual([]);
    }

    // 11. Session expires while WeChat generation is in flight.
    {
      const task = await makeTask("生成中会话失效");
      const sessionToken = "expiring-share-session-" + randomUUID();
      await server.pool.query(
        "insert into sessions(digest,actor,expires) values($1,'teacher',now()+interval '1 hour')",
        [digest(sessionToken)],
      );
      const link = gate("ok");
      server.linkHandlers.push(link.handler);
      const pending = request(`/tasks/${task.id}/share-code`, sessionToken, {
        open: true,
      });
      await link.entered;
      await server.pool.query("delete from sessions where digest=$1", [
        digest(sessionToken),
      ]);
      link.release();
      const res = await pending;
      expect(res.status).toBe(401);
      expect(res.data.code).toBe("UNAUTHENTICATED");
      expect(await activeOpenInvites(task.id)).toEqual([]);
      expect(await allInvitations(task.id)).toEqual([]);
      expect(await server.shareRows(task.id)).toEqual([]);
    }

    // 12. Explicit mini program open share runs concurrently with copy-link.
    {
      const task = await makeTask("明确开放并发");
      const link = gate("ok");
      server.linkHandlers.push(link.handler);
      const pending = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await link.entered;
      const pendingId = new URLSearchParams(String(link.body.query)).get("id")!;
      const opened = await request(
        `/tasks/${task.id}/open-invitation`,
        "teacher",
        {},
      );
      expect(opened.status, JSON.stringify(opened.data)).toBe(200);
      expect(opened.data.id).toBe(pendingId);
      expect((await activeOpenInvites(task.id)).map((row) => row.id)).toEqual([
        pendingId,
      ]);
      link.release();
      const res = await pending;
      expect(res.status, JSON.stringify(res.data)).toBe(200);
      expect(res.data.invitation).toBe(pendingId);
      expect(await acceptLink(res.data.link, "demo-student")).toBe(pendingId);
    }

    // 13. The WeChat response succeeds but the finishing database write fails.
    {
      const task = await makeTask("写库失败");
      const link = gate("ok");
      server.linkHandlers.push(link.handler);
      const pending = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await link.entered;
      const scene = (
        await server.pool.query("select scene from share_codes where task=$1", [
          task.id,
        ])
      ).rows[0].scene as string;
      await server.pool.query(
        "create or replace function fail_share_update() returns trigger language plpgsql as $$ begin raise exception 'injected share failure'; end $$",
      );
      await server.pool.query(
        "create trigger fail_share_update before update on share_codes for each row execute function fail_share_update()",
      );
      link.release();
      const res = await pending;
      expect(res.status).toBe(500);
      await server.pool.query(
        "drop trigger if exists fail_share_update on share_codes",
      );
      expect(await activeOpenInvites(task.id)).toEqual([]);
      expect(await allInvitations(task.id)).toEqual([]);
      expect(await server.shareRows(task.id)).toEqual([]);
      const rows = (
        await server.pool.query(
          "select scene from share_codes where scene=$1",
          [scene],
        )
      ).rows;
      expect(rows).toEqual([]);
    }

    // 14. Restricted invitations stay separate and unaffected by open share.
    {
      const task = await makeTask("受限与普通并存");
      const restricted = await request(
        `/tasks/${task.id}/invitations`,
        "teacher",
        {
          items: [task.items[0]],
          targets: [
            { actor: "demo-student", duty: "annotator", restricted: true },
          ],
        },
      );
      expect(restricted.status, JSON.stringify(restricted.data)).toBe(200);
      const restrictedRows = restricted.data as unknown as Array<{
        id: string;
      }>;
      const restrictedId = restrictedRows[0]!.id;
      const link = gate("ok");
      server.linkHandlers.push(link.handler);
      const pending = request(`/tasks/${task.id}/share-code`, "teacher", {
        open: true,
      });
      await link.entered;
      link.release();
      const res = await pending;
      expect(res.status, JSON.stringify(res.data)).toBe(200);
      const openId = invitationIdFromLink(res.data.link as string);
      expect(openId).not.toBe(restrictedId);
      const invitations = await allInvitations(task.id);
      expect(invitations.find((row) => row.id === restrictedId)).toMatchObject({
        restricted: true,
        revoked: false,
        actor: "demo-student",
      });
      expect(invitations.filter((row) => row.actor === null)).toHaveLength(1);
      expect(await acceptLink(res.data.link, "other")).toBe(openId);
      expect((await activeOpenInvites(task.id)).map((row) => row.id)).toEqual([
        openId,
      ]);
    }

    // 15. Link-only and QR-only partial success.
    {
      const qrTask = await makeTask("仅二维码新增");
      const failedLink = gate("throw");
      server.linkHandlers.push(failedLink.handler);
      const qrPending = request(`/tasks/${qrTask.id}/share-code`, "teacher", {
        open: true,
      });
      await failedLink.entered;
      failedLink.release();
      const qrResult = await qrPending;
      expect(qrResult.status, JSON.stringify(qrResult.data)).toBe(200);
      expect(qrResult.data.qrImage).toBeTruthy();
      expect(qrResult.data.link).toBeNull();
      expect(qrResult.data.invitation).toBeNull();
      expect(await activeOpenInvites(qrTask.id)).toEqual([]);
      expect(await allInvitations(qrTask.id)).toEqual([]);

      const linkTask = await makeTask("仅链接新增");
      const failedCode = gate("throw");
      server.codeHandlers.push(failedCode.handler);
      const linkPending = request(
        `/tasks/${linkTask.id}/share-code`,
        "teacher",
        {
          open: true,
        },
      );
      await failedCode.entered;
      failedCode.release();
      const linkResult = await linkPending;
      expect(linkResult.status, JSON.stringify(linkResult.data)).toBe(200);
      expect(linkResult.data.qrImage).toBeNull();
      const id = invitationIdFromLink(linkResult.data.link as string);
      expect(linkResult.data.invitation).toBe(id);
      expect(
        (await activeOpenInvites(linkTask.id)).map((row) => row.id),
      ).toEqual([id]);
      expect(await acceptLink(linkResult.data.link, "demo-student")).toBe(id);
    }
  },
  120000,
);
