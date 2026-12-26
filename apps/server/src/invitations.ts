import {
  privateIssuer,
  createActivity,
  privateMessage,
  verifyMessage,
  type Activity,
  type PrivateMessage,
} from "./private-message.ts";
import { z } from "zod";
import type { Role } from "@arg/domain";
import { type Db, requireThat, uid, valid } from "./db.ts";
import { type Context, get, post, id, title, empty } from "./http.ts";
import { appendCopies } from "./documents.ts";
import { OutsideTransaction } from "./http.ts";
import { itemAccess, type Item, notify, list, announce } from "./access.ts";

export async function taskOwner(db: Db, task: string, user: string) {
  const t = (
    await db.query(
      "select * from tasks where id=$1 and not archived for update",
      [task],
    )
  ).rows[0];
  requireThat(t && (t.owner_id === user || t.delegate === user));
  return t;
}
export const targets = z
  .array(
    z.strictObject({
      actor: id.optional(),
      duty: z.enum(["annotator", "student", "reviewer"]),
      kind: title.optional(),
      restricted: z.boolean().default(false),
    }),
  )
  .min(1)
  .max(100);
export async function distribute(
  db: Db,
  task: string,
  user: string,
  items: string[],
  people: z.output<typeof targets>,
  expires?: string,
) {
  const t = await taskOwner(db, task, user);
  valid(!expires || Date.parse(expires) > Date.now());
  const invites = [];
  valid(Math.max(items.length, 1) * people.length <= 1000);
  for (const item of items.length ? [...new Set(items)].sort() : [null]) {
    const c = item ? await itemAccess(db, item, user) : null;
    valid(!c || c.task === task);
    for (const target of people) {
      if (target.kind && target.kind !== c?.question.metadata.kind) continue;
      valid(
        target.duty === "reviewer" ||
          target.duty === (t.teaching ? "student" : "annotator"),
      );
      requireThat(target.duty === "reviewer" || !c?.closed, 409, "CLOSED");
      const { actor, duty, restricted } = target;
      const prior = actor
        ? (
            await db.query(
              "select id from invitations where task=$1 and item is not distinct from $2 and actor=$3 and duty=$4 and restricted=$5 and not revoked and expires>clock_timestamp() and not exists(select 1 from acceptances b where b.invitation=invitations.id and b.actor=$3 and b.declined) order by expires desc limit 1 for update",
              [task, item, actor, duty, restricted],
            )
          ).rows[0]
        : null;
      const token = prior?.id ?? uid();
      if (prior && expires) {
        // Keep the link and acceptance mapping. A retry without an explicit
        // expiry must not roll the seven-day default forward.
        await db.query(
          "update invitations set expires=$2 where id=$1 and expires is distinct from $2::timestamptz",
          [token, expires],
        );
      } else if (!prior) {
        await db.query(
          "insert into invitations(id,task,item,actor,sender,duty,restricted,expires) values($1,$2,$3,$4,$5,$6,$7,coalesce($8::timestamptz,now()+interval '7 days'))",
          [token, task, item, actor, user, duty, restricted, expires],
        );
        if (actor) await notify(db, task, actor, "invited", undefined, token);
      }
      invites.push({
        id: token,
        item,
        actor: actor ?? null,
        role: duty,
        restricted,
      });
    }
  }
  valid(invites.length);
  return invites;
}

