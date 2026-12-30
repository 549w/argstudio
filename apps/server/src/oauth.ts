import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { digest, requireThat, type Db, uid } from "./db.ts";
import {
  OAuthFailure,
  OutsideTransaction,
  get,
  post,
  id,
  type Context,
} from "./http.ts";
import { deviceLogin } from "./device-login.ts";
import { identity } from "./identity.ts";

function delegated(list: { name: string }[], name: string) {
  return list.find((item) => item.name === name) as unknown as {
    run: (ctx: Context, input: unknown) => Promise<unknown>;
  };
}

export const ALLOWED_SCOPES = ["arg:read", "arg:write"] as const;
export type Scope = (typeof ALLOWED_SCOPES)[number];

type RequestLike = {
  protocol?: string;
  headers?: Record<string, unknown>;
  get?: (name: string) => string | undefined;
};

function headerValue(req: RequestLike | undefined, name: string) {
  if (!req) return undefined;
  if (req.get) return req.get(name);
  const raw = req.headers?.[name.toLowerCase()];
  return Array.isArray(raw) ? String(raw[0]) : raw ? String(raw) : undefined;
}

export function publicOrigin(req?: RequestLike): string {
  const configured = process.env.ARG_PUBLIC_ORIGIN?.trim().replace(/\/+$/, "");
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      return configured;
    }
  }
  if (req) {
    const host =
      headerValue(req, "x-forwarded-host")?.split(",")[0]?.trim() ||
      headerValue(req, "host");
    if (host) {
      const forwarded = headerValue(req, "x-forwarded-proto")
        ?.split(",")[0]
        ?.trim();
      const protocol =
        forwarded === "https" || forwarded === "http"
          ? forwarded
          : (req.protocol ?? "http");
      try {
        return new URL(`${protocol}://${host}`).origin;
      } catch {
        return `${protocol}://${host}`;
      }
    }
  }
  return "http://127.0.0.1:4311";
}

export function resourceFor(origin: string) {
  return origin.replace(/\/+$/, "") + "/mcp";
}

export function normalizeScope(raw: string | undefined | null) {
  const parts = [...new Set((raw ?? "").split(/\s+/).filter(Boolean))];
  if (!parts.length) return "arg:read";
  if (parts.some((part) => !ALLOWED_SCOPES.includes(part as Scope)))
    return null;
  return ALLOWED_SCOPES.filter((scope) => parts.includes(scope)).join(" ");
}

export function hasScope(scope: string, required: Scope) {
  return scope.split(/\s+/).includes(required);
}

export function missingScopes(scope: string, required: readonly Scope[]) {
  return required.filter((item) => !hasScope(scope, item));
}

export const SENSITIVE_SCOPES: readonly Scope[] = ["arg:read", "arg:write"];

export function intersectScopes(left: string, right: string) {
  return ALLOWED_SCOPES.filter(
    (scope) => hasScope(left, scope) && hasScope(right, scope),
  ).join(" ");
}

type GrantRow = {
  id: string;
  actor: string;
  client: string;
  scope: string;
  resource: string;
  revoked_at: Date | null;
};

// Every OAuth operation rechecks the live grant row. Locking it (FOR SHARE or
// FOR UPDATE) serializes scope narrowing and revocation with the operation that
// relies on the grant.
export async function requireGrant(
  db: Db,
  ctx: { actor: string; client: string; grant: string },
  required: readonly Scope[],
  options: { lock?: "share" | "update"; tokenScope?: string } = {},
) {
  const row =
    options.lock === "update"
      ? (
          await db.query<GrantRow>(
            `select id,actor,client,scope,resource,revoked_at
             from oauth_grants where id=$1 for update`,
            [ctx.grant],
          )
        ).rows[0]
      : options.lock === "share"
        ? (
            await db.query<GrantRow>(
              `select id,actor,client,scope,resource,revoked_at
               from oauth_grants where id=$1 for share`,
              [ctx.grant],
            )
          ).rows[0]
        : (
            await db.query<GrantRow>(
              `select id,actor,client,scope,resource,revoked_at
               from oauth_grants where id=$1`,
              [ctx.grant],
            )
          ).rows[0];
  requireThat(
    row &&
      row.actor === ctx.actor &&
      row.client === ctx.client &&
      !row.revoked_at,
    403,
    "FORBIDDEN",
    ["authorization revoked"],
  );
  const effectiveScope =
    options.tokenScope === undefined
      ? row.scope
      : intersectScopes(options.tokenScope, row.scope);
  requireThat(
    missingScopes(effectiveScope, required).length === 0,
    403,
    "FORBIDDEN",
    ["insufficient_scope"],
  );
  const client = (
    await db.query<{ name: string }>(
      "select name from oauth_clients where id=$1",
      [row.client],
    )
  ).rows[0];
  requireThat(client, 403, "FORBIDDEN", ["authorization revoked"]);
  return { ...row, clientName: client.name, effectiveScope };
}

