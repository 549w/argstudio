import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, test, vi, onTestFinished } from "vitest";
import { createApp } from "../apps/server/src/app.ts";
import { digest } from "../apps/server/src/db.ts";
import { fixture } from "../scripts/server-fixture.mts";
import { wechatFixture } from "./wechat-handoff.ts";
import labor from "../packages/contracts/examples/labor.json";
import {
  buildLearningModel,
  percentText,
} from "../apps/workbench/src/features/teaching/learningModel";

const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");

function base64url(buffer: Buffer) {
  return buffer
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function setup(providers: Parameters<typeof createApp>[1] = {}) {
  const schema = "arg_mcp_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  if (
    process.env.PGDATABASE !== "arg_test" ||
    (await pool.query("select current_database() db")).rows[0].db !== "arg_test"
  )
    throw Error("arg_test only");
  await pool.query("create schema " + schema);
  const app = await createApp(pool, providers);
  await fixture(pool);
  await app.listen(0, "127.0.0.1");
  const url = await app.getUrl();
  return {
    pool,
    url,
    close: async () => {
      await app.close();
      await pool.query("drop schema " + schema + " cascade");
      await pool.end();
    },
  };
}

function responseJson(res: Response) {
  return res.json().catch(async () => ({ text: await res.text() }));
}

async function request(
  url: string,
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
) {
  const res = await fetch(url + path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(options.token ? { Authorization: "Bearer " + options.token } : {}),
      ...(options.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
      ...(options.headers ?? {}),
    },
    body:
      options.body === undefined
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body),
  });
  return {
    status: res.status,
    headers: res.headers,
    body: await responseJson(res),
  };
}

async function form(
  url: string,
  path: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
) {
  const res = await fetch(url + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: new URLSearchParams(fields),
  });
  return {
    status: res.status,
    headers: res.headers,
    body: await responseJson(res),
  };
}

async function registerClient(
  url: string,
  redirectUri = "http://127.0.0.1:9999/cb",
  clientName = "测试客户端",
) {
  const registered = await request(url, "/oauth/register", {
    body: {
      client_name: clientName,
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
    clientName,
  };
}

async function prepareWechatAccounts(
  pool: Pool,
  providers: Parameters<typeof createApp>[1],
  url: string,
) {
  const login = await request(url, "/sessions/wechat", {
    body: { code: "first" },
  });
  expect(login.status).toBe(200);
  for (const actor of [
    "teacher",
    "other",
    "demo-student",
    "unrelated",
    "reviewer",
    "reviewer2",
  ]) {
    await pool.query("update people set wechat=$2 where id=$1", [
      actor,
      "mini:" + actor,
    ]);
    await pool.query(
      "insert into sessions(digest,actor,expires,channel) values($1,$2,now()+interval '1 hour','wechat')",
      [digest("mp-" + actor), actor],
    );
  }
  expect(providers).toBeDefined();
}

async function authorize(
  url: string,
  client: { clientId: string; redirectUri: string },
  phoneToken: string,
  options: {
    scope?: string;
    decision?: "approve" | "deny";
    state?: string;
    resource?: string;
  } = {},
) {
  const verifier = base64url(randomBytes(32));
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const params = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: options.scope ?? "arg:read arg:write",
    state: options.state ?? "state-1",
    ...(options.resource ? { resource: options.resource } : {}),
  });
  const described = await request(
    url,
    "/oauth/authorize?" + params.toString(),
    { headers: { Accept: "application/json" } },
  );
  expect(described.status).toBe(200);
  expect(described.body.resource).toBe(url + "/mcp");
  const start = await request(url, "/oauth/device/start", { body: {} });
  expect(start.status).toBe(200);
  const approved = await request(
    url,
    "/sessions/device/" + start.body.requestId + "/decision",
    { token: phoneToken, body: { decision: "approve" } },
  );
  expect(approved.status).toBe(200);
  const polled = await request(url, "/oauth/device/poll", {
    body: {
      requestId: start.body.requestId,
      pollToken: start.body.pollToken,
    },
  });
  expect(polled.status).toBe(200);
  const sessionToken = polled.body.session.token as string;
  const consent = await request(url, "/oauth/consent", {
    token: sessionToken,
    body: {
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: client.redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: options.scope ?? "arg:read arg:write",
      resource: options.resource ?? url + "/mcp",
      state: options.state ?? "state-1",
      decision: options.decision ?? "approve",
    },
  });
  expect(consent.status).toBe(200);
  const redirect = new URL(consent.body.redirectUrl as string);
  if ((options.decision ?? "approve") === "deny") {
    expect(redirect.searchParams.get("error")).toBe("access_denied");
    return {
      code: null as unknown as string,
      verifier,
      sessionToken,
      redirect,
      access: "",
      refresh: "",
      tokenBody: {} as Record<string, unknown>,
      tokenResponse: null as Awaited<ReturnType<typeof form>> | null,
    };
  }
  const code = redirect.searchParams.get("code")!;
  const token = await form(url, "/oauth/token", {
    grant_type: "authorization_code",
    code,
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    code_verifier: verifier,
    resource: url + "/mcp",
  });
  expect(token.status).toBe(200);
  return {
    code,
    verifier,
    sessionToken,
    redirect,
    access: token.body.access_token as string,
    refresh: token.body.refresh_token as string,
    tokenBody: token.body as Record<string, unknown>,
    tokenResponse: token,
  };
}

async function rpc(
  url: string,
  access: string,
  payload: unknown,
  headers: Record<string, string> = {},
) {
  const res = await fetch(url + "/mcp", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + access,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: text ? JSON.parse(text) : null,
  };
}

async function callTool(
  url: string,
  access: string,
  name: string,
  args: unknown = {},
) {
  const value = await rpc(url, access, {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name, arguments: args },
  });
  expect(value.status, JSON.stringify(value.body)).toBe(200);
  return { ...value, body: value.body?.result ?? value.body };
}

async function listedTools(url: string, access: string) {
  const listed = await rpc(url, access, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
  });
  expect(listed.status).toBe(200);
  return (listed.body.result.tools as { name: string }[]).map(
    (tool) => tool.name,
  );
}

async function sessionCall(
  url: string,
  path: string,
  options: {
    token?: string;
    body?: unknown;
    method?: string;
    status?: number;
  } = {},
) {
  const res = await request(url, path, {
    token: options.token ?? "mp-teacher",
    body: options.body,
    method: options.method,
    headers:
      options.method === "DELETE"
        ? {}
        : options.body !== undefined
          ? { "Content-Type": "application/json" }
          : {},
  });
  expect(res.status, path + " " + JSON.stringify(res.body)).toBe(
    options.status ?? 200,
  );
  return res.body;
}

