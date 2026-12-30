import type { Pool } from "pg";
import { sealSession } from "./private-message.ts";
import { z } from "zod";
import { digest, requireThat, uid, type Db } from "./db.ts";
import { get, post, empty, title } from "./http.ts";
export async function clearExpiredKeys(pool: Pool) {
  await pool.query(
    "update sessions set wechat_key=null where wechat_key is not null and expires<=now()",
  );
}

export function deviceLab() {
  const env = process.env;
  return (
    env.NODE_ENV !== "production" &&
    env.ARG_TEST_PG === "1" &&
    env.PGDATABASE === "arg_test" &&
    ["127.0.0.1", "localhost"].includes(env.PGHOST ?? "") &&
    ["127.0.0.1", "localhost"].includes(env.HOST ?? "127.0.0.1")
  );
}
export function deviceLoginMode(): "off" | "isolated" | "on" {
  const value = process.env.WECHAT_DEVICE_LOGIN?.trim();
  if (value === "on") return "on";
  if (value === "isolated" && deviceLab()) return "isolated";
  return "off";
}
export function deviceLoginEnabled() {
  return deviceLoginMode() !== "off";
}
export async function identify(
  db: Db,
  token: string,
  logout = false,
): Promise<string> {
  const allowLabSessions = deviceLab();
  // Restoring a lab database must never turn simulated phone sessions into production ones.
  const query = `select s.actor,s.channel from sessions s
    where s.digest=$1 and s.expires>now()
    and ($2::text is null or (s.channel in ('wechat','device') and exists (
      select 1 from people p join wechat_issuer w on w.app=split_part(p.wechat,':',1)
      where p.id=s.actor and w.app=$2 and w.app not in ('','lab')
    )))`;
  const s = (
    await db.query(query + (logout ? " for update of s" : " for share of s"), [
      digest(token),
      allowLabSessions ? null : (process.env.WECHAT_APP_ID ?? ""),
    ])
  ).rows[0];
  requireThat(
    token && s && (s.channel !== "device" || deviceLoginEnabled()),
    401,
    "UNAUTHENTICATED",
  );
  return s.actor;
}

export async function issueSession(
  db: Db,
  id: string,
  wechat?: { app: string; key: unknown },
) {
  const token = uid() + uid();
  const session = digest(token);
  await db.query(
    "insert into sessions(digest,actor,expires,wechat_key,channel) values($1,$2,now()+interval '12 hours',$3,$4)",
    [
      session,
      id,
      wechat ? sealSession(wechat.key, session, wechat.app) : null,
      wechat ? "wechat" : "device",
    ],
  );
  return { token, id };
}

// The mini program is the only verified issuer today. A client cannot supply a user id.
async function platform(code: string) {
  const { WECHAT_APP_ID: app, WECHAT_APP_SECRET: secret } = process.env;
  requireThat(app && secret, 503, "PROVIDER_UNAVAILABLE");
  const args = new URLSearchParams({
    appid: app,
    secret,
    js_code: code,
    grant_type: "authorization_code",
  });
  const result = await fetch(
    "https://api.weixin.qq.com/sns/jscode2session?" + args,
    { signal: AbortSignal.timeout(6000), redirect: "error" },
  )
    .then(async (res) => (res.ok ? await res.json() : null))
    .catch(() => null);
  if (result?.errcode === 40029 || result?.errcode === 40163)
    requireThat(false, 401, "UNAUTHENTICATED");
  requireThat(result && !result.errcode, 503, "PROVIDER_UNAVAILABLE");
  return { app, openid: result.openid, sessionKey: result.session_key };
}
export const identity = [
  post(
    "/sessions/wechat",
    "wechatLogin",
    z.strictObject({ code: title }),
    async ({ db, providers }, { code }) => {
      const identity = await (providers.wechat ?? platform)(code);
      const verified = z
        .object({
          sessionKey: z.unknown().optional(),
          app: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
          openid: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
        })
        .safeParse(identity);
      requireThat(verified.success, 503, "PROVIDER_UNAVAILABLE");
      const { app, openid } = verified.data;
      // Never silently start another identity namespace after an AppID change.
      await db.query(
        "insert into wechat_issuer(app) values($1) on conflict do nothing",
        [app],
      );
      const issuer = (await db.query("select app from wechat_issuer")).rows;
      requireThat(
        issuer.length === 1 && issuer[0].app === app,
        503,
        "PROVIDER_UNAVAILABLE",
      );
      const handle = app + ":" + openid;
      await db.query(
        "insert into people(id,display,wechat) values($1,'微信用户',$2) on conflict(wechat) do nothing",
        [uid(), handle],
      );
      const person = (
        await db.query(
          "select id,(display='微信用户' and avatar is null) as incomplete from people where wechat=$1",
          [handle],
        )
      ).rows[0];
      return {
        ...(await issueSession(db, person.id, {
          app,
          key: verified.data.sessionKey,
        })),
        needsProfile: person.incomplete,
      };
    },
  ),
  post("/sessions/logout", "logout", empty, async ({ db, token }) => {
    await db.query("delete from sessions where digest=$1", [digest(token)]);
    return { ok: true };
  }),
  get(
    "/me",
    "currentUser",
    async ({ db, user }) =>
      (
        await db.query(
          'select id,display as "displayName",avatar from people where id=$1',
          [user],
        )
      ).rows[0],
  ),
];