// A narrowed grant cannot keep pending confirmations or unused previews that
// depended on the removed scopes.
async function expiringGrantWork(db: Db, grantId: string, scope: string) {
  if (missingScopes(scope, SENSITIVE_SCOPES).length === 0) return;
  await db.query(
    "update agent_confirmations set status='expired' where grant_id=$1 and status='pending'",
    [grantId],
  );
  await db.query(
    "update agent_previews set consumed=true where grant_id=$1 and not consumed",
    [grantId],
  );
}

const verifierPattern = /^[A-Za-z0-9\-._~]{43,128}$/;
const challengePattern = /^[A-Za-z0-9_-]{43,128}$/;

export function pkceChallenge(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function validRedirectUri(value: string) {
  if (value.length > 512 || value.includes("#")) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:")
      return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname);
    return (
      /^[a-z][a-z0-9+.-]*:$/i.test(url.protocol) &&
      ![
        "javascript:",
        "data:",
        "file:",
        "vbscript:",
        "about:",
        "blob:",
      ].includes(url.protocol)
    );
  } catch {
    return false;
  }
}

export function appendQuery(
  uri: string,
  params: Record<string, string | undefined>,
) {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params))
    if (value !== undefined) url.searchParams.set(key, value);
  return url.toString();
}

async function issueTokens(
  db: Db,
  grant: {
    id: string;
    actor: string;
    client: string;
    scope: string;
    resource: string;
  },
  parent?: string,
) {
  const access = randomBytes(32).toString("base64url");
  const refresh = randomBytes(32).toString("base64url");
  await db.query(
    `insert into oauth_tokens(digest,grant_id,actor,client,kind,scope,resource,expires,parent)
     values($1,$2,$3,$4,'access',$5,$6,clock_timestamp()+interval '1 hour',$7),
           ($8,$2,$3,$4,'refresh',$5,$6,clock_timestamp()+interval '30 days',$7)`,
    [
      digest(access),
      grant.id,
      grant.actor,
      grant.client,
      grant.scope,
      grant.resource,
      parent ?? null,
      digest(refresh),
    ],
  );
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: refresh,
    scope: grant.scope,
  };
}

// Revocation invalidates the whole grant and any pending agent work bound to it.
export async function revokeGrant(db: Db, grantId: string) {
  // The grant row is always the first lock for one authorization so scope
  // narrowing, refresh rotation and revocation share one lock order.
  await db.query("select id from oauth_grants where id=$1 for update", [
    grantId,
  ]);
  await db.query(
    "update oauth_grants set revoked_at=clock_timestamp() where id=$1 and revoked_at is null",
    [grantId],
  );
  await db.query("update oauth_tokens set revoked=true where grant_id=$1", [
    grantId,
  ]);
  await db.query(
    "update oauth_codes set used=true where grant_id=$1 and not used",
    [grantId],
  );
  await db.query(
    "update agent_confirmations set status='expired' where grant_id=$1 and status='pending'",
    [grantId],
  );
  await db.query(
    "update agent_previews set consumed=true where grant_id=$1 and not consumed",
    [grantId],
  );
}

const authorizeShape = {
  response_type: z.literal("code"),
  client_id: id,
  redirect_uri: z.string().min(1).max(512),
  code_challenge: z.string().regex(challengePattern),
  code_challenge_method: z.literal("S256"),
  scope: z.string().max(200).optional(),
  resource: z.string().max(512).optional(),
  state: z.string().max(512).optional(),
};

export async function clientFor(db: Db, clientId: string, redirectUri: string) {
  const client = (
    await db.query<{ id: string; name: string; redirect_uris: string[] }>(
      "select id,name,redirect_uris from oauth_clients where id=$1",
      [clientId],
    )
  ).rows[0];
  if (!client) return null;
  if (!client.redirect_uris.includes(redirectUri)) return null;
  return client;
}

export function validAuthorizeInput(
  input: {
    scope?: string;
    resource?: string;
  },
  origin: string,
): { error: string } | { scope: string; resource: string } {
  const scope = normalizeScope(input.scope);
  if (!scope) return { error: "invalid_scope" };
  const resource = input.resource || resourceFor(origin);
  if (resource !== resourceFor(origin)) return { error: "invalid_target" };
  return { scope, resource };
}

