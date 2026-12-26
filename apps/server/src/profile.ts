import { z } from "zod";
import { type Db, requireThat, valid } from "./db.ts";
import { get, post, empty } from "./http.ts";
import { revokeGrant } from "./oauth.ts";
import { decideConfirmation } from "./sensitiveActions.ts";

export const AVATAR_MAX_BYTES = 256 * 1024;
export const DISPLAY_MAX = 40;

type AvatarInfo = {
  mime: "image/png" | "image/jpeg" | "image/webp";
  bytes: number;
};

export function avatarInfo(value: string): AvatarInfo | null {
  const match =
    /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(value);
  if (!match) return null;
  const bytes = Buffer.from(match[2]!, "base64");
  if (!bytes.length || bytes.length > AVATAR_MAX_BYTES) return null;
  if (bytes.toString("base64") !== match[2]) return null;
  const png =
    bytes.length >= 8 &&
    bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
  const jpeg =
    bytes.length >= 3 && bytes.subarray(0, 3).toString("hex") === "ffd8ff";
  const webp =
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString() === "RIFF" &&
    bytes.subarray(8, 12).toString() === "WEBP";
  const type = match[1] as AvatarInfo["mime"];
  if (type === "image/png" && png) return { mime: type, bytes: bytes.length };
  if (type === "image/jpeg" && jpeg) return { mime: type, bytes: bytes.length };
  if (type === "image/webp" && webp) return { mime: type, bytes: bytes.length };
  return null;
}

export function validDisplayName(value: string, actor: string) {
  const name = value.trim();
  if (!name || name.length > DISPLAY_MAX) return false;
  if (/[\p{Cc}\p{Cf}]/u.test(name)) return false;
  if (name === actor) return false;
  // Natural names only; phone-like or debug-account identifiers are not names.
  if (/^\d{6,}$/.test(name)) return false;
  if (/^(demo-|wechat:|system$)/i.test(name)) return false;
  return true;
}

export async function identityOf(db: Db, actor: string) {
  const row = (
    await db.query(
      'select id,display as "displayName",avatar from people where id=$1',
      [actor],
    )
  ).rows[0];
  requireThat(row, 404, "NOT_FOUND");
  return row as { id: string; displayName: string; avatar: string | null };
}

export async function purgeExpiredConfirmations(db: Db) {
  await db.query(
    "update agent_confirmations set status='expired' where status='pending' and expires<=clock_timestamp()",
  );
}

export const profile = [
  post(
    "/me/profile",
    "updateProfile",
    z.strictObject({
      displayName: z.string().trim().min(1).max(80).optional(),
      avatar: z.string().max(400_000).nullable().optional(),
    }),
    async ({ db, user }, b) => {
      valid(b.displayName !== undefined || b.avatar !== undefined);
      if (b.displayName !== undefined)
        valid(validDisplayName(b.displayName, user), "displayName");
      if (b.avatar !== undefined && b.avatar !== null)
        valid(avatarInfo(b.avatar), "avatar");
      const row = (
        await db.query(
          `update people set
             display=coalesce($2,display),
             avatar=case when $3::boolean then $4 else avatar end
           where id=$1
           returning id,display as "displayName",avatar`,
          [
            user,
            b.displayName ?? null,
            b.avatar !== undefined,
            b.avatar ?? null,
          ],
        )
      ).rows[0];
      requireThat(row, 404, "NOT_FOUND");
      return row;
    },
  ),
  get("/me/connections", "connectedApps", async ({ db, user }) =>
    (
      await db.query(
        `select g.id,c.name as "clientName",g.scope,g.resource,
                g.created as "createdAt"
         from oauth_grants g join oauth_clients c on c.id=g.client
         where g.actor=$1 and g.revoked_at is null order by g.created desc`,
        [user],
      )
    ).rows.map((row: { scope: string }) => ({
      ...row,
      scopes: row.scope.split(" ").filter(Boolean),
    })),
  ),
  post(
    "/me/connections/:id/revoke",
    "revokeConnection",
    empty,
    async ({ db, user, params: p }) => {
      const found = await db.query(
        "select id from oauth_grants where id=$1 and actor=$2 and revoked_at is null for update",
        [p.id, user],
      );
      requireThat(found.rowCount, 404, "NOT_FOUND");
      await revokeGrant(db, p.id!);
      return { ok: true };
    },
  ),
  get("/me/confirmations", "pendingConfirmations", async ({ db, user }) => {
    await purgeExpiredConfirmations(db);
    return (
      await db.query(
        `select b.id,b.action,b.summary,b.status,b.expires as "expiresAt",b.created as "createdAt",
                coalesce(c.name,b.summary_client,'外部应用') as "clientName"
         from agent_confirmations b left join oauth_clients c on c.id=b.client
         where b.actor=$1 and b.status='pending' order by b.created desc`,
        [user],
      )
    ).rows;
  }),
  post(
    "/me/confirmations/:id",
    "decideConfirmation",
    z.strictObject({ decision: z.enum(["approve", "deny"]) }),
    async ({ db, user, params: p }, b) => {
      return decideConfirmation(db, user, p.id!, b.decision);
    },
  ),
];
