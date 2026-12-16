import { z } from "zod";
import { digest, requireThat, uid, type Db } from "./db.ts";
import { get, post, empty, id, title } from "./http.ts";
import type { Capabilities } from "@arg/domain";
export async function identify(
  db: Db,
  token: string,
  logout = false,
): Promise<string> {
  const query = logout
    ? "select actor from sessions where digest=$1 and expires>now() for update"
    : "select actor from sessions where digest=$1 and expires>now() for share";
  const s = (await db.query(query, [digest(token)])).rows[0];
  requireThat(token && s, 401, "UNAUTHENTICATED");
  return s.actor;
}
export async function spaceAccess(
  db: Db,
  space: string,
  user: string,
  right?: keyof Capabilities | "owner" | "admin" | "manageTasks",
) {
  const row = (
    await db.query(
      "select s.owner_id,s.defaults,m.admin,m.rights from spaces s join members m on m.space=s.id where s.id=$1 and m.actor=$2 and m.active for share of m,s",
      [space, user],
    )
  ).rows[0];
  requireThat(
    row &&
      (!right ||
        row.owner_id === user ||
        (right !== "owner" &&
          (right === "admin" || right === "manageTasks"
            ? row.admin && row.rights[right] === true
            : row.rights[right] && (row.admin || row.defaults[right])))),
  );
  return row.owner_id as string;
}
export async function actorAccess(
  db: Db,
  space: string | null,
  user: string,
  owner: string,
  right?: keyof Capabilities,
) {
  if (space) await spaceAccess(db, space, user, right);
  else requireThat(user === owner);
}
async function platform(code: string) {
  const { WECHAT_APP_ID: app, WECHAT_APP_SECRET: secret } = process.env;
  requireThat(app && secret, 503, "PROVIDER_UNAVAILABLE");
  const args = new URLSearchParams({
    appid: app,
    secret,
    js_code: code,
    grant_type: "authorization_code",
  });
  try {
    const res = await fetch(
      "https://api.weixin.qq.com/sns/jscode2session?" + args,
      { signal: AbortSignal.timeout(6000), redirect: "error" },
    );
    if (res.ok) {
      const data = await res.json();
      if (typeof data.openid === "string" && data.openid)
        return app + ":" + data.openid;
    }
  } catch {
    requireThat(false, 503, "PROVIDER_UNAVAILABLE");
  }
  requireThat(false, 401, "UNAUTHENTICATED");
}
export const identity = [
  post(
    "/spaces/:space/defaults",
    "memberDefaults",
    z.strictObject({
      edit: z.boolean(),
      invite: z.boolean(),
      create: z.boolean(),
    }),
    async ({ db, user, params: p }, b) => {
      await spaceAccess(db, p.space!, user, "owner");
      await db.query("update spaces set defaults=$1 where id=$2", [b, p.space]);
      return { ok: true };
    },
  ),
  post(
    "/sessions/wechat",
    "wechatLogin",
    z.strictObject({ code: title }),
    async ({ db }, { code }) => {
      // Accounts must already be bound by an authorized administrator; no name-based merging.
      const handle = await platform(code);
      const person = (
        await db.query("select id from people where wechat=$1", [handle])
      ).rows[0];
      requireThat(person);
      const token = uid() + uid();
      await db.query(
        "insert into sessions values($1,$2,now()+interval '12 hours')",
        [digest(token), person.id],
      );
      return { token, id: person.id };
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
          'select id,display as "displayName" from people where id=$1',
          [user],
        )
      ).rows[0],
  ),
  get(
    "/spaces",
    "spaces",
    async ({ db, user }) =>
      (
        await db.query(
          "select s.id,s.title,s.owner_id,s.defaults,m.admin,m.rights from spaces s join members m on s.id=m.space where m.actor=$1 and m.active",
          [user],
        )
      ).rows,
  ),
  post(
    "/spaces",
    "createSpace",
    z.strictObject({ title }),
    async ({ db, user }, b) => {
      const space = uid();
      await db.query("insert into spaces values($1,$2,$3)", [
        space,
        b.title,
        user,
      ]);
      await db.query(
        "insert into members(space,actor,admin) values($1,$2,true)",
        [space, user],
      );
      return { id: space };
    },
  ),
  get(
    "/spaces/:space/members",
    "listMembers",
    async ({ db, user, params: p }) => {
      await spaceAccess(db, p.space!, user);
      return (
        await db.query(
          "select m.actor,p.display,m.admin,m.rights from members m join people p on m.actor=p.id where space=$1 and active",
          [p.space],
        )
      ).rows;
    },
  ),
  post(
    "/spaces/:space/invites",
    "inviteMember",
    z.strictObject({ actor: id }),
    async ({ db, user, params: p }, b) => {
      await spaceAccess(db, p.space!, user, "invite");
      const code = uid();
      await db.query(
        "insert into join_codes(id,space,actor,sender,expires) values($1,$2,$3,$4,now()+interval '7 days')",
        [code, p.space, b.actor, user],
      );
      return { code };
    },
  ),
  post("/joins/:code", "joinSpace", empty, async ({ db, user, params: p }) => {
    const row = (
      await db.query(
        "select * from join_codes where id=$1 and actor=$2 and expires>now() for update",
        [p.code, user],
      )
    ).rows[0];
    requireThat(row && !row.used, 410, "UNAVAILABLE");
    await spaceAccess(db, row.space, row.sender, "invite");
    await db.query(
      "insert into members(space,actor) values($1,$2) on conflict(space,actor) do update set active=true,admin=false,rights=excluded.rights where not members.active",
      [row.space, user],
    );
    await db.query("update join_codes set used=true where id=$1", [p.code]);
    return { id: row.space };
  }),
  post(
    "/spaces/:space/members/:actor",
    "changeMembership",
    z.strictObject({
      admin: z.boolean(),
      active: z.boolean(),
      rights: z.strictObject({
        admin: z.boolean().optional(),
        manageTasks: z.boolean().optional(),
        edit: z.boolean(),
        invite: z.boolean(),
        create: z.boolean(),
      }),
    }),
    async ({ db, user, params: p }, b) => {
      const owner = await spaceAccess(db, p.space!, user, "admin");
      const m = (
        await db.query(
          "select admin from members where space=$1 and actor=$2 and active for update",
          [p.space, p.actor],
        )
      ).rows[0];
      requireThat(
        m && owner !== p.actor && (user === owner || (!m.admin && !b.admin)),
      );
      await db.query(
        "update members set admin=$3,active=$4,rights=$5 where space=$1 and actor=$2",
        [p.space, p.actor, b.admin, b.active, b.rights],
      );
      return { ok: true };
    },
  ),
];