pg(
  "OAuth standard form requests, discovery, scopes, refresh rotation and protocol errors",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);

    const resourceMeta = await request(
      server.url,
      "/.well-known/oauth-protected-resource",
    );
    expect(resourceMeta.status).toBe(200);
    expect(resourceMeta.body).toMatchObject({
      resource: server.url + "/mcp",
      authorization_servers: [server.url],
      scopes_supported: ["arg:read", "arg:write"],
      bearer_methods_supported: ["header"],
    });
    const pathMeta = await request(
      server.url,
      "/.well-known/oauth-protected-resource/mcp",
    );
    expect(pathMeta.body.resource).toBe(server.url + "/mcp");
    const authMeta = await request(
      server.url,
      "/.well-known/oauth-authorization-server",
    );
    expect(authMeta.body).toMatchObject({
      issuer: server.url,
      authorization_endpoint: server.url + "/oauth/authorize",
      token_endpoint: server.url + "/oauth/token",
      registration_endpoint: server.url + "/oauth/register",
      revocation_endpoint: server.url + "/oauth/revoke",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["arg:read", "arg:write"],
    });

    // Registration uses JSON and validates metadata.
    const registered = await request(server.url, "/oauth/register", {
      body: {
        client_name: "注册客户端",
        redirect_uris: ["http://127.0.0.1:9999/cb", "http://127.0.0.1:9999/cb"],
      },
    });
    expect(registered.status).toBe(201);
    expect(registered.body).toMatchObject({
      client_name: "注册客户端",
      redirect_uris: ["http://127.0.0.1:9999/cb"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    expect(registered.body.client_id_issued_at).toEqual(expect.any(Number));
    const nameless = await request(server.url, "/oauth/register", {
      body: { redirect_uris: ["http://127.0.0.1:9999/nameless"] },
    });
    expect(nameless.status).toBe(201);
    expect(nameless.body.client_name).toBeTruthy();
    const badAuth = await request(server.url, "/oauth/register", {
      body: {
        client_name: "错误认证",
        redirect_uris: ["https://example.test/cb"],
        token_endpoint_auth_method: "client_secret_basic",
      },
    });
    expect(badAuth.status).toBe(400);
    expect(badAuth.body.error).toBe("invalid_client_metadata");
    const badRedirect = await request(server.url, "/oauth/register", {
      body: {
        client_name: "错误回调",
        redirect_uris: ["https://example.test/cb#fragment"],
      },
    });
    expect(badRedirect.status).toBe(400);
    expect(badRedirect.body.error).toBe("invalid_client_metadata");
    const malformedJson = await fetch(server.url + "/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad",
    });
    expect(malformedJson.status).toBe(400);
    expect((await malformedJson.json()).error).toBe("invalid_request");
    const formRegister = await form(server.url, "/oauth/register", {
      client_name: "表单注册",
    });
    expect(formRegister.status).toBe(400);
    expect(formRegister.body.error).toBe("invalid_request");

    const client = await registerClient(server.url);
    // Authorization page renders HTML with CSP and validates request parameters.
    const page = await fetch(
      server.url +
        "/oauth/authorize?response_type=code&client_id=" +
        encodeURIComponent(client.clientId) +
        "&redirect_uri=" +
        encodeURIComponent(client.redirectUri) +
        "&code_challenge=" +
        "a".repeat(43) +
        "&code_challenge_method=S256&state=s1",
      { headers: { Accept: "text/html" } },
    );
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    const html = await page.text();
    expect(html).toContain("/oauth/device/start");
    expect(html).toContain("arg:read");
    expect(html).toContain("arg:write");

    const wrongRedirect = await request(
      server.url,
      "/oauth/authorize?response_type=code&client_id=" +
        client.clientId +
        "&redirect_uri=" +
        encodeURIComponent(client.redirectUri + "/evil") +
        "&code_challenge=" +
        "a".repeat(43) +
        "&code_challenge_method=S256",
      { headers: { Accept: "application/json" } },
    );
    expect(wrongRedirect.status).toBe(400);
    const unknownClient = await request(
      server.url,
      "/oauth/authorize?response_type=code&client_id=missing&redirect_uri=" +
        encodeURIComponent(client.redirectUri) +
        "&code_challenge=" +
        "a".repeat(43) +
        "&code_challenge_method=S256",
      { headers: { Accept: "application/json" } },
    );
    expect(unknownClient.status).toBe(400);
    const redirectError = async (overrides: Record<string, string>) => {
      const params = new URLSearchParams({
        response_type: "code",
        client_id: client.clientId,
        redirect_uri: client.redirectUri,
        code_challenge: "a".repeat(43),
        code_challenge_method: "S256",
        state: "keep-state",
        ...overrides,
      });
      const res = await fetch(
        server.url + "/oauth/authorize?" + params.toString(),
        { headers: { Accept: "text/html" }, redirect: "manual" },
      );
      expect(res.status).toBe(302);
      return new URL(res.headers.get("location")!);
    };
    expect(
      (await redirectError({ response_type: "token" })).searchParams.get(
        "error",
      ),
    ).toBe("unsupported_response_type");
    expect(
      (
        await redirectError({ code_challenge_method: "plain" })
      ).searchParams.get("error"),
    ).toBe("invalid_request");
    expect(
      (await redirectError({ scope: "arg:admin" })).searchParams.get("error"),
    ).toBe("invalid_scope");
    expect(
      (
        await redirectError({ resource: "https://evil.test/mcp" })
      ).searchParams.get("error"),
    ).toBe("invalid_target");
    const denied = await authorize(server.url, client, "mp-other", {
      decision: "deny",
      state: "deny-state",
    });
    expect(denied.code).toBeNull();
    expect(denied.redirect.searchParams.get("state")).toBe("deny-state");

    // Standard authorization code exchange with form + charset.
    const verifier = base64url(randomBytes(32));
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const freshClient = await registerClient(
      server.url,
      "http://127.0.0.1:9998/cb2",
      "表单客户端",
    );
    const freshParams = new URLSearchParams({
      response_type: "code",
      client_id: freshClient.clientId,
      redirect_uri: freshClient.redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "arg:read arg:write",
      state: "s2",
    });
    const freshDescribe = await request(
      server.url,
      "/oauth/authorize?" + freshParams.toString(),
      { headers: { Accept: "application/json" } },
    );
    expect(freshDescribe.status).toBe(200);
    const freshStart = await request(server.url, "/oauth/device/start", {
      body: {},
    });
    await request(
      server.url,
      "/sessions/device/" + freshStart.body.requestId + "/decision",
      { token: "mp-teacher", body: { decision: "approve" } },
    );
    const freshPoll = await request(server.url, "/oauth/device/poll", {
      body: {
        requestId: freshStart.body.requestId,
        pollToken: freshStart.body.pollToken,
      },
    });
    const freshConsent = await request(server.url, "/oauth/consent", {
      token: freshPoll.body.session.token,
      body: {
        ...Object.fromEntries(freshParams.entries()),
        decision: "approve",
      },
    });
    const freshCode = new URL(freshConsent.body.redirectUrl).searchParams.get(
      "code",
    )!;

    const wrongRedirectToken = await form(server.url, "/oauth/token", {
      grant_type: "authorization_code",
      code: freshCode,
      client_id: freshClient.clientId,
      redirect_uri: freshClient.redirectUri + "/other",
      code_verifier: verifier,
    });
    expect(wrongRedirectToken.status).toBe(400);
    expect(wrongRedirectToken.body.error).toBe("invalid_grant");
    const wrongVerifierToken = await form(server.url, "/oauth/token", {
      grant_type: "authorization_code",
      code: freshCode,
      client_id: freshClient.clientId,
      redirect_uri: freshClient.redirectUri,
      code_verifier: base64url(randomBytes(32)),
    });
    expect(wrongVerifierToken.status).toBe(400);
    expect(wrongVerifierToken.body.error).toBe("invalid_grant");
    const wrongResource = await form(server.url, "/oauth/token", {
      grant_type: "authorization_code",
      code: freshCode,
      client_id: freshClient.clientId,
      redirect_uri: freshClient.redirectUri,
      code_verifier: verifier,
      resource: "https://evil.test/mcp",
    });
    expect(wrongResource.status).toBe(400);
    expect(wrongResource.body.error).toBe("invalid_target");
    const freshToken = await form(
      server.url,
      "/oauth/token",
      {
        grant_type: "authorization_code",
        code: freshCode,
        client_id: freshClient.clientId,
        redirect_uri: freshClient.redirectUri,
        code_verifier: verifier,
        resource: server.url + "/mcp",
      },
      { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
    );
    expect(freshToken.status).toBe(200);
    expect(freshToken.headers.get("cache-control")).toContain("no-store");
    expect(freshToken.headers.get("pragma")).toBe("no-cache");
    expect(freshToken.body).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "arg:read arg:write",
    });
    expect(freshToken.body.refresh_token).not.toContain(
      freshToken.body.access_token,
    );
    const replay = await form(server.url, "/oauth/token", {
      grant_type: "authorization_code",
      code: freshCode,
      client_id: freshClient.clientId,
      redirect_uri: freshClient.redirectUri,
      code_verifier: verifier,
    });
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe("invalid_grant");
    expect(replay.headers.get("cache-control")).toContain("no-store");
    expect(replay.headers.get("pragma")).toBe("no-cache");

    // Malformed and invalid token requests produce standard OAuth errors.
    const cases: {
      label: string;
      body: string | URLSearchParams;
      contentType?: string;
      status: number;
      error: string;
    }[] = [
      {
        label: "duplicate form field",
        body: new URLSearchParams([
          ["grant_type", "refresh_token"],
          ["grant_type", "authorization_code"],
          ["refresh_token", "x"],
          ["client_id", "y"],
        ]),
        status: 400,
        error: "invalid_request",
      },
      {
        label: "malformed percent encoding",
        body: "grant_type=%E0%A4%A",
        status: 400,
        error: "invalid_request",
      },
      {
        label: "missing grant type",
        body: new URLSearchParams({ code: "x" }),
        status: 400,
        error: "invalid_request",
      },
      {
        label: "unsupported grant type",
        body: new URLSearchParams({ grant_type: "password" }),
        status: 400,
        error: "unsupported_grant_type",
      },
      {
        label: "missing code fields",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: "x",
        }),
        status: 400,
        error: "invalid_request",
      },
      {
        label: "malformed JSON",
        body: "{bad",
        contentType: "application/json",
        status: 400,
        error: "invalid_request",
      },
      {
        label: "JSON array",
        body: "[]",
        contentType: "application/json",
        status: 400,
        error: "invalid_request",
      },
      {
        label: "wrong field type",
        body: JSON.stringify({
          grant_type: "authorization_code",
          code: 5,
        }),
        contentType: "application/json",
        status: 400,
        error: "invalid_request",
      },
      {
        label: "unsupported content type",
        body: "grant_type=authorization_code",
        contentType: "text/plain",
        status: 400,
        error: "invalid_request",
      },
      {
        label: "unsupported charset",
        body: "grant_type=authorization_code",
        contentType: "application/x-www-form-urlencoded; charset=utf-16",
        status: 400,
        error: "invalid_request",
      },
      {
        label: "oversized body",
        body: "x=" + "a".repeat(70 * 1024),
        status: 413,
        error: "invalid_request",
      },
    ];
    for (const item of cases) {
      const res = await fetch(server.url + "/oauth/token", {
        method: "POST",
        headers: {
          "Content-Type":
            item.contentType ?? "application/x-www-form-urlencoded",
        },
        body: item.body,
      });
      expect(res.status, item.label).toBe(item.status);
      expect((await res.json()).error, item.label).toBe(item.error);
    }

    // Scope semantics: read and write are separate, and write-only tokens are
    // not implicitly granted read tools.
    const readOnly = await authorize(server.url, client, "mp-demo-student", {
      scope: "arg:read",
    });
    const writeOnlyClient = await registerClient(
      server.url,
      "http://127.0.0.1:9996/cb3",
      "只写客户端",
    );
    const writeOnly = await authorize(
      server.url,
      writeOnlyClient,
      "mp-teacher",
      { scope: "arg:write" },
    );
    const readOnlyTools = await listedTools(server.url, readOnly.access);
    expect(readOnlyTools).toEqual(
      expect.arrayContaining([
        "list_documents",
        "get_document",
        "list_history_members",
        "list_edit_batches",
        "get_confirmation_status",
      ]),
    );
    expect(readOnlyTools).not.toContain("apply_document_edits");
    expect(readOnlyTools).not.toContain("preview_document_edits");
    expect(readOnlyTools).not.toContain("create_document");
    const writeOnlyTools = await listedTools(server.url, writeOnly.access);
    expect(writeOnlyTools.sort()).toEqual([
      "add_task_document",
      "apply_document_edits",
      "change_task_schedule",
      "create_document",
      "import_document",
      "mark_notifications_read",
      "record_case_review",
      "rename_document",
      "rename_task",
      "respond_invitation",
      "set_task_manager",
      "set_task_role",
      "submit_assignment",
      "undo_edit_batch",
    ]);
    expect(writeOnlyTools).not.toContain("list_documents");
    const deniedRead = await rpc(server.url, writeOnly.access, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "list_documents", arguments: {} },
    });
    expect(deniedRead.status).toBe(403);
    expect(deniedRead.headers.get("www-authenticate")).toContain(
      'error="insufficient_scope"',
    );
    expect(deniedRead.headers.get("www-authenticate")).toContain(
      'scope="arg:read"',
    );
    expect(deniedRead.body.error.code).toBe(-32003);
    const deniedWrite = await rpc(server.url, readOnly.access, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "create_task", arguments: {} },
    });
    expect(deniedWrite.status).toBe(403);
    expect(deniedWrite.headers.get("www-authenticate")).toContain(
      'scope="arg:write"',
    );
    const deniedPreview = await rpc(server.url, writeOnly.access, {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "preview_document_edits",
        arguments: {
          library: "x",
          operations: [{ op: "set_layout", positions: {} }],
        },
      },
    });
    expect(deniedPreview.status).toBe(403);
    expect(deniedPreview.headers.get("www-authenticate")).toContain(
      'scope="arg:read"',
    );
    const createdByWrite = await callTool(
      server.url,
      writeOnly.access,
      "create_document",
      {
        operationId: "write-doc-1",
        title: "只写创建",
        text: "甲向乙交付货物。",
      },
    );
    expect(createdByWrite.body.isError).toBe(false);
    expect(createdByWrite.body.structuredContent.source.text).toBe(
      "甲向乙交付货物。",
    );
    const readerDoc = await callTool(
      server.url,
      readOnly.access,
      "get_document",
      {
        library: createdByWrite.body.structuredContent.documentId,
      },
    );
    expect(readerDoc.body.isError).toBe(true);
    expect(readerDoc.body.structuredContent.error.code).toBe("FORBIDDEN");

    // Refresh narrowing actually limits the new access and refresh tokens.
    const narrowing = await authorize(server.url, client, "mp-teacher", {
      scope: "arg:read arg:write",
    });
    const narrowed = await form(server.url, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: narrowing.refresh,
      client_id: client.clientId,
      scope: "arg:read",
    });
    expect(narrowed.status).toBe(200);
    expect(narrowed.body.scope).toBe("arg:read");
    expect(narrowed.body.refresh_token).not.toBe(narrowing.refresh);
    expect(
      await listedTools(server.url, narrowed.body.access_token),
    ).not.toContain("apply_document_edits");
    const narrowedWrite = await rpc(server.url, narrowed.body.access_token, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "create_document",
        arguments: { operationId: "n-1", title: "x", text: "y" },
      },
    });
    expect(narrowedWrite.status).toBe(403);
    const stillNarrow = await form(server.url, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: narrowed.body.refresh_token,
      client_id: client.clientId,
    });
    expect(stillNarrow.status).toBe(200);
    expect(stillNarrow.body.scope).toBe("arg:read");
    const expand = await form(server.url, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: stillNarrow.body.refresh_token,
      client_id: client.clientId,
      scope: "arg:read arg:write",
    });
    expect(expand.status).toBe(400);
    expect(expand.body.error).toBe("invalid_scope");
    const replayRefresh = await form(server.url, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: narrowed.body.refresh_token,
      client_id: client.clientId,
    });
    expect(replayRefresh.status).toBe(400);
    expect(replayRefresh.body.error).toBe("invalid_grant");
    // Reuse detection revoked the grant, including the newest access token.
    expect(
      (
        await rpc(server.url, stillNarrow.body.access_token, {
          jsonrpc: "2.0",
          id: 7,
          method: "ping",
        })
      ).status,
    ).toBe(401);

    // MCP transport and protocol boundaries.
    const active = await authorize(server.url, client, "mp-teacher");
    const missingToken = await fetch(server.url + "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(missingToken.status).toBe(401);
    expect(missingToken.headers.get("www-authenticate")).toContain(
      'resource_metadata="' +
        server.url +
        '/.well-known/oauth-protected-resource"',
    );
    const originRejected = await rpc(
      server.url,
      active.access,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { Origin: "https://evil.example" },
    );
    expect(originRejected.status).toBe(403);
    const getMcp = await fetch(server.url + "/mcp", {
      headers: {
        Authorization: "Bearer " + active.access,
        Accept: "text/event-stream",
      },
    });
    expect(getMcp.status).toBe(405);
    const badType = await fetch(server.url + "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + active.access,
        "Content-Type": "text/plain",
      },
      body: "{}",
    });
    expect(badType.status).toBe(415);
    const badAccept = await rpc(
      server.url,
      active.access,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { Accept: "text/plain" },
    );
    expect(badAccept.status).toBe(406);
    const malformed = await fetch(server.url + "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + active.access,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: "{bad",
    });
    expect(malformed.status).toBe(400);
    expect((await malformed.json()).error.code).toBe(-32700);
    const unsupportedHeader = await rpc(
      server.url,
      active.access,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { "MCP-Protocol-Version": "1999-01-01" },
    );
    expect(unsupportedHeader.status).toBe(400);
    const negotiated = await rpc(
      server.url,
      active.access,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2099-01-01",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      },
      { "MCP-Protocol-Version": "2025-06-18" },
    );
    expect(negotiated.body.result.protocolVersion).toBe("2025-06-18");
    const exactVersion = await rpc(
      server.url,
      active.access,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      },
      { "MCP-Protocol-Version": "2025-06-18" },
    );
    expect(exactVersion.body.result.protocolVersion).toBe("2025-03-26");
    const notification = await rpc(server.url, active.access, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notification.status).toBe(202);
    const ping = await rpc(
      server.url,
      active.access,
      { jsonrpc: "2.0", id: 2, method: "ping" },
      { "MCP-Protocol-Version": "2025-06-18" },
    );
    expect(ping.status).toBe(200);
    expect(ping.body.result).toEqual({});
    const unknownMethod = await rpc(server.url, active.access, {
      jsonrpc: "2.0",
      id: 3,
      method: "resources/list",
    });
    expect(unknownMethod.body.error.code).toBe(-32601);
    const unknownTool = await rpc(server.url, active.access, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "not_a_tool", arguments: {} },
    });
    expect(unknownTool.body.error.code).toBe(-32602);
    const badArgs = await callTool(
      server.url,
      active.access,
      "delete_document",
      {
        operationId: "x",
        documentId: 5,
      },
    );
    expect(badArgs.body.isError).toBe(true);
    expect(badArgs.body.structuredContent.error.code).toBe("INVALID_REQUEST");
    const tooLarge = await rpc(server.url, active.access, {
      jsonrpc: "2.0",
      id: 99,
      method: "ping",
      params: { padding: "x".repeat(600 * 1024) },
    });
    expect(tooLarge.status).toBe(413);
    vi.stubEnv("ARG_MCP_BATCH_LIMIT", "2");
    const bigBatch = await rpc(server.url, active.access, [
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: 2, method: "ping" },
      { jsonrpc: "2.0", id: 3, method: "ping" },
    ]);
    expect(bigBatch.status).toBe(400);
    vi.stubEnv("ARG_MCP_BATCH_LIMIT", "10");
    const batch = await rpc(server.url, active.access, [
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
    ]);
    expect(batch.status).toBe(200);
    expect(batch.body).toHaveLength(1);
    const emptyBatch = await rpc(server.url, active.access, []);
    expect(emptyBatch.status).toBe(400);

    // 2026-07-28 stateless MCP: mandatory discover, request metadata,
    // header validation, cache hints and resultType.
    const modernVersion = "2026-07-28";
    const modernMeta = {
      "io.modelcontextprotocol/protocolVersion": modernVersion,
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const modern = async (
      method: string,
      id: number,
      params: Record<string, unknown> = {},
      headers: Record<string, string> = {},
    ) =>
      rpc(
        server.url,
        active.access,
        {
          jsonrpc: "2.0",
          id,
          method,
          params: {
            ...params,
            _meta: {
              ...modernMeta,
              ...((params._meta as Record<string, unknown>) ?? {}),
            },
          },
        },
        {
          "MCP-Protocol-Version": modernVersion,
          "Mcp-Method": method,
          ...headers,
        },
      );
    const discover = await modern("server/discover", 10);
    expect(discover.status).toBe(200);
    expect(discover.body.result).toMatchObject({
      resultType: "complete",
      supportedVersions: expect.arrayContaining([modernVersion, "2025-11-25"]),
      capabilities: { tools: { listChanged: false } },
      ttlMs: 300000,
      cacheScope: "public",
      _meta: {
        "io.modelcontextprotocol/serverInfo": { name: "arg-studio" },
      },
    });
    const modernTools = await modern("tools/list", 11);
    expect(modernTools.status).toBe(200);
    expect(modernTools.body.result.resultType).toBe("complete");
    expect(modernTools.body.result.ttlMs).toBe(60000);
    expect(modernTools.body.result.cacheScope).toBe("private");
    expect(modernTools.body.result.tools.length).toBeGreaterThanOrEqual(50);
    const encodedName =
      "=?base64?" + Buffer.from("get_account").toString("base64") + "?=";
    const modernCall = await modern(
      "tools/call",
      12,
      { name: "get_account", arguments: {} },
      { "Mcp-Name": encodedName },
    );
    expect(modernCall.status).toBe(200);
    expect(modernCall.body.result.resultType).toBe("complete");
    expect(modernCall.body.result.isError).toBe(false);
    expect(modernCall.body.result.structuredContent).toMatchObject({
      displayName: "teacher",
      scopes: expect.arrayContaining(["arg:read", "arg:write"]),
    });
    const missingMethod = await rpc(
      server.url,
      active.access,
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/list",
        params: { _meta: modernMeta },
      },
      { "MCP-Protocol-Version": modernVersion, "Mcp-Method": "tools/call" },
    );
    expect(missingMethod.status).toBe(400);
    expect(missingMethod.body.error.code).toBe(-32020);
    const wrongName = await modern(
      "tools/call",
      14,
      { name: "get_account", arguments: {} },
      { "Mcp-Name": "list_documents" },
    );
    expect(wrongName.status).toBe(400);
    expect(wrongName.body.error.code).toBe(-32020);
    const versionMismatch = await rpc(
      server.url,
      active.access,
      {
        jsonrpc: "2.0",
        id: 15,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2025-11-25",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      },
      { "MCP-Protocol-Version": modernVersion, "Mcp-Method": "tools/list" },
    );
    expect(versionMismatch.status).toBe(400);
    expect(versionMismatch.body.error.code).toBe(-32020);
    const missingCapabilities = await rpc(
      server.url,
      active.access,
      {
        jsonrpc: "2.0",
        id: 16,
        method: "tools/list",
        params: {
          _meta: { "io.modelcontextprotocol/protocolVersion": modernVersion },
        },
      },
      { "MCP-Protocol-Version": modernVersion, "Mcp-Method": "tools/list" },
    );
    expect(missingCapabilities.status).toBe(400);
    expect(missingCapabilities.body.error.code).toBe(-32602);
    const modernUnknown = await modern("prompts/list", 17);
    expect(modernUnknown.status).toBe(404);
    expect(modernUnknown.body.error.code).toBe(-32601);
    const modernInitialize = await modern("initialize", 18);
    expect(modernInitialize.status).toBe(404);
    expect(modernInitialize.body.error.code).toBe(-32601);
    const modernBatch = await rpc(
      server.url,
      active.access,
      [
        {
          jsonrpc: "2.0",
          id: 19,
          method: "tools/list",
          params: { _meta: modernMeta },
        },
      ],
      { "MCP-Protocol-Version": modernVersion, "Mcp-Method": "tools/list" },
    );
    expect(modernBatch.status).toBe(400);
    expect(modernBatch.body.error.code).toBe(-32600);
    const unsupportedVersion = await rpc(
      server.url,
      active.access,
      { jsonrpc: "2.0", id: 20, method: "tools/list" },
      { "MCP-Protocol-Version": "2099-01-01" },
    );
    expect(unsupportedVersion.status).toBe(400);
    expect(unsupportedVersion.body.error).toMatchObject({
      code: -32022,
      data: {
        supported: expect.arrayContaining([modernVersion, "2025-11-25"]),
        requested: "2099-01-01",
      },
    });
    const modernLegacyVersion = await rpc(
      server.url,
      active.access,
      {
        jsonrpc: "2.0",
        id: 21,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      },
      { "MCP-Protocol-Version": "2025-11-25" },
    );
    expect(modernLegacyVersion.body.result.protocolVersion).toBe("2025-11-25");
    const rateClient = await registerClient(
      server.url,
      "http://127.0.0.1:9997/cb4",
      "限流客户端",
    );
    const rateToken = await authorize(server.url, rateClient, "mp-teacher", {
      scope: "arg:read",
    });
    vi.stubEnv("ARG_MCP_RATE_LIMIT", "2");
    vi.stubEnv("ARG_MCP_RATE_WINDOW_MS", "60000");
    const limited = [];
    for (let i = 0; i < 3; i += 1)
      limited.push(
        await rpc(server.url, rateToken.access, {
          jsonrpc: "2.0",
          id: i,
          method: "ping",
        }),
      );
    expect(limited.map((item) => item.status)).toEqual([200, 200, 429]);
    expect(limited[2]!.headers.get("retry-after")).toBeTruthy();
    vi.stubEnv("ARG_MCP_RATE_LIMIT", "120");

    // Expired, revoked and malformed tokens are rejected.
    const expiring = await authorize(server.url, client, "mp-teacher");
    await server.pool.query(
      "update oauth_tokens set expires=clock_timestamp()-interval '1 minute' where digest=$1",
      [digest(expiring.access)],
    );
    expect(
      (
        await rpc(server.url, expiring.access, {
          jsonrpc: "2.0",
          id: 1,
          method: "ping",
        })
      ).status,
    ).toBe(401);
    const revoking = await authorize(server.url, client, "mp-teacher");
    const revoked = await form(server.url, "/oauth/revoke", {
      token: revoking.access,
      client_id: client.clientId,
    });
    expect(revoked.status).toBe(200);
    expect(
      (
        await rpc(server.url, revoking.access, {
          jsonrpc: "2.0",
          id: 1,
          method: "ping",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await form(server.url, "/oauth/token", {
          grant_type: "refresh_token",
          refresh_token: revoking.refresh,
          client_id: client.clientId,
        })
      ).status,
    ).toBe(400);
    const unknownRevoke = await form(server.url, "/oauth/revoke", {
      token: "unknown-token",
    });
    expect(unknownRevoke.status).toBe(200);
    const badToken = await rpc(server.url, "not-a-token", {
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
    });
    expect(badToken.status).toBe(401);
    expect(badToken.headers.get("www-authenticate")).toContain(
      'error="invalid_token"',
    );
  },
  60000,
);

pg(
  "MCP documents, edit batches, workbench undo and cross-app isolation",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const clientA = await registerClient(
      server.url,
      "http://127.0.0.1:9991/cb-a",
      "应用甲",
    );
    const clientB = await registerClient(
      server.url,
      "http://127.0.0.1:9992/cb-b",
      "应用乙",
    );
    const appA = await authorize(server.url, clientA, "mp-teacher");
    const appB = await authorize(server.url, clientB, "mp-teacher");
    const unrelated = await authorize(server.url, clientA, "mp-unrelated");

    const names = await listedTools(server.url, appA.access);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_documents",
        "get_document",
        "list_document_versions",
        "diagnose_document",
        "locate_text",
        "list_notations",
        "list_tasks",
        "get_task_progress",
        "list_learning",
        "get_grade_history",
        "allocate_documents",
        "remove_participant",
        "get_lesson_answer",
        "replace_lesson_answer",
        "allocate_documents",
        "remove_participant",
        "export_document",
        "download_export",
        "list_history_members",
        "list_edit_batches",
        "get_confirmation_status",
        "create_document",
        "copy_document",
        "preview_document_edits",
        "apply_document_edits",
        "undo_edit_batch",
        "create_task",
        "invite_participants",
        "delete_document",
        "release_feedback",
        "configure_lesson",
        "grade_submission",
        "create_targeted_exercise",
      ]),
    );
    expect(names).not.toContain("finalize_decision");
    expect(names).not.toContain("confirm_action");

    const created = await callTool(server.url, appA.access, "create_document", {
      operationId: "doc-create-1",
      title: "MCP 新文书",
      text: "甲向乙支付货款。乙方应当履行义务。",
    });
    expect(created.body.isError).toBe(false);
    const document = created.body.structuredContent as {
      documentId: string;
      versionId: string;
      source: { text: string };
      annotations: unknown[];
    };
    expect(document.source.text).toBe("甲向乙支付货款。乙方应当履行义务。");
    const replayCreate = await callTool(
      server.url,
      appA.access,
      "create_document",
      {
        operationId: "doc-create-1",
        title: "MCP 新文书",
        text: "甲向乙支付货款。乙方应当履行义务。",
      },
    );
    expect(replayCreate.body.structuredContent.documentId).toBe(
      document.documentId,
    );
    const copied = await callTool(server.url, appA.access, "copy_document", {
      operationId: "copy-doc-1",
      library: document.documentId,
      version: document.versionId,
      title: "MCP 副本",
    });
    expect(copied.body.isError).toBe(false);
    expect(copied.body.structuredContent.documentId).not.toBe(
      document.documentId,
    );
    const listed = await callTool(server.url, appA.access, "list_documents");
    expect(
      listed.body.structuredContent.documents.map(
        (row: { title: string }) => row.title,
      ),
    ).toEqual(expect.arrayContaining(["MCP 新文书", "MCP 副本"]));

    const preview = await callTool(
      server.url,
      appA.access,
      "preview_document_edits",
      {
        library: document.documentId,
        baseVersion: document.versionId,
        operations: [
          { op: "add_annotation", id: "a1", span: [0, 1], label: "SF" },
          { op: "add_annotation", id: "a2", span: [6, 9], label: "SF" },
          { op: "add_relation", id: "r1", kind: "S", args: ["a1", "a2"] },
          { op: "set_layout", positions: { a1: [10, 20], a2: [100, 20] } },
        ],
      },
    );
    const previewId = preview.body.structuredContent.previewId as string;
    expect(preview.body.structuredContent.summary.annotations.added).toBe(2);
    expect(preview.body.structuredContent.valid).toBe(true);
    // Another connected app cannot consume this preview or borrow its operation.
    const stolen = await callTool(
      server.url,
      appB.access,
      "apply_document_edits",
      { previewId, operationId: "app-b-steal" },
    );
    expect(stolen.body.isError).toBe(true);
    expect(stolen.body.structuredContent.error.code).toBe("NOT_FOUND");
    const beforeApply = await sessionCall(
      server.url,
      "/documents/" + document.documentId,
    );
    expect(beforeApply.document.annotations).toEqual([]);

    const applied = await callTool(
      server.url,
      appA.access,
      "apply_document_edits",
      { previewId, operationId: "apply-1" },
    );
    expect(applied.body.isError).toBe(false);
    const batchId = applied.body.structuredContent.batchId as string;
    const resultVersion = applied.body.structuredContent
      .resultVersion as string;
    expect(applied.body.structuredContent.applied).toBe(true);
    const replayApply = await callTool(
      server.url,
      appA.access,
      "apply_document_edits",
      { previewId, operationId: "apply-1" },
    );
    expect(replayApply.body.structuredContent).toMatchObject({
      applied: true,
      replayed: true,
      resultVersion,
    });
    const afterApply = await sessionCall(
      server.url,
      "/documents/" + document.documentId,
    );
    expect(afterApply.document.annotations).toHaveLength(2);
    expect(afterApply.document.relations).toHaveLength(1);
    expect(afterApply.history).toHaveLength(2);
    const reused = await callTool(
      server.url,
      appA.access,
      "apply_document_edits",
      { previewId, operationId: "apply-2" },
    );
    expect(reused.body.isError).toBe(true);
    expect(reused.body.structuredContent.error.code).toBe("UNAVAILABLE");

    // The batch appears in the unified version history with app identity and
    // readable changes, and only its own app can undo it through MCP.
    const batches = await sessionCall(
      server.url,
      "/documents/" + document.documentId + "/agent-batches",
    );
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({
      id: batchId,
      clientName: "应用甲",
      resultVersion,
      previousVersion: document.versionId,
      undoneAt: null,
    });
    expect(batches[0].summary.annotations).toEqual({
      added: 2,
      updated: 0,
      removed: 0,
    });
    expect(
      batches[0].changes.some((line: string) => line.includes("新增命题")),
    ).toBe(true);
    expect(JSON.stringify(batches[0].changes)).not.toMatch(/a1|a2|r1/);
    const appABatches = await callTool(
      server.url,
      appA.access,
      "list_edit_batches",
      { library: document.documentId },
    );
    expect(appABatches.body.structuredContent.batches).toHaveLength(1);
    const appBBatches = await callTool(
      server.url,
      appB.access,
      "list_edit_batches",
      { library: document.documentId },
    );
    expect(appBBatches.body.structuredContent.batches).toEqual([]);
    const stolenUndo = await callTool(
      server.url,
      appB.access,
      "undo_edit_batch",
      {
        batchId,
      },
    );
    expect(stolenUndo.body.isError).toBe(true);
    expect(stolenUndo.body.structuredContent.error.code).toBe("NOT_FOUND");
    const undo = await callTool(server.url, appA.access, "undo_edit_batch", {
      batchId,
    });
    expect(undo.body.isError).toBe(false);
    expect(undo.body.structuredContent.undone).toBe(true);
    const undoReplay = await callTool(
      server.url,
      appA.access,
      "undo_edit_batch",
      { batchId },
    );
    expect(undoReplay.body.structuredContent.replayed).toBe(true);
    const afterUndo = await sessionCall(
      server.url,
      "/documents/" + document.documentId,
    );
    expect(afterUndo.document.annotations).toEqual([]);
    expect(afterUndo.history).toHaveLength(3);
    const listedAfterUndo = await callTool(
      server.url,
      appA.access,
      "list_edit_batches",
      { library: document.documentId },
    );
    expect(listedAfterUndo.body.structuredContent.batches[0]).toMatchObject({
      id: batchId,
      undoneAt: expect.any(String),
      undoVersion: afterUndo.document.versionId,
    });

    // A workbench user can undo any agent batch through the normal session.
    const previewTwo = await callTool(
      server.url,
      appA.access,
      "preview_document_edits",
      {
        library: document.documentId,
        operations: [
          { op: "add_annotation", id: "b1", span: [0, 1], label: "SF" },
        ],
      },
    );
    const appliedTwo = await callTool(
      server.url,
      appA.access,
      "apply_document_edits",
      {
        previewId: previewTwo.body.structuredContent.previewId,
        operationId: "apply-2",
      },
    );
    const batchTwo = appliedTwo.body.structuredContent.batchId as string;
    const workbenchUndo = await sessionCall(
      server.url,
      "/agent-batches/" + batchTwo + "/undo",
      { body: {} },
    );
    expect(workbenchUndo).toMatchObject({ batchId: batchTwo, undone: true });
    expect(
      (await sessionCall(server.url, "/documents/" + document.documentId))
        .document.annotations,
    ).toEqual([]);

    // A later normal edit prevents stale agent-batch undo instead of
    // overwriting newer work.
    const previewThree = await callTool(
      server.url,
      appA.access,
      "preview_document_edits",
      {
        library: document.documentId,
        operations: [
          { op: "add_annotation", id: "c1", span: [0, 1], label: "SF" },
        ],
      },
    );
    const appliedThree = await callTool(
      server.url,
      appA.access,
      "apply_document_edits",
      {
        previewId: previewThree.body.structuredContent.previewId,
        operationId: "apply-3",
      },
    );
    const batchThree = appliedThree.body.structuredContent.batchId as string;
    const current = await sessionCall(
      server.url,
      "/documents/" + document.documentId,
    );
    const manual = await sessionCall(
      server.url,
      "/documents/" + document.documentId + "/versions",
      {
        body: {
          operationId: "manual-save-1",
          expectedHead: current.document.versionId,
          document: {
            ...current.document,
            layout: { c1: [5, 5] },
          },
        },
      },
    );
    expect(manual.versionId).not.toBe(current.document.versionId);
    await sessionCall(server.url, "/agent-batches/" + batchThree + "/undo", {
      body: {},
      status: 409,
    });
    const staleUndo = await callTool(
      server.url,
      appA.access,
      "undo_edit_batch",
      { batchId: batchThree },
    );
    expect(staleUndo.body.isError).toBe(true);
    expect(staleUndo.body.structuredContent.error.code).toBe(
      "VERSION_CONFLICT",
    );
    expect(
      (await sessionCall(server.url, "/documents/" + document.documentId))
        .document.layout,
    ).toEqual({ c1: [5, 5] });

    // Base-version conflicts and duplicate applies stay atomic.
    const stalePreview = await callTool(
      server.url,
      appA.access,
      "preview_document_edits",
      {
        library: document.documentId,
        baseVersion: document.versionId,
        operations: [{ op: "add_annotation", span: [0, 1], label: "SF" }],
      },
    );
    expect(stalePreview.body.isError).toBe(true);
    expect(stalePreview.body.structuredContent.error.code).toBe(
      "VERSION_CONFLICT",
    );
    const racePreviewA = await callTool(
      server.url,
      appA.access,
      "preview_document_edits",
      {
        library: document.documentId,
        operations: [{ op: "add_annotation", span: [0, 1], label: "SF" }],
      },
    );
    const racePreviewB = await callTool(
      server.url,
      appA.access,
      "preview_document_edits",
      {
        library: document.documentId,
        operations: [{ op: "add_annotation", span: [0, 1], label: "GF" }],
      },
    );
    const raced = await Promise.all([
      callTool(server.url, appA.access, "apply_document_edits", {
        previewId: racePreviewA.body.structuredContent.previewId,
        operationId: "race-a",
      }),
      callTool(server.url, appA.access, "apply_document_edits", {
        previewId: racePreviewB.body.structuredContent.previewId,
        operationId: "race-b",
      }),
    ]);
    expect(raced.filter((r) => !r.body.isError)).toHaveLength(1);
    expect(raced.filter((r) => r.body.isError)).toHaveLength(1);
    const afterRace = await sessionCall(
      server.url,
      "/documents/" + document.documentId,
    );
    expect(
      afterRace.document.annotations.filter(
        (a: { label: string | null }) => a.label === "GF",
      ),
    ).toHaveLength(0);

    // Cross-account isolation and learning/history member reads.
    const otherRead = await callTool(
      server.url,
      unrelated.access,
      "get_document",
      {
        library: document.documentId,
      },
    );
    expect(otherRead.body.isError).toBe(true);
    expect(otherRead.body.structuredContent.error.code).toBe("FORBIDDEN");
    const otherPreview = await callTool(
      server.url,
      unrelated.access,
      "preview_document_edits",
      {
        library: document.documentId,
        operations: [{ op: "add_annotation", span: [0, 1], label: "SF" }],
      },
    );
    expect(otherPreview.body.isError).toBe(true);
    expect(otherPreview.body.structuredContent.error.code).toBe("FORBIDDEN");

    const task = await sessionCall(server.url, "/tasks", {
      body: {
        title: "历史成员任务",
        targets: [{ actor: "other", duty: "annotator" }],
        materials: [
          {
            from: {
              library: document.documentId,
              version: (
                await sessionCall(
                  server.url,
                  "/documents/" + document.documentId,
                )
              ).document.versionId,
            },
          },
        ],
      },
    });
    const invite = task.invitations[0];
    await sessionCall(server.url, "/invitations/" + invite.id + "/accept", {
      token: "other",
      body: {},
    });
    const members = await callTool(
      server.url,
      appA.access,
      "list_history_members",
    );
    expect(
      members.body.structuredContent.tasks.some(
        (row: { id: string; title: string }) =>
          row.id === task.id && row.title === "历史成员任务",
      ),
    ).toBe(true);
    expect(
      members.body.structuredContent.people.some(
        (row: { actor: string; display: string }) =>
          row.actor === "other" && row.display === "other",
      ),
    ).toBe(true);
    const progress = await callTool(
      server.url,
      appA.access,
      "get_task_progress",
      { task: task.id },
    );
    expect(progress.body.isError).toBe(false);
    expect(progress.body.structuredContent.progress[0].title).toBe(
      "MCP 新文书",
    );
    const outsiderMembers = await callTool(
      server.url,
      unrelated.access,
      "list_history_members",
    );
    expect(outsiderMembers.body.structuredContent.tasks).toEqual([]);
  },
  60000,
);

