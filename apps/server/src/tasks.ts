import { z } from "zod";
import { isDeepStrictEqual as same } from "node:util";
import { id, title, post, get, versionId } from "./http.ts";
import { type Db, type Doc, requireThat, uid, valid, current } from "./db.ts";
import { library, revision, checkNotation } from "./documents.ts";
import {
  validate,
  question,
  documentInput,
  publishable,
} from "./validation.ts";
import { distribute, targets, taskOwner } from "./invitations.ts";
import { itemAccess, announce, owned, progress } from "./access.ts";
import { autoFinalize } from "./autofinal.ts";
export const policy = z.strictObject({
  feedback: z.enum(["live", "submitted", "manual"]).default("submitted"),
  record: z.boolean().default(true),
});
export const from = z.union([
  z.strictObject({ document: documentInput }),
  z.strictObject({ library: id, version: versionId }),
  z.strictObject({ assignment: id, version: versionId }),
  z.strictObject({ decision: id, item: id }),
]);
const material = z.strictObject({
  from,
});
export async function resolve(
  db: Db,
  user: string,
  f: z.infer<typeof from>,
): Promise<Doc> {
  if ("document" in f) {
    validate(f.document);
    return f.document;
  }
  if ("library" in f) {
    await library(db, user, f.library);
    return revision(db, f.library, f.version);
  }
  if ("assignment" in f) {
    await owned(db, user, f.assignment);
    return revision(db, f.assignment, f.version);
  }
  await itemAccess(db, f.item, user, true);
  const d = (
    await db.query("select result from decisions where item=$1 and id=$2", [
      f.item,
      f.decision,
    ])
  ).rows[0];
  requireThat(d);
  return d.result;
}
async function addItem(
  db: Db,
  task: string,
  user: string,
  b: z.infer<typeof material>,
  d: Doc,
  teaching?: z.infer<typeof policy>,
) {
  const t = await taskOwner(db, task, user);
  if (t.owner_id !== user)
    requireThat(
      (
        await db.query(
          "select 1 from delegations where actor=$1 and owner_id=$2 and upload and create_task for share",
          [user, t.owner_id],
        )
      ).rowCount,
    );
  await checkNotation(db, d.notation);
  valid(same(t.notation, d.notation), "notation");
  if (t.teaching) {
    requireThat(t.teacher === user);
    valid(d.annotations.length > 0, "answer.annotations");
    publishable(d);
  }
  const deadline = t.deadline;
  const item = uid(),
    origin = "document" in b.from ? { upload: true } : b.from;
  const clean = question(d);
  // Teaching copies are independent clean documents with their own identity;
  // the reference version stays in the teaching extension only.
  if (t.teaching) clean.documentId = uid();
  await db.query(
    "insert into cases(id,task,question,stage,deadline,origin) values($1,$2,$3,$4,$5,$6)",
    [
      item,
      task,
      clean,
      t.workflow ? "cut" : "annotation",
      deadline ?? null,
      origin,
    ],
  );
  if (t.teaching) {
    const settings =
      teaching ??
      (
        await db.query(
          "select l.policy from lessons l join cases c on c.id=l.item where c.task=$1 order by c.id limit 1",
          [task],
        )
      ).rows[0].policy;
    // The annotated version selected by the teacher is the reference; students
    // receive only a clean copy of the same source and notation.
    await db.query("insert into lessons(item,answer,policy) values($1,$2,$3)", [
      item,
      d,
      settings,
    ]);
    await db.query(
      "insert into lesson_policy_history(item,changed,feedback,record) values($1,clock_timestamp(),$2,$3)",
      [item, settings.feedback, settings.record],
    );
  }
  return item;
}

const publishInput = z.strictObject({
  title,
  onBehalfOf: id.optional(),
  workflow: z.boolean().default(false),
  teaching: policy.optional(),
  deadline: z.iso.datetime().optional(),
  materials: z.array(material).min(1).max(100),
  targets: targets.optional(),
});
type PublishInput = z.output<typeof publishInput>;

