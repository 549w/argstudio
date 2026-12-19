import { z } from "zod";
import type { Role } from "@arg/domain";
import { type Db, requireThat, uid, valid } from "./db.ts";
import { type Context, get, post, id, title, empty } from "./http.ts";
import { append } from "./documents.ts";
import { itemAccess, type Item, notify, list } from "./access.ts";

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
              "select id from invitations where task=$1 and item is not distinct from $2 and actor=$3 and duty=$4 and restricted=$5 and not revoked and expires>clock_timestamp() order by expires desc limit 1 for update",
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
async function allocate(db: Db, i: Invite, actor: string, c: Item) {
  valid(c.task === i.task);
  const existing = (
    await db.query(
      "select id from assignments where item=$1 and actor=$2 and duty=$3 and active",
      [c.id, actor, i.duty],
    )
  ).rows[0];
  const copy = existing?.id ?? i.initial_copy ?? uid();
  if (!existing) {
    requireThat(i.duty === "reviewer" || !c.closed, 409, "CLOSED");
    const d = c.starting_point ?? c.question;
    await append(db, copy, actor, d, undefined, c.stage);
    await db.query(
      "insert into assignments(id,item,actor,duty,head,sender) values($1,$2,$3,$4,$5,$6)",
      [copy, c.id, actor, i.duty, d.versionId, i.sender],
    );
    await notify(db, i.task, actor, "assigned", copy);
  }
  await db.query(
    "insert into allocations(invitation,actor,copy) values($1,$2,$3) on conflict do nothing",
    [i.id, actor, copy],
  );
  return copy;
}
async function preview(
  { db, user, params, providers }: Context,
  accept: boolean,
  proof?: string,
) {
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
  const closed =
    item?.closed ??
    !(
      await db.query(
        "select 1 from cases where task=$1 and not closed and (deadline is null or deadline>clock_timestamp()) limit 1",
        [i.task],
      )
    ).rowCount;
  const canAccept = !prior && (!closed || i.duty === "reviewer");
  if (accept && !prior) {
    requireThat(canAccept, 409, "CLOSED");
    if (i.restricted) {
      requireThat(providers.eligible, 503, "PROVIDER_UNAVAILABLE");
      requireThat(proof);
      const verified = await providers
        .eligible({ actor: user, invitation: i.id, proof })
        .catch(() => null);
      requireThat(verified !== null, 503, "PROVIDER_UNAVAILABLE");
      requireThat(verified === true);
    }
    requireThat(i.expires > new Date(), 410, "UNAVAILABLE");
    await db.query("insert into acceptances(invitation,actor) values($1,$2)", [
      i.id,
      user,
    ]);
    if (item) await allocate(db, i, user, item);
  }
  const accepted = !!prior || accept;
  const assignments = accepted ? await list(db, user, i.id) : [];
  if (accepted && item) requireThat(assignments.length, 410, "UNAVAILABLE");
  if (accept && assignments.length === 1) return assignments[0];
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
  get("/invitations/:id", "previewInvitation", (ctx) => preview(ctx, false)),
  post(
    "/invitations/:id/accept",
    "acceptInvitation",
    z.strictObject({ proof: z.string().min(1).max(4096).optional() }),
    (ctx, b) => preview(ctx, true, b.proof),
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
      const result = [];
      for (const key of [...new Set(b.items)].sort()) {
        const c = await itemAccess(db, key, user);
        valid(c.task === p.task);
        for (const participant of b.participants) {
          if (participant.kind && c.question.metadata.kind !== participant.kind)
            continue;
          const i = (
            await db.query(
              "select i.* from invitations i join acceptances b on b.invitation=i.id where i.id=$1 and b.actor=$2 and i.task=$3 and i.item is null and not b.revoked",
              [participant.invitation, participant.actor, p.task],
            )
          ).rows[0];
          requireThat(i);
          result.push({
            actor: participant.actor,
            item: key,
            id: await allocate(db, i, participant.actor, c),
          });
        }
      }
      valid(result.length);
      return result;
    },
  ),
];
