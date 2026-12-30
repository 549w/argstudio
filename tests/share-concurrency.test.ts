import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { test, expect, vi, onTestFinished } from "vitest";
import { createApp } from "../apps/server/src/app.ts";
import { fixture } from "../scripts/server-fixture.mts";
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

function linkTarget(link: string | null) {
  expect(link).toBeTruthy();
  const url = new URL(link!);
  return {
    path: url.searchParams.get("path"),
    query: url.searchParams.get("query"),
  };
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
  vi.stubEnv("WECHAT_SESSION_WRAP_KEY", Buffer.alloc(32, 1).toString("base64"));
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
  const invitations = async (task: string) =>
    (
      await pool.query(
        `select id,revoked,restricted,actor,item from invitations
         where task=$1 order by id`,
        [task],
      )
    ).rows as Array<{
      id: string;
      revoked: boolean;
      restricted: boolean;
      actor: string | null;
      item: string | null;
    }>;
  const shareRows = async (task: string) =>
    (
      await pool.query(
        "select scene from share_codes where task=$1 order by scene",
        [task],
      )
    ).rows as Array<{ scene: string }>;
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
    invitations,
    shareRows,
    linkHandlers,
    codeHandlers,
    close,
  };
}

pg(
  "concurrent share-code requests keep scenes independent and never create invitations",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    const { request, makeTask, invitations, shareRows } = server;

    const task = await makeTask("并发二维码");
    const linkA = gate("ok");
    const linkB = gate("ok");
    server.linkHandlers.push(linkA.handler, linkB.handler);
    const pendingA = request(`/tasks/${task.id}/share-code`, "teacher", {});
    await linkA.entered;
    const pendingB = request(`/tasks/${task.id}/share-code`, "teacher", {});
    await linkB.entered;
    linkB.release();
    const resB = await pendingB;
    linkA.release();
    const resA = await pendingA;
    expect(resA.status, JSON.stringify(resA.data)).toBe(200);
    expect(resB.status, JSON.stringify(resB.data)).toBe(200);
    expect(resA.data.scene).not.toBe(resB.data.scene);
    for (const res of [resA, resB]) {
      expect(res.data.qrImage).toMatch(/^data:image\/png;base64,/);
      expect(res.data.invitation).toBeUndefined();
      expect(linkTarget(res.data.link as string)).toEqual({
        path: "pages/share/index",
        query: "scene=" + encodeURIComponent(res.data.scene as string),
      });
    }
    expect(await invitations(task.id)).toEqual([]);
    expect((await shareRows(task.id)).map((row) => row.scene)).toEqual(
      [resA.data.scene, resB.data.scene].sort(),
    );
    const resolved = await request(
      `/shares/${resA.data.scene as string}`,
      "teacher",
    );
    expect(resolved.status).toBe(200);
    expect(resolved.data).toMatchObject({ task: task.id });
    expect(resolved.data.invitation).toBeUndefined();
  },
);