export async function publishTask(db: Db, user: string, b: PublishInput) {
  if (b.onBehalfOf) {
    requireThat(!b.teaching);
    const grant = (
      await db.query(
        "select * from delegations where owner_id=$1 and actor=$2 for share",
        [b.onBehalfOf, user],
      )
    ).rows[0];
    requireThat(grant?.create_task && grant.upload);
  }
  if (b.deadline) valid(Date.parse(b.deadline) > Date.now(), "deadline");
  const task = uid(),
    items: string[] = [];
  for (const m of b.materials) {
    const d = await resolve(db, user, m.from);
    if (!items.length)
      await db.query(
        "insert into tasks(id,title,owner_id,delegate,workflow,teaching,notation,teacher,deadline) values($1,$2,$3,$4,$5,$6,$7,case when $6 then $3 else null end,$8)",
        [
          task,
          b.title,
          b.onBehalfOf ?? user,
          b.onBehalfOf ? user : null,
          b.workflow,
          !!b.teaching,
          d.notation,
          b.deadline ?? null,
        ],
      );
    items.push(await addItem(db, task, user, m, d, b.teaching));
  }
  return {
    id: task,
    items,
    invitations: b.targets
      ? await distribute(db, task, user, items, b.targets)
      : [],
  };
}
export const tasks = [
  post(
    "/delegations",
    "delegate",
    z.strictObject({
      actor: id,
      createTask: z.boolean(),
      upload: z.boolean(),
      labels: z.boolean(),
    }),
    async ({ db, user }, b) => {
      valid(b.actor !== user);
      await db.query(
        "insert into delegations values($1,$2,$3,$4,$5) on conflict(owner_id,actor) do update set create_task=excluded.create_task,upload=excluded.upload,labels=excluded.labels",
        [user, b.actor, b.createTask, b.upload, b.labels],
      );
      if (!b.createTask)
        await db.query(
          "update tasks set delegate=null where owner_id=$1 and delegate=$2",
          [user, b.actor],
        );
      return { ok: true };
    },
  ),
  post("/tasks", "publishTask", publishInput, ({ db, user }, b) =>
    publishTask(db, user, b),
  ),
  post(
    "/tasks/:task/items",
    "addTaskItem",
    material,
    async ({ db, user, params: p }, b) => ({
      id: await addItem(db, p.task!, user, b, await resolve(db, user, b.from)),
    }),
  ),
  post(
    "/tasks/:task/invitations",
    "allocate",
    z.strictObject({
      items: z.array(id).max(100).default([]),
      targets,
      expires: z.iso.datetime().optional(),
    }),
    ({ db, user, params: p }, b) =>
      distribute(db, p.task!, user, b.items, b.targets, b.expires),
  ),
  get(
    "/tasks",
    "myTasks",
    async ({ db, user }) =>
      (
        await db.query(
          `select t.id,t.title,t.owner_id as "creatorId",p.display creator,t.owner_id=$1 as created,t.teaching,t.workflow,
 exists(select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=t.id and b.actor=$1 and not b.revoked) participating,
 (t.owner_id=$1 or coalesce(t.delegate=$1,false)) as "canManage"
 from tasks t join people p on p.id=t.owner_id where not t.archived and (t.owner_id=$1 or t.delegate=$1 or t.teacher=$1 or exists(select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=t.id and b.actor=$1 and not b.revoked))`,
          [user],
        )
      ).rows,
  ),
  get(
    "/tasks/:task/progress",
    "taskProgress",
    async ({ db, user, params: p }) => {
      await taskOwner(db, p.task!, user);
      return progress(db, user, p.task!);
    },
  ),
  get(
    "/invitations",
    "pendingInvitations",
    async ({ db, user }) =>
      (
        await db.query(
          `select i.id,i.item,i.task,t.title,t.owner_id as "creatorId",p.display inviter,
            i.duty role,i.restricted,i.expires as "expiresAt"
           from invitations i join tasks t on t.id=i.task join people p on p.id=i.sender
           where not t.archived and i.actor=$1 and not i.revoked and i.expires>now()
             and not exists(select from acceptances b where b.invitation=i.id and b.actor=$1)
           order by i.expires,i.id`,
          [user],
        )
      ).rows,
  ),
  post(
    "/tasks/:task/participants/:actor/revoke",
    "removeParticipant",
    z.strictObject({}),
    async ({ db, user, params: p }) => {
      await taskOwner(db, p.task!, user);
      // Lock invitations before cases, in the same order as acceptance.
      await db.query(
        "select id from invitations where task=$1 order by id for update",
        [p.task],
      );
      await db.query(
        "select id from cases where task=$1 order by id for update",
        [p.task],
      );
      await db.query(
        "update invitations set revoked=true where task=$1 and actor=$2",
        [p.task, p.actor],
      );
      await db.query(
        "insert into acceptances(invitation,actor,revoked) select id,$2,true from invitations where task=$1 and (actor is null or actor=$2) on conflict(invitation,actor) do update set revoked=true",
        [p.task, p.actor],
      );
      await db.query(
        "update assignments set active=false where actor=$2 and item in(select id from cases where task=$1)",
        [p.task, p.actor],
      );
      return { ok: true };
    },
  ),
  post(
    "/items/:item/revoke",
    "revokeAccess",
    z.strictObject({ actor: id }),
    async ({ db, user, params: p }, b) => {
      await db.query(
        "select id from invitations where item=$1 order by id for update",
        [p.item],
      );
      const c = await itemAccess(db, p.item!, user, "schedule");
      await db.query(
        "update invitations set revoked=true where item=$1 and actor=$2",
        [c.id, b.actor],
      );
      await db.query(
        "update assignments set active=false where item=$1 and actor=$2",
        [c.id, b.actor],
      );
      await db.query(
        "insert into acceptances(invitation,actor,revoked) select id,$1,true from invitations where item=$2 and (actor is null or actor=$1) on conflict(invitation,actor) do update set revoked=true",
        [b.actor, c.id],
      );
      return { ok: true };
    },
  ),
  post(
    "/items/:item/schedule",
    "changeSchedule",
    z.strictObject({
      epoch: z.int().min(0),
      action: z.enum(["close", "reopen", "reschedule"]),
      deadline: z.iso.datetime().nullable().optional(),
    }),
    async ({ db, user, params: p }, b) => {
      if (b.action !== "close") {
        const lock = await db.query(
          "select id from tasks where id=(select task from cases where id=$1) and not archived and (owner_id=$2 or delegate=$2) for no key update",
          [p.item, user],
        );
        requireThat(lock.rowCount);
      }
      const c = await itemAccess(db, p.item!, user, "schedule");
      if (
        b.action === "close" &&
        c.closed &&
        c.epoch === b.epoch + 1 &&
        c.last_close === b.epoch
      )
        return { epoch: c.epoch };
      current(c.epoch === b.epoch);
      if (b.action === "reschedule")
        valid(!c.closed && b.deadline !== undefined);
      if (b.deadline) valid(Date.parse(b.deadline) > Date.now());
      if (b.action === "close" && c.closed) return { epoch: c.epoch };
      // The item identifies the editor's observed epoch. A date change
      // invalidates every sibling epoch, including reminders and stale edits.
      const expired = c.deadline && c.deadline.getTime() <= Date.now();
      const next =
        b.action === "close"
          ? c.deadline
          : b.deadline !== undefined
            ? b.deadline
            : expired
              ? null
              : c.deadline;
      if (
        b.action === "reschedule" ||
        (b.action === "reopen" && (expired || b.deadline !== undefined))
      ) {
        const siblings = await db.query(
          "select id from cases where task=$1 and id<>$2 order by id for update",
          [c.task, c.id],
        );
        for (const row of siblings.rows) {
          const sibling = await itemAccess(db, row.id, user, "schedule");
          await db.query(
            "update cases set deadline=$1,epoch=epoch+1 where id=$2",
            [next, row.id],
          );
          if (!sibling.closed) await announce(db, sibling, "reschedule");
        }
        await db.query("update tasks set deadline=$1 where id=$2", [
          next,
          c.task,
        ]);
      }
      await db.query(
        "update cases set epoch=epoch+1,closed=$2,deadline=$3,last_close=case when $2 then epoch end where id=$1",
        [c.id, b.action === "close", next],
      );
      await announce(db, c, b.action);
      if (b.action === "close") await autoFinalize(db, c.id);
      return { epoch: c.epoch + 1 };
    },
  ),
];
