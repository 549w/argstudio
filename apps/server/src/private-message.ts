import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { wechatToken, checkTokenResult } from "./wechat-token.ts";
import { z } from "zod";
import { digest, requireThat, type Db } from "./db.ts";

export const privateMessage = z.strictObject({
  encryptedData: z.string().min(1).max(4096),
  iv: z.string().min(1).max(64),
});
export type PrivateMessage = z.output<typeof privateMessage>;

function bytes(value: unknown, size?: number) {
  if (typeof value !== "string" || !value) return null;
  const data = Buffer.from(value, "base64");
  return data.toString("base64") === value && (!size || data.length === size)
    ? data
    : null;
}

// Keep the wrapping key outside PostgreSQL. Bind the sealed value to exactly
// one server session and issuer, even for two logins of the same person.
export function sealSession(key: unknown, session: string, app: string) {
  const master = bytes(process.env.WECHAT_SESSION_WRAP_KEY, 32);
  const raw = bytes(key, 16);
  if (!master || !raw || app !== process.env.WECHAT_APP_ID) return null;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", master, nonce);
  cipher.setAAD(Buffer.from(app + ":" + session));
  return Buffer.concat([
    nonce,
    cipher.update(raw),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

export function privateIssuer() {
  const app = process.env.WECHAT_APP_ID;
  const master = bytes(process.env.WECHAT_SESSION_WRAP_KEY, 32);
  requireThat(app && master, 503, "PROVIDER_UNAVAILABLE");
  return { app, master };
}

export type Activity = { activityId: string; expiresAt: string };
export async function createActivity(): Promise<Activity | null> {
  const token = await wechatToken();
  if (!token) return null;
  try {
    const response = await fetch(
      "https://api.weixin.qq.com/cgi-bin/message/wxopen/activityid/create?access_token=" +
        encodeURIComponent(token),
      { redirect: "error", signal: AbortSignal.timeout(6000) },
    );
    if (!response.ok) return null;
    const raw = await response.json();
    checkTokenResult(token, raw?.errcode);
    const result = z
      .object({
        errcode: z.literal(0).optional(),
        activity_id: z.string().min(1).max(512).regex(/^\S+$/),
        expiration_time: z.number().int().positive(),
      })
      .parse(raw);
    return {
      activityId: result.activity_id,
      expiresAt: new Date(result.expiration_time * 1000).toISOString(),
    };
  } catch {
    return null;
  }
}

function decode(
  message: PrivateMessage,
  sealed: Buffer,
  session: string,
  app: string,
  master: Buffer,
) {
  try {
    const iv = bytes(message.iv, 16);
    const encrypted = bytes(message.encryptedData);
    if (!iv || !encrypted) return null;
    const unwrap = createDecipheriv(
      "aes-256-gcm",
      master,
      sealed.subarray(0, 12),
    );
    unwrap.setAAD(Buffer.from(app + ":" + session));
    unwrap.setAuthTag(sealed.subarray(-16));
    const key = Buffer.concat([
      unwrap.update(sealed.subarray(12, -16)),
      unwrap.final(),
    ]);
    const decipher = createDecipheriv("aes-128-cbc", key, iv);
    const data = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    const value = JSON.parse(data.toString("utf8"));
    return value?.watermark?.appid === app ? value.activityId : null;
  } catch {
    return null;
  }
}

// The shipped mini program serializes the two WeChat fields into proof.
// Never treat that text as an activity ID or as a client-side verdict.
function readProof(proof: string) {
  try {
    return privateMessage.safeParse(JSON.parse(proof)).data;
  } catch {
    return undefined;
  }
}

export async function verifyMessage(
  db: Db,
  token: string,
  invitation: string,
  evidence?: PrivateMessage | string,
) {
  const { app, master } = privateIssuer();
  const message = typeof evidence === "string" ? readProof(evidence) : evidence;
  requireThat(message);
  const session = digest(token);
  const row = (
    await db.query(
      "select s.wechat_key,a.activity_id from sessions s join private_activities a on a.invitation=$2 and a.app=$3 and a.expires>clock_timestamp() where s.digest=$1 and s.expires>clock_timestamp()",
      [session, invitation, app],
    )
  ).rows[0];
  requireThat(
    row?.wechat_key &&
      decode(message, row.wechat_key, session, app, master) === row.activity_id,
  );
}