pg(
  "share-code degrades to one available provider and cleans scenes on failure or lost permission",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    const { request, makeTask, shareRows, pool } = server;

    const qrOnly = await makeTask("仅二维码");
    server.linkHandlers.push(async () => "throw");
    const qrResult = await request(
      `/tasks/${qrOnly.id}/share-code`,
      "teacher",
      {},
    );
    expect(qrResult.status).toBe(200);
    expect(qrResult.data.qrImage).toMatch(/^data:image\/png;base64,/);
    expect(qrResult.data.link).toBeNull();
    expect(
      await pool.query("select 1 from invitations where task=$1", [qrOnly.id]),
    ).toMatchObject({ rowCount: 0 });

    const linkOnly = await makeTask("仅链接");
    server.codeHandlers.push(async () => "throw");
    const linkResult = await request(
      `/tasks/${linkOnly.id}/share-code`,
      "teacher",
      {},
    );
    expect(linkResult.status).toBe(200);
    expect(linkResult.data.qrImage).toBeNull();
    expect(linkTarget(linkResult.data.link as string)).toEqual({
      path: "pages/share/index",
      query: "scene=" + encodeURIComponent(linkResult.data.scene as string),
    });

    const failed = await makeTask("均失败");
    server.linkHandlers.push(async () => "throw");
    server.codeHandlers.push(async () => "throw");
    const failedRes = await request(
      `/tasks/${failed.id}/share-code`,
      "teacher",
      {},
    );
    expect(failedRes.status).toBe(503);
    expect(await shareRows(failed.id)).toEqual([]);

    // Rotating drops the previous manager scene.
    const rotated = await request(`/tasks/${qrOnly.id}/share-code`, "teacher", {
      rotate: true,
    });
    expect(rotated.status).toBe(200);
    expect(rotated.data.scene).not.toBe(qrResult.data.scene);
    expect(
      (await request(`/shares/${qrResult.data.scene as string}`, "teacher"))
        .status,
    ).toBe(410);
    expect((await shareRows(qrOnly.id)).map((row) => row.scene)).toEqual([
      rotated.data.scene,
    ]);

    // Losing management during provider calls rolls the scene back.
    const lost = await makeTask("生成中失权");
    const slow = gate("ok");
    server.linkHandlers.push(async (body) => {
      await pool.query("update tasks set archived=true where id=$1", [lost.id]);
      return slow.handler(body);
    });
    const pending = request(`/tasks/${lost.id}/share-code`, "teacher", {});
    await slow.entered;
    slow.release();
    const lostRes = await pending;
    expect(lostRes.status).toBe(403);
    expect(await shareRows(lost.id)).toEqual([]);
  },
);

pg(
  "concurrent private-share prepares one restricted card entry and rotates or stops it cleanly",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    const { request, makeTask, invitations, pool } = server;

    const task = await makeTask("私密卡片并发");
    const [a, b] = await Promise.all([
      request(`/tasks/${task.id}/private-share`, "teacher", {}),
      request(`/tasks/${task.id}/private-share`, "teacher", {}),
    ]);
    expect(a.status, JSON.stringify(a.data)).toBe(200);
    expect(b.status, JSON.stringify(b.data)).toBe(200);
    expect(a.data.id).toBe(b.data.id);
    expect(a.data).toMatchObject({
      task: task.id,
      actor: null,
      item: null,
      role: "annotator",
      restricted: true,
    });
    const active = await invitations(task.id);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      id: a.data.id,
      restricted: true,
      revoked: false,
      actor: null,
    });
    // The private card entry can never be opened as a plain invitation link.
    const plain = await request(
      `/invitations/${a.data.id as string}`,
      "demo-student",
    );
    expect(plain.data).toMatchObject({ restricted: true, canAccept: true });
    const accept = await request(
      `/invitations/${a.data.id as string}/accept`,
      "demo-student",
      {},
    );
    expect(accept.status).toBe(403);

    const rotated = await request(
      `/tasks/${task.id}/private-share`,
      "teacher",
      { rotate: true },
    );
    expect(rotated.status).toBe(200);
    expect(rotated.data.id).not.toBe(a.data.id);
    expect(
      (await request(`/invitations/${a.data.id as string}`, "demo-student"))
        .status,
    ).toBe(410);

    const stopped = await request(
      `/tasks/${task.id}/share/stop`,
      "teacher",
      {},
    );
    expect(stopped.status).toBe(200);
    expect(stopped.data.ok).toBe(true);
    expect(
      (await request(`/tasks/${task.id}/share`, "teacher")).data,
    ).toMatchObject({ shareActive: false, privateInvitation: null });
    // Legacy unrestricted group invitations remain unreadable/acceptable.
    await pool.query(
      "insert into invitations(id,task,item,actor,sender,duty,restricted,expires) values('legacy-open',$1,null,null,'teacher','annotator',false,now()+interval '1 day')",
      [task.id],
    );
    expect(
      (await request("/invitations/legacy-open", "demo-student")).status,
    ).toBe(410);
    expect(
      (await request("/invitations/legacy-open/accept", "demo-student", {}))
        .status,
    ).toBe(410);
  },
);