type Invite = {
  id: string;
  task: string;
  sender: string;
  duty: Role;
  initial_copy: string | null;
};
// itemAccess holds this case's lock for the entire allocation. Group by
// actor and duty, but keep each invitation's exact recovery mapping.
async function allocate(
  db: Db,
  c: Item,
  recipients: { actor: string; invite: Invite }[],
) {
  if (!recipients.length) return [];
  const found = await db.query<{ id: string; actor: string; duty: Role }>(
    "select id,actor,duty from assignments where item=$1 and actor=any($2::text[]) and active",
    [c.id, recipients.map((r) => r.actor)],
  );
  const active = new Map(found.rows.map((r) => [r.actor + ":" + r.duty, r.id]));
  const created: { copy: string; user: string; invite: Invite }[] = [];
  const rows = recipients.map(({ actor, invite }) => {
    valid(c.task === invite.task);
    const key = actor + ":" + invite.duty;
    let copy = active.get(key);
    if (!copy) {
      requireThat(invite.duty === "reviewer" || !c.closed, 409, "CLOSED");
      copy = invite.initial_copy ?? uid();
      active.set(key, copy);
      created.push({ copy, user: actor, invite });
    }
    return { actor, item: c.id, id: copy };
  });
  if (created.length) {
    const doc = c.starting_point ?? c.question;
    await appendCopies(db, created, doc, c.stage);
    const copies = created.map((r) => r.copy);
    await db.query(
      `insert into assignments(id,item,actor,duty,head,sender)
    select unnest($1::text[]),$2,unnest($3::text[]),unnest($4::text[]),$5,unnest($6::text[])`,
      [
        copies,
        c.id,
        created.map((r) => r.user),
        created.map((r) => r.invite.duty),
        doc.versionId,
        created.map((r) => r.invite.sender),
      ],
    );
    await announce(db, c, "assigned", { copies });
    // Allocation and the deadline scan hold the same case lock. If the scan
    // ran first, only these new copies missed their in-app notice.
    if (!c.closed && c.deadline && c.reminded_epoch === c.epoch)
      await announce(db, c, "due", { copies });
  }
  await db.query(
    `insert into allocations(invitation,actor,copy)
 select unnest($1::text[]),unnest($2::text[]),unnest($3::text[]) on conflict do nothing`,
    [
      recipients.map((r) => r.invite.id),
      rows.map((r) => r.actor),
      rows.map((r) => r.id),
    ],
  );
  return rows;
}
async function shareActivity(
  ctx: Context,
  issued?: Activity | null,
): Promise<unknown> {
  const { db, user, params } = ctx;
  const task = (
    await db.query("select task from invitations where id=$1", [params.id])
  ).rows[0];
  requireThat(task, 410, "UNAVAILABLE");
  await taskOwner(db, task.task, user);
  const invite = (
    await db.query(
      "select * from invitations where id=$1 and not revoked and expires>clock_timestamp() for update",
      [params.id],
    )
  ).rows[0];
  requireThat(invite, 410, "UNAVAILABLE");
  valid(invite.restricted);
  requireThat(
    invite.duty === "reviewer" ||
      !(invite.item
        ? (await itemAccess(db, invite.item, user)).closed
        : await taskClosed(db, invite.task)),
    409,
    "CLOSED",
  );
  const { app } = privateIssuer();
  requireThat(
    (await db.query("select 1 from wechat_issuer where app=$1", [app]))
      .rowCount,
    503,
    "PROVIDER_UNAVAILABLE",
  );
  const current = (
    await db.query(
      "select activity_id,expires from private_activities where invitation=$1 and app=$2 and expires>clock_timestamp()",
      [invite.id, app],
    )
  ).rows[0];
  const result = (activityId: string, expires: Date) => ({
    activityId,
    expiresAt: new Date(
      Math.min(expires.getTime(), invite.expires.getTime()),
    ).toISOString(),
  });
  if (current) return result(current.activity_id, current.expires);
  if (issued === undefined) {
    return new OutsideTransaction(user, createActivity, async (fresh, value) =>
      shareActivity({ ...ctx, db: fresh }, value),
    );
  }
  requireThat(
    issued && Date.parse(issued.expiresAt) > Date.now(),
    503,
    "PROVIDER_UNAVAILABLE",
  );
  // The invitation lock serializes competing completions. A platform ID
  // already attached to another invitation can never be reassigned.
  await db.query("delete from private_activities where invitation=$1", [
    invite.id,
  ]);
  const inserted = await db.query(
    "insert into private_activities(invitation,app,activity_id,expires) values($1,$2,$3,$4) on conflict do nothing",
    [invite.id, app, issued.activityId, issued.expiresAt],
  );
  requireThat(inserted.rowCount, 503, "PROVIDER_UNAVAILABLE");
  return result(issued.activityId, new Date(issued.expiresAt));
}

async function taskClosed(db: Db, task: string) {
  return !(
    await db.query(
      "select 1 from cases where task=$1 and not closed and (deadline is null or deadline>clock_timestamp()) limit 1",
      [task],
    )
  ).rowCount;
}