pg(
  "sensitive MCP actions wait for ARG confirmation, execute once and bind to one app",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const clientA = await registerClient(
      server.url,
      "http://127.0.0.1:9981/cb-a",
      "应用甲",
    );
    const clientB = await registerClient(
      server.url,
      "http://127.0.0.1:9982/cb-b",
      "应用乙",
    );
    const appA = await authorize(server.url, clientA, "mp-teacher");
    const appB = await authorize(server.url, clientB, "mp-teacher");
    const teacher = "mp-teacher";

    const reference = await sessionCall(server.url, "/documents", {
      body: { document: labor },
    });
    const docId = reference.documentId as string;
    const docVersion = reference.versionId as string;
    const task = await sessionCall(server.url, "/tasks", {
      body: {
        title: "敏感确认任务",
        materials: [{ from: { library: docId, version: docVersion } }],
      },
    });
    const taskId = task.id as string;
    const item = task.items[0] as string;

    const invitesOf = (token = teacher) =>
      sessionCall(server.url, "/tasks/" + taskId + "/invitations", { token });
    const pendingFor = (actor: string) =>
      sessionCall(server.url, "/invitations", { token: "mp-" + actor });

    // Invitation: pending before approval, denied leaves no access, changed
    // content forces a new confirmation and approval is bound to the app.
    const invite1 = await callTool(
      server.url,
      appA.access,
      "invite_participants",
      {
        operationId: "inv-1",
        task: taskId,
        items: [item],
        targets: [{ actor: "other", duty: "annotator" }],
      },
    );
    expect(invite1.body.isError).toBe(false);
    expect(invite1.body.structuredContent.status).toBe("confirmation_required");
    expect(invite1.body.structuredContent.summary.app).toBe("应用甲");
    expect(invite1.body.structuredContent.summary.lines.join("\n")).toContain(
      "敏感确认任务",
    );
    expect(invite1.body.structuredContent.summary.lines.join("\n")).toContain(
      "确认后才会发送邀请",
    );
    expect(await invitesOf()).toEqual([]);
    expect(await pendingFor("other")).toEqual([]);
    const forced = await callTool(
      server.url,
      appA.access,
      "invite_participants",
      {
        operationId: "inv-force",
        task: taskId,
        items: [item],
        targets: [{ actor: "other", duty: "annotator" }],
        confirmed: true,
      },
    );
    expect(forced.body.isError).toBe(true);
    expect(forced.body.structuredContent.error.code).toBe("INVALID_REQUEST");

    // The same operation id under another app creates its own pending record.
    const inviteB = await callTool(
      server.url,
      appB.access,
      "invite_participants",
      {
        operationId: "inv-1",
        task: taskId,
        items: [item],
        targets: [{ actor: "other", duty: "annotator" }],
      },
    );
    expect(inviteB.body.structuredContent.status).toBe("confirmation_required");
    expect(inviteB.body.structuredContent.confirmationId).not.toBe(
      invite1.body.structuredContent.confirmationId,
    );
    const pendingList = await sessionCall(server.url, "/me/confirmations");
    expect(pendingList).toHaveLength(2);
    expect(
      pendingList.find(
        (row: { id: string }) =>
          row.id === invite1.body.structuredContent.confirmationId,
      ),
    ).toMatchObject({ clientName: "应用甲", action: "invite" });
    expect(
      pendingList.find(
        (row: { id: string }) =>
          row.id === inviteB.body.structuredContent.confirmationId,
      ),
    ).toMatchObject({ clientName: "应用乙" });
    expect(JSON.stringify(pendingList)).not.toMatch(/argc_|grant/);

    const deniedA = await sessionCall(
      server.url,
      "/me/confirmations/" + invite1.body.structuredContent.confirmationId,
      { body: { decision: "deny" } },
    );
    expect(deniedA.status).toBe("denied");
    const retryDenied = await callTool(
      server.url,
      appA.access,
      "invite_participants",
      {
        operationId: "inv-1",
        task: taskId,
        items: [item],
        targets: [{ actor: "other", duty: "annotator" }],
      },
    );
    expect(retryDenied.body.structuredContent.status).toBe("denied");
    expect(await invitesOf()).toEqual([]);
    await sessionCall(
      server.url,
      "/me/confirmations/" + inviteB.body.structuredContent.confirmationId,
      { body: { decision: "deny" } },
    );

    const invite2 = await callTool(
      server.url,
      appA.access,
      "invite_participants",
      {
        operationId: "inv-2",
        task: taskId,
        items: [item],
        targets: [{ actor: "other", duty: "annotator" }],
      },
    );
    const oldConfirmation = invite2.body.structuredContent
      .confirmationId as string;
    await sessionCall(server.url, "/me/profile", {
      token: "mp-other",
      body: { displayName: "改名同学" },
    });
    // Approved content changed before execution: stop and demand re-confirm.
    await sessionCall(server.url, "/me/confirmations/" + oldConfirmation, {
      body: { decision: "approve" },
      status: 409,
    });
    expect(await invitesOf()).toEqual([]);
    const refreshedInvite = await callTool(
      server.url,
      appA.access,
      "invite_participants",
      {
        operationId: "inv-2",
        task: taskId,
        items: [item],
        targets: [{ actor: "other", duty: "annotator" }],
      },
    );
    expect(refreshedInvite.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    expect(refreshedInvite.body.structuredContent.confirmationId).not.toBe(
      oldConfirmation,
    );
    expect(
      refreshedInvite.body.structuredContent.summary.lines.join("\n"),
    ).toContain("改名同学");
    const statusPending = await callTool(
      server.url,
      appA.access,
      "get_confirmation_status",
      { operationId: "inv-2" },
    );
    expect(statusPending.body.structuredContent.status).toBe("pending");
    const approvedInvite = await sessionCall(
      server.url,
      "/me/confirmations/" +
        refreshedInvite.body.structuredContent.confirmationId,
      { body: { decision: "approve" } },
    );
    expect(approvedInvite.status).toBe("applied");
    expect(approvedInvite.result.invitations).toHaveLength(1);
    const appliedInvite = await callTool(
      server.url,
      appA.access,
      "invite_participants",
      {
        operationId: "inv-2",
        task: taskId,
        items: [item],
        targets: [{ actor: "other", duty: "annotator" }],
      },
    );
    expect(appliedInvite.body.structuredContent).toMatchObject({
      status: "applied",
      replayed: true,
    });
    expect(await invitesOf()).toHaveLength(1);
    expect(await pendingFor("other")).toHaveLength(1);
    const statusApplied = await callTool(
      server.url,
      appA.access,
      "get_confirmation_status",
      { operationId: "inv-2" },
    );
    expect(statusApplied.body.structuredContent.status).toBe("applied");

    // Token refresh within the same grant preserves the pending workflow.
    const invite3 = await callTool(
      server.url,
      appA.access,
      "invite_participants",
      {
        operationId: "inv-3",
        task: taskId,
        items: [task.items[0]],
        targets: [{ actor: "demo-student", duty: "annotator" }],
      },
    );
    expect(invite3.body.structuredContent.status).toBe("confirmation_required");
    const refreshedA = await form(server.url, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: appA.refresh,
      client_id: clientA.clientId,
    });
    expect(refreshedA.status).toBe(200);
    const samePending = await callTool(
      server.url,
      refreshedA.body.access_token,
      "invite_participants",
      {
        operationId: "inv-3",
        task: taskId,
        items: [task.items[0]],
        targets: [{ actor: "demo-student", duty: "annotator" }],
      },
    );
    expect(samePending.body.structuredContent.confirmationId).toBe(
      invite3.body.structuredContent.confirmationId,
    );
    await sessionCall(
      server.url,
      "/me/confirmations/" + invite3.body.structuredContent.confirmationId,
      { body: { decision: "approve" } },
    );
    expect(
      (
        await callTool(
          server.url,
          refreshedA.body.access_token,
          "invite_participants",
          {
            operationId: "inv-3",
            task: taskId,
            items: [task.items[0]],
            targets: [{ actor: "demo-student", duty: "annotator" }],
          },
        )
      ).body.structuredContent.status,
    ).toBe("applied");
    appA.access = refreshedA.body.access_token as string;
    appA.refresh = refreshedA.body.refresh_token as string;

    // Expired confirmation requires a fresh record.
    const invite4 = await callTool(
      server.url,
      appA.access,
      "invite_participants",
      {
        operationId: "inv-4",
        task: taskId,
        items: [item],
        targets: [{ actor: "reviewer", duty: "reviewer" }],
      },
    );
    await server.pool.query(
      "update agent_confirmations set expires=now()-interval '1 minute' where id=$1",
      [invite4.body.structuredContent.confirmationId],
    );
    const expiredRetry = await callTool(
      server.url,
      appA.access,
      "invite_participants",
      {
        operationId: "inv-4",
        task: taskId,
        items: [item],
        targets: [{ actor: "reviewer", duty: "reviewer" }],
      },
    );
    expect(expiredRetry.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    expect(expiredRetry.body.structuredContent.confirmationId).not.toBe(
      invite4.body.structuredContent.confirmationId,
    );
    expect(await invitesOf()).toHaveLength(2);

    // create_task creates nothing before approval and only once afterwards.
    const taskCount = async () =>
      (await sessionCall(server.url, "/tasks")).filter(
        (row: { title: string }) => row.title === "新科研任务",
      ).length;
    const createTask = await callTool(server.url, appA.access, "create_task", {
      operationId: "task-1",
      title: "新科研任务",
      type: "research",
      workflow: true,
      materials: [{ library: docId, version: docVersion }],
    });
    expect(createTask.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    expect(
      createTask.body.structuredContent.summary.lines.join("\n"),
    ).toContain("不会自动发送邀请");
    expect(await taskCount()).toBe(0);
    const approvedTask = await sessionCall(
      server.url,
      "/me/confirmations/" + createTask.body.structuredContent.confirmationId,
      { body: { decision: "approve" } },
    );
    expect(approvedTask.status).toBe("applied");
    const newTaskId = approvedTask.result.id as string;
    expect(approvedTask.result.invitations).toEqual([]);
    expect(await taskCount()).toBe(1);
    const taskReplay = await callTool(server.url, appA.access, "create_task", {
      operationId: "task-1",
      title: "新科研任务",
      type: "research",
      workflow: true,
      materials: [{ library: docId, version: docVersion }],
    });
    expect(taskReplay.body.structuredContent).toMatchObject({
      status: "applied",
      replayed: true,
      id: newTaskId,
    });
    expect(await taskCount()).toBe(1);
    expect(
      await sessionCall(server.url, "/tasks/" + newTaskId + "/invitations"),
    ).toEqual([]);
    const conflictTask = await callTool(
      server.url,
      appA.access,
      "create_task",
      {
        operationId: "task-1",
        title: "另一个标题",
        type: "research",
        workflow: true,
        materials: [{ library: docId, version: docVersion }],
      },
    );
    expect(conflictTask.body.isError).toBe(true);
    expect(conflictTask.body.structuredContent.error.code).toBe(
      "OPERATION_CONFLICT",
    );
    const deniedTask = await callTool(server.url, appA.access, "create_task", {
      operationId: "task-denied",
      title: "被拒绝的任务",
      type: "research",
      materials: [{ library: docId, version: docVersion }],
    });
    await sessionCall(
      server.url,
      "/me/confirmations/" + deniedTask.body.structuredContent.confirmationId,
      { body: { decision: "deny" } },
    );
    const deniedTaskRetry = await callTool(
      server.url,
      appA.access,
      "create_task",
      {
        operationId: "task-denied",
        title: "被拒绝的任务",
        type: "research",
        materials: [{ library: docId, version: docVersion }],
      },
    );
    expect(deniedTaskRetry.body.structuredContent.status).toBe("denied");
    expect(
      (await sessionCall(server.url, "/tasks")).filter(
        (row: { title: string }) => row.title === "被拒绝的任务",
      ),
    ).toEqual([]);

    // create_targeted_exercise has no task, allocation or invitation before approval.
    const allTaskCount = async () =>
      (await sessionCall(server.url, "/tasks")).length;
    const beforeExercise = await allTaskCount();
    const exercise = await callTool(
      server.url,
      appA.access,
      "create_targeted_exercise",
      {
        operationId: "ex-1",
        title: "组合关系再练习",
        material: { library: docId, version: docVersion },
        learners: ["other", "demo-student"],
        feedback: "submitted",
        record: false,
      },
    );
    expect(exercise.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    const exerciseTasklessSummary =
      exercise.body.structuredContent.summary.lines.join("\n");
    expect(exerciseTasklessSummary).toContain("确认后才会创建教学任务");
    expect(exerciseTasklessSummary).toContain("关闭");
    expect(await allTaskCount()).toBe(beforeExercise);
    expect(
      (await pendingFor("demo-student")).some(
        (row: { title: string }) => row.title === "组合关系再练习",
      ),
    ).toBe(false);
    const exerciseApproved = await sessionCall(
      server.url,
      "/me/confirmations/" + exercise.body.structuredContent.confirmationId,
      { body: { decision: "approve" } },
    );
    expect(exerciseApproved.status).toBe("applied");
    const exerciseTaskId = exerciseApproved.result.taskId as string;
    expect(exerciseApproved.result.invitations).toHaveLength(2);
    expect(await allTaskCount()).toBe(beforeExercise + 1);
    const exerciseReplay = await callTool(
      server.url,
      appA.access,
      "create_targeted_exercise",
      {
        operationId: "ex-1",
        title: "组合关系再练习",
        material: { library: docId, version: docVersion },
        learners: ["other", "demo-student"],
        feedback: "submitted",
        record: false,
      },
    );
    expect(exerciseReplay.body.structuredContent).toMatchObject({
      status: "applied",
      replayed: true,
      taskId: exerciseTaskId,
    });
    expect(await allTaskCount()).toBe(beforeExercise + 1);
    expect(
      (
        await sessionCall(
          server.url,
          "/tasks/" + exerciseTaskId + "/invitations",
        )
      ).length,
    ).toBe(2);
    const exerciseB = await callTool(
      server.url,
      appB.access,
      "create_targeted_exercise",
      {
        operationId: "ex-1",
        title: "组合关系再练习",
        material: { library: docId, version: docVersion },
        learners: ["other", "demo-student"],
        feedback: "submitted",
        record: false,
      },
    );
    expect(exerciseB.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    await sessionCall(
      server.url,
      "/me/confirmations/" + exerciseB.body.structuredContent.confirmationId,
      { body: { decision: "deny" } },
    );
    expect(await allTaskCount()).toBe(beforeExercise + 1);
    const exerciseDenied = await callTool(
      server.url,
      appA.access,
      "create_targeted_exercise",
      {
        operationId: "ex-denied",
        title: "被拒绝的练习",
        material: { library: docId, version: docVersion },
        learners: ["other"],
      },
    );
    await sessionCall(
      server.url,
      "/me/confirmations/" +
        exerciseDenied.body.structuredContent.confirmationId,
      { body: { decision: "deny" } },
    );
    expect(
      (
        await callTool(server.url, appA.access, "create_targeted_exercise", {
          operationId: "ex-denied",
          title: "被拒绝的练习",
          material: { library: docId, version: docVersion },
          learners: ["other"],
        })
      ).body.structuredContent.status,
    ).toBe("denied");
    expect(await allTaskCount()).toBe(beforeExercise + 1);

    // Expired and changed targeted exercise confirmations never leave tasks.
    const exerciseExpired = await callTool(
      server.url,
      appA.access,
      "create_targeted_exercise",
      {
        operationId: "ex-expired",
        title: "过期练习",
        material: { library: docId, version: docVersion },
        learners: ["other"],
      },
    );
    await server.pool.query(
      "update agent_confirmations set expires=now()-interval '1 minute' where id=$1",
      [exerciseExpired.body.structuredContent.confirmationId],
    );
    const exerciseExpiredRetry = await callTool(
      server.url,
      appA.access,
      "create_targeted_exercise",
      {
        operationId: "ex-expired",
        title: "过期练习",
        material: { library: docId, version: docVersion },
        learners: ["other"],
      },
    );
    expect(exerciseExpiredRetry.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    expect(exerciseExpiredRetry.body.structuredContent.confirmationId).not.toBe(
      exerciseExpired.body.structuredContent.confirmationId,
    );
    expect(await allTaskCount()).toBe(beforeExercise + 1);

    const exerciseChanged = await callTool(
      server.url,
      appA.access,
      "create_targeted_exercise",
      {
        operationId: "ex-changed",
        title: "内容变化练习",
        material: { library: docId, version: docVersion },
        learners: ["other"],
        record: true,
      },
    );
    await sessionCall(server.url, "/me/profile", {
      token: "mp-other",
      body: { displayName: "再次改名" },
    });
    await sessionCall(
      server.url,
      "/me/confirmations/" +
        exerciseChanged.body.structuredContent.confirmationId,
      { body: { decision: "approve" }, status: 409 },
    );
    expect(await allTaskCount()).toBe(beforeExercise + 1);
    const exerciseChangedRetry = await callTool(
      server.url,
      appA.access,
      "create_targeted_exercise",
      {
        operationId: "ex-changed",
        title: "内容变化练习",
        material: { library: docId, version: docVersion },
        learners: ["other"],
        record: true,
      },
    );
    expect(
      exerciseChangedRetry.body.structuredContent.summary.lines.join("\n"),
    ).toContain("再次改名");
    expect(exerciseChangedRetry.body.structuredContent.confirmationId).not.toBe(
      exerciseChanged.body.structuredContent.confirmationId,
    );

    // delete_document requires confirmation, respects head changes and denies safely.
    const deletable = await sessionCall(server.url, "/documents", {
      body: { document: labor },
    });
    const deletion = await callTool(
      server.url,
      appA.access,
      "delete_document",
      {
        operationId: "del-1",
        documentId: deletable.documentId,
      },
    );
    expect(deletion.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    expect(deletion.body.structuredContent.summary.lines.join("\n")).toContain(
      "删除后从我的文书移除",
    );
    expect(
      (await sessionCall(server.url, "/documents/" + deletable.documentId))
        .document.versionId,
    ).toBe(deletable.versionId);
    const deleted = await sessionCall(
      server.url,
      "/me/confirmations/" + deletion.body.structuredContent.confirmationId,
      { body: { decision: "approve" } },
    );
    expect(deleted.status).toBe("applied");
    await sessionCall(server.url, "/documents/" + deletable.documentId, {
      status: 403,
    });
    expect(
      (
        await callTool(server.url, appA.access, "delete_document", {
          operationId: "del-1",
          documentId: deletable.documentId,
        })
      ).body.structuredContent,
    ).toMatchObject({ status: "applied", replayed: true });

    const changing = await sessionCall(server.url, "/documents", {
      body: { document: labor },
    });
    const changingDelete = await callTool(
      server.url,
      appA.access,
      "delete_document",
      { operationId: "del-2", documentId: changing.documentId },
    );
    await sessionCall(
      server.url,
      "/documents/" + changing.documentId + "/versions",
      {
        body: {
          operationId: "change-before-delete",
          expectedHead: changing.versionId,
          document: { ...changing, layout: {} },
        },
      },
    );
    await sessionCall(
      server.url,
      "/me/confirmations/" +
        changingDelete.body.structuredContent.confirmationId,
      { body: { decision: "approve" }, status: 409 },
    );
    expect(
      (await sessionCall(server.url, "/documents/" + changing.documentId))
        .document.versionId,
    ).not.toBe(changing.versionId);
    const changedDeleteRetry = await callTool(
      server.url,
      appA.access,
      "delete_document",
      { operationId: "del-2", documentId: changing.documentId },
    );
    expect(changedDeleteRetry.body.structuredContent.status).toBe(
      "confirmation_required",
    );

    // Teaching lesson configuration, feedback release and grade history.
    const lessonTask = await sessionCall(server.url, "/tasks", {
      body: {
        title: "确认教学任务",
        teaching: { feedback: "manual", record: true },
        materials: [{ from: { library: docId, version: docVersion } }],
      },
    });
    const lessonItem = lessonTask.items[0] as string;
    const lessonInvite = await sessionCall(
      server.url,
      "/tasks/" + lessonTask.id + "/invitations",
      {
        body: {
          items: [lessonItem],
          targets: [{ actor: "other", duty: "annotator" }],
        },
      },
    );
    const lessonAccept = await sessionCall(
      server.url,
      "/invitations/" + lessonInvite[0].id + "/accept",
      { token: "mp-other", body: {} },
    );
    const copy = lessonAccept.assignments[0];
    const submission = await sessionCall(
      server.url,
      "/assignments/" + copy.id + "/submissions",
      {
        token: "mp-other",
        body: { operationId: "lesson-submit", versionId: copy.versionId },
      },
    );
    const release = await callTool(
      server.url,
      appA.access,
      "release_feedback",
      { operationId: "release-1", item: lessonItem },
    );
    expect(release.body.structuredContent.status).toBe("confirmation_required");
    await sessionCall(server.url, "/assignments/" + copy.id + "/feedback", {
      token: "mp-other",
      body: { submission: submission.id },
      status: 403,
    });
    const released = await sessionCall(
      server.url,
      "/me/confirmations/" + release.body.structuredContent.confirmationId,
      { body: { decision: "approve" } },
    );
    expect(released.status).toBe("applied");
    const feedback = await sessionCall(
      server.url,
      "/assignments/" + copy.id + "/feedback",
      { token: "mp-other", body: { submission: submission.id } },
    );
    expect(feedback.report.method).toBe("rules");
    expect(
      (
        await callTool(server.url, appA.access, "release_feedback", {
          operationId: "release-1",
          item: lessonItem,
        })
      ).body.structuredContent,
    ).toMatchObject({ status: "applied", replayed: true });

    const gradeRequest = await callTool(
      server.url,
      appA.access,
      "grade_submission",
      {
        operationId: "grade-1",
        item: lessonItem,
        submission: submission.id,
        review: "确认后复核",
      },
    );
    expect(gradeRequest.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    expect(
      gradeRequest.body.structuredContent.summary.lines.join("\n"),
    ).toContain("不会自动向学生发布反馈");
    expect(
      (
        await server.pool.query(
          "select count(*)::int n from grades where submission=$1",
          [submission.id],
        )
      ).rows[0].n,
    ).toBe(1);
    const gradeApproved = await sessionCall(
      server.url,
      "/me/confirmations/" + gradeRequest.body.structuredContent.confirmationId,
      { body: { decision: "approve" } },
    );
    expect(gradeApproved.status).toBe("applied");
    expect(gradeApproved.result.report.review).toBe("确认后复核");
    const gradeReplay = await callTool(
      server.url,
      appA.access,
      "grade_submission",
      {
        operationId: "grade-1",
        item: lessonItem,
        submission: submission.id,
        review: "确认后复核",
      },
    );
    expect(gradeReplay.body.structuredContent).toMatchObject({
      status: "applied",
      replayed: true,
    });
    const gradesBefore = await server.pool.query(
      "select count(*)::int n from grades where submission=$1",
      [submission.id],
    );
    expect(gradesBefore.rows[0].n).toBe(2);
    const configure = await callTool(
      server.url,
      appA.access,
      "configure_lesson",
      {
        operationId: "configure-1",
        item: lessonItem,
        feedback: "submitted",
        record: false,
      },
    );
    expect(configure.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    expect(configure.body.structuredContent.summary.lines.join("\n")).toContain(
      "不会自动重新批改",
    );
    expect(
      await sessionCall(server.url, "/items/" + lessonItem + "/policy"),
    ).toMatchObject({
      policy: { feedback: "manual", record: true },
      released: true,
    });
    const configured = await sessionCall(
      server.url,
      "/me/confirmations/" + configure.body.structuredContent.confirmationId,
      { body: { decision: "approve" } },
    );
    expect(configured.status).toBe("applied");
    expect(
      await sessionCall(server.url, "/items/" + lessonItem + "/policy"),
    ).toMatchObject({
      policy: { feedback: "submitted", record: false },
      released: false,
    });
    expect(
      (
        await server.pool.query(
          "select count(*)::int n from grades where submission=$1",
          [submission.id],
        )
      ).rows[0].n,
    ).toBe(gradesBefore.rows[0].n);
    const missingOperation = await callTool(
      server.url,
      appA.access,
      "configure_lesson",
      { item: lessonItem, feedback: "live", record: true },
    );
    expect(missingOperation.body.isError).toBe(true);
    expect(missingOperation.body.structuredContent.error.code).toBe(
      "INVALID_REQUEST",
    );

    // Revoking an app cancels its pending confirmations and previews while
    // preserving history; another app remains connected.
    const previewToRevoke = await callTool(
      server.url,
      appA.access,
      "preview_document_edits",
      {
        library: docId,
        operations: [{ op: "add_annotation", span: [0, 1], label: "SF" }],
      },
    );
    const pendingToRevoke = await callTool(
      server.url,
      appA.access,
      "invite_participants",
      {
        operationId: "inv-revoke",
        task: taskId,
        items: [item],
        targets: [{ actor: "unrelated", duty: "annotator" }],
      },
    );
    const connectionA = (await sessionCall(server.url, "/me/connections")).find(
      (row: { clientName: string }) => row.clientName === "应用甲",
    );
    expect(connectionA).toBeTruthy();
    await sessionCall(
      server.url,
      "/me/connections/" + connectionA.id + "/revoke",
      { body: {} },
    );
    expect(
      (
        await rpc(server.url, appA.access, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await form(server.url, "/oauth/token", {
          grant_type: "refresh_token",
          refresh_token: appA.refresh,
          client_id: clientA.clientId,
        })
      ).status,
    ).toBe(400);
    const pendingAfterRevoke = await sessionCall(
      server.url,
      "/me/confirmations",
    );
    expect(
      pendingAfterRevoke.some(
        (row: { id: string }) =>
          row.id === pendingToRevoke.body.structuredContent.confirmationId,
      ),
    ).toBe(false);
    const previewRow = await server.pool.query(
      "select consumed from agent_previews where id=$1",
      [previewToRevoke.body.structuredContent.previewId],
    );
    expect(previewRow.rows[0].consumed).toBe(true);
    await sessionCall(
      server.url,
      "/me/confirmations/" +
        pendingToRevoke.body.structuredContent.confirmationId,
      { body: { decision: "approve" }, status: 409 },
    );
    const appBStillWorks = await callTool(
      server.url,
      appB.access,
      "list_documents",
    );
    expect(appBStillWorks.body.isError).toBe(false);
  },
  90000,
);

pg(
  "OAuth scope narrowing immediately restricts old tokens, pending confirmations and previews without affecting other apps",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const clientA = await registerClient(
      server.url,
      "http://127.0.0.1:9961/cb-a",
      "收权应用甲",
    );
    const clientB = await registerClient(
      server.url,
      "http://127.0.0.1:9962/cb-b",
      "独立应用乙",
    );
    const appA = await authorize(server.url, clientA, "mp-teacher", {
      scope: "arg:read arg:write",
    });
    const appB = await authorize(server.url, clientB, "mp-teacher", {
      scope: "arg:read arg:write",
    });
    const oldAccess = appA.access;
    const oldRefresh = appA.refresh;
    const reference = await sessionCall(server.url, "/documents", {
      body: { document: labor },
    });
    const docId = reference.documentId as string;
    const docVersion = reference.versionId as string;
    const deletable = await sessionCall(server.url, "/documents", {
      body: {
        document: {
          ...labor,
          metadata: { ...labor.metadata, title: "可删除文书" },
        },
      },
    });
    const preview = await callTool(
      server.url,
      oldAccess,
      "preview_document_edits",
      {
        library: docId,
        baseVersion: docVersion,
        operations: [
          { op: "add_annotation", id: "p1", span: [0, 1], label: "SF" },
        ],
      },
    );
    expect(preview.body.isError).toBe(false);
    const previewId = preview.body.structuredContent.previewId as string;
    const taskConfirmation = await callTool(
      server.url,
      oldAccess,
      "create_task",
      {
        operationId: "c-create-1",
        title: "收权后不应创建",
        type: "research",
        materials: [{ library: docId, version: docVersion }],
      },
    );
    expect(taskConfirmation.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    const deleteConfirmation = await callTool(
      server.url,
      oldAccess,
      "delete_document",
      {
        operationId: "c-delete-1",
        documentId: deletable.documentId,
      },
    );
    expect(deleteConfirmation.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    const confirmationIds = [
      taskConfirmation.body.structuredContent.confirmationId as string,
      deleteConfirmation.body.structuredContent.confirmationId as string,
    ];
    const pendingBefore = await sessionCall(server.url, "/me/confirmations");
    expect(
      confirmationIds.every((id) =>
        pendingBefore.some((row: { id: string }) => row.id === id),
      ),
    ).toBe(true);
    const tasksBefore = await sessionCall(server.url, "/tasks");

    // Refresh narrows the grant to read only.
    const narrowed = await form(server.url, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: oldRefresh,
      client_id: clientA.clientId,
      scope: "arg:read",
    });
    expect(narrowed.status).toBe(200);
    expect(narrowed.body.scope).toBe("arg:read");
    const newAccess = narrowed.body.access_token as string;
    const newRefresh = narrowed.body.refresh_token as string;

    // Both the old access token and the newly issued access token are read-only.
    const oldTools = await listedTools(server.url, oldAccess);
    const newTools = await listedTools(server.url, newAccess);
    expect(oldTools.sort()).toEqual(newTools.sort());
    expect(oldTools).toContain("list_documents");
    expect(oldTools).not.toContain("create_document");
    expect(oldTools).not.toContain("copy_document");
    expect(oldTools).not.toContain("preview_document_edits");
    expect(oldTools).not.toContain("apply_document_edits");
    expect(oldTools).not.toContain("undo_edit_batch");
    expect(oldTools).not.toContain("create_task");
    expect(
      (
        await rpc(server.url, oldAccess, {
          jsonrpc: "2.0",
          id: 1,
          method: "ping",
        })
      ).status,
    ).toBe(200);
    const account = await callTool(server.url, newAccess, "get_account");
    expect(account.body.structuredContent.scopes).toEqual(["arg:read"]);
    for (const access of [oldAccess, newAccess]) {
      const write = await rpc(server.url, access, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "create_document",
          arguments: { operationId: "blocked-write", title: "x", text: "y" },
        },
      });
      expect(write.status).toBe(403);
      expect(write.headers.get("www-authenticate")).toContain(
        'error="insufficient_scope"',
      );
      expect(write.headers.get("www-authenticate")).toContain(
        'scope="arg:write"',
      );
      const apply = await rpc(server.url, access, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "apply_document_edits",
          arguments: { previewId, operationId: "blocked-apply" },
        },
      });
      expect(apply.status).toBe(403);
    }
    expect(
      (
        await server.pool.query(
          "select consumed from agent_previews where id=$1",
          [previewId],
        )
      ).rows[0].consumed,
    ).toBe(true);
    expect(
      (
        await server.pool.query(
          "select count(*)::int n from agent_batches where actor='mp-teacher'",
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      (await sessionCall(server.url, "/documents/" + docId)).document.versionId,
    ).toBe(docVersion);

    // Pending confirmations expired and cannot execute.
    const pendingAfter = await sessionCall(server.url, "/me/confirmations");
    expect(
      pendingAfter.some((row: { id: string }) =>
        confirmationIds.includes(row.id),
      ),
    ).toBe(false);
    for (const id of confirmationIds) {
      const denied = await request(server.url, "/me/confirmations/" + id, {
        token: "mp-teacher",
        body: { decision: "approve" },
      });
      expect(denied.status).toBe(409);
      expect(denied.body.code).toBe("VERSION_CONFLICT");
      expect(
        (
          await server.pool.query(
            "select status from agent_confirmations where id=$1",
            [id],
          )
        ).rows[0].status,
      ).toBe("expired");
    }
    expect(
      (await sessionCall(server.url, "/tasks")).some(
        (row: { title: string }) => row.title === "收权后不应创建",
      ),
    ).toBe(false);
    expect((await sessionCall(server.url, "/tasks")).length).toBe(
      tasksBefore.length,
    );
    expect(
      (await sessionCall(server.url, "/documents/" + deletable.documentId))
        .document.versionId,
    ).toBe(deletable.versionId);
    const status = await callTool(
      server.url,
      newAccess,
      "get_confirmation_status",
      { operationId: "c-create-1" },
    );
    expect(status.body.structuredContent.status).toBe("expired");

    // Later refreshes cannot regain write access.
    const expand = await form(server.url, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: newRefresh,
      client_id: clientA.clientId,
      scope: "arg:read arg:write",
    });
    expect(expand.status).toBe(400);
    expect(expand.body.error).toBe("invalid_scope");
    const stillRead = await form(server.url, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: newRefresh,
      client_id: clientA.clientId,
    });
    expect(stillRead.status).toBe(200);
    expect(stillRead.body.scope).toBe("arg:read");
    const latestAccess = stillRead.body.access_token as string;
    const latestRefresh = stillRead.body.refresh_token as string;
    expect(await listedTools(server.url, latestAccess)).not.toContain(
      "create_document",
    );

    // Resource permission changes are rechecked at execution time.
    const resourceDoc = await sessionCall(server.url, "/documents", {
      body: { document: labor },
    });
    const resourceDelete = await callTool(
      server.url,
      appB.access,
      "delete_document",
      { operationId: "res-delete", documentId: resourceDoc.documentId },
    );
    expect(resourceDelete.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    const changedDoc = await sessionCall(
      server.url,
      "/documents/" + resourceDoc.documentId + "/versions",
      {
        body: {
          operationId: "res-change-head",
          expectedHead: resourceDoc.versionId,
          document: { ...resourceDoc, layout: { p101: [1, 1] } },
        },
      },
    );
    const changedApproval = await request(
      server.url,
      "/me/confirmations/" +
        resourceDelete.body.structuredContent.confirmationId,
      { token: "mp-teacher", body: { decision: "approve" } },
    );
    expect(changedApproval.status).toBe(409);
    expect(
      (await sessionCall(server.url, "/documents/" + resourceDoc.documentId))
        .document.versionId,
    ).toBe(changedDoc.versionId);

    // Another independently authorized app is unaffected.
    const bTools = await listedTools(server.url, appB.access);
    expect(bTools).toHaveLength(56);
    expect(bTools).toContain("create_document");
    const bCreated = await callTool(
      server.url,
      appB.access,
      "create_document",
      {
        operationId: "c-create-1",
        title: "独立应用",
        text: "独立应用内容",
      },
    );
    expect(bCreated.body.isError).toBe(false);

    // Replaying the old refresh token still revokes only the narrowed grant.
    const replay = await form(server.url, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: oldRefresh,
      client_id: clientA.clientId,
    });
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe("invalid_grant");
    expect(
      (
        await rpc(server.url, latestAccess, {
          jsonrpc: "2.0",
          id: 9,
          method: "ping",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await rpc(server.url, oldAccess, {
          jsonrpc: "2.0",
          id: 10,
          method: "ping",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await form(server.url, "/oauth/token", {
          grant_type: "refresh_token",
          refresh_token: latestRefresh,
          client_id: clientA.clientId,
        })
      ).status,
    ).toBe(400);
    expect(await listedTools(server.url, appB.access)).toHaveLength(56);
  },
  90000,
);

pg(
  "OAuth scope narrowing and approval races serialize without partial side effects",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const reference = await sessionCall(server.url, "/documents", {
      body: { document: labor },
    });
    const clientC = await registerClient(
      server.url,
      "http://127.0.0.1:9963/cb-c",
      "并发应用丙",
    );
    const appC = await authorize(server.url, clientC, "mp-teacher", {
      scope: "arg:read arg:write",
    });
    const confirmC = await callTool(server.url, appC.access, "create_task", {
      operationId: "race-narrow",
      title: "并发缩小任务",
      type: "research",
      materials: [
        { library: reference.documentId, version: reference.versionId },
      ],
    });
    expect(confirmC.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    const confirmationId = confirmC.body.structuredContent
      .confirmationId as string;
    const [approve, narrow] = await Promise.all([
      request(server.url, "/me/confirmations/" + confirmationId, {
        token: "mp-teacher",
        body: { decision: "approve" },
      }),
      form(server.url, "/oauth/token", {
        grant_type: "refresh_token",
        refresh_token: appC.refresh,
        client_id: clientC.clientId,
        scope: "arg:read",
      }),
    ]);
    expect(narrow.status).toBe(200);
    expect(narrow.body.scope).toBe("arg:read");
    const applied = approve.status === 200 && approve.body.status === "applied";
    if (applied) {
      expect(approve.body.status).toBe("applied");
    } else {
      expect([403, 409]).toContain(approve.status);
    }
    const tasksOf = async (title: string) =>
      (await sessionCall(server.url, "/tasks")).filter(
        (row: { title: string }) => row.title === title,
      );
    expect((await tasksOf("并发缩小任务")).length).toBe(applied ? 1 : 0);
    const retryApprove = await request(
      server.url,
      "/me/confirmations/" + confirmationId,
      { token: "mp-teacher", body: { decision: "approve" } },
    );
    if (applied) {
      expect(retryApprove.status).toBe(200);
      expect(retryApprove.body.status).toBe("applied");
    } else {
      expect(retryApprove.status).toBe(409);
    }
    expect((await tasksOf("并发缩小任务")).length).toBe(applied ? 1 : 0);

    // Concurrent approval and grant revocation.
    const clientD = await registerClient(
      server.url,
      "http://127.0.0.1:9964/cb-d",
      "并发应用丁",
    );
    const appD = await authorize(server.url, clientD, "mp-teacher", {
      scope: "arg:read arg:write",
    });
    const confirmD = await callTool(server.url, appD.access, "create_task", {
      operationId: "race-revoke",
      title: "并发撤销任务",
      type: "research",
      materials: [
        { library: reference.documentId, version: reference.versionId },
      ],
    });
    expect(confirmD.body.structuredContent.status).toBe(
      "confirmation_required",
    );
    const connectionD = (await sessionCall(server.url, "/me/connections")).find(
      (row: { clientName: string }) => row.clientName === "并发应用丁",
    );
    expect(connectionD).toBeTruthy();
    const [approveD, revokeD] = await Promise.all([
      request(
        server.url,
        "/me/confirmations/" + confirmD.body.structuredContent.confirmationId,
        { token: "mp-teacher", body: { decision: "approve" } },
      ),
      request(server.url, "/me/connections/" + connectionD.id + "/revoke", {
        token: "mp-teacher",
        body: {},
      }),
    ]);
    expect(revokeD.status).toBe(200);
    const appliedD =
      approveD.status === 200 && approveD.body.status === "applied";
    if (!appliedD) expect([403, 409]).toContain(approveD.status);
    expect((await tasksOf("并发撤销任务")).length).toBe(appliedD ? 1 : 0);
    expect(
      (
        await rpc(server.url, appD.access, {
          jsonrpc: "2.0",
          id: 1,
          method: "ping",
        })
      ).status,
    ).toBe(401);
  },
  90000,
);

pg(
  "MCP document creation and copying isolate operation ids across apps and grants while staying idempotent",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const clientA = await registerClient(
      server.url,
      "http://127.0.0.1:9971/cb-a",
      "操作隔离应用甲",
    );
    const clientB = await registerClient(
      server.url,
      "http://127.0.0.1:9972/cb-b",
      "操作隔离应用乙",
    );
    const appA = await authorize(server.url, clientA, "mp-teacher", {
      scope: "arg:read arg:write",
    });
    const appB = await authorize(server.url, clientB, "mp-teacher", {
      scope: "arg:read arg:write",
    });
    const createArgs = {
      operationId: "create-1",
      title: "相同标题",
      text: "完全相同的正文内容。",
    };
    const docA = await callTool(
      server.url,
      appA.access,
      "create_document",
      createArgs,
    );
    expect(docA.body.isError).toBe(false);
    const docB = await callTool(
      server.url,
      appB.access,
      "create_document",
      createArgs,
    );
    expect(docB.body.isError).toBe(false);
    const docAId = docA.body.structuredContent.documentId as string;
    const docAVersion = docA.body.structuredContent.versionId as string;
    const docBId = docB.body.structuredContent.documentId as string;
    expect(docAId).not.toBe(docBId);

    const counts = async () => ({
      library: (
        await server.pool.query(
          "select count(*)::int n from library where owner_id='teacher'",
        )
      ).rows[0].n as number,
      revisions: (
        await server.pool.query(
          "select count(*)::int n from revisions where copy in (select id from library where owner_id='teacher')",
        )
      ).rows[0].n as number,
      creates: (
        await server.pool.query(
          "select count(*)::int n from document_creates where actor='teacher'",
        )
      ).rows[0].n as number,
    });
    const afterCreate = await counts();
    expect(afterCreate).toEqual({ library: 2, revisions: 2, creates: 2 });
    const createRows = (
      await server.pool.query(
        "select id,copy from document_creates where actor='teacher' order by id",
      )
    ).rows as { id: string; copy: string }[];
    expect(createRows.map((row) => row.copy).sort()).toEqual(
      [docAId, docBId].sort(),
    );
    expect(new Set(createRows.map((row) => row.id)).size).toBe(2);
    expect(createRows.every((row) => row.id !== "create-1")).toBe(true);

    // Same app retry is idempotent; reused id with changed content is rejected.
    const replayA = await callTool(
      server.url,
      appA.access,
      "create_document",
      createArgs,
    );
    expect(replayA.body.structuredContent.documentId).toBe(docAId);
    expect(await counts()).toEqual(afterCreate);
    const conflict = await callTool(
      server.url,
      appA.access,
      "create_document",
      { ...createArgs, title: "不同标题" },
    );
    expect(conflict.body.isError).toBe(true);
    expect(conflict.body.structuredContent.error.code).toBe(
      "OPERATION_CONFLICT",
    );
    expect(await counts()).toEqual(afterCreate);
    const replayB = await callTool(
      server.url,
      appB.access,
      "create_document",
      createArgs,
    );
    expect(replayB.body.structuredContent.documentId).toBe(docBId);

    // Independent edits after distinct creation.
    const previewA = await callTool(
      server.url,
      appA.access,
      "preview_document_edits",
      {
        library: docAId,
        operations: [
          { op: "add_annotation", id: "a1", span: [0, 1], label: "SF" },
        ],
      },
    );
    const appliedA = await callTool(
      server.url,
      appA.access,
      "apply_document_edits",
      {
        previewId: previewA.body.structuredContent.previewId,
        operationId: "edit-a-1",
      },
    );
    expect(appliedA.body.isError).toBe(false);
    const readB = await callTool(server.url, appB.access, "get_document", {
      library: docBId,
    });
    expect(readB.body.structuredContent.document.annotations).toEqual([]);

    // Token refresh keeps the same grant and therefore idempotency.
    const beforeRefresh = await counts();
    const refreshed = await form(server.url, "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: appA.refresh,
      client_id: clientA.clientId,
    });
    expect(refreshed.status).toBe(200);
    const refreshedReplay = await callTool(
      server.url,
      refreshed.body.access_token,
      "create_document",
      createArgs,
    );
    expect(refreshedReplay.body.structuredContent.documentId).toBe(docAId);
    expect(await counts()).toEqual(beforeRefresh);

    // Web creation is unaffected and isolated from MCP operation ids.
    const web = await sessionCall(server.url, "/documents", {
      body: {
        operationId: "create-1",
        document: {
          ...labor,
          metadata: { ...labor.metadata, title: "网页文书" },
        },
      },
    });
    expect(web.documentId).not.toBe(docAId);
    expect(web.documentId).not.toBe(docBId);
    expect((await counts()).creates).toBe(3);

    // Revoke and re-authorize: a new grant receives a distinct identity for
    // the same application-supplied operation id.
    const connectionA = (await sessionCall(server.url, "/me/connections")).find(
      (row: { clientName: string }) => row.clientName === "操作隔离应用甲",
    );
    await sessionCall(
      server.url,
      "/me/connections/" + connectionA.id + "/revoke",
      { body: {} },
    );
    const reauthorizedA = await authorize(server.url, clientA, "mp-teacher", {
      scope: "arg:read arg:write",
    });
    const newGrantDoc = await callTool(
      server.url,
      reauthorizedA.access,
      "create_document",
      createArgs,
    );
    expect(newGrantDoc.body.isError).toBe(false);
    const newGrantDocId = newGrantDoc.body.structuredContent
      .documentId as string;
    expect(newGrantDocId).not.toBe(docAId);
    expect(newGrantDocId).not.toBe(docBId);

    // copy_document has the same composite isolation and content conflict.
    const copyArgs = {
      operationId: "copy-1",
      library: docBId,
      version: docB.body.structuredContent.versionId as string,
      title: "跨应用副本",
    };
    const copyB = await callTool(
      server.url,
      appB.access,
      "copy_document",
      copyArgs,
    );
    expect(copyB.body.isError).toBe(false);
    const copyBId = copyB.body.structuredContent.documentId as string;
    const copyBReplay = await callTool(
      server.url,
      appB.access,
      "copy_document",
      copyArgs,
    );
    expect(copyBReplay.body.structuredContent.documentId).toBe(copyBId);
    const copyConflict = await callTool(
      server.url,
      appB.access,
      "copy_document",
      { ...copyArgs, title: "不同副本标题" },
    );
    expect(copyConflict.body.isError).toBe(true);
    expect(copyConflict.body.structuredContent.error.code).toBe(
      "OPERATION_CONFLICT",
    );
    const copyANew = await callTool(
      server.url,
      reauthorizedA.access,
      "copy_document",
      { ...copyArgs, library: docAId, version: docAVersion },
    );
    expect(copyANew.body.isError).toBe(false);
    expect(copyANew.body.structuredContent.documentId).not.toBe(copyBId);
    expect(
      (
        await sessionCall(
          server.url,
          "/documents/" +
            (copyANew.body.structuredContent.documentId as string),
        )
      ).document.versionId,
    ).toBe(copyANew.body.structuredContent.versionId);

    // Concurrent cross-app operations with the same operationId produce
    // distinct documents; concurrent retries in one app produce one.
    const [concurrentA, concurrentB] = await Promise.all([
      callTool(server.url, reauthorizedA.access, "create_document", {
        operationId: "concurrent-1",
        title: "并发同号",
        text: "并发内容",
      }),
      callTool(server.url, appB.access, "create_document", {
        operationId: "concurrent-1",
        title: "并发同号",
        text: "并发内容",
      }),
    ]);
    expect(concurrentA.body.isError).toBe(false);
    expect(concurrentB.body.isError).toBe(false);
    expect(concurrentA.body.structuredContent.documentId).not.toBe(
      concurrentB.body.structuredContent.documentId,
    );
    const beforeSame = await counts();
    const [same1, same2] = await Promise.all([
      callTool(server.url, appB.access, "create_document", {
        operationId: "concurrent-same",
        title: "同应用并发",
        text: "同应用内容",
      }),
      callTool(server.url, appB.access, "create_document", {
        operationId: "concurrent-same",
        title: "同应用并发",
        text: "同应用内容",
      }),
    ]);
    expect(same1.body.isError).toBe(false);
    expect(same2.body.isError).toBe(false);
    expect(same1.body.structuredContent.documentId).toBe(
      same2.body.structuredContent.documentId,
    );
    const afterSame = await counts();
    expect(afterSame.library).toBe(beforeSame.library + 1);
    expect(afterSame.revisions).toBe(beforeSame.revisions + 1);
    expect(afterSame.creates).toBe(beforeSame.creates + 1);
  },
  90000,
);

pg(
  "teaching process recording follows policy changes for every edit source and replay hides unrecorded work",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const studentClient = await registerClient(
      server.url,
      "http://127.0.0.1:9971/cb-student",
      "学生应用",
    );
    const studentApp = await authorize(server.url, studentClient, "mp-other");

    const reference = await sessionCall(server.url, "/documents", {
      body: { document: labor },
    });
    const lessonTask = await sessionCall(server.url, "/tasks", {
      body: {
        title: "教学过程任务",
        teaching: { feedback: "manual", record: true },
        materials: [
          {
            from: {
              library: reference.documentId,
              version: reference.versionId,
            },
          },
        ],
      },
    });
    const item = lessonTask.items[0] as string;
    const invite = await sessionCall(
      server.url,
      "/tasks/" + lessonTask.id + "/invitations",
      {
        body: {
          items: [item],
          targets: [{ actor: "other", duty: "annotator" }],
        },
      },
    );
    const accepted = await sessionCall(
      server.url,
      "/invitations/" + invite[0].id + "/accept",
      { token: "mp-other", body: {} },
    );
    const copy = accepted.assignments[0];
    const copyId = copy.id as string;
    const eventsOf = () =>
      sessionCall(server.url, "/assignments/" + copyId + "/events", {
        token: "mp-other",
      });
    const replay = (status = 200) =>
      sessionCall(server.url, "/items/" + item + "/replay/" + copyId, {
        status,
      });

    // Early answer isolation remains in place before release.
    const studentDoc = await callTool(
      server.url,
      studentApp.access,
      "get_document",
      { library: reference.documentId },
    );
    expect(studentDoc.body.isError).toBe(true);
    expect(studentDoc.body.structuredContent.error.code).toBe("FORBIDDEN");
    const studentLearning = await callTool(
      server.url,
      studentApp.access,
      "list_learning",
      { task: lessonTask.id },
    );
    expect(studentLearning.body.isError).toBe(true);
    const studentExport = await callTool(
      server.url,
      studentApp.access,
      "export_document",
      {
        library: reference.documentId,
        version: reference.versionId,
        name: "answer",
        format: "json",
      },
    );
    expect(studentExport.body.isError).toBe(true);

    // Agent edits with recording on produce one event and one replay version.
    const previewOn = await callTool(
      server.url,
      studentApp.access,
      "preview_document_edits",
      {
        assignment: copyId,
        operations: [
          { op: "add_annotation", id: "s1", span: [0, 1], label: "SF" },
        ],
      },
    );
    const appliedOn = await callTool(
      server.url,
      studentApp.access,
      "apply_document_edits",
      {
        previewId: previewOn.body.structuredContent.previewId,
        operationId: "student-edit-on",
      },
    );
    expect(appliedOn.body.isError).toBe(false);
    const onVersion = appliedOn.body.structuredContent.resultVersion as string;
    const eventsOn = await eventsOf();
    expect(eventsOn.events).toHaveLength(1);
    expect(eventsOn.events[0].action).toMatchObject({
      kind: "agent",
      version: onVersion,
    });
    const replayOn = await replay();
    expect(
      replayOn.versions.some(
        (doc: { versionId: string }) => doc.versionId === onVersion,
      ),
    ).toBe(true);

    // Closing recording stops capture for normal saves, event posts and agent edits.
    await sessionCall(server.url, "/items/" + item + "/policy", {
      body: { feedback: "manual", record: false },
    });
    const offPreview = await callTool(
      server.url,
      studentApp.access,
      "preview_document_edits",
      {
        assignment: copyId,
        operations: [
          { op: "add_annotation", id: "s2", span: [2, 3], label: "GF" },
        ],
      },
    );
    const appliedOff = await callTool(
      server.url,
      studentApp.access,
      "apply_document_edits",
      {
        previewId: offPreview.body.structuredContent.previewId,
        operationId: "student-edit-off",
      },
    );
    expect(appliedOff.body.isError).toBe(false);
    const offAgentVersion = appliedOff.body.structuredContent
      .resultVersion as string;
    const offBatch = appliedOff.body.structuredContent.batchId as string;
    await callTool(server.url, studentApp.access, "undo_edit_batch", {
      batchId: offBatch,
    });
    expect((await eventsOf()).events).toHaveLength(1);
    const normalOff = await sessionCall(
      server.url,
      "/assignments/" + copyId + "/versions",
      {
        token: "mp-other",
        body: {
          operationId: "normal-save-off",
          document: (
            await sessionCall(server.url, "/assignments/" + copyId, {
              token: "mp-other",
            })
          ).document,
        },
      },
    );
    const offSaveVersion = normalOff.document.versionId as string;
    const existingVersion = onVersion;
    await sessionCall(server.url, "/assignments/" + copyId + "/events", {
      token: "mp-other",
      body: {
        events: [
          {
            seq: 2,
            atMs: Date.now(),
            action: {
              kind: "checkpoint",
              version: existingVersion,
              changes: {},
            },
          },
        ],
      },
      status: 403,
    });
    const replayOff = await replay();
    expect(replayOff.events).toHaveLength(1);
    expect(
      replayOff.versions.some(
        (doc: { versionId: string }) =>
          doc.versionId === offAgentVersion || doc.versionId === offSaveVersion,
      ),
    ).toBe(false);

    // Re-enabling recording does not retroactively accept events from the off window.
    const offStarted = (
      await server.pool.query(
        "select changed from lesson_policy_history where item=$1 and record=false order by changed desc limit 1",
        [item],
      )
    ).rows[0].changed as Date;
    await sessionCall(server.url, "/items/" + item + "/policy", {
      body: { feedback: "manual", record: true },
    });
    const onStarted = (
      await server.pool.query(
        "select changed from lesson_policy_history where item=$1 and record=true order by changed desc limit 1",
        [item],
      )
    ).rows[0].changed as Date;
    expect(onStarted.getTime()).toBeGreaterThan(offStarted.getTime());
    const between = Math.floor(
      (offStarted.getTime() + onStarted.getTime()) / 2,
    );
    const backfill = await sessionCall(
      server.url,
      "/assignments/" + copyId + "/events",
      {
        token: "mp-other",
        body: {
          events: [
            {
              seq: 2,
              atMs: between,
              action: {
                kind: "checkpoint",
                version: offSaveVersion,
                changes: {},
              },
            },
          ],
        },
      },
    );
    expect(backfill).toMatchObject({ accepted: 0, discarded: 1 });
    expect((await eventsOf()).events).toHaveLength(1);

    // New work while recording is on is captured and replayable again.
    const onSave = await sessionCall(
      server.url,
      "/assignments/" + copyId + "/versions",
      {
        token: "mp-other",
        body: {
          operationId: "normal-save-on",
          document: (
            await sessionCall(server.url, "/assignments/" + copyId, {
              token: "mp-other",
            })
          ).document,
        },
      },
    );
    await sessionCall(server.url, "/assignments/" + copyId + "/events", {
      token: "mp-other",
      body: {
        events: [
          {
            seq: 2,
            atMs: Date.now(),
            action: {
              kind: "checkpoint",
              version: onSave.document.versionId,
              changes: {},
            },
          },
        ],
      },
    });
    const replayOnAgain = await replay();
    expect(replayOnAgain.events).toHaveLength(2);
    expect(
      replayOnAgain.versions.some(
        (doc: { versionId: string }) =>
          doc.versionId === onSave.document.versionId,
      ),
    ).toBe(true);
    expect(
      replayOnAgain.versions.some(
        (doc: { versionId: string }) => doc.versionId === offSaveVersion,
      ),
    ).toBe(false);

    // Revoked student assignments lose access; archived tasks lose teacher views.
    await sessionCall(server.url, "/assignments/" + copyId, {
      token: "mp-other",
    });
    await sessionCall(server.url, "/items/" + item + "/revoke", {
      body: { actor: "other" },
    });
    await sessionCall(server.url, "/assignments/" + copyId, {
      token: "mp-other",
      status: 403,
    });
    const revokedPreview = await callTool(
      server.url,
      studentApp.access,
      "preview_document_edits",
      {
        assignment: copyId,
        operations: [{ op: "add_annotation", span: [0, 1], label: "SF" }],
      },
    );
    expect(revokedPreview.body.isError).toBe(true);
    expect(revokedPreview.body.structuredContent.error.code).toBe("FORBIDDEN");
    // Historical legal replay remains readable for the teacher.
    expect((await replay()).events).toHaveLength(2);
    await server.pool.query("update tasks set archived=true where id=$1", [
      lessonTask.id,
    ]);
    await replay(403);
  },
  90000,
);

pg(
  "MCP workflow tools cover document rename, assignment submit, teaching feedback, invitations, notifications and task management with permission checks",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const client = await registerClient(
      server.url,
      "http://127.0.0.1:9971/cb-flow",
      "流程应用",
    );
    const teacherApp = await authorize(server.url, client, "mp-teacher");
    const otherApp = await authorize(server.url, client, "mp-other");
    const reviewerApp = await authorize(server.url, client, "mp-reviewer");
    const unrelatedApp = await authorize(server.url, client, "mp-unrelated");
    const run = async (access: string, name: string, args: unknown = {}) => {
      const result = await callTool(server.url, access, name, args);
      return result.body.structuredContent as Record<string, any>;
    };

    // Documents: create, rename, search and paginate.
    const created = await run(teacherApp.access, "create_document", {
      operationId: "flow-doc-1",
      title: "流程文书甲",
      text: "甲向乙支付货款。乙方应当履行义务。",
    });
    await run(teacherApp.access, "create_document", {
      operationId: "flow-doc-2",
      title: "流程文书乙",
      text: "第二份文书原文。",
    });
    const renamed = await run(teacherApp.access, "rename_document", {
      library: created.documentId,
      title: "已重命名流程文书",
    });
    expect(renamed).toMatchObject({ ok: true, title: "已重命名流程文书" });
    const searched = await run(teacherApp.access, "list_documents", {
      query: "重命名",
      limit: 10,
      offset: 0,
    });
    expect(searched).toMatchObject({ total: 1, limit: 10, offset: 0 });
    expect(searched.documents[0].title).toBe("已重命名流程文书");
    const pageOne = await run(teacherApp.access, "list_documents", {
      limit: 1,
      offset: 0,
    });
    const pageTwo = await run(teacherApp.access, "list_documents", {
      limit: 1,
      offset: 1,
    });
    expect(pageOne.documents).toHaveLength(1);
    expect(pageTwo.documents).toHaveLength(1);
    expect(pageOne.documents[0].id).not.toBe(pageTwo.documents[0].id);

    // Teaching task: teacher publishes, other accepts and submits via MCP,
    // feedback policy controls lesson feedback, replay is teacher-only.
    const teaching = await sessionCall(server.url, "/tasks", {
      body: {
        title: "MCP 教学流程",
        materials: [{ from: { document: labor } }],
        teaching: { feedback: "submitted", record: true },
        targets: [{ actor: "other", duty: "annotator" }],
      },
    });
    const renamedTeaching = await run(teacherApp.access, "rename_task", {
      task: teaching.id,
      title: "MCP 教学流程（已改名）",
    });
    expect(renamedTeaching).toMatchObject({
      ok: true,
      title: "MCP 教学流程（已改名）",
    });
    const renamedInList = (await sessionCall(server.url, "/tasks")).find(
      (row: { id: string }) => row.id === teaching.id,
    );
    expect(renamedInList?.title).toBe("MCP 教学流程（已改名）");
    const teachingInvite = teaching.invitations[0].id as string;
    const accepted = await sessionCall(
      server.url,
      "/invitations/" + teachingInvite + "/accept",
      { token: "mp-other", body: {} },
    );
    const teachingCopy = accepted.assignments[0];
    const opened = await run(otherApp.access, "get_document", {
      assignment: teachingCopy.id,
    });
    const preview = await run(otherApp.access, "preview_document_edits", {
      assignment: teachingCopy.id,
      baseVersion: opened.document.versionId,
      operations: [
        { op: "add_annotation", id: "flow-a1", span: [0, 2], label: "GM-L" },
      ],
    });
    const applied = await run(otherApp.access, "apply_document_edits", {
      previewId: preview.previewId,
      operationId: "flow-edit-1",
    });
    expect(applied.applied).toBe(true);
    const submitted = await run(otherApp.access, "submit_assignment", {
      assignment: teachingCopy.id,
      versionId: applied.resultVersion,
      operationId: "flow-submit-1",
    });
    expect(submitted.id).toBeTruthy();
    const replayedSubmit = await run(otherApp.access, "submit_assignment", {
      assignment: teachingCopy.id,
      versionId: applied.resultVersion,
      operationId: "flow-submit-1",
    });
    expect(replayedSubmit.id).toBe(submitted.id);
    const feedback = await run(otherApp.access, "get_lesson_feedback", {
      assignment: teachingCopy.id,
      submission: submitted.id,
    });
    expect(feedback.report).toBeTruthy();
    const learning = await run(teacherApp.access, "list_learning", {
      task: teaching.id,
    });
    expect(learning.items).toHaveLength(1);
    expect(learning.items[0].submitted).toBe(1);
    const replay = await run(teacherApp.access, "get_replay", {
      item: teaching.items[0],
      copy: teachingCopy.id,
    });
    expect(Array.isArray(replay.events)).toBe(true);
    const deniedReplay = await callTool(
      server.url,
      otherApp.access,
      "get_replay",
      {
        item: teaching.items[0],
        copy: teachingCopy.id,
      },
    );
    expect(deniedReplay.body.structuredContent?.error).toBeTruthy();

    // Task management: schedule, add document, roles and manager (creator only).
    const schedule = await run(teacherApp.access, "get_task_schedule", {
      task: teaching.id,
    });
    const closed = await run(teacherApp.access, "change_task_schedule", {
      task: teaching.id,
      expectedEpoch: schedule.epoch,
      action: "close",
    });
    expect(closed.submissionClosed).toBe(true);
    await run(teacherApp.access, "add_task_document", {
      task: teaching.id,
      library: created.documentId,
      version: created.versionId,
    });
    await run(teacherApp.access, "set_task_role", {
      task: teaching.id,
      actor: "other",
      duty: "reviewer",
      enabled: true,
    });
    const participants = await sessionCall(
      server.url,
      "/tasks/" + teaching.id + "/participants",
    );
    expect(
      participants.find((row: { actor: string }) => row.actor === "other")
        .roles,
    ).toContain("reviewer");
    await run(teacherApp.access, "set_task_role", {
      task: teaching.id,
      actor: "other",
      duty: "reviewer",
      enabled: false,
    });
    await run(teacherApp.access, "set_task_manager", {
      task: teaching.id,
      actor: "other",
      enabled: true,
    });
    await run(teacherApp.access, "set_task_manager", {
      task: teaching.id,
      actor: "other",
      enabled: false,
    });
    const deniedManager = await callTool(
      server.url,
      otherApp.access,
      "set_task_manager",
      { task: teaching.id, actor: "other", enabled: true },
    );
    expect(deniedManager.body.structuredContent?.error).toBeTruthy();
    const deniedSchedule = await callTool(
      server.url,
      otherApp.access,
      "change_task_schedule",
      {
        task: teaching.id,
        expectedEpoch: closed.epoch,
        action: "reopen",
      },
    );
    expect(deniedSchedule.body.structuredContent?.error).toBeTruthy();

    // Invitations and notifications: pending list, accept via MCP, mark read.
    const waiting = await sessionCall(server.url, "/tasks", {
      body: {
        title: "MCP 邀请流程",
        materials: [],
        targets: [{ actor: "unrelated", duty: "annotator" }],
      },
    });
    const pending = await run(unrelatedApp.access, "list_pending_invitations");
    expect(pending.invitations.map((row: { id: string }) => row.id)).toContain(
      waiting.invitations[0].id,
    );
    const responded = await run(unrelatedApp.access, "respond_invitation", {
      invitation: waiting.invitations[0].id,
      decision: "accept",
    });
    expect(responded.status).toBe("accepted");
    const notices = await run(unrelatedApp.access, "list_notifications", {
      unreadOnly: true,
      unresolvedOnly: false,
      limit: 20,
    });
    expect(notices.notifications.length).toBeGreaterThan(0);
    const firstNotice = notices.notifications[0];
    await run(unrelatedApp.access, "mark_notifications_read", {
      id: firstNotice.id,
    });
    const remaining = await run(unrelatedApp.access, "list_notifications", {
      unreadOnly: true,
      unresolvedOnly: false,
      limit: 20,
    });
    expect(
      remaining.notifications.some(
        (row: { id: string }) => row.id === firstNotice.id,
      ),
    ).toBe(false);
    // Read-only access cannot rename or schedule tasks.
    const readOnly = await authorize(server.url, client, "mp-teacher", {
      scope: "arg:read",
    });
    const deniedRename = await rpc(server.url, readOnly.access, {
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: {
        name: "rename_document",
        arguments: { library: created.documentId, title: "拒绝" },
      },
    });
    expect(deniedRename.status).toBe(403);
    const deniedComparison = await callTool(
      server.url,
      otherApp.access,
      "get_comparison",
      { assignment: teachingCopy.id },
    );
    expect(deniedComparison.body.structuredContent?.error).toBeTruthy();

    // Research comparison: reviewer reads the comparison via MCP.
    const research = await sessionCall(server.url, "/tasks", {
      body: {
        title: "MCP 科研裁定",
        materials: [{ from: { document: labor } }],
        targets: [
          { actor: "other", duty: "annotator" },
          { actor: "reviewer", duty: "reviewer" },
        ],
      },
    });
    for (const invite of research.invitations) {
      const token = invite.actor === "reviewer" ? "mp-reviewer" : "mp-other";
      await sessionCall(server.url, "/invitations/" + invite.id + "/accept", {
        token,
        body: {},
      });
    }
    const otherProgress = await run(otherApp.access, "get_task_progress", {
      task: research.id,
    });
    const otherResearch = otherProgress.assignments.find(
      (row: { taskId: string }) => row.taskId === research.id,
    );
    const studentDoc = await run(otherApp.access, "get_document", {
      assignment: otherResearch.id,
    });
    const researchPreview = await run(
      otherApp.access,
      "preview_document_edits",
      {
        assignment: otherResearch.id,
        baseVersion: studentDoc.document.versionId,
        operations: [
          {
            op: "add_annotation",
            id: "research-a1",
            span: [0, 2],
            label: "GM-L",
          },
        ],
      },
    );
    const researchApplied = await run(otherApp.access, "apply_document_edits", {
      previewId: researchPreview.previewId,
      operationId: "research-edit-1",
    });
    await run(otherApp.access, "submit_assignment", {
      assignment: otherResearch.id,
      versionId: researchApplied.resultVersion,
      operationId: "research-submit-1",
    });
    const reviewerProgress = await run(
      reviewerApp.access,
      "get_task_progress",
      {
        task: research.id,
      },
    );
    const reviewerCopy = reviewerProgress.assignments.find(
      (row: { taskId: string; role: string }) =>
        row.taskId === research.id && row.role === "reviewer",
    );
    const comparison = await run(reviewerApp.access, "get_comparison", {
      assignment: reviewerCopy.id,
    });
    expect(comparison.rows).toHaveLength(1);
    expect(comparison.rows[0].body.annotations.length).toBeGreaterThan(0);
    // Untrusted/unrelated accounts cannot read the comparison.
    const deniedUnrelated = await callTool(
      server.url,
      unrelatedApp.access,
      "get_comparison",
      { assignment: reviewerCopy.id },
    );
    expect(deniedUnrelated.body.structuredContent?.error).toBeTruthy();
  },
  90000,
);

pg(
  "MCP end-to-end research workflow covers editing source/metadata, cutting comparison, unified cut, annotation, review, human-confirmed finalization, final export and permissions",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const client = await registerClient(
      server.url,
      "http://127.0.0.1:9972/cb-research",
      "科研全流程应用",
    );
    const teacherApp = await authorize(server.url, client, "mp-teacher");
    const otherApp = await authorize(server.url, client, "mp-other");
    const demoApp = await authorize(server.url, client, "mp-demo-student");
    const reviewerApp = await authorize(server.url, client, "mp-reviewer");
    const unrelatedApp = await authorize(server.url, client, "mp-unrelated");
    const run = async (access: string, name: string, args: unknown = {}) => {
      const result = await callTool(server.url, access, name, args);
      return result.body.structuredContent as Record<string, any>;
    };
    const approve = async (actor: string, confirmationId: string) => {
      const result = await sessionCall(
        server.url,
        "/me/confirmations/" + confirmationId,
        { token: "mp-" + actor, body: { decision: "approve" } },
      );
      expect(result.status).toBe("applied");
      return result.result as Record<string, any>;
    };

    // Scenario 1: create document, propositions, nested relation, metadata
    // and source revision, diagnose and export verified content.
    const created = await run(teacherApp.access, "create_document", {
      operationId: "research-doc-1",
      title: "MCP 科研原文",
      text: "甲向乙支付货款。乙方应当履行义务。丙承担保证责任。",
    });
    const library = created.documentId as string;
    const firstVersion = created.versionId as string;
    const editPreview = await run(teacherApp.access, "preview_document_edits", {
      library,
      operations: [
        {
          op: "update_metadata",
          metadata: { caseNumber: "MCP-2026-001", court: "测试法院" },
        },
        {
          op: "revise_source",
          text: "甲向乙支付货款。乙方应当履行义务。丙承担保证责任。",
        },
        { op: "add_annotation", id: "a1", span: [0, 8], label: "GM-L" },
        { op: "add_annotation", id: "a2", span: [8, 17], label: "SM" },
        { op: "add_annotation", id: "a3", span: [17, 25], label: "SM" },
        { op: "add_relation", id: "r1", kind: "S", args: ["a2", "a1"] },
        { op: "add_relation", id: "r2", kind: "S", args: ["a3", "a2"] },
      ],
    });
    expect(editPreview.valid).toBe(true);
    expect(editPreview.summary.metadataChanged).toBe(true);
    const editApplied = await run(teacherApp.access, "apply_document_edits", {
      previewId: editPreview.previewId,
      operationId: "research-edit-1",
    });
    expect(editApplied.applied).toBe(true);
    const editedVersion = editApplied.resultVersion as string;
    expect(editedVersion).not.toBe(firstVersion);
    const editedDoc = await run(teacherApp.access, "get_document", {
      library,
    });
    expect(editedDoc.document.metadata).toMatchObject({
      caseNumber: "MCP-2026-001",
      court: "测试法院",
      kind: "原始判决书",
    });
    expect(editedDoc.document.annotations).toHaveLength(3);
    expect(editedDoc.document.relations).toHaveLength(2);
    const diagnosed = await run(teacherApp.access, "diagnose_document", {
      library,
    });
    expect(diagnosed.valid).toBe(true);
    const exported = await run(teacherApp.access, "export_document", {
      library,
      version: editedVersion,
      name: "mcp-library-export",
      format: "json",
    });
    expect(exported.state).toBe("ready");
    const downloaded = await run(teacherApp.access, "download_export", {
      jobId: exported.jobId,
    });
    const exportedDoc = JSON.parse(
      Buffer.from(downloaded.base64 as string, "base64").toString("utf8"),
    );
    expect(exportedDoc.metadata.caseNumber).toBe("MCP-2026-001");
    expect(exportedDoc.annotations).toHaveLength(3);
    expect(exportedDoc.relations.map((r: { id: string }) => r.id)).toEqual([
      "r1",
      "r2",
    ]);

    // Scenario 2: research task created by MCP, document added, invitation
    // confirmed by teacher, members accept and receive own copies.
    const taskRequest = await run(teacherApp.access, "create_task", {
      operationId: "research-task-1",
      title: "MCP 科研全流程",
      type: "research",
      workflow: true,
      materials: [{ library, version: editedVersion }],
    });
    expect(taskRequest.status).toBe("confirmation_required");
    const createdTask = await approve(
      "teacher",
      taskRequest.confirmationId as string,
    );
    const taskId = createdTask.id as string;
    const item = createdTask.items[0] as string;
    expect(taskId).toBeTruthy();
    expect(item).toBeTruthy();
    const statusAfterCreate = await run(
      teacherApp.access,
      "get_confirmation_status",
      { operationId: "research-task-1" },
    );
    expect(statusAfterCreate.status).toBe("applied");

    const secondDoc = await run(teacherApp.access, "create_document", {
      operationId: "research-doc-2",
      title: "MCP 追加文书",
      text: "追加的第二份文书。",
    });
    const added = await run(teacherApp.access, "add_task_document", {
      task: taskId,
      library: secondDoc.documentId,
      version: secondDoc.versionId,
    });
    expect(typeof added.id).toBe("string");

    const inviteRequest = await run(teacherApp.access, "invite_participants", {
      operationId: "research-invite-1",
      task: taskId,
      items: [item],
      targets: [
        { actor: "other", duty: "annotator" },
        { actor: "demo-student", duty: "annotator" },
        { actor: "reviewer", duty: "reviewer" },
      ],
    });
    expect(inviteRequest.status).toBe("confirmation_required");
    const inviteResult = await approve(
      "teacher",
      inviteRequest.confirmationId as string,
    );
    const invitations = inviteResult.invitations as Array<{
      id: string;
      actor: string;
    }>;
    expect(invitations).toHaveLength(3);
    const inviteFor = (actor: string) =>
      invitations.find((row) => row.actor === actor)!.id;
    const acceptedOther = await run(otherApp.access, "respond_invitation", {
      invitation: inviteFor("other"),
      decision: "accept",
    });
    const acceptedDemo = await run(demoApp.access, "respond_invitation", {
      invitation: inviteFor("demo-student"),
      decision: "accept",
    });
    const acceptedReviewer = await run(
      reviewerApp.access,
      "respond_invitation",
      {
        invitation: inviteFor("reviewer"),
        decision: "accept",
      },
    );
    const otherAssignment = acceptedOther.assignments[0].id as string;
    const demoAssignment = acceptedDemo.assignments[0].id as string;
    const reviewerAssignment = acceptedReviewer.assignments[0].id as string;
    expect(otherAssignment).not.toBe(demoAssignment);

    // Scenario 2 continuation: manager allocates the newly added document to
    // accepted annotators with preview and without duplicating work.
    const allocatePreview = await run(teacherApp.access, "allocate_documents", {
      task: taskId,
      items: [added.id],
      actors: ["other", "demo-student"],
      mode: "all",
      preview: true,
    });
    expect(allocatePreview.preview).toBe(true);
    expect(allocatePreview.planned).toHaveLength(2);
    expect(allocatePreview.created).toEqual([]);
    const allocated = await run(teacherApp.access, "allocate_documents", {
      task: taskId,
      items: [added.id],
      actors: ["other", "demo-student"],
      mode: "all",
      preview: false,
    });
    expect(allocated.created).toHaveLength(2);
    const allocatedAgain = await run(teacherApp.access, "allocate_documents", {
      task: taskId,
      items: [added.id],
      actors: ["other", "demo-student"],
      mode: "all",
      preview: false,
    });
    expect(allocatedAgain.created).toEqual([]);

    // Scenario 3: independent cutting, comparison, review comment and
    // unified cut through human ARG confirmation.
    const otherDoc = await run(otherApp.access, "get_document", {
      assignment: otherAssignment,
    });
    const otherCutPreview = await run(
      otherApp.access,
      "preview_document_edits",
      {
        assignment: otherAssignment,
        baseVersion: otherDoc.document.versionId,
        operations: [
          { op: "add_annotation", id: "o1", span: [0, 8], label: null },
          { op: "add_annotation", id: "o2", span: [8, 17], label: null },
        ],
      },
    );
    const otherCutApplied = await run(otherApp.access, "apply_document_edits", {
      previewId: otherCutPreview.previewId,
      operationId: "other-cut-edit",
    });
    const otherCutSubmitted = await run(otherApp.access, "submit_assignment", {
      assignment: otherAssignment,
      versionId: otherCutApplied.resultVersion,
      operationId: "other-cut-submit",
    });
    const demoDoc = await run(demoApp.access, "get_document", {
      assignment: demoAssignment,
    });
    const demoCutPreview = await run(demoApp.access, "preview_document_edits", {
      assignment: demoAssignment,
      baseVersion: demoDoc.document.versionId,
      operations: [
        { op: "add_annotation", id: "d1", span: [0, 8], label: null },
        { op: "add_annotation", id: "d2", span: [8, 17], label: null },
      ],
    });
    const demoCutApplied = await run(demoApp.access, "apply_document_edits", {
      previewId: demoCutPreview.previewId,
      operationId: "demo-cut-edit",
    });
    await run(demoApp.access, "submit_assignment", {
      assignment: demoAssignment,
      versionId: demoCutApplied.resultVersion,
      operationId: "demo-cut-submit",
    });
    const reviewerDoc = await run(reviewerApp.access, "get_document", {
      assignment: reviewerAssignment,
    });
    const reviewerCutPreview = await run(
      reviewerApp.access,
      "preview_document_edits",
      {
        assignment: reviewerAssignment,
        baseVersion: reviewerDoc.document.versionId,
        operations: [
          { op: "add_annotation", id: "cut-1", span: [0, 8], label: null },
          { op: "add_annotation", id: "cut-2", span: [8, 17], label: null },
        ],
      },
    );
    const reviewerCutApplied = await run(
      reviewerApp.access,
      "apply_document_edits",
      {
        previewId: reviewerCutPreview.previewId,
        operationId: "reviewer-cut-edit",
      },
    );
    const workflowBeforeCut = await run(
      otherApp.access,
      "get_assignment_workflow",
      { assignment: otherAssignment },
    );
    expect(workflowBeforeCut).toMatchObject({
      workflow: true,
      stage: "cut",
    });
    const reviewSource = await run(reviewerApp.access, "get_review_source", {
      assignment: reviewerAssignment,
      submission: otherCutSubmitted.id,
    });
    expect(reviewSource.body.annotations).toHaveLength(2);
    const cutComparison = await run(reviewerApp.access, "get_comparison", {
      assignment: reviewerAssignment,
    });
    expect(cutComparison).toMatchObject({ stage: "cut", ready: true });
    expect(cutComparison.rows).toHaveLength(2);
    const cutTargets = (cutComparison.rows as { id: string }[])
      .map((row) => row.id)
      .sort();
    expect(cutComparison.agreement).toHaveLength(1);
    // Permission check: annotator cannot decide.
    const deniedDecision = await callTool(
      server.url,
      otherApp.access,
      "decide_case",
      {
        operationId: "denied-decision",
        assignment: otherAssignment,
        epoch: cutComparison.epoch,
        targets: cutTargets,
        expectedFinal: cutComparison.current,
        version: otherCutApplied.resultVersion,
        reason: "越权定稿",
      },
    );
    expect(deniedDecision.body.isError).toBe(true);
    const cutDecisionRequest = await run(reviewerApp.access, "decide_case", {
      operationId: "unified-cut-1",
      assignment: reviewerAssignment,
      epoch: cutComparison.epoch,
      targets: cutTargets,
      expectedFinal: cutComparison.current,
      version: reviewerCutApplied.resultVersion,
      reason: "确认命题划分边界",
    });
    expect(cutDecisionRequest.status).toBe("confirmation_required");
    expect(cutDecisionRequest.summary.heading).toContain("确认命题划分");
    expect(
      (
        await run(reviewerApp.access, "get_comparison", {
          assignment: reviewerAssignment,
        })
      ).decisions,
    ).toHaveLength(0);
    const cutApproved = await approve(
      "reviewer",
      cutDecisionRequest.confirmationId as string,
    );
    expect(cutApproved.result.versionId).toBeTruthy();
    const cutStatus = await run(reviewerApp.access, "get_confirmation_status", {
      operationId: "unified-cut-1",
    });
    expect(cutStatus).toMatchObject({
      status: "applied",
      action: "decide_case",
    });
    expect(cutStatus.result.id).toBe(cutApproved.id);
    // Replaying the same operation is idempotent and never creates another decision.
    const replayedCut = await run(reviewerApp.access, "decide_case", {
      operationId: "unified-cut-1",
      assignment: reviewerAssignment,
      epoch: cutComparison.epoch,
      targets: cutTargets,
      expectedFinal: cutComparison.current,
      version: reviewerCutApplied.resultVersion,
      reason: "确认命题划分边界",
    });
    expect(replayedCut).toMatchObject({ status: "applied", replayed: true });
    const afterCutWorkflow = await run(
      otherApp.access,
      "get_assignment_workflow",
      { assignment: otherAssignment },
    );
    expect(afterCutWorkflow.stage).toBe("annotation");
    expect(afterCutWorkflow.alignedVersion).toBe(cutApproved.result.versionId);

    // Annotation stage: annotators edit the aligned cut version and submit;
    // reviewer edits own adjudication draft, records a dispute and resolves it.
    const annotate = async (
      appAccess: string,
      assignment: string,
      idSuffix: string,
    ) => {
      const opened = await run(appAccess, "get_document", { assignment });
      expect(opened.document.annotations).toHaveLength(2);
      const preview = await run(appAccess, "preview_document_edits", {
        assignment,
        baseVersion: opened.document.versionId,
        operations: [
          {
            op: "update_annotation",
            id: opened.document.annotations[0].id,
            label: "GM-L",
          },
          {
            op: "update_annotation",
            id: opened.document.annotations[1].id,
            label: "SM",
          },
          {
            op: "add_relation",
            id: `r-${idSuffix}`,
            kind: "S",
            args: [
              opened.document.annotations[1].id,
              opened.document.annotations[0].id,
            ],
          },
        ],
      });
      expect(preview.valid).toBe(true);
      const applied = await run(appAccess, "apply_document_edits", {
        previewId: preview.previewId,
        operationId: `annotate-${idSuffix}`,
      });
      const submitted = await run(appAccess, "submit_assignment", {
        assignment,
        versionId: applied.resultVersion,
        operationId: `submit-${idSuffix}`,
      });
      return {
        version: applied.resultVersion as string,
        submission: submitted.id as string,
      };
    };
    const otherAnnotated = await annotate(
      otherApp.access,
      otherAssignment,
      "other",
    );
    const demoAnnotated = await annotate(
      demoApp.access,
      demoAssignment,
      "demo",
    );

    const reviewerOpen = await run(reviewerApp.access, "get_document", {
      assignment: reviewerAssignment,
    });
    const reviewerFinalPreview = await run(
      reviewerApp.access,
      "preview_document_edits",
      {
        assignment: reviewerAssignment,
        baseVersion: reviewerOpen.document.versionId,
        operations: [
          {
            op: "update_annotation",
            id: reviewerOpen.document.annotations[0].id,
            label: "GM-L",
          },
          {
            op: "update_annotation",
            id: reviewerOpen.document.annotations[1].id,
            label: "SM",
          },
          {
            op: "add_relation",
            id: "r-reviewer",
            kind: "S",
            args: [
              reviewerOpen.document.annotations[1].id,
              reviewerOpen.document.annotations[0].id,
            ],
          },
        ],
      },
    );
    expect(reviewerFinalPreview.valid).toBe(true);
    const reviewerFinalApplied = await run(
      reviewerApp.access,
      "apply_document_edits",
      {
        previewId: reviewerFinalPreview.previewId,
        operationId: "reviewer-annotate-1",
      },
    );
    const reviewerFinalVersion = reviewerFinalApplied.resultVersion as string;
    const finalComparison = await run(reviewerApp.access, "get_comparison", {
      assignment: reviewerAssignment,
    });
    expect(finalComparison.stage).toBe("annotation");
    expect(finalComparison.rows).toHaveLength(2);
    const finalTargets = (finalComparison.rows as { id: string }[])
      .map((row) => row.id)
      .sort();
    const dispute = await run(reviewerApp.access, "record_case_review", {
      assignment: reviewerAssignment,
      category: "label",
      reason: "标签存在分歧",
      targets: finalTargets,
      outcome: "disputed",
    });
    const resolved = await run(reviewerApp.access, "record_case_review", {
      assignment: reviewerAssignment,
      category: "label",
      reason: "已核对一致",
      targets: finalTargets,
      outcome: "resolved",
      resolves: dispute.id,
    });
    expect(resolved.id).toBeTruthy();
    const finalWithNotes = await run(reviewerApp.access, "get_comparison", {
      assignment: reviewerAssignment,
    });
    expect(finalWithNotes.notes.length).toBeGreaterThanOrEqual(2);

    // Scenario 4: formal finalization requires explicit reviewer confirmation
    // in ARG, then final result and export are readable and complete.
    const finalRequest = await run(reviewerApp.access, "decide_case", {
      operationId: "final-decision-1",
      assignment: reviewerAssignment,
      epoch: finalComparison.epoch,
      targets: finalTargets,
      expectedFinal: finalComparison.current,
      version: reviewerFinalVersion,
      reason: "人工确认定稿",
    });
    expect(finalRequest.status).toBe("confirmation_required");
    expect(finalRequest.summary.heading).toContain("正式定稿");
    const beforeFinal = await run(reviewerApp.access, "get_comparison", {
      assignment: reviewerAssignment,
    });
    expect(beforeFinal.current).toBeNull();
    const finalApproved = await approve(
      "reviewer",
      finalRequest.confirmationId as string,
    );
    expect(finalApproved.result.annotations).toHaveLength(2);
    const caseFinalBeforeExport = await run(
      teacherApp.access,
      "get_case_final",
      { item },
    );
    expect(caseFinalBeforeExport).toMatchObject({
      final: { id: finalApproved.id, reviewer: "reviewer" },
      exported: false,
    });
    expect(caseFinalBeforeExport.result.annotations[0].label).toBe("GM-L");
    const annotatorFinal = await run(otherApp.access, "get_assignment_final", {
      assignment: otherAssignment,
    });
    expect(annotatorFinal.result.annotations).toHaveLength(2);
    expect(annotatorFinal.differences).not.toBeNull();
    const finalExport = await run(teacherApp.access, "export_case_result", {
      item,
      name: "mcp-final-result",
      format: "json",
    });
    expect(finalExport.state).toBe("ready");
    const finalDownload = await run(teacherApp.access, "download_export", {
      jobId: finalExport.jobId,
    });
    const finalExportDoc = JSON.parse(
      Buffer.from(finalDownload.base64 as string, "base64").toString("utf8"),
    );
    expect(finalExportDoc.annotations).toHaveLength(2);
    expect(finalExportDoc.relations).toHaveLength(1);
    const caseFinalAfterExport = await run(
      teacherApp.access,
      "get_case_final",
      { item },
    );
    expect(caseFinalAfterExport.exported).toBe(true);
    expect(caseFinalAfterExport.exportedFinal).toBe(finalApproved.id);
    const exports = await run(teacherApp.access, "list_exports");
    expect(
      exports.exports.some(
        (row: { id: string; state: string }) =>
          row.id === finalExport.jobId && row.state === "ready",
      ),
    ).toBe(true);
    // Unrelated and underprivileged accounts cannot read final data or decide.
    const deniedFinal = await callTool(
      server.url,
      unrelatedApp.access,
      "get_case_final",
      { item },
    );
    expect(deniedFinal.body.isError).toBe(true);
    const deniedSource = await callTool(
      server.url,
      otherApp.access,
      "get_review_source",
      { assignment: reviewerAssignment, submission: otherAnnotated.submission },
    );
    expect(deniedSource.body.isError).toBe(true);
    expect(otherAnnotated.submission).not.toBe(demoAnnotated.submission);
    expect(cutApproved.result.versionId).not.toBe(finalApproved.id);
  },
  90000,
);

pg(
  "MCP end-to-end teaching workflow covers exercise publication, submission, grading, feedback release, learning replay and follow-up practice",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const client = await registerClient(
      server.url,
      "http://127.0.0.1:9973/cb-teaching",
      "教学全流程应用",
    );
    const teacherApp = await authorize(server.url, client, "mp-teacher");
    const otherApp = await authorize(server.url, client, "mp-other");
    const demoApp = await authorize(server.url, client, "mp-demo-student");
    const unrelatedApp = await authorize(server.url, client, "mp-unrelated");
    const run = async (access: string, name: string, args: unknown = {}) => {
      const result = await callTool(server.url, access, name, args);
      return result.body.structuredContent as Record<string, any>;
    };
    const approve = async (actor: string, confirmationId: string) => {
      const result = await sessionCall(
        server.url,
        "/me/confirmations/" + confirmationId,
        { token: "mp-" + actor, body: { decision: "approve" } },
      );
      expect(result.status).toBe("applied");
      return result.result as Record<string, any>;
    };

    // A reference answer with one annotated proposition.
    const reference = await run(teacherApp.access, "create_document", {
      operationId: "teach-ref-doc",
      title: "教学参考文书",
      text: "甲向乙支付货款。乙方应当履行义务。",
    });
    const refPreview = await run(teacherApp.access, "preview_document_edits", {
      library: reference.documentId,
      operations: [
        { op: "add_annotation", id: "ref-1", span: [0, 8], label: "GM-L" },
      ],
    });
    const refApplied = await run(teacherApp.access, "apply_document_edits", {
      previewId: refPreview.previewId,
      operationId: "teach-ref-edit",
    });

    // Scenario 5: publish teaching exercise, student submits, teacher grades
    // and releases feedback, student reads only the published feedback.
    const taskRequest = await run(teacherApp.access, "create_task", {
      operationId: "teach-task-1",
      title: "MCP 教学练习",
      type: "teaching",
      feedback: "manual",
      record: true,
      materials: [
        { library: reference.documentId, version: refApplied.resultVersion },
      ],
    });
    expect(taskRequest.status).toBe("confirmation_required");
    const task = await approve("teacher", taskRequest.confirmationId);
    const taskId = task.id as string;
    const item = task.items[0] as string;
    const inviteRequest = await run(teacherApp.access, "invite_participants", {
      operationId: "teach-invite-1",
      task: taskId,
      items: [item],
      targets: [
        { actor: "other", duty: "annotator" },
        { actor: "demo-student", duty: "annotator" },
      ],
    });
    expect(inviteRequest.status).toBe("confirmation_required");
    const inviteResult = await approve("teacher", inviteRequest.confirmationId);
    const invitations = inviteResult.invitations as Array<{
      id: string;
      actor: string;
    }>;
    const acceptedOther = await run(otherApp.access, "respond_invitation", {
      invitation: invitations.find((row) => row.actor === "other")!.id,
      decision: "accept",
    });
    const acceptedDemo = await run(demoApp.access, "respond_invitation", {
      invitation: invitations.find((row) => row.actor === "demo-student")!.id,
      decision: "accept",
    });
    expect(acceptedDemo.assignments).toHaveLength(1);
    const assignment = acceptedOther.assignments[0].id as string;
    const opened = await run(otherApp.access, "get_document", { assignment });
    const preview = await run(otherApp.access, "preview_document_edits", {
      assignment,
      baseVersion: opened.document.versionId,
      operations: [
        { op: "add_annotation", id: "stud-1", span: [0, 8], label: "GM-L" },
      ],
    });
    const applied = await run(otherApp.access, "apply_document_edits", {
      previewId: preview.previewId,
      operationId: "teach-student-edit",
    });
    const submitted = await run(otherApp.access, "submit_assignment", {
      assignment,
      versionId: applied.resultVersion,
      operationId: "teach-student-submit",
    });
    expect(submitted.id).toBeTruthy();

    const learning = await run(teacherApp.access, "list_learning", {
      task: taskId,
    });
    const itemLearning = learning.items.find(
      (row: { item: string }) => row.item === item,
    );
    const otherLearningRow = itemLearning.students.find(
      (row: { actor: string }) => row.actor === "other",
    );
    expect(otherLearningRow.submission).toBeTruthy();
    const demoLearningRow = itemLearning.students.find(
      (row: { actor: string }) => row.actor === "demo-student",
    );
    expect(demoLearningRow.submission ?? null).toBeNull();
    const filtered = await run(teacherApp.access, "list_learning", {
      task: taskId,
      actor: "other",
    });
    expect(filtered.items[0].students).toHaveLength(1);

    // Manual feedback is unpublished before release.
    const earlyFeedback = await callTool(
      server.url,
      otherApp.access,
      "get_lesson_feedback",
      { assignment, submission: submitted.id },
    );
    expect(earlyFeedback.body.isError).toBe(true);
    const deniedGrade = await callTool(
      server.url,
      otherApp.access,
      "grade_submission",
      {
        operationId: "teach-grade-denied",
        item,
        submission: submitted.id,
        review: "越权批改",
      },
    );
    expect(deniedGrade.body.isError).toBe(true);
    const gradeRequest = await run(teacherApp.access, "grade_submission", {
      operationId: "teach-grade-1",
      item,
      submission: submitted.id,
      review: "教师人工复核：请补全关系说明。",
    });
    expect(gradeRequest.status).toBe("confirmation_required");
    const graded = await approve("teacher", gradeRequest.confirmationId);
    expect(graded.report.review).toBe("教师人工复核：请补全关系说明。");
    const history = await run(teacherApp.access, "get_grade_history", {
      item,
      submission: submitted.id,
    });
    expect(history.grades).toHaveLength(2);
    const releaseRequest = await run(teacherApp.access, "release_feedback", {
      operationId: "teach-release-1",
      item,
    });
    expect(releaseRequest.status).toBe("confirmation_required");
    await approve("teacher", releaseRequest.confirmationId);
    const feedback = await run(otherApp.access, "get_lesson_feedback", {
      assignment,
      submission: submitted.id,
    });
    expect(feedback).toMatchObject({
      report: { method: "rules", review: "教师人工复核：请补全关系说明。" },
    });
    const deniedFeedback = await callTool(
      server.url,
      unrelatedApp.access,
      "get_lesson_feedback",
      { assignment, submission: submitted.id },
    );
    expect(deniedFeedback.body.isError).toBe(true);

    // Scenario 6: learning history, replay data and follow-up practice.
    const replay = await run(teacherApp.access, "get_replay", {
      item,
      copy: assignment,
    });
    expect(Array.isArray(replay.events)).toBe(true);
    expect(Array.isArray(replay.versions)).toBe(true);
    const deniedReplay = await callTool(
      server.url,
      otherApp.access,
      "get_replay",
      { item, copy: assignment },
    );
    expect(deniedReplay.body.isError).toBe(true);
    const exerciseRequest = await run(
      teacherApp.access,
      "create_targeted_exercise",
      {
        operationId: "teach-followup-1",
        title: "后续针对性练习",
        material: {
          library: reference.documentId,
          version: refApplied.resultVersion,
        },
        learners: ["other"],
        feedback: "manual",
        record: true,
      },
    );
    expect(exerciseRequest.status).toBe("confirmation_required");
    const exercise = await approve("teacher", exerciseRequest.confirmationId);
    expect(exercise.taskId).toBeTruthy();
    const pendingExercise = await run(
      otherApp.access,
      "list_pending_invitations",
    );
    const followUp = pendingExercise.invitations.find(
      (row: { task: string }) => row.task === exercise.taskId,
    );
    expect(followUp).toBeTruthy();
    const followAccepted = await run(otherApp.access, "respond_invitation", {
      invitation: followUp.id,
      decision: "accept",
    });
    expect(followAccepted.assignments).toHaveLength(1);
    expect(followAccepted.assignments[0].id).not.toBe(assignment);
    const followDoc = await run(otherApp.access, "get_document", {
      assignment: followAccepted.assignments[0].id,
    });
    expect(followDoc.document.annotations).toEqual([]);
    // Configure lesson feedback through confirmation without regrading.
    const configure = await run(teacherApp.access, "configure_lesson", {
      operationId: "teach-config-1",
      item,
      feedback: "live",
      record: true,
    });
    expect(configure.status).toBe("confirmation_required");
    await approve("teacher", configure.confirmationId);
    const liveFeedback = await run(otherApp.access, "get_lesson_feedback", {
      assignment,
      submission: submitted.id,
    });
    expect(liveFeedback.report.method).toBe("rules");
    const backToManual = await run(teacherApp.access, "configure_lesson", {
      operationId: "teach-config-2",
      item,
      feedback: "manual",
      record: true,
    });
    expect(backToManual.status).toBe("confirmation_required");
    await approve("teacher", backToManual.confirmationId);
    // Replace the reference answer with another annotated version through
    // human confirmation; manual feedback release resets without auto-regrade.
    const currentAnswer = await run(teacherApp.access, "get_lesson_answer", {
      item,
    });
    expect(currentAnswer.answerRef).toBeTruthy();
    expect(currentAnswer.answer.annotations).toHaveLength(1);
    const altPreview = await run(teacherApp.access, "preview_document_edits", {
      library: reference.documentId,
      operations: [
        { op: "add_annotation", id: "ref-2", span: [8, 17], label: "GM-L" },
      ],
    });
    const altApplied = await run(teacherApp.access, "apply_document_edits", {
      previewId: altPreview.previewId,
      operationId: "teach-alt-ref-edit",
    });
    const replaceRequest = await run(
      teacherApp.access,
      "replace_lesson_answer",
      {
        operationId: "teach-replace-answer-1",
        item,
        expectedAnswerRef: currentAnswer.answerRef,
        answer: {
          library: reference.documentId,
          version: altApplied.resultVersion,
        },
      },
    );
    expect(replaceRequest.status).toBe("confirmation_required");
    expect(replaceRequest.summary.lines.join("\n")).toContain("未发布");
    await approve("teacher", replaceRequest.confirmationId);
    const replacedAnswer = await run(teacherApp.access, "get_lesson_answer", {
      item,
    });
    expect(replacedAnswer.answerRef).not.toBe(currentAnswer.answerRef);
    expect(replacedAnswer.answer.annotations).toHaveLength(2);
    expect(
      await sessionCall(server.url, "/items/" + item + "/policy"),
    ).toMatchObject({ released: false });
    const hiddenAfterReplace = await callTool(
      server.url,
      otherApp.access,
      "get_lesson_feedback",
      { assignment, submission: submitted.id },
    );
    expect(hiddenAfterReplace.body.isError).toBe(true);
    const removeRequest = await run(teacherApp.access, "remove_participant", {
      operationId: "teach-remove-1",
      task: taskId,
      actor: "demo-student",
    });
    expect(removeRequest.status).toBe("confirmation_required");
    expect(removeRequest.summary.lines.join("\n")).toContain("历史提交");
    await approve("teacher", removeRequest.confirmationId);
    const participantsAfterRemoval = await sessionCall(
      server.url,
      "/tasks/" + taskId + "/participants",
    );
    expect(
      participantsAfterRemoval.some(
        (row: { actor: string }) => row.actor === "demo-student",
      ),
    ).toBe(false);
  },
  90000,
);

pg(
  "MCP learning and feedback statistics agree on a perfect single-student class (100%) across server and workbench aggregation",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const client = await registerClient(
      server.url,
      "http://127.0.0.1:9984/cb-perfect",
      "满分统计学情应用",
    );
    const teacherApp = await authorize(server.url, client, "mp-teacher");
    const studentApp = await authorize(server.url, client, "mp-other");
    const run = async (access: string, name: string, args: unknown = {}) => {
      const result = await callTool(server.url, access, name, args);
      return result.body.structuredContent as Record<string, any>;
    };
    const approve = async (actor: string, confirmationId: string) => {
      const result = await sessionCall(
        server.url,
        "/me/confirmations/" + confirmationId,
        { token: "mp-" + actor, body: { decision: "approve" } },
      );
      expect(result.status).toBe("applied");
      return result.result as Record<string, any>;
    };
    const reference = await run(teacherApp.access, "create_document", {
      operationId: "perfect-ref-doc",
      title: "满分参考文书",
      text: "甲向乙支付货款。乙方应当履行义务。",
    });
    const refPreview = await run(teacherApp.access, "preview_document_edits", {
      library: reference.documentId,
      operations: [
        { op: "add_annotation", id: "ref-a1", span: [0, 8], label: "GM-L" },
        { op: "add_annotation", id: "ref-a2", span: [8, 17], label: "SM" },
        {
          op: "add_relation",
          id: "ref-r1",
          kind: "S",
          args: ["ref-a2", "ref-a1"],
        },
      ],
    });
    const refApplied = await run(teacherApp.access, "apply_document_edits", {
      previewId: refPreview.previewId,
      operationId: "perfect-ref-edit",
    });
    const taskRequest = await run(teacherApp.access, "create_task", {
      operationId: "perfect-task-1",
      title: "满分统计练习",
      type: "teaching",
      feedback: "submitted",
      record: false,
      materials: [
        { library: reference.documentId, version: refApplied.resultVersion },
      ],
    });
    expect(taskRequest.status).toBe("confirmation_required");
    const task = await approve("teacher", taskRequest.confirmationId);
    const taskId = task.id as string;
    const item = task.items[0] as string;
    const inviteRequest = await run(teacherApp.access, "invite_participants", {
      operationId: "perfect-invite-1",
      task: taskId,
      items: [item],
      targets: [{ actor: "other", duty: "annotator" }],
    });
    expect(inviteRequest.status).toBe("confirmation_required");
    const inviteResult = await approve("teacher", inviteRequest.confirmationId);
    const invitation = (inviteResult.invitations as Array<{ id: string }>)[0]!;
    const accepted = await run(studentApp.access, "respond_invitation", {
      invitation: invitation.id,
      decision: "accept",
    });
    const assignment = accepted.assignments[0].id as string;
    const opened = await run(studentApp.access, "get_document", { assignment });
    const preview = await run(studentApp.access, "preview_document_edits", {
      assignment,
      baseVersion: opened.document.versionId,
      operations: [
        { op: "add_annotation", id: "stud-a1", span: [0, 8], label: "GM-L" },
        { op: "add_annotation", id: "stud-a2", span: [8, 17], label: "SM" },
        {
          op: "add_relation",
          id: "stud-r1",
          kind: "S",
          args: ["stud-a2", "stud-a1"],
        },
      ],
    });
    const applied = await run(studentApp.access, "apply_document_edits", {
      previewId: preview.previewId,
      operationId: "perfect-student-edit",
    });
    const submitted = await run(studentApp.access, "submit_assignment", {
      assignment,
      versionId: applied.resultVersion,
      operationId: "perfect-student-submit",
    });
    expect(submitted.id).toBeTruthy();

    const learning = await run(teacherApp.access, "list_learning", {
      task: taskId,
    });
    const itemLearning = learning.items.find(
      (row: { item: string }) => row.item === item,
    );
    expect(itemLearning.students).toHaveLength(1);
    const row = itemLearning.students[0];
    expect(row.actor).toBe("other");
    const report = row.report;
    expect(report.differences.metrics.boundaries).toMatchObject({
      rate: 1,
      matched: 2,
      answerCount: 2,
      workCount: 2,
      sampleSize: 4,
    });
    expect(report.differences.metrics.labels).toMatchObject({
      rate: 1,
      matched: 2,
      sampleSize: 2,
    });
    expect(report.differences.metrics.relations).toMatchObject({
      rate: 1,
      matched: 1,
      answerCount: 1,
      workCount: 1,
      sampleSize: 2,
    });

    // The same report and rates come back from the HTTP learning endpoint,
    // the workbench learning aggregation, MCP feedback and HTTP feedback.
    const httpLearning = await sessionCall(
      server.url,
      "/tasks/" + taskId + "/learning/query",
      { token: "mp-teacher", body: { actor: "other" } },
    );
    const httpReport = httpLearning[0].students[0].report;
    expect(httpReport.differences.metrics).toEqual(report.differences.metrics);
    const feedback = await run(studentApp.access, "get_lesson_feedback", {
      assignment,
      submission: submitted.id,
    });
    expect(feedback.report.differences.metrics).toEqual(
      report.differences.metrics,
    );
    const httpFeedback = await sessionCall(
      server.url,
      "/assignments/" + assignment + "/feedback",
      { token: "mp-other", body: { submission: submitted.id } },
    );
    expect(httpFeedback.report.differences.metrics).toEqual(
      report.differences.metrics,
    );
    const history = await run(teacherApp.access, "get_grade_history", {
      item,
      submission: submitted.id,
    });
    expect(history.grades.at(-1).report.differences.metrics).toEqual(
      report.differences.metrics,
    );
    const model = buildLearningModel(
      httpLearning,
      item,
      new Map([["other", "唯一学生"]]),
    );
    expect(model.summary).toMatchObject({
      due: 1,
      submitted: 1,
      graded: 1,
      pending: 0,
      missingReference: 0,
    });
    expect(model.summary.boundaries.rate).toBe(1);
    expect(model.summary.labels.rate).toBe(1);
    expect(model.summary.relations.rate).toBe(1);
    expect(percentText(model.summary.boundaries)).toBe("100%");
    expect(percentText(model.summary.labels)).toBe("100%");
    expect(percentText(model.summary.relations)).toBe("100%");
    expect(percentText(model.students[0]!.boundaries)).toBe("100%");
    expect(percentText(model.students[0]!.labels)).toBe("100%");
    expect(percentText(model.students[0]!.relations)).toBe("100%");
  },
  90000,
);

pg(
  "MCP decide_case revalidates confirmation context after denial, document changes, revoked grants, expiry, another finalization and revoked permission",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const client = await registerClient(
      server.url,
      "http://127.0.0.1:9985/cb-decide-stale",
      "裁定确认重验应用",
    );
    const teacherApp = await authorize(server.url, client, "mp-teacher");
    const otherApp = await authorize(server.url, client, "mp-other");
    const reviewerApp = await authorize(server.url, client, "mp-reviewer");
    const reviewer2App = await authorize(server.url, client, "mp-reviewer2");
    const run = async (access: string, name: string, args: unknown = {}) => {
      const result = await callTool(server.url, access, name, args);
      return result.body.structuredContent as Record<string, any>;
    };
    const approveRaw = (actor: string, confirmationId: string) =>
      request(server.url, "/me/confirmations/" + confirmationId, {
        token: "mp-" + actor,
        body: { decision: "approve" },
      });
    const approve = async (actor: string, confirmationId: string) => {
      const result = await approveRaw(actor, confirmationId);
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      expect(result.body.status).toBe("applied");
      return result.body.result as Record<string, any>;
    };
    const doc = await run(teacherApp.access, "create_document", {
      operationId: "stale-doc",
      title: "重验参考文书",
      text: "甲乙丙丁",
    });
    const taskRequest = await run(teacherApp.access, "create_task", {
      operationId: "stale-task",
      title: "确认重验科研任务",
      type: "research",
      workflow: false,
      materials: [{ library: doc.documentId, version: doc.versionId }],
    });
    expect(taskRequest.status).toBe("confirmation_required");
    const task = await approve("teacher", taskRequest.confirmationId);
    const taskId = task.id as string;
    const item = task.items[0] as string;
    const inviteRequest = await run(teacherApp.access, "invite_participants", {
      operationId: "stale-invite",
      task: taskId,
      items: [item],
      targets: [
        { actor: "other", duty: "annotator" },
        { actor: "reviewer", duty: "reviewer" },
        { actor: "reviewer2", duty: "reviewer" },
      ],
    });
    expect(inviteRequest.status).toBe("confirmation_required");
    const inviteResult = await approve("teacher", inviteRequest.confirmationId);
    for (const invitation of inviteResult.invitations as Array<{
      id: string;
      actor: string;
    }>) {
      await sessionCall(
        server.url,
        "/invitations/" + invitation.id + "/accept",
        {
          token: "mp-" + invitation.actor,
          body: {},
        },
      );
    }
    const progress = async (access: string) =>
      (await run(access, "get_task_progress", { task: taskId }))
        .assignments as Array<{
        id: string;
        taskId: string;
        role: string;
      }>;
    const otherAssignment = (await progress(otherApp.access)).find(
      (row) => row.taskId === taskId,
    )!.id;
    const reviewerAssignment = (await progress(reviewerApp.access)).find(
      (row) => row.taskId === taskId && row.role === "reviewer",
    )!.id;
    const reviewer2Assignment = (await progress(reviewer2App.access)).find(
      (row) => row.taskId === taskId && row.role === "reviewer",
    )!.id;
    const submitOther = async (operationId: string, label: string) => {
      const opened = await run(otherApp.access, "get_document", {
        assignment: otherAssignment,
      });
      const preview = await run(otherApp.access, "preview_document_edits", {
        assignment: otherAssignment,
        baseVersion: opened.document.versionId,
        operations: [
          { op: "add_annotation", id: `a-${operationId}`, span: [0, 2], label },
        ],
      });
      const applied = await run(otherApp.access, "apply_document_edits", {
        previewId: preview.previewId,
        operationId: `edit-${operationId}`,
      });
      return (
        await run(otherApp.access, "submit_assignment", {
          assignment: otherAssignment,
          versionId: applied.resultVersion,
          operationId: `submit-${operationId}`,
        })
      ).id as string;
    };
    const firstSubmission = await submitOther("stale-s1", "GM-L");
    const prepareReviewer = async (
      access: string,
      assignment: string,
      operationId: string,
    ) => {
      const opened = await run(access, "get_document", { assignment });
      const preview = await run(access, "preview_document_edits", {
        assignment,
        baseVersion: opened.document.versionId,
        operations: [
          {
            op: "add_annotation",
            id: `r-${operationId}`,
            span: [0, 2],
            label: "GM-L",
          },
        ],
      });
      const applied = await run(access, "apply_document_edits", {
        previewId: preview.previewId,
        operationId: `edit-${operationId}`,
      });
      return applied.resultVersion as string;
    };

    const initial = await run(reviewerApp.access, "get_comparison", {
      assignment: reviewerAssignment,
    });
    const initialVersion = await prepareReviewer(
      reviewerApp.access,
      reviewerAssignment,
      "stale-rv1",
    );
    const decideArgs = (
      assignment: string,
      version: string,
      targets: string[],
      epoch: number,
      expectedFinal: string | null,
      reason: string,
    ) => ({
      assignment,
      epoch,
      targets,
      expectedFinal,
      version,
      reason,
    });

    // Deny leaves no formal result; retrying the same operation stays denied
    // until a new operation is requested.
    const deniedRequest = await run(reviewerApp.access, "decide_case", {
      operationId: "decide-deny",
      ...decideArgs(
        reviewerAssignment,
        initialVersion,
        [firstSubmission],
        initial.epoch,
        initial.current,
        "先拒绝再重新发起",
      ),
    });
    expect(deniedRequest.status).toBe("confirmation_required");
    expect(deniedRequest.summary.heading).toContain("正式定稿");
    const previewLines = deniedRequest.summary.lines.join("\n");
    expect(previewLines).toContain("确认重验科研任务");
    expect(previewLines).toContain("重验参考文书");
    expect(previewLines).toContain("审核提交");
    expect(previewLines).toContain("先拒绝再重新发起");
    expect(previewLines).toContain("需由有权裁定者本人在 ARG 中明确确认");
    const denied = await sessionCall(
      server.url,
      "/me/confirmations/" + deniedRequest.confirmationId,
      { token: "mp-reviewer", body: { decision: "deny" } },
    );
    expect(denied.status).toBe("denied");
    const replayDenied = await run(reviewerApp.access, "decide_case", {
      operationId: "decide-deny",
      ...decideArgs(
        reviewerAssignment,
        initialVersion,
        [firstSubmission],
        initial.epoch,
        initial.current,
        "先拒绝再重新发起",
      ),
    });
    expect(replayDenied.status).toBe("denied");
    const noDecision = async (
      access = reviewerApp.access,
      assignment = reviewerAssignment,
    ) =>
      (await run(access, "get_comparison", {
        assignment,
      })) as { current: string | null; decisions: unknown[] };
    expect((await noDecision()).current).toBeNull();
    expect((await noDecision()).decisions).toHaveLength(0);

    // Cancelling OAuth authorization blocks the pending human confirmation.
    const authRequest = await run(reviewerApp.access, "decide_case", {
      operationId: "decide-auth",
      ...decideArgs(
        reviewerAssignment,
        initialVersion,
        [firstSubmission],
        initial.epoch,
        initial.current,
        "授权取消测试",
      ),
    });
    expect(authRequest.status).toBe("confirmation_required");
    await server.pool.query(
      "update oauth_grants set revoked_at=now() where actor='reviewer' and revoked_at is null",
    );
    const authDenied = await approveRaw("reviewer", authRequest.confirmationId);
    expect(authDenied.status).toBe(403);
    expect(authDenied.body.code).toBe("FORBIDDEN");
    expect(
      (await noDecision(reviewer2App.access, reviewer2Assignment)).decisions,
    ).toHaveLength(0);
    const reauthorized = await authorize(server.url, client, "mp-reviewer");
    reviewerApp.access = reauthorized.access;

    // Updating the reviewer draft during a pending confirmation invalidates it.
    const staleVersionRequest = await run(reviewerApp.access, "decide_case", {
      operationId: "decide-version",
      ...decideArgs(
        reviewerAssignment,
        initialVersion,
        [firstSubmission],
        initial.epoch,
        initial.current,
        "初稿版本",
      ),
    });
    expect(staleVersionRequest.status).toBe("confirmation_required");
    const updatedVersion = await prepareReviewer(
      reviewerApp.access,
      reviewerAssignment,
      "stale-rv2",
    );
    const staleVersionApproval = await approveRaw(
      "reviewer",
      staleVersionRequest.confirmationId,
    );
    expect(staleVersionApproval.status).toBe(409);
    expect(staleVersionApproval.body.code).toBe("VERSION_CONFLICT");
    expect((await noDecision()).decisions).toHaveLength(0);

    // A new student submission also invalidates a pending confirmation.
    const staleTargetRequest = await run(reviewerApp.access, "decide_case", {
      operationId: "decide-target",
      ...decideArgs(
        reviewerAssignment,
        updatedVersion,
        [firstSubmission],
        initial.epoch,
        initial.current,
        "旧提交版本",
      ),
    });
    expect(staleTargetRequest.status).toBe("confirmation_required");
    const secondSubmission = await submitOther("stale-s2", "SF");
    expect(secondSubmission).not.toBe(firstSubmission);
    const staleTargetApproval = await approveRaw(
      "reviewer",
      staleTargetRequest.confirmationId,
    );
    expect(staleTargetApproval.status).toBe(409);
    expect(staleTargetApproval.body.code).toBe("VERSION_CONFLICT");
    expect((await noDecision()).decisions).toHaveLength(0);
    const refreshed = await run(reviewerApp.access, "get_comparison", {
      assignment: reviewerAssignment,
    });
    expect(refreshed.rows.map((row: { id: string }) => row.id)).toEqual([
      secondSubmission,
    ]);

    // Expired confirmation requires a fresh record.
    const expireRequest = await run(reviewerApp.access, "decide_case", {
      operationId: "decide-expire",
      ...decideArgs(
        reviewerAssignment,
        updatedVersion,
        [secondSubmission],
        refreshed.epoch,
        refreshed.current,
        "过期确认",
      ),
    });
    expect(expireRequest.status).toBe("confirmation_required");
    await server.pool.query(
      "update agent_confirmations set expires=now()-interval '1 minute' where id=$1",
      [expireRequest.confirmationId],
    );
    const expiredApproval = await approveRaw(
      "reviewer",
      expireRequest.confirmationId,
    );
    expect(expiredApproval.status).toBe(409);
    expect(expiredApproval.body.code).toBe("VERSION_CONFLICT");
    const retried = await run(reviewerApp.access, "decide_case", {
      operationId: "decide-expire",
      ...decideArgs(
        reviewerAssignment,
        updatedVersion,
        [secondSubmission],
        refreshed.epoch,
        refreshed.current,
        "过期确认",
      ),
    });
    expect(retried.status).toBe("confirmation_required");
    expect(retried.confirmationId).not.toBe(expireRequest.confirmationId);
    expect((await noDecision()).decisions).toHaveLength(0);

    // Two reviewers request confirmation from the same base state; after the
    // first finalizes, the second stale request cannot overwrite the result.
    const reviewer2Version = await prepareReviewer(
      reviewer2App.access,
      reviewer2Assignment,
      "stale-rv2b",
    );
    const firstFinalRequest = await run(reviewerApp.access, "decide_case", {
      operationId: "decide-final-a",
      ...decideArgs(
        reviewerAssignment,
        updatedVersion,
        [secondSubmission],
        refreshed.epoch,
        refreshed.current,
        "正式定稿 A",
      ),
    });
    expect(firstFinalRequest.status).toBe("confirmation_required");
    const secondFinalArgs = decideArgs(
      reviewer2Assignment,
      reviewer2Version,
      [secondSubmission],
      refreshed.epoch,
      refreshed.current,
      "正式定稿 B",
    );
    const secondFinalRequest = await run(reviewer2App.access, "decide_case", {
      operationId: "decide-final-b",
      ...secondFinalArgs,
    });
    expect(secondFinalRequest.status).toBe("confirmation_required");
    const revokedPermissionRequest = await run(
      reviewer2App.access,
      "decide_case",
      { operationId: "decide-revoked", ...secondFinalArgs },
    );
    expect(revokedPermissionRequest.status).toBe("confirmation_required");
    const firstFinal = await approve(
      "reviewer",
      firstFinalRequest.confirmationId,
    );
    expect(firstFinal.result.annotations.length).toBeGreaterThanOrEqual(1);
    const comparisonAfterFinal = await noDecision();
    expect(comparisonAfterFinal.current).toBe(firstFinal.id);
    expect(comparisonAfterFinal.decisions).toHaveLength(1);
    const staleFinalApproval = await approveRaw(
      "reviewer2",
      secondFinalRequest.confirmationId,
    );
    expect(staleFinalApproval.status).toBe(409);
    expect((await noDecision()).decisions).toHaveLength(1);
    expect((await noDecision()).current).toBe(firstFinal.id);

    // Duplicate confirmation and operation replay never create another decision.
    const duplicateApproval = await approveRaw(
      "reviewer",
      firstFinalRequest.confirmationId,
    );
    expect(duplicateApproval.status).toBe(200);
    expect(duplicateApproval.body.replayed).toBe(true);
    const replayFinal = await run(reviewerApp.access, "decide_case", {
      operationId: "decide-final-a",
      ...decideArgs(
        reviewerAssignment,
        updatedVersion,
        [secondSubmission],
        refreshed.epoch,
        refreshed.current,
        "正式定稿 A",
      ),
    });
    expect(replayFinal).toMatchObject({ status: "applied", replayed: true });
    expect((await noDecision()).decisions).toHaveLength(1);

    // Revoking the reviewer's item permission during the pending confirmation
    // stops execution from writing any formal result.
    await sessionCall(server.url, "/items/" + item + "/revoke", {
      token: "mp-teacher",
      body: { actor: "reviewer2" },
    });
    const revokedApproval = await approveRaw(
      "reviewer2",
      revokedPermissionRequest.confirmationId,
    );
    expect([403, 404]).toContain(revokedApproval.status);
    expect((await noDecision()).decisions).toHaveLength(1);
    expect((await noDecision()).current).toBe(firstFinal.id);
  },
  90000,
);

