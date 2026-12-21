import {
  wechatToken,
  checkTokenResult,
  tokenConfigured,
} from "./wechat-token.ts";
import type { Pool } from "pg";
import { transaction } from "./db.ts";
import { clearExpiredKeys } from "./identity.ts";
import { announce } from "./access.ts";
// Poll current rows, not timer snapshots. Rescheduling advances epoch under the same lock.
export async function deadlines(pool: Pool) {
  return transaction(pool, async (db) => {
    const cases = await db.query(
      "select * from cases where not closed and deadline<=clock_timestamp()+interval '24 hours' and (deadline<=clock_timestamp() or reminded_epoch is distinct from epoch) order by id limit 50 for update skip locked",
    );
    for (const c of cases.rows) {
      if (c.deadline.getTime() <= Date.now()) {
        await db.query(
          "update cases set closed=true,epoch=epoch+1 where id=$1",
          [c.id],
        );
        await announce(db, c, "closed");
      } else {
        await db.query("update cases set reminded_epoch=epoch where id=$1", [
          c.id,
        ]);
        await announce(db, c, "due");
      }
    }
    return cases.rowCount;
  });
}
type Message = { openid: string; id: string; kind: string };
function templateConfig() {
  const { WECHAT_TEMPLATE_ID: template, WECHAT_TEMPLATE_FIELD: field } =
    process.env;
  if (
    !process.env.WECHAT_APP_ID?.trim() ||
    !tokenConfigured() ||
    !template?.trim() ||
    !field?.trim()
  )
    return null;
  return { template, field };
}
export function subscriptionConfig() {
  const config = templateConfig();
  return { templateId: config?.template ?? null, field: config?.field ?? null };
}
async function send({ openid, id, kind }: Message) {
  const config = templateConfig();
  if (!config) return false;
  const { template, field } = config;
  const token = await wechatToken();
  if (!token) return false;
  const resp = await fetch(
    "https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=" +
      encodeURIComponent(token),
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        touser: openid,
        template_id: template,
        page: "pages/index/index?notice=" + encodeURIComponent(id),
        data: {
          [field]: {
            value: kind === "due" ? "任务即将截止" : "任务进度已更新",
          },
        },
      }),
    },
  );
  if (!resp.ok) return false;
  const result = await resp.json();
  checkTokenResult(token, result?.errcode);
  return result?.errcode === 0;
}
export async function deliver(pool: Pool, adapter = send) {
  const claimed = await transaction(pool, async (db) => {
    const row = (
      await db.query(`select n.id,n.kind,p.wechat from notices n join people p on p.id=n.actor
 join subscriptions s on s.actor=n.actor and s.allowed
 where n.delivery='pending' and n.next_try<=now() and p.wechat is not null
 and exists(select from visible_notices v where v.id=n.id)
 order by n.next_try limit 1 for update of n skip locked`)
    ).rows[0];
    if (!row) return null;
    // Reserve one retry window, then release the connection before sending.
    // Return the exact PostgreSQL timestamp, including sub-millisecond precision.
    const { rows } = await db.query(
      "update notices set next_try=clock_timestamp()+interval '5 minutes' where id=$1 returning next_try::text as lease",
      [row.id],
    );
    return { ...row, lease: rows[0].lease };
  });
  if (!claimed) return false;
  const { id, kind, wechat, lease } = claimed;
  const [app, openid] = wechat.split(":");
  const sent =
    app === process.env.WECHAT_APP_ID &&
    !!openid &&
    (await adapter({ id, kind, openid }).catch(() => false));
  // If another worker reclaimed the notice, it owns the outcome.
  await pool.query(
    "update notices set delivery=case when $2 then 'sent' when attempts>=4 then 'failed' else 'pending' end,attempts=attempts+1,next_try=now()+interval '5 minutes' where id=$1 and delivery='pending' and next_try=$3::timestamptz",
    [id, sent, lease],
  );
  return true;
}
export function schedule(pool: Pool) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await clearExpiredKeys(pool);
      await deadlines(pool);
      if (templateConfig()) {
        for (let i = 0; i < 10; i++) if (!(await deliver(pool))) break;
      }
    } catch {
      console.error("Scheduled task failed");
    } finally {
      busy = false;
    }
  }, 30000);
  timer.unref();
  return timer;
}
