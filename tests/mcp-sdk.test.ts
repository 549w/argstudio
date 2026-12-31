import { randomUUID } from "node:crypto";
import net from "node:net";
import { Pool } from "pg";
import { Window } from "happy-dom";
import { expect, test, vi, onTestFinished } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  UnauthorizedError,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { createApp } from "../apps/server/src/app.ts";
import { digest } from "../apps/server/src/db.ts";
import { fixture } from "../scripts/server-fixture.mts";
import { wechatFixture } from "./wechat-handoff.ts";
import labor from "../packages/contracts/examples/labor.json";

const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");

async function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function setup() {
  const schema = "arg_sdk_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  if (
    process.env.PGDATABASE !== "arg_test" ||
    (await pool.query("select current_database() db")).rows[0].db !== "arg_test"
  )
    throw Error("arg_test only");
  await pool.query("create schema " + schema);
  const app = await createApp(pool);
  await fixture(pool);
  await app.listen(0, "127.0.0.1");
  const url = await app.getUrl();
  const request = async (
    path: string,
    options: {
      token?: string;
      body?: unknown;
      method?: string;
      status?: number;
      headers?: Record<string, string>;
    } = {},
  ) => {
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
        options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const text = await res.text();
    const body = text ? JSON.parse(text) : null;
    expect(res.status, path + " " + text.slice(0, 200)).toBe(
      options.status ?? 200,
    );
    return body;
  };
  return {
    pool,
    url,
    request,
    close: async () => {
      await app.close();
      await pool.query("drop schema " + schema + " cascade");
      await pool.end();
    },
  };
}

class SdkOAuthProvider implements OAuthClientProvider {
  redirectUrl: URL;
  stateValue = "sdk-state-" + randomUUID();
  authorizationUrl?: URL;
  redirectCalls = 0;
  clientMetadata: OAuthClientMetadata;
  clientInfo?: OAuthClientInformationMixed;
  tokensState?: OAuthTokens;
  verifier?: string;
  discovery?: OAuthDiscoveryState;