const tokenSchema = z.object({
  grant_type: z.string().optional(),
  code: z.string().optional(),
  redirect_uri: z.string().optional(),
  client_id: z.string().optional(),
  code_verifier: z.string().optional(),
  refresh_token: z.string().optional(),
  scope: z.string().optional(),
  resource: z.string().optional(),
});

export const oauth = [
  post(
    "/oauth/register",
    "registerOAuthClient",
    z.object({
      client_name: z.string().trim().min(1).max(120).optional(),
      redirect_uris: z
        .array(z.string().min(1).max(512))
        .min(1)
        .max(10)
        .refine((list) => list.every(validRedirectUri)),
      grant_types: z
        .array(z.enum(["authorization_code", "refresh_token"]))
        .min(1)
        .optional(),
      response_types: z
        .array(z.enum(["code"]))
        .min(1)
        .optional(),
      token_endpoint_auth_method: z.literal("none").optional(),
    }),
    async ({ db }, b) => {
      if (b.grant_types && !b.grant_types.includes("authorization_code"))
        throw new OAuthFailure(
          400,
          "invalid_client_metadata",
          "authorization_code grant is required",
        );
      if (b.response_types && !b.response_types.includes("code"))
        throw new OAuthFailure(
          400,
          "invalid_client_metadata",
          "code response type is required",
        );
      const clientId = "argc_" + uid();
      const name = b.client_name ?? "ARG 应用";
      await db.query(
        "insert into oauth_clients(id,name,redirect_uris) values($1,$2,$3)",
        [clientId, name, [...new Set(b.redirect_uris)]],
      );
      return {
        client_id: clientId,
        client_name: name,
        redirect_uris: [...new Set(b.redirect_uris)],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        client_id_issued_at: Math.floor(Date.now() / 1000),
      };
    },
  ),
  post(
    "/oauth/consent",
    "oauthConsent",
    z.strictObject({
      ...authorizeShape,
      decision: z.enum(["approve", "deny"]),
    }),
    async (ctx, b) => {
      const { db, user } = ctx;
      const origin = ctx.origin ?? publicOrigin();
      const client = await clientFor(db, b.client_id, b.redirect_uri);
      if (!client)
        throw new OAuthFailure(400, "invalid_request", "unknown client");
      const checked = validAuthorizeInput(b, origin);
      if ("error" in checked)
        throw new OAuthFailure(400, checked.error, "invalid scope or resource");
      if (b.decision === "deny") {
        return {
          redirectUrl: appendQuery(b.redirect_uri, {
            error: "access_denied",
            error_description: "用户拒绝了授权",
            iss: origin,
            ...(b.state ? { state: b.state } : {}),
          }),
        };
      }
      const grantId = uid();
      await db.query(
        "insert into oauth_grants(id,actor,client,scope,resource) values($1,$2,$3,$4,$5)",
        [grantId, user, client.id, checked.scope, checked.resource],
      );
      const code = randomBytes(24).toString("base64url");
      await db.query(
        `insert into oauth_codes(digest,grant_id,actor,client,redirect_uri,scope,resource,challenge,expires)
         values($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+interval '2 minutes')`,
        [
          digest(code),
          grantId,
          user,
          client.id,
          b.redirect_uri,
          checked.scope,
          checked.resource,
          b.code_challenge,
        ],
      );
      return {
        redirectUrl: appendQuery(b.redirect_uri, {
          code,
          iss: origin,
          ...(b.state ? { state: b.state } : {}),
        }),
      };
    },
  ),
  post("/oauth/token", "oauthToken", tokenSchema, async (ctx, b) => {
    const { db } = ctx;
    const origin = ctx.origin ?? publicOrigin();
    const expectedResource = resourceFor(origin);
    if (!b.grant_type)
      throw new OAuthFailure(400, "invalid_request", "missing grant_type");
    if (b.resource !== undefined && b.resource !== expectedResource)
      throw new OAuthFailure(400, "invalid_target", "resource mismatch");
    if (b.grant_type === "authorization_code") {
      if (
        !b.code ||
        !b.client_id ||
        !b.redirect_uri ||
        !b.code_verifier ||
        !verifierPattern.test(b.code_verifier)
      )
        throw new OAuthFailure(
          400,
          "invalid_request",
          "missing authorization code fields",
        );
      // Locate the grant without locking, then lock grant before code so
      // code exchange can never deadlock with grant revocation.
      const located = (
        await db.query<{ grant_id: string }>(
          "select grant_id from oauth_codes where digest=$1",
          [digest(b.code)],
        )
      ).rows[0];
      if (!located)
        throw new OAuthFailure(
          400,
          "invalid_grant",
          "authorization code rejected",
        );
      const grant = (
        await db.query<{
          id: string;
          actor: string;
          client: string;
          scope: string;
          resource: string;
          revoked_at: Date | null;
        }>("select * from oauth_grants where id=$1 for update", [
          located.grant_id,
        ])
      ).rows[0];
      if (!grant || grant.revoked_at)
        throw new OAuthFailure(400, "invalid_grant", "grant revoked");
      const row = (
        await db.query<{
          digest: string;
          grant_id: string;
          actor: string;
          client: string;
          redirect_uri: string;
          scope: string;
          resource: string;
          challenge: string;
          expires: Date;
          used: boolean;
        }>("select * from oauth_codes where digest=$1 for update", [
          digest(b.code),
        ])
      ).rows[0];
      if (
        !row ||
        row.grant_id !== grant.id ||
        row.used ||
        row.expires.getTime() <= Date.now() ||
        row.client !== b.client_id ||
        row.redirect_uri !== b.redirect_uri ||
        row.resource !== expectedResource ||
        row.actor !== grant.actor ||
        row.client !== grant.client ||
        row.resource !== grant.resource ||
        pkceChallenge(b.code_verifier) !== row.challenge
      )
        throw new OAuthFailure(
          400,
          "invalid_grant",
          "authorization code rejected",
        );
      const consumed = await db.query(
        "update oauth_codes set used=true where digest=$1 and not used",
        [row.digest],
      );
      if (!consumed.rowCount)
        throw new OAuthFailure(400, "invalid_grant", "authorization code used");
      const effectiveScope = intersectScopes(row.scope, grant.scope);
      return issueTokens(db, { ...grant, scope: effectiveScope });
    }
    if (b.grant_type === "refresh_token") {
      if (!b.refresh_token || !b.client_id)
        throw new OAuthFailure(
          400,
          "invalid_request",
          "missing refresh token fields",
        );
      // Locate the grant without locking, then lock grant before token and
      // revalidate every token property under that lock order.
      const located = (
        await db.query<{ grant_id: string }>(
          "select grant_id from oauth_tokens where digest=$1 and kind='refresh'",
          [digest(b.refresh_token)],
        )
      ).rows[0];
      if (!located)
        throw new OAuthFailure(400, "invalid_grant", "refresh token rejected");
      const grant = (
        await db.query<{
          id: string;
          actor: string;
          client: string;
          scope: string;
          resource: string;
          revoked_at: Date | null;
        }>("select * from oauth_grants where id=$1 for update", [
          located.grant_id,
        ])
      ).rows[0];
      if (!grant)
        throw new OAuthFailure(400, "invalid_grant", "refresh token rejected");
      const row = (
        await db.query<{
          digest: string;
          grant_id: string;
          actor: string;
          client: string;
          scope: string;
          resource: string;
          expires: Date;
          revoked: boolean;
        }>(
          "select * from oauth_tokens where digest=$1 and kind='refresh' for update",
          [digest(b.refresh_token)],
        )
      ).rows[0];
      if (
        !row ||
        row.grant_id !== grant.id ||
        row.client !== b.client_id ||
        row.resource !== expectedResource ||
        grant.client !== row.client ||
        grant.actor !== row.actor
      )
        throw new OAuthFailure(400, "invalid_grant", "refresh token rejected");
      if (row.revoked) {
        // Persist grant revocation before rejecting the replayed token.
        return new OutsideTransaction(
          "",
          async () => ({ grantId: grant.id }),
          async (fresh, value) => {
            await revokeGrant(fresh, value.grantId);
            return new OAuthFailure(
              400,
              "invalid_grant",
              "refresh token replayed",
            );
          },
        );
      }
      if (
        grant.revoked_at ||
        row.expires.getTime() <= Date.now() ||
        grant.resource !== row.resource
      )
        throw new OAuthFailure(400, "invalid_grant", "refresh token rejected");
      const tokenScopes = row.scope.split(/\s+/).filter(Boolean);
      const grantScopes = grant.scope.split(/\s+/).filter(Boolean);
      if (
        tokenScopes.some((scope) => !ALLOWED_SCOPES.includes(scope as Scope)) ||
        grantScopes.some((scope) => !ALLOWED_SCOPES.includes(scope as Scope))
      )
        throw new OAuthFailure(400, "invalid_grant", "stored scope invalid");
      // A refresh can only narrow, never regain scopes already removed from
      // the grant.
      const baseScopes = ALLOWED_SCOPES.filter(
        (scope) => tokenScopes.includes(scope) && grantScopes.includes(scope),
      );
      let nextScope = baseScopes.join(" ");
      if (b.scope !== undefined) {
        const next = normalizeScope(b.scope);
        if (
          !next ||
          next.split(" ").some((scope) => !baseScopes.includes(scope as Scope))
        )
          throw new OAuthFailure(400, "invalid_scope", "scope exceeded");
        nextScope = next;
      }
      await db.query("update oauth_tokens set revoked=true where digest=$1", [
        row.digest,
      ]);
      if (nextScope !== grant.scope) {
        await db.query("update oauth_grants set scope=$2 where id=$1", [
          grant.id,
          nextScope,
        ]);
        await expiringGrantWork(db, grant.id, nextScope);
      }
      return issueTokens(db, { ...grant, scope: nextScope }, row.digest);
    }
    throw new OAuthFailure(
      400,
      "unsupported_grant_type",
      "unsupported grant type",
    );
  }),
  post(
    "/oauth/revoke",
    "oauthRevoke",
    z.strictObject({
      token: z.string().min(1).max(512),
      client_id: z.string().optional(),
      token_type_hint: z.string().optional(),
    }),
    async ({ db }, b) => {
      const row = (
        await db.query<{ grant_id: string; client: string }>(
          "select grant_id,client from oauth_tokens where digest=$1",
          [digest(b.token)],
        )
      ).rows[0];
      if (row && (!b.client_id || row.client === b.client_id))
        await revokeGrant(db, row.grant_id);
      return {};
    },
  ),
  // Same-origin helpers for the authorization page, reusing the existing
  // WeChat device login routes so the /oauth/ path can be proxied as one prefix.
  post("/oauth/device/start", "oauthDeviceStart", z.strictObject({}), (ctx) =>
    delegated(deviceLogin, "startDeviceLogin").run(ctx, { client: "web" }),
  ),
  post(
    "/oauth/device/poll",
    "oauthDevicePoll",
    z.strictObject({
      requestId: z.string().regex(/^[0-9a-f]{32}$/),
      pollToken: z.string().regex(/^[0-9a-f]{64}$/),
    }),
    (ctx, b) => delegated(deviceLogin, "pollDeviceLogin").run(ctx, b),
  ),
  post(
    "/oauth/device/cancel",
    "oauthDeviceCancel",
    z.strictObject({
      requestId: z.string().regex(/^[0-9a-f]{32}$/),
      pollToken: z.string().regex(/^[0-9a-f]{64}$/),
    }),
    (ctx, b) => delegated(deviceLogin, "cancelDeviceLogin").run(ctx, b),
  ),
  get("/oauth/account", "oauthAccount", (ctx) =>
    delegated(identity, "currentUser").run(ctx, {}),
  ),
];