pg(
  "MCP text locating resolves quotes and refuses ambiguous positions",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await prepareWechatAccounts(server.pool, {}, server.url);
    const client = await registerClient(
      server.url,
      "http://127.0.0.1:9993/cb-locate",
      "定位应用",
    );
    const app = await authorize(server.url, client, "mp-teacher");
    const created = await callTool(server.url, app.access, "create_document", {
      operationId: "locate-doc",
      title: "引文定位测试",
      text: "甲应当付款。乙应当付款。甲与乙协商。",
    });
    const document = created.body.structuredContent as {
      documentId: string;
      versionId: string;
    };
    const repeated = await callTool(server.url, app.access, "locate_text", {
      library: document.documentId,
      text: "应当付款",
    });
    expect(repeated.body.isError).toBe(false);
    expect(repeated.body.structuredContent).toMatchObject({
      total: 2,
      ambiguous: true,
    });
    expect(
      repeated.body.structuredContent.matches.map(
        (item: { span: number[] }) => item.span,
      ),
    ).toEqual([
      [1, 5],
      [7, 11],
    ]);
    const unique = await callTool(server.url, app.access, "locate_text", {
      library: document.documentId,
      text: "甲与乙协商",
    });
    expect(unique.body.structuredContent).toMatchObject({
      total: 1,
      ambiguous: false,
    });

    const ambiguousEdit = await callTool(
      server.url,
      app.access,
      "preview_document_edits",
      {
        library: document.documentId,
        baseVersion: document.versionId,
        operations: [{ op: "add_annotation", text: "应当付款", label: "SF" }],
      },
    );
    expect(ambiguousEdit.body.isError).toBe(true);
    expect(ambiguousEdit.body.structuredContent.error.code).toBe(
      "INVALID_REQUEST",
    );
    expect(
      JSON.stringify(ambiguousEdit.body.structuredContent.error),
    ).toContain("appears 2 times");

    const outOfRange = await callTool(
      server.url,
      app.access,
      "preview_document_edits",
      {
        library: document.documentId,
        baseVersion: document.versionId,
        operations: [
          {
            op: "add_annotation",
            text: "应当付款",
            occurrence: 3,
            label: "SF",
          },
        ],
      },
    );
    expect(outOfRange.body.isError).toBe(true);

    const preview = await callTool(
      server.url,
      app.access,
      "preview_document_edits",
      {
        library: document.documentId,
        baseVersion: document.versionId,
        operations: [
          { op: "add_annotation", id: "q1", text: "甲与乙协商", label: "SF" },
          {
            op: "add_annotation",
            id: "q2",
            text: "应当付款",
            occurrence: 2,
            label: "GF",
          },
          { op: "add_annotation", id: "q3", span: [0, 1], label: "SM" },
        ],
      },
    );
    expect(preview.body.isError).toBe(false);
    const applied = await callTool(
      server.url,
      app.access,
      "apply_document_edits",
      {
        previewId: preview.body.structuredContent.previewId,
        operationId: "apply-quotes",
      },
    );
    expect(applied.body.structuredContent.applied).toBe(true);
    const read = await callTool(server.url, app.access, "get_document", {
      library: document.documentId,
    });
    const annotations = read.body.structuredContent.document.annotations as {
      id: string;
      span: number[];
      label: string | null;
    }[];
    expect(annotations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "q1", span: [12, 17], label: "SF" }),
        expect.objectContaining({ id: "q2", span: [7, 11], label: "GF" }),
        expect.objectContaining({ id: "q3", span: [0, 1], label: "SM" }),
      ]),
    );

    const badSpan = await callTool(
      server.url,
      app.access,
      "preview_document_edits",
      {
        library: document.documentId,
        baseVersion: applied.body.structuredContent.resultVersion,
        operations: [{ op: "add_annotation", span: [0, 99], label: "SF" }],
      },
    );
    expect(badSpan.body.isError).toBe(true);
  },
  30000,
);
