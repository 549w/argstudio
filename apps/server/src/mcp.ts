import type { Pool } from "pg";
import { Failure } from "./db.ts";
import type { Providers } from "./http.ts";
import { appendQuery } from "./oauth.ts";
import {
  ALLOWED_SCOPES,
  bearerToken,
  identifyAccessToken,
  missingScopes,
  publicOrigin,
  resourceFor,
  validAuthorizeInput,
} from "./oauth.ts";
import {
  callTool,
  toolDefinitions,
  toolScopes,
  type ToolBase,
} from "./agentTools.ts";

type RequestLike = {
  method?: string;
  url?: string;
  protocol?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  get?: (name: string) => string | undefined;
};

type ResponseLike = {
  status: (code: number) => ResponseLike;
  setHeader: (name: string, value: string | number | string[]) => void;
  json: (body: unknown) => void;
  send: (body?: string) => void;
  end: (body?: string) => void;
  type: (value: string) => ResponseLike;
  redirect: (code: number, url: string) => void;
};

function header(req: RequestLike, name: string) {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function queryOf(req: RequestLike) {
  const raw = (req.url ?? "").split("?")[1] ?? "";
  return new URLSearchParams(raw);
}

function safeJson(value: unknown, res: ResponseLike) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.json(value);
}

function oauthCors(res: ResponseLike) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
}