async function preview(
  ctx: Context,
  accept: boolean,
  proof?: string,
  verified = false,
  message?: PrivateMessage,
): Promise<unknown> {
  const { db, user, params, providers } = ctx;
  const i = (
    await db.query(
      `select i.*,t.title,t.owner_id,p.display inviter,o.display creator
 from invitations i join tasks t on t.id=i.task join people p on p.id=i.sender join people o on o.id=t.owner_id
 where i.id=$1 and not t.archived for update of i`,
      [params.id],
    )
  ).rows[0];
  requireThat(i, 410, "UNAVAILABLE");
  requireThat(!i.actor || i.actor === user);
  const item = i.item ? await itemAccess(db, i.item, user) : null;
  const prior = (
    await db.query(
      "select revoked from acceptances where invitation=$1 and actor=$2",
      [i.id, user],
    )
  ).rows[0];
  requireThat(
    !prior?.revoked && (prior || (!i.revoked && i.expires > new Date())),
    410,
    "UNAVAILABLE",
  );
  const closed = item?.closed ?? (await taskClosed(db, i.task));
  const canAccept = !prior && (!closed || i.duty === "reviewer");
  if (accept && !prior) {
    requireThat(canAccept, 409, "CLOSED");
    if (i.restricted && !verified && !providers.eligible) {
      await verifyMessage(db, ctx.token, i.id, message ?? proof);
    } else if (i.restricted && !verified && providers.eligible) {
      const check = providers.eligible;
      requireThat(proof?.trim());
      // Do not hold the invitation or case lock during the platform check.
      // Re-read this exact link under the original session after verification.
      return new OutsideTransaction(
        user,
        async () => {
          try {
            return await check({
              actor: user,
              invitation: i.id,
              proof: proof!,
            });
          } catch {
            return null;
          }
        },
        async (fresh, allowed) => {
          requireThat(
            typeof allowed === "boolean",
            503,
            "PROVIDER_UNAVAILABLE",
          );
          requireThat(allowed === true);
          return preview({ ...ctx, db: fresh }, true, undefined, true);
        },
      );
    }
    requireThat(i.expires > new Date(), 410, "UNAVAILABLE");
    await db.query("insert into acceptances(invitation,actor) values($1,$2)", [
      i.id,
      user,
    ]);
    if (item) await allocate(db, item, [{ actor: user, invite: i }]);
    await notify(db, i.task, i.owner_id, "accepted");
  }
  const accepted = !!prior || accept;
  const assignments = accepted ? await list(db, user, i.id) : [];
  if (accepted && item) requireThat(assignments.length, 410, "UNAVAILABLE");
  return {
    taskId: i.task,
    title: i.title,
    creator: i.creator,
    creatorId: i.owner_id,
    role: i.duty,
    inviter: i.inviter,
    deadline: item?.deadline?.toISOString() ?? null,
    stage: item?.stage ?? "task",
    closed,
    status: accepted ? "accepted" : "pending",
    allocation: !accepted
      ? "pending"
      : assignments.length
        ? "assigned"
        : "waiting",
    canAccept: !accepted && canAccept,
    restricted: i.restricted,
    expiresAt: i.expires.toISOString(),
    assignments,
  };
}
export const invitations = [
  get(
    "/tasks/:task/invitations",
    "shareableInvitations",
    async ({ db, user, params }) => {
      await taskOwner(db, params.task!, user);
      // A group link stays shareable after one person accepts. A named link
      // has only one possible recipient. Never expose the activity credential.
      return (
        await db.query(
          `select i.id,i.task,i.item,i.actor,i.duty role,i.restricted,i.expires as "expiresAt"
       from invitations i
       where i.task=$1 and not i.revoked and i.expires>clock_timestamp()
         and (i.actor is null or not exists (
           select 1 from acceptances a where a.invitation=i.id and a.actor=i.actor))
         and (i.duty='reviewer' or exists (
           select 1 from cases c where c.task=i.task and (i.item is null or i.item=c.id)
             and not c.closed and (c.deadline is null or c.deadline>clock_timestamp())))
       order by i.expires,i.id`,
          [params.task],
        )
      ).rows;
    },
  ),
  post("/invitations/:id/private-activity", "privateActivity", empty, (ctx) =>
    shareActivity(ctx),
  ),
  get("/invitations/:id", "previewInvitation", (ctx) => preview(ctx, false)),
  post(
    "/invitations/:id/accept",
    "acceptInvitation",
    z.strictObject({
      proof: z.string().min(1).max(4096).optional(),
      privateMessage: privateMessage.optional(),
    }),
    (ctx, b) => {
      valid(!(b.proof && b.privateMessage));
      return preview(ctx, true, b.proof, false, b.privateMessage);
    },
  ),
  post(
    "/invitations/:id/decline",
    "declineInvitation",
    empty,
    async ({ db, user, params: p }) => {
      const i = (
        await db.query(
          "select i.id,i.actor,i.revoked,i.expires,t.archived from invitations i join tasks t on t.id=i.task where i.id=$1 for update of i",
          [p.id],
        )
      ).rows[0];
      requireThat(i && !i.archived, 410, "UNAVAILABLE");
      requireThat(!i.actor || i.actor === user, 403, "FORBIDDEN");
      const prior = (
        await db.query(
          "select revoked,declined from acceptances where invitation=$1 and actor=$2",
          [p.id, user],
        )
      ).rows[0];
      if (prior?.declined) return { ok: true };
      requireThat(!prior?.revoked, 410, "UNAVAILABLE");
      requireThat(!prior, 409, "VERSION_CONFLICT");
      requireThat(!i.revoked && i.expires > new Date(), 410, "UNAVAILABLE");
      await db.query(
        "insert into acceptances(invitation,actor,revoked,declined) values($1,$2,true,true)",
        [p.id, user],
      );
      return { ok: true };
    },
  ),
  post(
    "/invitations/:id/revoke",
    "withdrawInvitation",
    empty,
    async ({ db, user, params: p }) => {
      const i = (
        await db.query("select task from invitations where id=$1", [p.id])
      ).rows[0];
      requireThat(i);
      await taskOwner(db, i.task, user);
      await db.query("update invitations set revoked=true where id=$1", [p.id]);
      return { ok: true };
    },
  ),
  get(
    "/tasks/:task/participants",
    "participants",
    async ({ db, user, params: p }) => {
      await taskOwner(db, p.task!, user);
      return (
        await db.query(
          `select i.id invitation,b.actor,p.display,i.duty role, array(select al.copy from allocations al join assignments a on a.id=al.copy where al.invitation=i.id and al.actor=b.actor and a.active order by al.copy) assignments
 from acceptances b join invitations i on i.id=b.invitation join people p on p.id=b.actor where i.task=$1 and not b.revoked order by b.accepted`,
          [p.task],
        )
      ).rows;
    },
  ),
  post(
    "/tasks/:task/allocations",
    "batchAllocate",
    z.strictObject({
      participants: z
        .array(
          z.strictObject({ invitation: id, actor: id, kind: title.optional() }),
        )
        .min(1)
        .max(100),
      items: z.array(id).min(1).max(100),
    }),
    async ({ db, user, params: p }, b) => {
      await taskOwner(db, p.task!, user);
      valid(b.items.length * b.participants.length <= 1000);
      const accepted = await db.query<Invite & { recipient: string }>(
        `select i.id,i.task,i.duty,i.sender,i.initial_copy,b.actor recipient from invitations i
      join acceptances b on b.invitation=i.id where i.task=$1 and i.item is null and not b.revoked
       and i.id=any($2::text[]) and b.actor=any($3::text[])`,
        [
          p.task,
          b.participants.map((x) => x.invitation),
          b.participants.map((x) => x.actor),
        ],
      );
      const lookup = new Map(
        accepted.rows.map((i) => [i.id + ":" + i.recipient, i]),
      );
      const result = [];
      for (const key of [...new Set(b.items)].sort()) {
        const c = await itemAccess(db, key, user);
        valid(c.task === p.task);
        const recipients = b.participants
          .filter((x) => !x.kind || x.kind === c.question.metadata.kind)
          .map((x) => {
            const invite = lookup.get(x.invitation + ":" + x.actor);
            requireThat(invite);
            return { actor: x.actor, invite };
          });
        result.push(...(await allocate(db, c, recipients)));
      }
      valid(result.length);
      return result;
    },
  ),
];