  constructor(redirectUrl: URL) {
    this.redirectUrl = redirectUrl;
    this.clientMetadata = {
      client_name: "ARG SDK 验收客户端",
      redirect_uris: [String(redirectUrl)],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  state() {
    return this.stateValue;
  }
  clientInformation() {
    return this.clientInfo;
  }
  saveClientInformation(info: OAuthClientInformationMixed) {
    this.clientInfo = info;
  }
  tokens() {
    return this.tokensState;
  }
  saveTokens(tokens: OAuthTokens) {
    this.tokensState = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.redirectCalls += 1;
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    if (!this.verifier) throw new Error("missing code verifier");
    return this.verifier;
  }
  saveDiscoveryState(state: OAuthDiscoveryState) {
    this.discovery = state;
  }
  discoveryState() {
    return this.discovery;
  }
  invalidateCredentials(
    scope: "all" | "client" | "tokens" | "verifier" | "discovery",
  ) {
    if (scope === "all" || scope === "client") this.clientInfo = undefined;
    if (scope === "all" || scope === "tokens") this.tokensState = undefined;
    if (scope === "all" || scope === "verifier") this.verifier = undefined;
    if (scope === "all" || scope === "discovery") this.discovery = undefined;
  }
}

async function waitFor(label: string, check: () => boolean, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw Error("Timed out: " + label);
}

// Execute the real authorization page inline script against the real server.
async function authorizeInBrowser(options: {
  serverUrl: string;
  authorizeUrl: URL;
  phoneToken: string;
  sessionToken?: string;
  decision?: "approve" | "deny";
  failPollOnce?: boolean;
}) {
  const page = await fetch(options.authorizeUrl, {
    headers: { Accept: "text/html" },
  });
  expect(page.status).toBe(200);
  const html = await page.text();
  const body = /<body>([\s\S]*)<\/body>/i.exec(html)?.[1];
  const script = /<script>([\s\S]*)<\/script>/i.exec(html)?.[1];
  expect(body).toBeTruthy();
  expect(script).toBeTruthy();
  const win = new Window({ url: options.authorizeUrl.toString() });
  win.document.body.innerHTML = body!.replace(
    /<script[\s\S]*?<\/script>/gi,
    "",
  );
  let navigated: string | null = null;
  Object.defineProperty(win, "location", {
    configurable: true,
    value: {
      get href() {
        return navigated ?? options.authorizeUrl.toString();
      },
      set href(value: string) {
        navigated = value;
      },
    },
  });
  if (options.sessionToken)
    win.sessionStorage.setItem("arg.session.token", options.sessionToken);
  let failedPoll = false;
  const calls: string[] = [];
  const fetchWindow = win as unknown as {
    fetch: (input: string, init?: RequestInit) => Promise<Response>;
  };
  fetchWindow.fetch = async (input, init) => {
    const target = new URL(String(input), options.serverUrl).toString();
    calls.push(target);
    if (
      options.failPollOnce &&
      !failedPoll &&
      target.endsWith("/oauth/device/poll")
    ) {
      failedPoll = true;
      return new Response(JSON.stringify({ code: "UNAVAILABLE" }), {
        status: 410,
        headers: { "Content-Type": "application/json" },
      });
    }
    const res = await globalThis.fetch(target, init);
    const text = await res.text();
    if (target.endsWith("/oauth/device/start") && res.ok) {
      const value = JSON.parse(text) as { requestId: string };
      const approved = await globalThis.fetch(
        options.serverUrl + "/sessions/device/" + value.requestId + "/decision",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + options.phoneToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ decision: "approve" }),
        },
      );
      expect(approved.status).toBe(200);
    }
    return new Response(text, {
      status: res.status,
      headers: new Headers(res.headers),
    });
  };
  win.eval(script!);
  return {
    win,
    calls,
    navigated: () => navigated,
  };
}