function escapeJsonEmbed(value: unknown) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function htmlPage(title: string, body: string, script = "") {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>
  :root { color-scheme: light; }
  body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; background:#f5f5f5; color:#171717; }
  main { max-width: 520px; margin: 40px auto; background:#fff; border:1px solid #e2e2e2; border-radius:14px; padding:28px; box-shadow:0 8px 30px rgba(33, 33, 33,.06); }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { line-height: 1.7; color:#424242; margin: 8px 0; }
  .muted { color:#727272; font-size: 13px; }
  .scopes { margin: 14px 0; padding: 0; list-style: none; }
  .scopes li { padding: 8px 0; border-top: 1px solid #ececec; }
  .qr { display:flex; gap:16px; align-items:center; margin:16px 0; }
  .qr img { width: 180px; height: 180px; border:1px solid #e2e2e2; border-radius:10px; background:#fff; }

  button { font: inherit; padding: 9px 18px; border-radius: 10px; border: 1px solid #d3d3d3; background:#fff; cursor:pointer; transition: background .12s ease, border-color .12s ease; }
  button:hover { background:#f5f5f5; border-color:#c0c0c0; }
  button:focus-visible { outline: 2px solid #888; outline-offset: 1px; }
  button.primary { background:#fff; color:#171717; border-color:#c9c9c9; font-weight:600; box-shadow: inset 0 1px 0 rgba(255,255,255,.08); }
  button.primary:hover { background:#f2f2f2; border-color:#b3b3b3; }
  button.danger { background:#fff; color:#434343; border-color:#bebebe; }
  .actions { display:flex; gap:10px; margin-top:18px; flex-wrap: wrap; }
  .error { color:#434343; margin-top: 10px; }
  .hidden { display:none; }
</style>
</head>
<body><main>${body}</main>${script ? `<script>${script}</script>` : ""}</body>
</html>`;
}

function errorPage(res: ResponseLike, status: number, message: string) {
  res.status(status);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.send(
    htmlPage(
      "ARG 授权失败",
      `<h1>无法继续授权</h1><p>${message.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!)}</p>`,
    ),
  );
}

export function createOAuthHttp(
  app: {
    use: (
      handler: (req: RequestLike, res: ResponseLike, next: () => void) => void,
    ) => void;
  },
  pool: Pool,
) {
  app.use((req, res, next) => {
    const path = (req.url ?? "").split("?")[0]!;
    if (
      path === "/.well-known/oauth-protected-resource" ||
      path === "/.well-known/oauth-protected-resource/mcp"
    ) {
      oauthCors(res);
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
      const origin = publicOrigin(req);
      safeJson(
        {
          resource: resourceFor(origin),
          authorization_servers: [origin],
          bearer_methods_supported: ["header"],
          scopes_supported: [...ALLOWED_SCOPES],
          resource_name: "ARG Studio MCP",
        },
        res,
      );
      return;
    }
    if (path === "/.well-known/oauth-authorization-server") {
      oauthCors(res);
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
      const origin = publicOrigin(req);
      safeJson(
        {
          issuer: origin,
          authorization_endpoint: origin + "/oauth/authorize",
          token_endpoint: origin + "/oauth/token",
          registration_endpoint: origin + "/oauth/register",
          revocation_endpoint: origin + "/oauth/revoke",
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
          revocation_endpoint_auth_methods_supported: ["none"],
          authorization_response_iss_parameter_supported: true,
          scopes_supported: [...ALLOWED_SCOPES],
        },
        res,
      );
      return;
    }
    if (path === "/oauth/authorize") {
      if (req.method === "OPTIONS") {
        oauthCors(res);
        res.status(204).end();
        return;
      }
      if (req.method !== "GET") {
        res.status(405).setHeader("Allow", "GET");
        res.end();
        return;
      }
      void handleAuthorize(req, res, pool);
      return;
    }
    next();
  });
}

async function handleAuthorize(
  req: RequestLike,
  res: ResponseLike,
  pool: Pool,
) {
  const query = queryOf(req);
  const clientId = query.get("client_id") ?? "";
  const redirectUri = query.get("redirect_uri") ?? "";
  const state = query.get("state") ?? undefined;
  const origin = publicOrigin(req);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  const jsonWanted =
    (header(req, "accept") ?? "").includes("application/json") &&
    !(header(req, "accept") ?? "").includes("text/html");
  const fail = (status: number, error: string, description: string) => {
    if (jsonWanted) {
      res.status(status);
      safeJson({ error, error_description: description }, res);
    } else errorPage(res, status, description);
  };
  if (!clientId || !redirectUri) {
    fail(400, "invalid_request", "缺少应用标识或回调地址。");
    return;
  }
  const row = (
    await pool.query<{ id: string; name: string; redirect_uris: string[] }>(
      "select id,name,redirect_uris from oauth_clients where id=$1",
      [clientId],
    )
  ).rows[0];
  const client =
    row && row.redirect_uris.includes(redirectUri)
      ? { id: row.id, name: row.name }
      : null;
  // Never redirect to an unvalidated callback URI.
  if (!client) {
    fail(400, "invalid_client", "未知应用或回调地址不匹配。");
    return;
  }
  if (query.get("response_type") !== "code") {
    res.redirect(
      302,
      appendQuery(redirectUri, {
        error: "unsupported_response_type",
        iss: origin,
        ...(state ? { state } : {}),
      }),
    );
    return;
  }
  if (query.get("code_challenge_method") !== "S256") {
    res.redirect(
      302,
      appendQuery(redirectUri, {
        error: "invalid_request",
        error_description: "PKCE S256 必需",
        iss: origin,
        ...(state ? { state } : {}),
      }),
    );
    return;
  }
  const challenge = query.get("code_challenge") ?? "";
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    res.redirect(
      302,
      appendQuery(redirectUri, {
        error: "invalid_request",
        error_description: "PKCE challenge 无效",
        iss: origin,
        ...(state ? { state } : {}),
      }),
    );
    return;
  }
  const checked = validAuthorizeInput(
    {
      scope: query.get("scope") ?? undefined,
      resource: query.get("resource") ?? undefined,
    },
    origin,
  );
  if ("error" in checked) {
    res.redirect(
      302,
      appendQuery(redirectUri, {
        error: checked.error,
        iss: origin,
        ...(state ? { state } : {}),
      }),
    );
    return;
  }
  const scopes = checked.scope.split(" ");
  const details = {
    client: { id: client.id, name: client.name },
    redirectUri,
    scope: checked.scope,
    scopes,
    resource: checked.resource,
    origin,
    state: state ?? null,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
  };
  if (jsonWanted) {
    res.status(200);
    safeJson(details, res);
    return;
  }
  const body = `<h1>授权应用访问 ARG</h1>
<p><strong id="client-name"></strong> 请求连接你的 ARG 账号。</p>
<p class="muted">授权范围仅作用于当前账号已有权限内的资源；应用不会获得网站登录会话、微信凭据或通用密钥。</p>
<ul class="scopes" id="scope-list"></ul>
<p class="muted" id="redirect-note"></p>
<section id="login-panel">
  <p>请使用微信扫描下方小程序码确认登录，登录后继续授权。</p>
  <div class="qr"><img id="qr-image" alt="ARG 登录小程序码" class="hidden" /><div><p class="muted" id="qr-status">正在生成小程序码…</p></div></div>
  <div class="actions"><button id="retry-login" class="hidden">重新获取小程序码</button><button id="cancel-login" class="danger">取消授权</button></div>
</section>
<section id="consent-panel" class="hidden">
  <p>已登录为 <strong id="account-name"></strong>。</p>
  <p>请核对应用与权限后明确选择。</p>
  <div class="actions">
    <button class="primary" id="approve">同意授权</button>
    <button class="danger" id="deny">拒绝</button>
  </div>
</section>
<p class="error" id="error-text" role="alert"></p>`;
  const script = `(() => {
  const details = ${escapeJsonEmbed(details)};
  const text = (id, value) => { document.getElementById(id).textContent = value; };
  const panel = (id, show) => document.getElementById(id).classList.toggle("hidden", !show);
  const error = (message) => { text("error-text", message || ""); };
  const scopeLabels = {
    "arg:read": "读取你有权访问的文书、版本、规范、任务进度与获准教学学情",
    "arg:write": "编辑获准的文书、创建个人文书与整理任务，并提交需在 ARG 中由你确认的邀请、发布、删除或教学设置操作"
  };
  text("client-name", details.client.name);
  const list = document.getElementById("scope-list");
  for (const scope of details.scopes) {
    const li = document.createElement("li");
    li.textContent = scope + " · " + (scopeLabels[scope] || scope);
    list.appendChild(li);
  }
  try { const url = new URL(details.redirectUri); text("redirect-note", "授权完成后将返回 " + url.origin); } catch {}
  function redirectClient(params) {
    try {
      const target = new URL(details.redirectUri);
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null) continue;
        target.searchParams.set(key, String(value));
      }
      location.href = target.toString();
      return true;
    } catch (e) {
      error("无法返回应用，请关闭此页面后重试。");
      return false;
    }
  }
  let token = "";
  let device = null;
  let timer;
  const body = {
    response_type: "code",
    client_id: details.client.id,
    redirect_uri: details.redirectUri,
    code_challenge: details.code_challenge,
    code_challenge_method: "S256",
    scope: details.scope,
    resource: details.resource,
    ...(details.state ? { state: details.state } : {}),
  };
  async function api(path, options = {}) {
    const res = await fetch(path, {
      method: options.body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error_description || data.code || ("HTTP " + res.status));
      err.status = res.status;
      throw err;
    }
    return data;
  }
  async function showConsent() {
    try {
      const me = await api("/oauth/account");
      text("account-name", me.displayName || "微信用户");
      panel("login-panel", false);
      panel("consent-panel", true);
    } catch (e) {
      if (e.status === 401) {
        token = "";
        try { sessionStorage.removeItem("arg.session.token"); } catch (ignored) {}
        await startLogin();
      } else error("无法确认账号，请重试。");
    }
  }
  function stopPolling() { if (timer) { clearTimeout(timer); timer = undefined; } }
  function later() { timer = setTimeout(poll, 1250); }
  function retryVisible(show) { panel("retry-login", show); }
  async function poll() {
    if (!device) return;
    try {
      const result = await api("/oauth/device/poll", { body: device });
      if (result.status === "approved") {
        const current = device;
        device = null;
        stopPolling();
        token = result.session.token;
        text("qr-status", "已确认登录");
        await showConsent();
        return;
      }
      later();
    } catch (e) {
      device = null;
      stopPolling();
      retryVisible(true);
      error(e.status === 410 || e.status === 400
        ? "登录码已过期或已失效，请重新获取小程序码。"
        : "登录请求已结束，请重新获取小程序码。");
    }
  }
  async function startLogin() {
    stopPolling();
    error("");
    retryVisible(false);
    panel("consent-panel", false);
    panel("login-panel", true);
    text("qr-status", "正在生成小程序码…");
    try {
      const value = await api("/oauth/device/start", { body: {} });
      device = { requestId: value.requestId, pollToken: value.pollToken };
      const img = document.getElementById("qr-image");
      if (value.qrImage && value.qrImage.startsWith("data:image/")) {
        img.src = value.qrImage;
        img.classList.remove("hidden");
      }

      text("qr-status", "等待微信扫码确认…");
      later();
    } catch (e) {
      retryVisible(true);
      error("无法发起微信登录，请稍后重试或确认服务已启用电脑登录。");
    }
  }
  document.getElementById("retry-login").addEventListener("click", () => { void startLogin(); });
  document.getElementById("cancel-login").addEventListener("click", async () => {
    const current = device;
    device = null;
    stopPolling();
    if (current) { try { await api("/oauth/device/cancel", { body: current }); } catch (ignored) {} }
    redirectClient({
      error: "access_denied",
      error_description: "用户取消了授权",
      state: details.state || undefined,
    });
  });
  async function decide(decision) {
    error("");
    try {
      const result = await api("/oauth/consent", { body: { ...body, decision } });
      if (result.redirectUrl) location.href = result.redirectUrl;
    } catch (e) {
      if (e.status === 401) {
        token = "";
        try { sessionStorage.removeItem("arg.session.token"); } catch (ignored) {}
        await startLogin();
        error("登录状态已失效，请重新扫码。");
        return;
      }
      error("授权未完成，请刷新页面后重试。");
    }
  }
  document.getElementById("approve").addEventListener("click", () => decide("approve"));
  document.getElementById("deny").addEventListener("click", () => decide("deny"));
  try {
    const existing = sessionStorage.getItem("arg.session.token");
    if (existing) { token = existing; showConsent(); return; }
  } catch (ignored) {}
  startLogin();
})();`;
  res.status(200);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  res.send(htmlPage("授权 ARG 访问", body, script));
}

export function createMcpHttp(
  app: {
    use: (
      handler: (req: RequestLike, res: ResponseLike, next: () => void) => void,
    ) => void;
  },
  pool: Pool,
  providers: Providers,
) {
  const rate = new Map<string, number[]>();
  const limit = () => {
    const value = Number(process.env.ARG_MCP_RATE_LIMIT ?? 120);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 120;
  };
  const windowMs = () => {
    const value = Number(process.env.ARG_MCP_RATE_WINDOW_MS ?? 60_000);
    return Number.isFinite(value) && value > 0 ? value : 60_000;
  };
  const batchLimit = () => {
    const value = Number(process.env.ARG_MCP_BATCH_LIMIT ?? 10);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 10;
  };
  app.use((req, res, next) => {
    const path = (req.url ?? "").split("?")[0]!;
    if (path !== "/mcp") {
      next();
      return;
    }
    void handleMcp(req, res, pool, providers, {
      rate,
      limit,
      windowMs,
      batchLimit,
    });
  });
}

type JsonRpcId = string | number | null;
const MODERN_PROTOCOL_VERSION = "2026-07-28";
const SUPPORTED_PROTOCOL_VERSIONS = [
  MODERN_PROTOCOL_VERSION,
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];
const SERVER_INFO = { name: "arg-studio", version: "0.23.0" };
class InsufficientScope extends Error {
  scopes: string[];
  constructor(scopes: string[]) {
    super("insufficient_scope");
    this.scopes = scopes;
  }
}
type JsonRpcRequest = {
  jsonrpc?: unknown;
  id?: JsonRpcId;
  method?: unknown;
  params?: unknown;
};

function rpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
) {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data ? { data } : {}) },
  };
}

function rpcResult(id: JsonRpcId, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

async function handleMcp(
  req: RequestLike,
  res: ResponseLike,
  pool: Pool,
  providers: Providers,
  limits: {
    rate: Map<string, number[]>;
    limit: () => number;
    windowMs: () => number;
    batchLimit: () => number;
  },
) {
  const origin = publicOrigin(req);
  const requestOrigin = header(req, "origin");
  const allowedOrigins = new Set([origin, "arg://workbench"]);
  for (const extra of (process.env.ARG_ALLOWED_ORIGINS ?? "").split(",")) {
    const trimmed = extra.trim().replace(/\/+$/, "");
    if (trimmed) allowedOrigins.add(trimmed);
  }
  const originAllowed =
    !requestOrigin || allowedOrigins.has(requestOrigin.replace(/\/+$/, ""));
  if (requestOrigin && originAllowed) {
    res.setHeader("Access-Control-Allow-Origin", requestOrigin);
    res.setHeader("Vary", "Origin");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name, accept",
    );
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Expose-Headers", "www-authenticate");
  }
  if (req.method === "OPTIONS") {
    if (!originAllowed) {
      res.status(403).setHeader("Content-Type", "application/json");
      safeJson({ error: "invalid_origin" }, res);
      return;
    }
    res.status(204).end();
    return;
  }
  if (!originAllowed) {
    res.status(403);
    safeJson({ error: "invalid_origin" }, res);
    return;
  }
  if (req.method !== "POST") {
    res.status(405);
    res.setHeader("Allow", "POST");
    safeJson({ error: "method_not_allowed" }, res);
    return;
  }
  const length = Number(header(req, "content-length") ?? "0");
  if (Number.isFinite(length) && length > 512 * 1024) {
    res.status(413);
    safeJson(rpcError(null, -32600, "request too large"), res);
    return;
  }
  const accept = header(req, "accept");
  if (
    accept &&
    !accept.includes("application/json") &&
    !accept.includes("text/event-stream") &&
    !accept.includes("*/*")
  ) {
    res.status(406);
    safeJson(rpcError(null, -32600, "Accept must allow application/json"), res);
    return;
  }
  const resource = resourceFor(origin);
  const token = bearerToken(header(req, "authorization"));
  const unauthorized = (invalid: boolean) => {
    res.status(401);
    res.setHeader(
      "WWW-Authenticate",
      `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"${invalid ? ', error="invalid_token"' : ""}`,
    );
    safeJson({ error: invalid ? "invalid_token" : "unauthorized" }, res);
  };
  if (!token) {
    unauthorized(false);
    return;
  }
  const grant = await identifyAccessToken(
    { query: pool.query.bind(pool) } as never,
    token,
    resource,
  );
  if (!grant) {
    unauthorized(true);
    return;
  }
  const protocolHeader = header(req, "mcp-protocol-version");
  if (protocolHeader && !SUPPORTED_PROTOCOL_VERSIONS.includes(protocolHeader)) {
    res.status(400);
    safeJson(
      rpcError(null, -32022, "Unsupported protocol version", {
        supported: SUPPORTED_PROTOCOL_VERSIONS,
        requested: protocolHeader,
      }),
      res,
    );
    return;
  }
  const modern = protocolHeader === MODERN_PROTOCOL_VERSION;
  const requestMeta = (params: unknown) => {
    const meta = (params as { _meta?: unknown } | undefined)?._meta;
    return meta && typeof meta === "object" && !Array.isArray(meta)
      ? (meta as Record<string, unknown>)
      : undefined;
  };
  const modernResult = (result: Record<string, unknown>) =>
    modern
      ? {
          ...result,
          resultType: "complete",
          _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO },
        }
      : result;
  const decodeHeaderName = (value: string) =>
    value.startsWith("=?base64?") && value.endsWith("?=")
      ? Buffer.from(value.slice(9, -2), "base64").toString("utf8")
      : value;
  let httpStatus: number | undefined;
  const now = Date.now();
  const window = limits.windowMs();
  const bucket = (limits.rate.get(grant.grant_id) ?? []).filter(
    (stamp) => now - stamp < window,
  );
  if (bucket.length >= limits.limit()) {
    limits.rate.set(grant.grant_id, bucket);
    res.status(429);
    res.setHeader("Retry-After", String(Math.ceil(window / 1000)));
    safeJson(rpcError(null, -32000, "rate limit exceeded"), res);
    return;
  }
  bucket.push(now);
  limits.rate.set(grant.grant_id, bucket);
  const body = req.body;
  if (body === undefined || body === null) {
    res.status(400);
    safeJson(rpcError(null, -32700, "parse error"), res);
    return;
  }
  if (typeof body === "object" && !Array.isArray(body)) {
    const raw = JSON.stringify(body);
    if (raw.length > 512 * 1024) {
      res.status(413);
      safeJson(rpcError(null, -32600, "request too large"), res);
      return;
    }
  }
  const base: ToolBase = {
    pool,
    user: grant.actor,
    client: grant.client,
    grant: grant.grant_id,
    token: "",
    origin,
    providers,
    scope: grant.scope,
  };
  const single = async (message: JsonRpcRequest) => {
    if (
      !message ||
      typeof message !== "object" ||
      message.jsonrpc !== "2.0" ||
      typeof message.method !== "string"
    )
      return rpcError(
        typeof message?.id === "string" || typeof message?.id === "number"
          ? message.id
          : null,
        -32600,
        "invalid request",
      );
    const id =
      typeof message.id === "string" || typeof message.id === "number"
        ? message.id
        : null;
    const isNotification = message.id === undefined;
    const method = message.method;
    if (method.startsWith("notifications/")) return null;
    if (modern) {
      const meta = requestMeta(message.params);
      const bodyVersion = meta?.["io.modelcontextprotocol/protocolVersion"];
      const methodHeader = header(req, "mcp-method");
      if (
        protocolHeader !== MODERN_PROTOCOL_VERSION ||
        bodyVersion !== MODERN_PROTOCOL_VERSION
      ) {
        httpStatus = 400;
        return rpcError(
          id,
          -32020,
          "Header mismatch: MCP-Protocol-Version must match _meta",
        );
      }
      if (!methodHeader || methodHeader !== method) {
        httpStatus = 400;
        return rpcError(
          id,
          -32020,
          "Header mismatch: Mcp-Method must match method",
        );
      }
      const capabilities = meta?.["io.modelcontextprotocol/clientCapabilities"];
      if (
        !capabilities ||
        typeof capabilities !== "object" ||
        Array.isArray(capabilities)
      ) {
        httpStatus = 400;
        return rpcError(
          id,
          -32602,
          "Invalid params: _meta clientCapabilities is required",
        );
      }
      if (method === "tools/call") {
        const name = (message.params as { name?: unknown } | undefined)?.name;
        const nameHeader = header(req, "mcp-name");
        if (typeof name !== "string") {
          httpStatus = 400;
          return rpcError(id, -32602, "invalid params");
        }
        if (!nameHeader || decodeHeaderName(nameHeader) !== name) {
          httpStatus = 400;
          return rpcError(
            id,
            -32020,
            "Header mismatch: Mcp-Name must match params.name",
          );
        }
      }
    }
    if (method === "server/discover") {
      if (isNotification) return null;
      if (!modern) return rpcError(id, -32601, "method not found");
      return rpcResult(
        id,
        modernResult({
          supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
          capabilities: { tools: { listChanged: false } },
          instructions:
            "ARG Studio exposes authorized legal argument annotation and teaching tools. Writes are previewed and atomic; delete, invite, release, schedule and reviewer finalization require explicit confirmation in ARG.",
          ttlMs: 300000,
          cacheScope: "public",
        }),
      );
    }
    if (method === "initialize") {
      if (modern) {
        httpStatus = 404;
        return rpcError(id, -32601, "method not found");
      }
      const requested = (
        message.params as { protocolVersion?: string } | undefined
      )?.protocolVersion;
      const legacy = SUPPORTED_PROTOCOL_VERSIONS.filter(
        (version) => version !== MODERN_PROTOCOL_VERSION,
      );
      const fallback =
        protocolHeader && legacy.includes(protocolHeader)
          ? protocolHeader
          : legacy[0];
      const protocolVersion =
        requested && legacy.includes(requested) ? requested : fallback;
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          "ARG Studio exposes authorized legal argument annotation tools. Writes are previewed and atomic; delete, invite and feedback release require explicit confirmation in ARG.",
      });
    }
    if (method === "ping") {
      if (modern) {
        httpStatus = 404;
        return rpcError(id, -32601, "method not found");
      }
      return isNotification ? null : rpcResult(id, {});
    }
    if (method === "tools/list") {
      if (isNotification) return null;
      return rpcResult(
        id,
        modernResult({
          tools: toolDefinitions(grant.scope),
          ...(modern ? { ttlMs: 60000, cacheScope: "private" } : {}),
        }),
      );
    }
    if (method === "tools/call") {
      if (isNotification) return null;
      const params = message.params as
        { name?: unknown; arguments?: unknown } | undefined;
      if (!params || typeof params.name !== "string") {
        if (modern) httpStatus = 400;
        return rpcError(id, -32602, "invalid params");
      }
      const required = toolScopes(params.name);
      if (!required) {
        if (modern) httpStatus = 400;
        return rpcError(id, -32602, "unknown tool");
      }
      const missing = missingScopes(grant.scope, required);
      if (missing.length) throw new InsufficientScope(missing);
      const toolResult = (value: Record<string, unknown>, isError: boolean) =>
        modernResult({
          content: [{ type: "text", text: JSON.stringify(value) }],
          structuredContent: value,
          isError,
        });
      try {
        const result = await callTool(
          base,
          params.name,
          params.arguments ?? {},
        );
        return rpcResult(id, toolResult(result, false));
      } catch (error) {
        if (error instanceof Failure)
          return rpcResult(
            id,
            toolResult(
              { error: { code: error.code, issues: error.issues } },
              true,
            ),
          );
        console.error("MCP tool failed", params.name);
        return rpcResult(
          id,
          toolResult({ error: { code: "INTERNAL_ERROR" } }, true),
        );
      }
    }
    if (isNotification) return null;
    if (modern) httpStatus = 404;
    return rpcError(id, -32601, "method not found");
  };
  try {
    if (Array.isArray(body)) {
      if (modern) {
        res.status(400);
        safeJson(
          rpcError(
            null,
            -32600,
            "batch is not supported in this protocol version",
          ),
          res,
        );
        return;
      }
      if (!body.length) {
        res.status(400);
        safeJson(rpcError(null, -32600, "empty batch"), res);
        return;
      }
      if (body.length > limits.batchLimit()) {
        res.status(400);
        safeJson(rpcError(null, -32600, "batch too large"), res);
        return;
      }
      const responses = [];
      for (const message of body as JsonRpcRequest[]) {
        const response = await single(message);
        if (response) responses.push(response);
      }
      if (!responses.length) {
        res.status(202).end();
        return;
      }
      safeJson(responses, res);
      return;
    }
    const response = await single(body as JsonRpcRequest);
    if (!response) {
      res.status(202).end();
      return;
    }
    if (httpStatus) res.status(httpStatus);
    safeJson(response, res);
  } catch (error) {
    if (error instanceof InsufficientScope) {
      res.status(403);
      res.setHeader(
        "WWW-Authenticate",
        `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource", error="insufficient_scope", scope="${error.scopes.join(" ")}"`,
      );
      safeJson(
        rpcError(null, -32003, "insufficient_scope", {
          required: error.scopes,
          granted: grant.scope,
        }),
        res,
      );
      return;
    }
    throw error;
  }
}
