import { randomBytes, randomInt } from "node:crypto";
import { z } from "zod";
import { digest, requireThat, type Db } from "./db.ts";
import { get, post, type Context } from "./http.ts";
import { issueSession, deviceLab } from "./identity.ts";

// DD-026 candidate only. Do not enable this route for a deployed database
// or for a listener reachable outside the local integration environment.
async function isolated(db: Db) {
  requireThat(
    deviceLab() &&
      (await db.query("select current_database() as name")).rows[0].name ===
        "arg_test",
    503,
    "PROVIDER_UNAVAILABLE",
  );
}

const credentials = z.strictObject({
  requestId: z.string().regex(/^[0-9a-f]{32}$/),
  pollToken: z.string().regex(/^[0-9a-f]{64}$/),
});
type Credentials = z.infer<typeof credentials>;

async function pendingPhone({ db, params, token }: Context) {
  await isolated(db);
  const phone = digest(token);
  requireThat(
    (
      await db.query(
        "select 1 from sessions s join people p on p.id=s.actor join wechat_issuer w on w.app=split_part(p.wechat,':',1) where s.digest=$1 and s.channel='wechat' and w.app<>'' and s.expires>clock_timestamp()",
        [phone],
      )
    ).rowCount,
  );
  const request = (
    await db.query(
      'select client,code,expires as "expiresAt" from device_logins where id=$1 and phone is null and expires>clock_timestamp() for update',
      [params.id],
    )
  ).rows[0];
  requireThat(request, 410, "UNAVAILABLE");
  return { request, phone };
}

async function claim(db: Db, body: Credentials) {
  await isolated(db);
  const row = (
    await db.query(
      "select phone from device_logins where id=$1 and secret=$2 and expires>clock_timestamp() for update",
      [body.requestId, digest(body.pollToken)],
    )
  ).rows[0];
  requireThat(row, 410, "UNAVAILABLE");
  return row.phone as string | null;
}

export const deviceLogin = [
  post(
    "/sessions/device",
    "startDeviceLogin",
    z.strictObject({ client: z.enum(["web", "electron"]) }),
    async ({ db }, { client }) => {
      await isolated(db);
      const requestId = randomBytes(16).toString("hex");
      const pollToken = randomBytes(32).toString("hex");
      const code = String(randomInt(1000000)).padStart(6, "0");
      await db.query("delete from device_logins where expires<=now()");
      const row = (
        await db.query(
          "insert into device_logins(id,secret,client,code,expires) values($1,$2,$3,$4,clock_timestamp()+interval '2 minutes') returning expires",
          [requestId, digest(pollToken), client, code],
        )
      ).rows[0];
      return {
        requestId,
        pollToken,
        client,
        code,
        expiresAt: row.expires.toISOString(),
      };
    },
  ),
  get(
    "/sessions/device/:id",
    "inspectDeviceLogin",
    async (ctx) => (await pendingPhone(ctx)).request,
  ),
  post(
    "/sessions/device/:id/decision",
    "decideDeviceLogin",
    z.strictObject({ decision: z.enum(["approve", "reject"]) }),
    async (ctx, { decision }) => {
      const { phone } = await pendingPhone(ctx);
      if (decision === "approve") {
        await ctx.db.query("update device_logins set phone=$2 where id=$1", [
          ctx.params.id,
          phone,
        ]);
      } else {
        await ctx.db.query("delete from device_logins where id=$1", [
          ctx.params.id,
        ]);
      }
      return { ok: true };
    },
  ),
  post(
    "/sessions/device/cancel",
    "cancelDeviceLogin",
    credentials,
    async ({ db }, body) => {
      await claim(db, body);
      await db.query("delete from device_logins where id=$1", [body.requestId]);
      return { ok: true };
    },
  ),
  post(
    "/sessions/device/poll",
    "pollDeviceLogin",
    credentials,
    async ({ db }, body) => {
      const phone = await claim(db, body);
      if (!phone) return { status: "pending" };
      // Lock the source session until consumption commits. Concurrent logout
      // either invalidates the request or follows a completed exchange.
      const source = (
        await db.query(
          "select actor from sessions where digest=$1 and channel='wechat' and expires>clock_timestamp() for share",
          [phone],
        )
      ).rows[0];
      requireThat(source, 410, "UNAVAILABLE");
      const consumed = await db.query(
        "delete from device_logins where id=$1 and expires>clock_timestamp()",
        [body.requestId],
      );
      requireThat(consumed.rowCount, 410, "UNAVAILABLE");
      return {
        status: "approved",
        session: await issueSession(db, source.actor),
      };
    },
  ),
];
