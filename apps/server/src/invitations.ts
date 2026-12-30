import {
  privateIssuer,
  createActivity,
  privateMessage,
  verifyMessage,
  type Activity,
  type PrivateMessage,
} from "./private-message.ts";
import { z } from "zod";
import {
  BalancedAllocationError,
  planBalancedAllocation,
  type BalancedAllocationPlan,
  type Role,
} from "@arg/domain";
import { type Db, Failure, requireThat, uid, valid } from "./db.ts";
import { type Context, get, post, id, title, empty } from "./http.ts";
import { appendCopies } from "./documents.ts";
import { OutsideTransaction } from "./http.ts";
import { itemAccess, type Item, notify, list, announce } from "./access.ts";
import {
  createMiniCode,
  createShareLink,
  invitationPage,
  sharePage,
} from "./wechat-code.ts";

export async function taskOwner(db: Db, task: string, user: string) {
  // A concurrent removal can commit while this request waits for the task.
  // Check membership in a fresh statement after acquiring the same lock.
  await db.query(
    "select id from tasks where id=$1 and not archived for update",
    [task],
  );
  const t = (
    await db.query(
      "select * from tasks where id=$1 and not archived and task_manager(tasks,$2)",
      [task, user],
    )
  ).rows[0];
  requireThat(t);
  return t;
}
export const targets = z
  .array(
    z.strictObject({
      actor: id.optional(),
      duty: z.enum(["annotator", "reviewer"]),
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
  await taskOwner(db, task, user);
  valid(!expires || Date.parse(expires) > Date.now());
  const invites = [];
  valid(Math.max(items.length, 1) * people.length <= 1000);
  for (const item of items.length ? [...new Set(items)].sort() : [null]) {
    const c = item ? await itemAccess(db, item, user) : null;
    valid(!c || c.task === task);
    for (const target of people) {
      if (target.kind && target.kind !== c?.question.metadata.kind) continue;

      requireThat(target.duty === "reviewer" || !c?.closed, 409, "CLOSED");
      const { actor, duty, restricted } = target;
      // A named invitation is reused on retries. A group link is reusable by
      // many recipients, while a restricted share binds one private activity,
      // so each explicit restricted share creates its own invitation.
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
// Only the creator and existing members can be assigned directly. Never accept
// a pending invitation (especially a restricted one) on somebody else's behalf.
export async function assignMember(
  db: Db,
  user: string,
  c: Item,
  actor: string,
  duty: Role,
) {
  requireThat(
    c.owner_id === actor ||
      (
        await db.query(
          "select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=$1 and b.actor=$2 and not b.revoked",
          [c.task, actor],
        )
      ).rowCount,
  );
  let invite = (
    await db.query<Invite>(
      "select i.* from invitations i join acceptances b on b.invitation=i.id where i.task=$1 and i.duty=$2 and i.item is null and b.actor=$3 and not b.revoked order by b.accepted limit 1",
      [c.task, duty, actor],
    )
  ).rows[0];
  if (!invite) {
    const key = uid();
    invite = (
      await db.query<Invite>(
        "insert into invitations(id,task,actor,sender,duty,restricted,expires,revoked) values($1,$2,$3,$4,$5,false,now(),true) returning *",
        [key, c.task, actor, user, duty],
      )
    ).rows[0]!;
    await db.query("insert into acceptances(invitation,actor) values($1,$2)", [
      key,
      actor,
    ]);
  }
  return allocate(db, c, [{ actor, invite }]);
}

async function teachingStaff(db: Db, task: string, actor: string) {
  return Boolean(
    (
      await db.query(
        `select 1 from tasks where id=$1 and (
           task_manager(tasks,$2)
           or exists(select 1 from task_reviewers where task=$1 and actor=$2))`,
        [task, actor],
      )
    ).rowCount,
  );
}

// A task-level student invitation in a teaching task grants newly accepted
// students every current exercise, without copying into their personal
// library. Item-specific (targeted) invitations only allocate their item.
export async function allocateTeachingTaskWide(
  db: Db,
  task: string,
  actor: string,
  invite: Invite,
) {
  if (await teachingStaff(db, task, actor)) return;
  const items = await db.query<{ id: string }>(
    "select id from cases where task=$1 order by id",
    [task],
  );
  for (const { id } of items.rows) {
    const c = await itemAccess(db, id, actor);
    await allocate(db, c, [{ actor, invite }]);
  }
}

// Exercises added later follow task-wide student membership. Targeted
// (item-specific) invitees and teaching staff do not receive them implicitly.
export async function allocateTeachingNewItem(
  db: Db,
  task: string,
  item: string,
) {
  const students = await db.query<Invite & { recipient: string }>(
    `select distinct on (b.actor) i.id,i.task,i.sender,i.duty,i.initial_copy,b.actor recipient
     from acceptances b join invitations i on i.id=b.invitation
     where i.task=$1 and i.item is null and i.duty='annotator'
       and not b.revoked and not i.revoked
       and b.actor<>(select owner_id from tasks where id=$1)
       and not exists(select 1 from task_managers m where m.task=$1 and m.actor=b.actor)
       and not exists(select 1 from task_reviewers r where r.task=$1 and r.actor=b.actor)
     order by b.actor,b.accepted`,
    [task],
  );
  for (const row of students.rows) {
    const c = await itemAccess(db, item, row.recipient);
    await allocate(db, c, [
      { actor: row.recipient, invite: row as unknown as Invite },
    ]);
  }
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
      "select 1 from tasks t where id=$1 and (deadline is null or deadline>clock_timestamp()) and (not exists(select from cases where task=t.id) or exists(select from cases where task=t.id and not closed and (deadline is null or deadline>clock_timestamp())))",
      [task],
    )
  ).rowCount;
}

async function activeOpenInvitation(
  db: Db,
  task: string,
  duty: Role,
): Promise<{ id: string; expires: Date } | undefined> {
  return (
    await db.query<{ id: string; expires: Date }>(
      `select id,expires from invitations
       where task=$1 and item is null and actor is null and duty=$2
         and not restricted and not revoked and activated_at is not null
         and expires>clock_timestamp()
       order by expires desc,id limit 1`,
      [task, duty],
    )
  ).rows[0];
}

async function pendingOpenInvitation(
  db: Db,
  task: string,
  duty: Role,
): Promise<{ id: string; expires: Date } | undefined> {
  return (
    await db.query<{ id: string; expires: Date }>(
      `select id,expires from invitations
       where task=$1 and item is null and actor is null and duty=$2
         and not restricted and revoked and activated_at is null
         and expires>clock_timestamp()
       order by id desc limit 1`,
      [task, duty],
    )
  ).rows[0];
}

// Prepare the id a share link will point at without granting any access yet.
// The row stays revoked until the link is actually issued.
async function prepareOpenInvitation(
  db: Db,
  task: string,
  user: string,
  duty: Role,
) {
  const existing = await activeOpenInvitation(db, task, duty);
  if (existing) return { invitation: existing, pending: false };
  const pending = await pendingOpenInvitation(db, task, duty);
  if (pending) return { invitation: pending, pending: true };
  const id = uid();
  const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  await db.query(
    `insert into invitations(id,task,item,actor,sender,duty,restricted,revoked,expires,activated_at)
     values($1,$2,null,null,$3,$4,false,true,$5,null)`,
    [id, task, user, duty, expires],
  );
  return { invitation: { id, expires }, pending: true };
}

async function activateOpenInvitation(
  db: Db,
  invitationId: string,
  expiresAt: Date,
): Promise<{ id: string; expires: Date } | null> {
  const row = (
    await db.query<{
      id: string;
      revoked: boolean;
      activated_at: Date | null;
      expires: Date;
    }>(
      "select id,revoked,activated_at,expires from invitations where id=$1 for update",
      [invitationId],
    )
  ).rows[0];
  if (!row) return null;
  if (row.activated_at === null) {
    if (!row.revoked || row.expires.getTime() <= Date.now()) return null;
    const activated = (
      await db.query<{ id: string; expires: Date }>(
        `update invitations
         set revoked=false, activated_at=clock_timestamp(), expires=$2
         where id=$1 and activated_at is null and revoked
           and expires>clock_timestamp()
         returning id,expires`,
        [invitationId, expiresAt],
      )
    ).rows[0];
    return activated ?? null;
  }
  if (row.revoked || row.expires.getTime() <= Date.now()) return null;
  return { id: row.id, expires: row.expires };
}

async function invitationForShare(db: Db, invitationId: string) {
  const row = (
    await db.query<{
      id: string;
      revoked: boolean;
      activated_at: Date | null;
      expires: Date;
    }>(
      "select id,revoked,activated_at,expires from invitations where id=$1 for update",
      [invitationId],
    )
  ).rows[0];
  if (!row) return null;
  const active =
    row.activated_at !== null &&
    !row.revoked &&
    row.expires.getTime() > Date.now();
  return { ...row, active };
}

// Only explicit open-sharing actions call this. Loading the creator QR or
// listing shareable invitations never creates an open invitation.
async function ensureOpenInvitation(
  db: Db,
  task: string,
  user: string,
  duty: Role,
) {
  await taskOwner(db, task, user);
  requireThat(!(await taskClosed(db, task)), 409, "CLOSED");
  const existing = await activeOpenInvitation(db, task, duty);
  if (existing) return existing;
  const pending = await pendingOpenInvitation(db, task, duty);
  if (pending) {
    const activated = await activateOpenInvitation(
      db,
      pending.id,
      new Date(Date.now() + 7 * 24 * 3600 * 1000),
    );
    if (activated) return activated;
    const raced = await activeOpenInvitation(db, task, duty);
    if (raced) return raced;
  }
  const [created] = await distribute(
    db,
    task,
    user,
    [],
    [{ duty, restricted: false }],
  );
  return (
    await db.query<{ id: string; expires: Date }>(
      "select id,expires from invitations where id=$1",
      [created!.id],
    )
  ).rows[0]!;
}

async function cleanupSharePreparation(
  db: Db,
  scene: string,
  invitationId?: string,
) {
  await db.query("delete from share_codes where scene=$1", [scene]);
  if (invitationId)
    await db.query(
      `delete from invitations
       where id=$1 and activated_at is null
         and not exists (select 1 from share_codes where invitation=$1)`,
      [invitationId],
    );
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
      `select i.*,t.deadline,t.title,t.owner_id,t.teaching,p.display inviter,o.display creator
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
    else if (i.teaching && i.duty === "annotator")
      await allocateTeachingTaskWide(db, i.task, user, i);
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
    deadline: i.deadline?.toISOString() ?? null,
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
  post(
    "/tasks/:task/share-code",
    "taskShareCode",
    z.strictObject({ open: z.boolean().default(false) }),
    async ({ db, user, params }, b) => {
      const task = await taskOwner(db, params.task!, user);
      const duty: Role = "annotator";
      let invitation: { id: string; expires: Date } | null = null;
      let pendingInvitation = false;
      if (b.open) {
        requireThat(!(await taskClosed(db, task.id)), 409, "CLOSED");
        const prepared = await prepareOpenInvitation(db, task.id, user, duty);
        invitation = prepared.invitation;
        pendingInvitation = prepared.pending;
      }
      const scene = uid().replaceAll("-", "").slice(0, 24);
      const expiry = new Date(Date.now() + 7 * 24 * 3600 * 1000);
      const expiresAt =
        invitation && !pendingInvitation ? invitation.expires : expiry;
      await db.query(
        "insert into share_codes(scene,task,invitation,actor,expires,open_invitation) values($1,$2,$3,$4,$5,$6)",
        [
          scene,
          task.id,
          invitation?.id ?? null,
          user,
          new Date(expiresAt),
          Boolean(invitation),
        ],
      );
      const cleanup = async (fresh: Db) => {
        await fresh.query("select id from tasks where id=$1 for update", [
          task.id,
        ]);
        await cleanupSharePreparation(fresh, scene, invitation?.id);
      };
      return new OutsideTransaction(
        user,
        async () => {
          const [qrImage, link] = await Promise.all([
            createMiniCode(scene, sharePage),
            invitation
              ? createShareLink(
                  invitationPage,
                  `id=${encodeURIComponent(invitation.id)}`,
                )
              : Promise.resolve(null),
          ]);
          return { qrImage, link };
        },
        async (fresh, result) => {
          const locked = (
            await fresh.query<{
              id: string;
              owner_id: string;
              manager: boolean;
              archived: boolean;
            }>(
              "select id,owner_id,task_manager(tasks,$2) manager,archived from tasks where id=$1 for update",
              [task.id, user],
            )
          ).rows[0];
          const permitted = Boolean(
            locked && !locked.archived && locked.manager,
          );
          if (!permitted) {
            await cleanupSharePreparation(fresh, scene, invitation?.id);
            return new Failure(403, "FORBIDDEN");
          }
          if (b.open && (await taskClosed(fresh, task.id))) {
            await cleanupSharePreparation(fresh, scene, invitation?.id);
            return new Failure(409, "CLOSED");
          }
          if (result.link) {
            if (b.open && invitation) {
              const active = await activateOpenInvitation(
                fresh,
                invitation.id,
                expiry,
              );
              if (!active) {
                await cleanupSharePreparation(fresh, scene, invitation.id);
                return new Failure(410, "UNAVAILABLE");
              }
              await fresh.query(
                "update share_codes set expires=$2 where scene=$1",
                [scene, active.expires],
              );
              return {
                task: task.id,
                invitation: active.id,
                scene,
                qrImage: result.qrImage,
                link: result.link,
                expiresAt: active.expires.toISOString(),
              };
            }
            return {
              task: task.id,
              invitation: null,
              scene,
              qrImage: result.qrImage,
              link: result.link,
              expiresAt: expiry.toISOString(),
            };
          }
          if (b.open && invitation) {
            const state = await invitationForShare(fresh, invitation.id);
            if (!state?.active) {
              // A tentative invitation only lives when its link was issued or
              // another request still owns a reference to it.
              await cleanupSharePreparation(fresh, scene, invitation.id);
              if (!result.qrImage)
                return new Failure(503, "PROVIDER_UNAVAILABLE");
              await fresh.query(
                "insert into share_codes(scene,task,invitation,actor,expires,open_invitation) values($1,$2,null,$3,$4,false)",
                [scene, task.id, user, expiry],
              );
              return {
                task: task.id,
                invitation: null,
                scene,
                qrImage: result.qrImage,
                link: null,
                expiresAt: expiry.toISOString(),
              };
            }
            if (!result.qrImage) {
              await fresh.query("delete from share_codes where scene=$1", [
                scene,
              ]);
              return new Failure(503, "PROVIDER_UNAVAILABLE");
            }
            return {
              task: task.id,
              invitation: state.id,
              scene,
              qrImage: result.qrImage,
              link: null,
              expiresAt: state.expires.toISOString(),
            };
          }
          if (!result.qrImage) {
            await cleanupSharePreparation(fresh, scene, invitation?.id);
            return new Failure(503, "PROVIDER_UNAVAILABLE");
          }
          return {
            task: task.id,
            invitation: null,
            scene,
            qrImage: result.qrImage,
            link: null,
            expiresAt: expiry.toISOString(),
          };
        },
        cleanup,
      );
    },
  ),
  post(
    "/tasks/:task/open-invitation",
    "openInvitation",
    empty,
    async ({ db, user, params }) => {
      const task = await taskOwner(db, params.task!, user);
      const duty: Role = "annotator";
      const invitation = await ensureOpenInvitation(db, task.id, user, duty);
      return {
        id: invitation.id,
        task: task.id,
        item: null,
        actor: null,
        role: duty,
        restricted: false,
        expiresAt: invitation.expires.toISOString(),
      };
    },
  ),
  get("/shares/:scene", "resolveShare", async ({ db, user, params }) => {
    const row = (
      await db.query<{
        task: string;
        invitation: string | null;
        expires: Date;
      }>(
        "select s.task,s.invitation,s.expires from share_codes s join tasks t on t.id=s.task where s.scene=$1 and not t.archived and s.expires>clock_timestamp()",
        [params.scene],
      )
    ).rows[0];
    requireThat(row, 410, "UNAVAILABLE");
    const task = await taskOwner(db, row.task, user);
    return {
      task: row.task,
      title: task.title as string,
      invitation: row.invitation,
      expiresAt: new Date(row.expires).toISOString(),
    };
  }),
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
         and (i.duty='reviewer' or not exists(select from cases where task=i.task) or exists (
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
          `select i.id invitation,b.actor,p.display,p.avatar,exists(select from task_reviewers r where r.task=i.task and r.actor=b.actor) as "taskReviewer",i.duty role, array(select al.copy from allocations al join assignments a on a.id=al.copy where al.invitation=i.id and al.actor=b.actor and a.active order by al.copy) assignments
 from acceptances b join invitations i on i.id=b.invitation join people p on p.id=b.actor where i.task=$1 and not b.revoked order by b.accepted`,
          [p.task],
        )
      ).rows;
    },
  ),
  post(
    "/tasks/:task/annotators",
    "assignAnnotators",
    z.strictObject({
      actors: z.array(id).min(1).max(100),
      items: z.array(id).min(1).max(100),
    }),
    async ({ db, user, params: p }, b) => {
      await taskOwner(db, p.task!, user);
      valid(b.items.length * b.actors.length <= 1000);
      for (const id of [...new Set(b.items)].sort()) {
        const c = await itemAccess(db, id, user);
        requireThat(c.task === p.task);
        if (c.closed) continue;
        for (const actor of new Set(b.actors))
          await assignMember(db, user, c, actor, "annotator");
      }
      return { ok: true };
    },
  ),
  post(
    "/tasks/:task/allocations/balanced",
    "balancedAllocation",
    z.strictObject({
      actors: z.array(id).min(1).max(100),
      items: z.array(id).min(1).max(500),
      perItem: z.int().min(1).max(50),
    }),
    async ({ db, user, params: p }, b) => {
      await taskOwner(db, p.task!, user);
      const itemIds = [...new Set(b.items)].sort();
      const eligible: Item[] = [];
      const skippedClosed: string[] = [];
      for (const item of itemIds) {
        const c = await itemAccess(db, item, user);
        requireThat(c.task === p.task);
        if (c.closed || c.current_final) skippedClosed.push(item);
        else eligible.push(c);
      }
      valid(eligible.length > 0, "所选文书均已关闭，无法追加标注人员");
      const allowed = new Set(
        (
          await db.query<{ actor: string }>(
            `select p.id actor from people p where p.id=any($1::text[]) and (
               p.id=(select owner_id from tasks where id=$2)
               or exists(select 1 from acceptances b join invitations i on i.id=b.invitation
                 where i.task=$2 and b.actor=p.id and not b.revoked))`,
            [b.actors, p.task],
          )
        ).rows.map((row) => row.actor),
      );
      valid(
        b.actors.every((actor) => allowed.has(actor)),
        "所选人员尚未加入任务",
      );
      const existingRows = await db.query<{ item: string; actor: string }>(
        `select item,actor from assignments
         where item=any($1::text[]) and active and duty='annotator' order by item,actor`,
        [eligible.map((c) => c.id)],
      );
      const existing = new Map<string, string[]>();
      for (const row of existingRows.rows) {
        const list = existing.get(row.item) ?? [];
        list.push(row.actor);
        existing.set(row.item, list);
      }
      const loads: Record<string, number> = {};
      for (const row of (
        await db.query<{ actor: string; n: number }>(
          `select a.actor,count(distinct a.item)::int n
           from assignments a join cases c on c.id=a.item
           where c.task=$1 and a.active and a.duty='annotator' and a.actor=any($2::text[])
           group by a.actor`,
          [p.task, b.actors],
        )
      ).rows)
        loads[row.actor] = row.n;
      let plan: BalancedAllocationPlan;
      try {
        plan = planBalancedAllocation({
          actors: b.actors,
          items: eligible.map((c) => ({
            id: c.id,
            annotators: existing.get(c.id) ?? [],
          })),
          perItem: b.perItem,
          loads,
        });
      } catch (error) {
        if (error instanceof BalancedAllocationError)
          valid(false, error.message);
        throw error;
      }
      const byItem = new Map(eligible.map((c) => [c.id, c]));
      const created: { actor: string; item: string; copy: string }[] = [];
      for (const pair of plan.additions) {
        const rows = await assignMember(
          db,
          user,
          byItem.get(pair.item)!,
          pair.actor,
          "annotator",
        );
        for (const row of rows ?? [])
          created.push({
            actor: row.actor ?? pair.actor,
            item: pair.item,
            copy: row.id,
          });
      }
      const skipped = [...skippedClosed, ...plan.skipped].sort();
      return {
        created,
        skipped: [...new Set(skipped)],
        counts: plan.counts,
      };
    },
  ),
  post(
    "/tasks/:task/roles",
    "assignMemberRole",
    z.strictObject({
      actor: id,
      item: id.optional(),
      duty: z.enum(["annotator", "reviewer"]),
      enabled: z.boolean(),
    }),
    async ({ db, user, params: p }, b) => {
      const t = await taskOwner(db, p.task!, user);
      if (!b.item) {
        valid(b.duty === "reviewer");
        requireThat(
          b.actor === t.owner_id ||
            (
              await db.query(
                "select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=$1 and b.actor=$2 and not b.revoked",
                [p.task, b.actor],
              )
            ).rowCount,
        );
        if (b.enabled)
          await db.query(
            "insert into task_reviewers values($1,$2) on conflict do nothing",
            [p.task, b.actor],
          );
        else
          await db.query(
            "delete from task_reviewers where task=$1 and actor=$2",
            [p.task, b.actor],
          );
        const items = await db.query(
          "select id from cases where task=$1 order by id for update",
          [p.task],
        );
        for (const { id } of items.rows) {
          if (b.enabled)
            await assignMember(
              db,
              user,
              await itemAccess(db, id, user),
              b.actor,
              "reviewer",
            );
          else
            await db.query(
              "update assignments set active=false where item=$1 and actor=$2 and duty='reviewer' and active",
              [id, b.actor],
            );
        }
        return { ok: true };
      }
      const c = await itemAccess(db, b.item, user);
      requireThat(c.task === p.task);
      if (b.enabled) await assignMember(db, user, c, b.actor, b.duty);
      else
        await db.query(
          "update assignments set active=false where item=$1 and actor=$2 and duty=$3 and active",
          [b.item, b.actor, b.duty],
        );
      return { ok: true };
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
