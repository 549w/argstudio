// Official MCP Inspector CLI acceptance against an isolated loopback server.
// Usage: PGHOST=127.0.0.1 PGPORT=55480 PGDATABASE=arg_test PGUSER=arg PGPASSWORD=arg \
//   node scripts/mcp-inspector-acceptance.mts
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { createApp } from "../apps/server/src/app.ts";
import { digest } from "../apps/server/src/db.ts";
import { fixture } from "./server-fixture.mts";

assert.equal(process.env.PGDATABASE, "arg_test");
assert.ok(["127.0.0.1", "localhost"].includes(process.env.PGHOST ?? ""));
process.env.ARG_TEST_PG = "1";
process.env.HOST ??= "127.0.0.1";
process.env.WECHAT_DEVICE_LOGIN = "isolated";
process.env.WECHAT_APP_ID = "mini";
process.env.WECHAT_ACCESS_TOKEN = "test-only";

const schema = "arg_inspector_" + randomUUID().replaceAll("-", "");
const pool = new Pool({ options: "-c search_path=" + schema });
const temp = await mkdtemp(join(tmpdir(), "arg-inspector-"));
const app = await createApp(pool, {
  wechat: async () => ({ app: "mini", openid: "inspector-open" }),
});
try {
  await pool.query("create schema " + schema);
  await app.listen(0, "127.0.0.1");
  const url = await app.getUrl();
  await fixture(pool);
  const request = async (path: string, body?: unknown, token?: string) => {
    const res = await fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const login = await request("/sessions/wechat", { code: "first" });
  assert.equal(login.status, 200);
  await pool.query(
    "update people set wechat='mini:teacher' where id='teacher'",
  );
  await pool.query(
    "insert into sessions(digest,actor,expires,channel) values($1,'teacher',now()+interval '1 hour','wechat') on conflict(digest) do update set expires=excluded.expires,channel='wechat'",
    [digest("mp-teacher")],
  );
  const registered = await request("/oauth/register", {
    client_name: "MCP Inspector CLI",
    redirect_uris: ["http://127.0.0.1:6274/oauth/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });
  assert.equal(registered.status, 201);
  const clientId = registered.body.client_id as string;
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "http://127.0.0.1:6274/oauth/callback",
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: "arg:read arg:write",
    state: "inspector-state",
  });
  const described = await request(
    "/oauth/authorize?" + query.toString(),
    undefined,
    "mp-teacher",
  );
  assert.equal(described.status, 200);
  const consent = await request(
    "/oauth/consent",
    {
      response_type: "code",
      client_id: clientId,
      redirect_uri: "http://127.0.0.1:6274/oauth/callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "arg:read arg:write",
      resource: url + "/mcp",
      state: "inspector-state",
      decision: "approve",
    },
    "mp-teacher",
  );
  assert.equal(consent.status, 200);
  const redirect = new URL(consent.body.redirectUrl);
  assert.equal(redirect.searchParams.get("iss"), url);
  const code = redirect.searchParams.get("code")!;
  const tokenRes = await fetch(url + "/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: "http://127.0.0.1:6274/oauth/callback",
      code_verifier: verifier,
      resource: url + "/mcp",
    }),
  });
  assert.equal(tokenRes.status, 200);
  const token = (await tokenRes.json()) as { access_token: string };

  const runInspector = (args: string[]) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve) => {
        const child = spawn(
          "npx",
          ["-y", "@modelcontextprotocol/inspector@2.21.0", "--cli", ...args],
          {
            cwd: temp,
            env: {
              ...process.env,
              MCP_CATALOG_PATH: join(temp, "catalog.json"),
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      },
    );
  const base = [
    "--transport",
    "http",
    "--server-url",
    url + "/mcp",
    "--header",
    "Authorization: Bearer " + token.access_token,
  ];
  const listed = await runInspector([...base, "--method", "tools/list"]);
  console.log("INSPECTOR tools/list exit", listed.code);
  if (listed.code !== 0) console.error(listed.stderr.slice(0, 2000));
  assert.equal(listed.code, 0, listed.stderr);
  const listText = listed.stdout + listed.stderr;
  for (const name of [
    "get_account",
    "decide_case",
    "get_case_final",
    "export_case_result",
  ])
    assert.ok(
      listText.includes(name),
      "missing tool in inspector output: " + name,
    );
  const called = await runInspector([
    ...base,
    "--method",
    "tools/call",
    "--tool-name",
    "get_account",
  ]);
  console.log("INSPECTOR tools/call exit", called.code);
  if (called.code !== 0) console.error(called.stderr.slice(0, 2000));
  assert.equal(called.code, 0, called.stderr);
  const callText = called.stdout + called.stderr;
  assert.ok(
    callText.includes("teacher") || callText.includes("displayName"),
    "get_account output missing",
  );
  console.log("MCP Inspector CLI acceptance passed", {
    toolsListed: (listText.match(/get_account/g) ?? []).length > 0,
    accountCalled: true,
  });
} finally {
  await app.close().catch(() => undefined);
  await pool.query("drop schema if exists " + schema + " cascade");
  await pool.end();
  await rm(temp, { recursive: true, force: true });
}