export function bearerToken(header: string | undefined) {
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(header ?? "");
  return match?.[1] ?? null;
}

export async function identifyAccessToken(
  db: Db,
  token: string,
  resource: string,
) {
  const row = (
    await db.query<{
      actor: string;
      client: string;
      scope: string;
      grant_scope: string;
      resource: string;
      grant_resource: string;
      grant_actor: string;
      grant_client: string;
      grant_id: string;
      expires: Date;
      revoked: boolean;
      granted_at: string;
      revoked_at: Date | null;
    }>(
      `select t.actor,t.client,t.scope,g.scope grant_scope,t.resource,
              g.resource grant_resource,g.actor grant_actor,g.client grant_client,
              t.grant_id,t.expires,t.revoked,
              g.created as granted_at,g.revoked_at
       from oauth_tokens t join oauth_grants g on g.id=t.grant_id
       where t.digest=$1 and t.kind='access'`,
      [digest(token)],
    )
  ).rows[0];
  if (
    !row ||
    row.revoked ||
    row.revoked_at ||
    row.resource !== resource ||
    row.grant_resource !== resource ||
    row.actor !== row.grant_actor ||
    row.client !== row.grant_client ||
    row.expires.getTime() <= Date.now()
  )
    return null;
  return { ...row, scope: intersectScopes(row.scope, row.grant_scope) };
}

export function oauthError(message = "invalid_request") {
  return new OAuthFailure(400, message, "oauth request rejected");
}
