import type { IncomingMessage, ServerResponse } from "node:http";

type BodyRequest = IncomingMessage & { body?: unknown; _body?: boolean };
type Next = (error?: unknown) => void;

const oauthLimit = 64 * 1024;
const mcpLimit = 512 * 1024;

function pathOf(req: IncomingMessage) {
  return (req.url ?? "").split("?")[0] ?? "";
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {},
) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    Pragma: "no-cache",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(body);
}

function oauthErrorBody(error: string, description: string) {
  return { error, error_description: description };
}

function mediaType(header: string | string[] | undefined) {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return { type: "", charset: "" };
  const segments = raw.split(";").map((part) => part.trim());
  const type = (segments[0] ?? "").toLowerCase();
  let charset = "";
  for (const segment of segments.slice(1)) {
    const eq = segment.indexOf("=");
    if (eq < 0) continue;
    if (segment.slice(0, eq).trim().toLowerCase() === "charset") {
      charset = segment
        .slice(eq + 1)
        .trim()
        .replace(/^"|"$/g, "")
        .toLowerCase();
    }
  }
  return { type, charset };
}

function validCharset(charset: string) {
  return charset === "" || charset === "utf-8" || charset === "utf8";
}

function decodeUtf8(buffer: Buffer) {
  return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
}

function decodeComponent(value: string) {
  return decodeURIComponent(value.replace(/\+/g, " "));
}

// RFC 6749 requires each parameter once. URLSearchParams silently collapses
// duplicates, so form bodies need an explicit duplicate check.
export function parseFormBody(raw: string) {
  const result: Record<string, string> = {};
  if (raw === "") return result;
  const pairs = raw.split("&");
  if (pairs.length > 100) return null;
  for (const pair of pairs) {
    if (!pair) return null;
    const eq = pair.indexOf("=");
    const rawKey = eq < 0 ? pair : pair.slice(0, eq);
    const rawValue = eq < 0 ? "" : pair.slice(eq + 1);
    let key: string;
    let value: string;
    try {
      key = decodeComponent(rawKey);
      value = decodeComponent(rawValue);
    } catch {
      return null;
    }
    if (!key || Object.prototype.hasOwnProperty.call(result, key)) return null;
    result[key] = value;
  }
  return result;
}

async function readBody(
  req: IncomingMessage,
  limit: number,
): Promise<Buffer | "too-large"> {
  const declared = Number(req.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    return "too-large";
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += data.length;
    if (size > limit) {
      req.resume();
      return "too-large";
    }
    chunks.push(data);
  }
  return Buffer.concat(chunks);
}

const formRoutes = new Set(["/oauth/token", "/oauth/revoke"]);

// OAuth endpoints accept standards-compliant form requests for token and
// revocation, JSON for registration/consent/device helpers, and produce OAuth
// JSON errors for malformed or oversized bodies.
export async function oauthBody(
  req: BodyRequest,
  res: ServerResponse,
  next: Next,
) {
  const path = pathOf(req);
  if (!path.startsWith("/oauth/")) {
    next();
    return;
  }
  if (req.method !== "POST") {
    next();
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const raw = await readBody(req, oauthLimit).catch(() => null);
  if (!raw) {
    sendJson(res, 400, oauthErrorBody("invalid_request", "invalid body"));
    return;
  }
  if (raw === "too-large") {
    sendJson(res, 413, oauthErrorBody("invalid_request", "request too large"));
    return;
  }
  const { type, charset } = mediaType(req.headers["content-type"]);
  if (!validCharset(charset)) {
    sendJson(
      res,
      400,
      oauthErrorBody("invalid_request", "unsupported charset"),
    );
    return;
  }
  if (formRoutes.has(path) && type === "application/x-www-form-urlencoded") {
    let text: string;
    try {
      text = decodeUtf8(raw);
    } catch {
      sendJson(res, 400, oauthErrorBody("invalid_request", "invalid encoding"));
      return;
    }
    const parsed = parseFormBody(text);
    if (!parsed) {
      sendJson(
        res,
        400,
        oauthErrorBody(
          "invalid_request",
          "malformed or duplicate form parameters",
        ),
      );
      return;
    }
    req.body = parsed;
    req._body = true;
    next();
    return;
  }
  const jsonAccepted =
    type === "application/json" ||
    (type.startsWith("application/") && type.endsWith("+json"));
  const bodyExpected =
    raw.length > 0 ||
    type === "application/json" ||
    type === "application/x-www-form-urlencoded";
  if (bodyExpected && !jsonAccepted) {
    sendJson(
      res,
      400,
      oauthErrorBody("invalid_request", "unsupported content type"),
    );
    return;
  }
  let text: string;
  try {
    text = decodeUtf8(raw);
  } catch {
    sendJson(res, 400, oauthErrorBody("invalid_request", "invalid encoding"));
    return;
  }
  if (type === "application/x-www-form-urlencoded") {
    sendJson(
      res,
      400,
      oauthErrorBody("invalid_request", "unsupported content type"),
    );
    return;
  }
  if (raw.length === 0) {
    req.body = {};
    req._body = true;
    next();
    return;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    sendJson(res, 400, oauthErrorBody("invalid_request", "malformed JSON"));
    return;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    sendJson(
      res,
      400,
      oauthErrorBody("invalid_request", "JSON body must be an object"),
    );
    return;
  }
  req.body = value;
  req._body = true;
  next();
}

// Streamable HTTP requests are JSON-RPC messages. Keep parser failures in the
// standard JSON-RPC error envelope instead of Express' HTML error page.
export async function mcpJsonBody(
  req: BodyRequest,
  res: ServerResponse,
  next: Next,
) {
  if (req.method !== "POST") {
    next();
    return;
  }
  const { type, charset } = mediaType(req.headers["content-type"]);
  const isJson =
    type === "application/json" ||
    (type.startsWith("application/") && type.endsWith("+json"));
  if (!isJson) {
    sendJson(res, 415, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Content-Type must be application/json" },
    });
    return;
  }
  if (!validCharset(charset)) {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "unsupported charset" },
    });
    return;
  }
  const raw = await readBody(req, mcpLimit).catch(() => null);
  if (!raw) {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "parse error" },
    });
    return;
  }
  if (raw === "too-large") {
    sendJson(res, 413, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "request too large" },
    });
    return;
  }
  let value: unknown;
  try {
    value = JSON.parse(decodeUtf8(raw));
  } catch {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "parse error" },
    });
    return;
  }
  req.body = value;
  req._body = true;
  next();
}