pg(
  "official MCP TypeScript SDK client performs real OAuth discovery, PKCE, business tools, refresh and revocation",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    // Create real WeChat issuer and test sessions for teacher/student fixtures.
    expect(
      (
        await server.request("/sessions/wechat", {
          body: { code: "first" },
        })
      ).token,
    ).toBeTruthy();
    for (const actor of ["teacher", "other", "demo-student"]) {
      await server.pool.query("update people set wechat=$2 where id=$1", [
        actor,
        "mini:" + actor,
      ]);
      await server.pool.query(
        "insert into sessions(digest,actor,expires,channel) values($1,$2,now()+interval '1 hour','wechat')",
        [digest("mp-" + actor), actor],
      );
    }
    const teacher = "mp-teacher";
    const student = "mp-other";
    await server.request("/me/profile", {
      token: teacher,
      body: { displayName: "王老师" },
    });

    const redirectPort = await freePort();
    const provider = new SdkOAuthProvider(
      new URL(`http://127.0.0.1:${redirectPort}/callback`),
    );
    const requests: {
      url: string;
      method: string;
      contentType: string;
      body: string;
    }[] = [];
    const sdkFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      let body = "";
      if (typeof init?.body === "string") body = init.body;
      else if (init?.body instanceof URLSearchParams)
        body = init.body.toString();
      requests.push({
        url,
        method: init?.method ?? "GET",
        contentType: headers.get("content-type") ?? "",
        body,
      });
      return fetch(input, init);
    };

    const mcpUrl = new URL(server.url + "/mcp");
    const firstTransport = new StreamableHTTPClientTransport(mcpUrl, {
      authProvider: provider,
      fetch: sdkFetch,
    });
    const firstClient = new Client({
      name: "ARG SDK 验收客户端",
      version: "1.0.0",
    });
    let initialError: unknown;
    try {
      await firstClient.connect(firstTransport);
    } catch (error) {
      initialError = error;
    }
    expect(initialError).toBeInstanceOf(UnauthorizedError);
    expect(provider.authorizationUrl).toBeTruthy();
    // Real RFC 9728 + RFC 8414 discovery and JSON dynamic registration.
    expect(
      requests.some((row) =>
        row.url.includes("/.well-known/oauth-protected-resource"),
      ),
    ).toBe(true);
    expect(
      requests.some((row) =>
        row.url.endsWith("/.well-known/oauth-authorization-server"),
      ),
    ).toBe(true);
    const registration = requests.find((row) =>
      row.url.endsWith("/oauth/register"),
    )!;
    expect(registration.method).toBe("POST");
    expect(registration.contentType).toContain("application/json");
    expect(JSON.parse(registration.body)).toMatchObject({
      client_name: "ARG SDK 验收客户端",
      token_endpoint_auth_method: "none",
    });
    const authorizeUrl = provider.authorizationUrl!;
    expect(authorizeUrl.searchParams.get("response_type")).toBe("code");
    expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizeUrl.searchParams.get("scope")).toBe("arg:read arg:write");
    expect(authorizeUrl.searchParams.get("resource")).toBe(server.url + "/mcp");
    expect(authorizeUrl.searchParams.get("state")).toBe(provider.stateValue);

    const authorization = await authorizeInBrowser({
      serverUrl: server.url,
      authorizeUrl,
      phoneToken: teacher,
    });
    await waitFor(
      "authorization consent",
      () =>
        !(
          authorization.win.document.getElementById(
            "consent-panel",
          ) as unknown as HTMLElement
        ).classList.contains("hidden"),
    );
    expect(
      authorization.win.document.getElementById("account-name")?.textContent,
    ).toBe("王老师");
    (
      authorization.win.document.getElementById(
        "approve",
      ) as unknown as HTMLElement
    ).click();
    await waitFor(
      "authorization redirect",
      () => authorization.navigated() !== null,
    );
    const callback = new URL(authorization.navigated()!);
    expect(callback.origin + callback.pathname).toBe(
      `http://127.0.0.1:${redirectPort}/callback`,
    );
    expect(callback.searchParams.get("state")).toBe(provider.stateValue);
    const code = callback.searchParams.get("code")!;
    expect(code).toBeTruthy();

    // SDK exchanges the authorization code with a real form request.
    await firstTransport.finishAuth(code);
    const tokenRequests = requests.filter((row) =>
      row.url.endsWith("/oauth/token"),
    );
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0]!.contentType).toBe(
      "application/x-www-form-urlencoded",
    );
    expect(tokenRequests[0]!.body).toContain("grant_type=authorization_code");
    expect(tokenRequests[0]!.body).toContain("code_verifier=");
    expect(tokenRequests[0]!.body).toContain("resource=");
    expect(provider.tokensState?.access_token).toBeTruthy();
    expect(provider.tokensState?.refresh_token).toBeTruthy();
    expect(provider.tokensState?.scope).toBe("arg:read arg:write");

    // A fresh transport uses the stored SDK tokens for Streamable HTTP.
    const transport = new StreamableHTTPClientTransport(mcpUrl, {
      authProvider: provider,
      fetch: sdkFetch,
    });
    const client = new Client({
      name: "ARG SDK 验收客户端",
      version: "1.0.0",
    });
    await client.connect(transport);
    expect(client.getServerVersion()?.name).toBe("arg-studio");
    expect(transport.protocolVersion).toBe("2025-11-25");
    const listed = await client.listTools();
    expect(listed.tools).toHaveLength(56);
    const toolNames = listed.tools.map((tool) => tool.name);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "get_account",
        "list_documents",
        "get_document",
        "create_document",
        "copy_document",
        "preview_document_edits",
        "apply_document_edits",
        "undo_edit_batch",
        "list_edit_batches",
        "list_history_members",
        "get_confirmation_status",
        "create_task",
        "invite_participants",
        "create_targeted_exercise",
        "get_comparison",
        "submit_assignment",
        "rename_document",
        "rename_task",
        "list_notifications",
        "respond_invitation",
        "change_task_schedule",
        "decide_case",
        "get_case_final",
        "export_case_result",
      ]),
    );
    const account = await client.callTool({
      name: "get_account",
      arguments: {},
    });
    expect(account.isError).toBe(false);
    expect(account.structuredContent).toMatchObject({
      displayName: "王老师",
      scopes: ["arg:read", "arg:write"],
    });
    const notations = await client.callTool({
      name: "list_notations",
      arguments: {},
    });
    expect(
      (
        notations.structuredContent as { notations: { version: string }[] }
      ).notations.some((item) => item.version === "1.2"),
    ).toBe(true);

    const requestImport = {
      name: "import_document",
      arguments: { operationId: "sdk-import", document: labor },
    };
    const imported = await client.callTool(requestImport);
    expect(imported.isError).toBe(false);
    const importedCopy = imported.structuredContent as typeof labor;
    expect(importedCopy.documentId).not.toBe(labor.documentId);
    expect(importedCopy.versionId).not.toBe(labor.versionId);
    expect(importedCopy).toEqual({
      ...labor,
      documentId: importedCopy.documentId,
      versionId: importedCopy.versionId,
    });
    expect((await client.callTool(requestImport)).structuredContent).toEqual(
      importedCopy,
    );
    expect(
      (
        await client.callTool({
          ...requestImport,
          arguments: {
            operationId: "invalid-import",
            document: { ...labor, annotations: [] },
          },
        })
      ).isError,
    ).toBe(true);

    // Create, preview, apply and verify a nested batch through the SDK.
    const created = await client.callTool({
      name: "create_document",
      arguments: {
        operationId: "sdk-doc-create",
        title: "SDK 验收文书",
        text: "甲向乙支付货款。乙方应当履行义务。丙方承担保证责任。",
      },
    });
    expect(created.isError).toBe(false);
    const document = created.structuredContent as {
      documentId: string;
      versionId: string;
    };
    const preview = await client.callTool({
      name: "preview_document_edits",
      arguments: {
        library: document.documentId,
        baseVersion: document.versionId,
        operations: [
          { op: "add_annotation", id: "a1", span: [0, 3], label: "SF" },
          { op: "add_annotation", id: "a2", span: [8, 12], label: "SM" },
          { op: "add_annotation", id: "a3", span: [17, 21], label: "GM-L" },
          { op: "add_relation", id: "r1", kind: "J", args: ["a1", "a2"] },
          { op: "add_relation", id: "r2", kind: "M", args: ["r1", "a3"] },
          {
            op: "set_layout",
            positions: {
              a1: [10, 20],
              a2: [120, 20],
              a3: [240, 20],
              r1: [60, 90],
              r2: [170, 150],
            },
          },
        ],
      },
    });
    expect(preview.isError).toBe(false);
    expect(preview.structuredContent).toMatchObject({
      valid: true,
      summary: {
        annotations: { added: 3, updated: 0, removed: 0 },
        relations: { added: 2, updated: 0, removed: 0 },
        layoutChanged: true,
      },
    });
    const applied = await client.callTool({
      name: "apply_document_edits",
      arguments: {
        previewId: (preview.structuredContent as { previewId: string })
          .previewId,
        operationId: "sdk-apply-1",
      },
    });
    expect(applied.isError).toBe(false);
    const batchId = (applied.structuredContent as { batchId: string }).batchId;
    const readBack = await client.callTool({
      name: "get_document",
      arguments: { library: document.documentId },
    });
    expect(readBack.isError).toBe(false);
    const readDoc = (
      readBack.structuredContent as {
        document: {
          annotations: unknown[];
          relations: unknown[];
          layout: Record<string, number[]>;
        };
      }
    ).document;
    expect(readDoc.annotations).toHaveLength(3);
    expect(readDoc.relations).toHaveLength(2);
    expect(readDoc.layout.a1).toEqual([10, 20]);

    // Workbench API sees the batch with app identity, readable changes, and
    // can undo it once as a traceable new revision.
    const batches = await server.request(
      "/documents/" + document.documentId + "/agent-batches",
      { token: teacher },
    );
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({
      id: batchId,
      clientName: "ARG SDK 验收客户端",
    });
    expect(
      batches[0].changes.some((line: string) => line.includes("新增命题")),
    ).toBe(true);
    expect(
      batches[0].changes.some((line: string) => line.includes("新增关系")),
    ).toBe(true);
    const undone = await server.request("/agent-batches/" + batchId + "/undo", {
      token: teacher,
      body: {},
    });
    expect(undone).toMatchObject({ batchId, undone: true });
    const afterUndo = await client.callTool({
      name: "get_document",
      arguments: { library: document.documentId },
    });
    expect(
      (
        afterUndo.structuredContent as {
          document: {
            annotations: unknown[];
            relations: unknown[];
          };
        }
      ).document,
    ).toMatchObject({ annotations: [], relations: [], layout: {} });

    // Task progress and learning overview through the SDK.
    const reference = await server.request("/documents", {
      token: teacher,
      body: {
        document: {
          ...labor,
          metadata: { ...labor.metadata, title: "SDK 参考文书" },
        },
      },
    });
    const progressTask = await server.request("/tasks", {
      token: teacher,
      body: {
        title: "SDK 学情任务",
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
    const progressInvite = await server.request(
      "/tasks/" + progressTask.id + "/invitations",
      {
        token: teacher,
        body: {
          items: progressTask.items,
          targets: [{ actor: "other", duty: "annotator" }],
        },
      },
    );
    const accepted = await server.request(
      "/invitations/" + progressInvite[0].id + "/accept",
      { token: student, body: {} },
    );
    const copy = accepted.assignments[0];
    await server.request("/assignments/" + copy.id + "/submissions", {
      token: student,
      body: { operationId: "sdk-progress-submit", versionId: copy.versionId },
    });
    const progress = await client.callTool({
      name: "get_task_progress",
      arguments: { task: progressTask.id },
    });
    expect(progress.isError).toBe(false);
    expect(
      (
        progress.structuredContent as {
          progress: {
            submitted: number;
            title: string;
          }[];
        }
      ).progress[0],
    ).toMatchObject({ submitted: 1, title: "SDK 参考文书" });
    const learning = await client.callTool({
      name: "list_learning",
      arguments: { task: progressTask.id },
    });
    expect(learning.isError).toBe(false);
    const studentRow = (
      learning.structuredContent as {
        items: {
          students: {
            report: {
              method: string;
              differences: { metrics: { assumptions: string[] } };
            };
          }[];
        }[];
      }
    ).items[0]!.students[0]!;
    expect(studentRow.report.method).toBe("rules");
    expect(
      studentRow.report.differences.metrics.assumptions.length,
    ).toBeGreaterThan(0);

    // Sensitive targeted exercise through the SDK waits for ARG approval and
    // creates exactly one task and one invitation.
    const exerciseTitle = "SDK 针对性练习";
    const taskCount = async () =>
      (await server.request("/tasks", { token: teacher })).filter(
        (row: { title: string }) => row.title === exerciseTitle,
      ).length;
    const exerciseArgs = {
      operationId: "sdk-exercise-1",
      title: exerciseTitle,
      material: {
        library: reference.documentId,
        version: reference.versionId,
      },
      learners: ["other"],
      feedback: "manual",
      record: true,
    };
    const exercise = await client.callTool({
      name: "create_targeted_exercise",
      arguments: exerciseArgs,
    });
    expect(exercise.isError).toBe(false);
    expect(exercise.structuredContent).toMatchObject({
      status: "confirmation_required",
      summary: { app: "ARG SDK 验收客户端" },
    });
    expect(await taskCount()).toBe(0);
    const confirmationId = (
      exercise.structuredContent as {
        confirmationId: string;
      }
    ).confirmationId;
    const pending = await server.request("/me/confirmations", {
      token: teacher,
    });
    expect(
      pending.find((row: { id: string }) => row.id === confirmationId),
    ).toMatchObject({
      clientName: "ARG SDK 验收客户端",
      action: "create_targeted_exercise",
    });
    const approved = await server.request(
      "/me/confirmations/" + confirmationId,
      { token: teacher, body: { decision: "approve" } },
    );
    expect(approved.status).toBe("applied");
    const exerciseTaskId = approved.result.taskId as string;
    const exerciseReplay = await client.callTool({
      name: "create_targeted_exercise",
      arguments: exerciseArgs,
    });
    expect(exerciseReplay.structuredContent).toMatchObject({
      status: "applied",
      replayed: true,
      taskId: exerciseTaskId,
    });
    expect(await taskCount()).toBe(1);
    const exerciseInvites = await server.request(
      "/tasks/" + exerciseTaskId + "/invitations",
      { token: teacher },
    );
    expect(exerciseInvites).toHaveLength(1);

    // SDK refreshes tokens through the standard form endpoint on 401.
    const oldTokens = provider.tokensState!;
    const tokenRequestsBefore = requests.filter((row) =>
      row.url.endsWith("/oauth/token"),
    ).length;
    provider.tokensState = {
      ...oldTokens,
      access_token: "invalid-access-token-for-refresh",
    };
    const toolsAfterRefresh = await client.listTools();
    expect(toolsAfterRefresh.tools).toHaveLength(56);
    const tokenRequestsAfter = requests.filter((row) =>
      row.url.endsWith("/oauth/token"),
    );
    expect(tokenRequestsAfter.length).toBe(tokenRequestsBefore + 1);
    const refreshRequest = tokenRequestsAfter.at(-1)!;
    expect(refreshRequest.contentType).toBe(
      "application/x-www-form-urlencoded",
    );
    expect(refreshRequest.body).toContain("grant_type=refresh_token");
    expect(provider.tokensState?.access_token).not.toBe(oldTokens.access_token);
    expect(provider.tokensState?.refresh_token).not.toBe(
      oldTokens.refresh_token,
    );
    const oldRefresh = await server.pool.query(
      "select revoked from oauth_tokens where digest=$1",
      [digest(oldTokens.refresh_token!)],
    );
    expect(oldRefresh.rows[0].revoked).toBe(true);

    // Revoking the connected app rejects tool calls and refresh tokens.
    const connections = await server.request("/me/connections", {
      token: teacher,
    });
    const connection = connections.find(
      (row: { clientName: string }) => row.clientName === "ARG SDK 验收客户端",
    );
    expect(connection).toBeTruthy();
    await server.request("/me/connections/" + connection.id + "/revoke", {
      token: teacher,
      body: {},
    });
    const revokedAccess = provider.tokensState!.access_token;
    const revokedRefresh = provider.tokensState!.refresh_token!;
    const directTool = await fetch(server.url + "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + revokedAccess,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(directTool.status).toBe(401);
    const refreshResponse = await fetch(server.url + "/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: revokedRefresh,
        client_id: provider.clientInfo!.client_id,
      }),
    });
    expect(refreshResponse.status).toBe(400);
    expect((await refreshResponse.json()).error).toBe("invalid_grant");
    const redirectsBefore = provider.redirectCalls;
    await expect(client.listTools()).rejects.toThrow();
    expect(provider.redirectCalls).toBeGreaterThan(redirectsBefore);
    await client.close();
    await transport.close();
    await firstClient.close().catch(() => undefined);
  },
  90000,
);
