import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { expect, test, onTestFinished } from "vitest";
import { createApp } from "../apps/server/src/app.ts";
import { digest } from "../apps/server/src/db.ts";
import { fixture } from "../scripts/server-fixture.mts";
import labor from "../packages/contracts/examples/labor.json";

const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");

function base64url(buffer: Buffer) {
  return buffer
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

type Predicate = (text: string, values: unknown[]) => boolean;

function controlledPool(pool: Pool) {
  const hooks: Array<{
    predicate: Predicate;
    behavior: () => Promise<void> | void;
    fired: boolean;
  }> = [];
  const add = (predicate: Predicate, behavior: () => Promise<void> | void) => {
    const entry = { predicate, behavior, fired: false };
    hooks.push(entry);
    return entry;
  };
  const wrap = (client: PoolClient) =>
    new Proxy(client, {
      get(target, property) {
        if (property === "query") {
          return async (
            config: string | { text?: string } | unknown,
            values?: unknown[],
          ) => {
            const text =
              typeof config === "string"
                ? config
                : typeof (config as { text?: unknown })?.text === "string"
                  ? String((config as { text: string }).text)
                  : "";
            const params = Array.isArray(values) ? values : [];
            for (const entry of [...hooks]) {
              if (entry.fired || !entry.predicate(text, params)) continue;
              entry.fired = true;
              await entry.behavior();
            }
            return (
              target.query as (c: unknown, v?: unknown[]) => Promise<unknown>
            )(config, values);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  const proxy = {
    query: (...args: unknown[]) =>
      (pool.query as (...a: unknown[]) => unknown)(...args),
    connect: async () => wrap(await pool.connect()),
  };
  const watch = (predicate: Predicate) => {
    let resolveEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      resolveEntered = resolve;
    });
    add(predicate, () => resolveEntered());
    return { entered };
  };
  const pause = (predicate: Predicate) => {
    let resolveEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      resolveEntered = resolve;
    });
    let resolveRelease!: () => void;
    const released = new Promise<void>((resolve) => {
      resolveRelease = resolve;
    });
    add(predicate, async () => {
      resolveEntered();
      await released;
    });
    return { entered, release: () => resolveRelease() };
  };
  return { proxy: proxy as unknown as Pool, watch, pause };
}

function includes(sqlPart: string, values?: unknown[]): Predicate {
  return (text, params) => {
    if (!text.includes(sqlPart)) return false;
    if (!values) return true;
    return values.every((expected, index) =>
      expected === undefined ? true : params[index] === expected,
    );
  };
}

async function setup() {
  const schema = "arg_oauth_lock_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  if (
    process.env.PGDATABASE !== "arg_test" ||
    (await pool.query("select current_database() db")).rows[0].db !== "arg_test"
  )
    throw Error("arg_test only");
  await pool.query("create schema " + schema);
  const control = controlledPool(pool);
  const app = await createApp(control.proxy);
  await fixture(pool);
  await app.listen(0, "127.0.0.1");
  const url = await app.getUrl();
  const request = async (
    path: string,
    options: {
      token?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const res = await fetch(url + path, {
      method: options.body === undefined ? "GET" : "POST",
      headers: {
        ...(options.token ? { Authorization: "Bearer " + options.token } : {}),
        ...(options.body !== undefined
          ? { "Content-Type": "application/json" }
          : {}),
        ...(options.headers ?? {}),
      },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    return {
      status: res.status,
      body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
    };
  };
  const form = async (path: string, fields: Record<string, string>) => {
    const res = await fetch(url + path, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
    });
    return {
      status: res.status,
      body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
    };
  };
  let clientSeq = 0;
  const registerClient = async (name?: string) => {
    const redirectUri = `http://127.0.0.1:${9980 + ++clientSeq}/cb`;
    const registered = await request("/oauth/register", {
      body: {
        client_name: name ?? `锁测试应用${clientSeq}`,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
    });
    expect(registered.status).toBe(201);
    return {
      clientId: registered.body.client_id as string,
      redirectUri,
    };
  };
  const issueCode = async (
    client: { clientId: string; redirectUri: string },
    scope = "arg:read arg:write",
  ) => {
    const verifier = base64url(randomBytes(32));
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const consent = await request("/oauth/consent", {
      token: "teacher",
      body: {
        response_type: "code",
        client_id: client.clientId,
        redirect_uri: client.redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope,
        resource: url + "/mcp",
        state: "state-1",
        decision: "approve",
      },
    });
    expect(consent.status, JSON.stringify(consent.body)).toBe(200);
    const redirect = new URL(consent.body.redirectUrl as string);
    return { code: redirect.searchParams.get("code")!, verifier };
  };
  const exchange = (
    client: { clientId: string; redirectUri: string },
    code: { code: string; verifier: string },
  ) =>
    form("/oauth/token", {
      grant_type: "authorization_code",
      code: code.code,
      client_id: client.clientId,
      redirect_uri: client.redirectUri,
      code_verifier: code.verifier,
      resource: url + "/mcp",
    });
  const authorize = async (
    client: { clientId: string; redirectUri: string },
    scope = "arg:read arg:write",
  ) => {
    const code = await issueCode(client, scope);
    const token = await exchange(client, code);
    expect(token.status, JSON.stringify(token.body)).toBe(200);
    const access = token.body.access_token as string;
    const refresh = token.body.refresh_token as string;
    const grantId = (
      await pool.query("select grant_id from oauth_tokens where digest=$1", [
        digest(access),
      ])
    ).rows[0].grant_id as string;
    return { access, refresh, grantId, code };
  };
  const refreshTokens = (
    client: { clientId: string },
    refresh: string,
    scope?: string,
  ) =>
    form("/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: client.clientId,
      ...(scope ? { scope } : {}),
    });
  const rpc = async (
    access: string,
    method: string,
    params?: Record<string, unknown>,
  ) => {
    const res = await fetch(url + "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + access,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        ...(params ? { params } : {}),
      }),
    });
    return {
      status: res.status,
      body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
    };
  };
  const callTool = async (access: string, name: string, args: unknown) => {
    const value = await rpc(access, "tools/call", { name, arguments: args });
    return {
      status: value.status,
      body: (value.body.result ?? value.body ?? {}) as Record<string, unknown>,
    };
  };
  const grantState = async (grantId: string) => {
    const grant = (
      await pool.query(
        "select revoked_at,scope from oauth_grants where id=$1",
        [grantId],
      )
    ).rows[0] as { revoked_at: Date | null; scope: string };
    const tokens = (
      await pool.query(
        "select kind,revoked from oauth_tokens where grant_id=$1 order by created,digest",
        [grantId],
      )
    ).rows as Array<{ kind: string; revoked: boolean }>;
    return { grant, tokens };
  };
  const createDocument = async () => {
    const created = await request("/documents", {
      token: "teacher",
      body: { document: labor },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    return created.body as { documentId: string; versionId: string };
  };
  const close = async () => {
    await app.close();
    await pool.query("drop schema " + schema + " cascade");
    await pool.end();
  };
  return {
    pool,
    url,
    control,
    request,
    form,
    registerClient,
    issueCode,
    exchange,
    authorize,
    refreshTokens,
    rpc,
    callTool,
    grantState,
    createDocument,
    close,
  };
}

pg(
  "OAuth refresh, narrowing, revocation and confirmations serialize on the grant lock",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    const { pool, control } = server;
    const refreshTokenLock =
      "select * from oauth_tokens where digest=$1 and kind='refresh' for update";
    const grantUpdateLock = "select * from oauth_grants where id=$1 for update";
    const revokeUpdate = "update oauth_grants set revoked_at=clock_timestamp()";
    const shareLock = "from oauth_grants where id=$1 for share";
    const confirmationLock =
      "select actor,client,scope,revoked_at from oauth_grants where id=$1 for update";

    // 1. Refresh (waiting on the grant) vs user-initiated revocation.
    {
      const client = await server.registerClient();
      const grant = await server.authorize(client);
      const pause = control.pause(includes(revokeUpdate));
      const revoke = server.request(`/me/connections/${grant.grantId}/revoke`, {
        token: "teacher",
        body: {},
      });
      await pause.entered;
      const waiting = control.watch(includes(grantUpdateLock));
      const refresh = server.refreshTokens(client, grant.refresh);
      await waiting.entered;
      pause.release();
      const [revoked, refreshed] = await Promise.all([revoke, refresh]);
      expect(revoked.status).toBe(200);
      expect(refreshed.status).toBe(400);
      expect(refreshed.body.error).toBe("invalid_grant");
      const state = await server.grantState(grant.grantId);
      expect(state.grant.revoked_at).not.toBeNull();
      expect(state.tokens.every((token) => token.revoked)).toBe(true);
      expect((await server.rpc(grant.access, "ping")).status).toBe(401);
    }

    // 2. Refresh vs OAuth revocation endpoint.
    {
      const client = await server.registerClient();
      const grant = await server.authorize(client);
      const pause = control.pause(includes(revokeUpdate));
      const revoke = server.form("/oauth/revoke", {
        token: grant.access,
        client_id: client.clientId,
      });
      await pause.entered;
      const waiting = control.watch(includes(grantUpdateLock));
      const refresh = server.refreshTokens(client, grant.refresh);
      await waiting.entered;
      pause.release();
      const [revoked, refreshed] = await Promise.all([revoke, refresh]);
      expect(revoked.status).toBe(200);
      expect(refreshed.status).toBe(400);
      expect(refreshed.body.error).toBe("invalid_grant");
      const state = await server.grantState(grant.grantId);
      expect(state.grant.revoked_at).not.toBeNull();
      expect(state.tokens.every((token) => token.revoked)).toBe(true);
    }

    // 3. Refresh finishes before revocation: the revocation still invalidates
    // every token issued by the completed refresh.
    {
      const client = await server.registerClient();
      const grant = await server.authorize(client);
      const pause = control.pause(includes(refreshTokenLock));
      const refresh = server.refreshTokens(client, grant.refresh);
      await pause.entered;
      const waiting = control.watch((text) =>
        text.startsWith("select id from oauth_grants where id=$1 and actor="),
      );
      const revoke = server.request(`/me/connections/${grant.grantId}/revoke`, {
        token: "teacher",
        body: {},
      });
      await waiting.entered;
      pause.release();
      const [refreshed, revoked] = await Promise.all([refresh, revoke]);
      expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
      expect(revoked.status).toBe(200);
      const state = await server.grantState(grant.grantId);
      expect(state.grant.revoked_at).not.toBeNull();
      expect(state.tokens.length).toBeGreaterThan(2);
      expect(state.tokens.every((token) => token.revoked)).toBe(true);
      const newAccess = refreshed.body.access_token as string;
      const newRefresh = refreshed.body.refresh_token as string;
      expect((await server.rpc(newAccess, "ping")).status).toBe(401);
      expect((await server.refreshTokens(client, newRefresh)).status).toBe(400);
    }

    // 4. Two concurrent refreshes of the same refresh token: one rotates, the
    // other is rejected by reuse detection without deadlocking.
    {
      const client = await server.registerClient();
      const grant = await server.authorize(client);
      const pause = control.pause(includes(refreshTokenLock));
      const first = server.refreshTokens(client, grant.refresh);
      await pause.entered;
      const waiting = control.watch(includes(grantUpdateLock));
      const second = server.refreshTokens(client, grant.refresh);
      await waiting.entered;
      pause.release();
      const [a, b] = await Promise.all([first, second]);
      expect([a.status, b.status].sort()).toEqual([200, 400]);
      const rejected = a.status === 400 ? a : b;
      expect(rejected.body.error).toBe("invalid_grant");
      const state = await server.grantState(grant.grantId);
      expect(state.grant.revoked_at).not.toBeNull();
      expect(state.tokens.every((token) => token.revoked)).toBe(true);
    }

    // 5. Scope narrowing vs revocation.
    {
      const client = await server.registerClient();
      const grant = await server.authorize(client);
      const pause = control.pause(includes(refreshTokenLock));
      const narrow = server.refreshTokens(client, grant.refresh, "arg:read");
      await pause.entered;
      const waiting = control.watch((text) =>
        text.startsWith("select id from oauth_grants where id=$1 and actor="),
      );
      const revoke = server.request(`/me/connections/${grant.grantId}/revoke`, {
        token: "teacher",
        body: {},
      });
      await waiting.entered;
      pause.release();
      const [narrowed, revoked] = await Promise.all([narrow, revoke]);
      expect(narrowed.status, JSON.stringify(narrowed.body)).toBe(200);
      expect(narrowed.body.scope).toBe("arg:read");
      expect(revoked.status).toBe(200);
      const state = await server.grantState(grant.grantId);
      expect(state.grant.revoked_at).not.toBeNull();
      expect(state.tokens.length).toBeGreaterThan(2);
      expect(state.tokens.every((token) => token.revoked)).toBe(true);
      expect(
        (await server.rpc(narrowed.body.access_token as string, "ping")).status,
      ).toBe(401);
    }

    // 6. Scope narrowing vs pending confirmation approval: narrowing wins,
    // the approval fails and creates no side effect.
    {
      const document = await server.createDocument();
      const client = await server.registerClient();
      const grant = await server.authorize(client);
      const requested = await server.callTool(grant.access, "create_task", {
        operationId: "lock-narrow-approve",
        title: "锁测试待创建任务",
        type: "research",
        materials: [
          { library: document.documentId, version: document.versionId },
        ],
      });
      expect(requested.body).toMatchObject({ isError: false });
      const structured = requested.body.structuredContent as Record<
        string,
        unknown
      >;
      expect(structured.status).toBe("confirmation_required");
      const confirmationId = structured.confirmationId as string;
      const pause = control.pause(includes(refreshTokenLock));
      const narrow = server.refreshTokens(client, grant.refresh, "arg:read");
      await pause.entered;
      const waiting = control.watch(includes(confirmationLock));
      const approve = server.request(`/me/confirmations/${confirmationId}`, {
        token: "teacher",
        body: { decision: "approve" },
      });
      await waiting.entered;
      pause.release();
      const [narrowed, approved] = await Promise.all([narrow, approve]);
      expect(narrowed.status, JSON.stringify(narrowed.body)).toBe(200);
      expect(approved.status).toBe(403);
      expect(approved.body.code).toBe("FORBIDDEN");
      expect(
        (
          await pool.query("select count(*)::int n from tasks where title=$1", [
            "锁测试待创建任务",
          ])
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await pool.query(
            "select status from agent_confirmations where id=$1",
            [confirmationId],
          )
        ).rows[0].status,
      ).toBe("expired");
    }

    // 7. User revocation vs pending delete approval: revocation wins and the
    // document is not deleted.
    {
      const document = await server.createDocument();
      const client = await server.registerClient();
      const grant = await server.authorize(client);
      const requested = await server.callTool(grant.access, "delete_document", {
        operationId: "lock-revoke-delete",
        documentId: document.documentId,
      });
      expect(requested.body).toMatchObject({ isError: false });
      const confirmationId = (
        requested.body.structuredContent as Record<string, unknown>
      ).confirmationId as string;
      const pause = control.pause(includes(revokeUpdate));
      const revoke = server.request(`/me/connections/${grant.grantId}/revoke`, {
        token: "teacher",
        body: {},
      });
      await pause.entered;
      const waiting = control.watch(includes(confirmationLock));
      const approve = server.request(`/me/confirmations/${confirmationId}`, {
        token: "teacher",
        body: { decision: "approve" },
      });
      await waiting.entered;
      pause.release();
      const [revoked, approved] = await Promise.all([revoke, approve]);
      expect(revoked.status).toBe(200);
      expect(approved.status).toBe(403);
      expect(approved.body.code).toBe("FORBIDDEN");
      expect(
        (
          await pool.query("select archived_at from library where id=$1", [
            document.documentId,
          ])
        ).rows[0].archived_at,
      ).toBeNull();
      expect(
        (
          await pool.query(
            "select status from agent_confirmations where id=$1",
            [confirmationId],
          )
        ).rows[0].status,
      ).toBe("expired");
    }

    // 8. User revocation vs agent preview application, and the reverse order.
    {
      const document = await server.createDocument();
      const client = await server.registerClient();
      const grant = await server.authorize(client);
      const preview = await server.callTool(
        grant.access,
        "preview_document_edits",
        {
          library: document.documentId,
          operations: [{ op: "add_annotation", span: [0, 1], label: "SF" }],
        },
      );
      expect(preview.body).toMatchObject({ isError: false });
      const previewId = (
        preview.body.structuredContent as Record<string, unknown>
      ).previewId as string;
      const pause = control.pause(includes(revokeUpdate));
      const revoke = server.request(`/me/connections/${grant.grantId}/revoke`, {
        token: "teacher",
        body: {},
      });
      await pause.entered;
      const waiting = control.watch(includes(shareLock));
      const applied = server.callTool(grant.access, "apply_document_edits", {
        previewId,
        operationId: "lock-revoke-apply",
      });
      await waiting.entered;
      pause.release();
      const [revoked, applyResult] = await Promise.all([revoke, applied]);
      expect(revoked.status).toBe(200);
      expect(applyResult.body).toMatchObject({ isError: true });
      expect(
        (applyResult.body.structuredContent as { error: { code: string } })
          .error.code,
      ).toBe("FORBIDDEN");
      expect(
        (
          await pool.query("select consumed from agent_previews where id=$1", [
            previewId,
          ])
        ).rows[0].consumed,
      ).toBe(true);
      expect(
        (
          await pool.query(
            "select count(*)::int n from agent_batches where preview=$1",
            [previewId],
          )
        ).rows[0].n,
      ).toBe(0);
    }

    // 9. Authorization code exchange vs revocation, and duplicate exchange.
    {
      const client = await server.registerClient();
      const pending = await server.issueCode(client);
      const grantId = (
        await pool.query("select grant_id from oauth_codes where digest=$1", [
          digest(pending.code),
        ])
      ).rows[0].grant_id as string;
      const pause = control.pause(includes(revokeUpdate));
      const revoke = server.request(`/me/connections/${grantId}/revoke`, {
        token: "teacher",
        body: {},
      });
      await pause.entered;
      const waiting = control.watch(includes(grantUpdateLock));
      const exchange = server.exchange(client, pending);
      await waiting.entered;
      pause.release();
      const [revoked, exchanged] = await Promise.all([revoke, exchange]);
      expect(revoked.status).toBe(200);
      expect(exchanged.status).toBe(400);
      expect(exchanged.body.error).toBe("invalid_grant");
      expect(
        (
          await pool.query(
            "select count(*)::int n from oauth_tokens where grant_id=$1",
            [grantId],
          )
        ).rows[0].n,
      ).toBe(0);

      const client2 = await server.registerClient();
      const once = await server.issueCode(client2);
      const [first, second] = await Promise.all([
        server.exchange(client2, once),
        server.exchange(client2, once),
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 400]);
      const rejected = first.status === 400 ? first : second;
      expect(rejected.body.error).toBe("invalid_grant");
      const grantId2 = (
        await pool.query("select id from oauth_grants where client=$1", [
          client2.clientId,
        ])
      ).rows[0].id as string;
      expect(
        (
          await pool.query(
            "select count(*)::int n from oauth_tokens where grant_id=$1",
            [grantId2],
          )
        ).rows[0].n,
      ).toBe(2);
    }

    // 10. Two independent grants of the same user refresh concurrently while
    // one is paused on its own grant lock; revocation stays isolated.
    {
      const clientA = await server.registerClient();
      const clientB = await server.registerClient();
      const grantA = await server.authorize(clientA);
      const grantB = await server.authorize(clientB);
      const pause = control.pause(
        includes(refreshTokenLock, [digest(grantA.refresh)]),
      );
      const refreshA = server.refreshTokens(clientA, grantA.refresh);
      await pause.entered;
      const refreshB = await server.refreshTokens(clientB, grantB.refresh);
      expect(refreshB.status, JSON.stringify(refreshB.body)).toBe(200);
      pause.release();
      const refreshedA = await refreshA;
      expect(refreshedA.status, JSON.stringify(refreshedA.body)).toBe(200);
      const revokedA = await server.request(
        `/me/connections/${grantA.grantId}/revoke`,
        { token: "teacher", body: {} },
      );
      expect(revokedA.status).toBe(200);
      expect(
        (await server.rpc(refreshB.body.access_token as string, "ping")).status,
      ).toBe(200);
      expect((await server.rpc(grantA.access, "ping")).status).toBe(401);
    }

    // 11. Concurrent read-only tool requests hold the grant lock against a
    // revocation; once revocation returns, reads and writes are rejected.
    {
      const document = await server.createDocument();
      const client = await server.registerClient();
      const grant = await server.authorize(client);
      const readPause = control.pause(
        includes("from library l join revisions r on r.copy=l.id"),
      );
      const read = server.callTool(grant.access, "list_documents", {});
      await readPause.entered;
      const waiting = control.watch(
        includes("select id from oauth_grants where id=$1 and actor=$2"),
      );
      const revoke = server.request(`/me/connections/${grant.grantId}/revoke`, {
        token: "teacher",
        body: {},
      });
      await waiting.entered;
      readPause.release();
      const [readResult, revoked] = await Promise.all([read, revoke]);
      expect(readResult.body).toMatchObject({ isError: false });
      expect(revoked.status).toBe(200);
      expect((await server.rpc(grant.access, "ping")).status).toBe(401);
      expect(
        (
          await server.callTool(grant.access, "get_document", {
            library: document.documentId,
          })
        ).status,
      ).toBe(401);

      // A read that passes token identification just before revocation still
      // cannot succeed after the revocation commits: it rechecks the grant.
      const client2 = await server.registerClient();
      const grant2 = await server.authorize(client2);
      const revokePause = control.pause(includes(revokeUpdate));
      const revoke2 = server.request(
        `/me/connections/${grant2.grantId}/revoke`,
        { token: "teacher", body: {} },
      );
      await revokePause.entered;
      const readWaiting = control.watch(includes(shareLock));
      const read2 = server.callTool(grant2.access, "list_documents", {});
      await readWaiting.entered;
      revokePause.release();
      const [revoked2, readResult2] = await Promise.all([revoke2, read2]);
      expect(revoked2.status).toBe(200);
      expect(readResult2.body).toMatchObject({ isError: true });
      expect(
        (readResult2.body.structuredContent as { error: { code: string } })
          .error.code,
      ).toBe("FORBIDDEN");
      expect((await server.refreshTokens(client2, grant2.refresh)).status).toBe(
        400,
      );
    }
  },
  120000,
);
