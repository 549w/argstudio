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
import {
  assignMember,
  allocateTeachingNewItem,
  distribute,
  targets,
  taskOwner,
} from "./invitations.ts";
import { itemAccess, announce, owned, progress } from "./access.ts";
import { lessonProgress } from "./lessonProgress.ts";
import { withdrawUnstartedTeachingWork } from "./assignments.ts";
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
  await checkNotation(db, d.notation);
  if (t.notation == null)
    await db.query("update tasks set notation=$2 where id=$1", [
      task,
      d.notation,
    ]);
  else valid(same(t.notation, d.notation), "notation");
  if (t.teaching) {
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
      t.lesson_defaults ??
      (
        await db.query(
          "select l.policy from lessons l join cases c on c.id=l.item where c.task=$1 order by c.id limit 1",
          [task],
        )
      ).rows[0]?.policy ??
      policy.parse({});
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
  for (const reviewer of (
    await db.query("select actor from task_reviewers where task=$1", [task])
  ).rows)
    await assignMember(
      db,
      user,
      await itemAccess(db, item, user),
      reviewer.actor,
      "reviewer",
    );
  if (t.teaching) await allocateTeachingNewItem(db, task, item);
  return item;
}

const publishInput = z.strictObject({
  title,

  creatorReviews: z.boolean().optional(),
  workflow: z.boolean().default(false),
  teaching: policy.optional(),
  deadline: z.iso.datetime().optional(),
  materials: z.array(material).max(100).default([]),
  targets: targets.optional(),
});
type PublishInput = z.output<typeof publishInput>;

export async function publishTask(db: Db, user: string, b: PublishInput) {
  if (b.deadline) valid(Date.parse(b.deadline) > Date.now(), "deadline");
  const task = uid(),
    items: string[] = [];
  await db.query(
    "insert into tasks(id,title,owner_id,workflow,teaching,notation,teacher,deadline,lesson_defaults,creator_reviews) values($1,$2,$3,$4,$5,null,case when $5 then $3 else null end,$6,$7,$8)",
    [
      task,
      b.title,
      user,
      b.workflow,
      !!b.teaching,
      b.deadline ?? null,
      b.teaching ?? null,
      !!b.creatorReviews,
    ],
  );
  if (b.creatorReviews)
    await db.query("insert into task_reviewers values($1,$2)", [task, user]);
  for (const m of b.materials) {
    const d = await resolve(db, user, m.from);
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
  get(
    "/tasks/:task/managers",
    "listManagers",
    async ({ db, user, params: p }) => {
      await taskOwner(db, p.task!, user);
      return (
        await db.query(
          'select p.id actor,p.display,p.avatar,exists(select from task_reviewers r where r.task=t.id and r.actor=p.id) as "taskReviewer", p.id=t.owner_id as creator from tasks t join people p on p.id=t.owner_id or exists(select from task_managers m where m.task=t.id and m.actor=p.id) where t.id=$1 order by creator desc,p.display',
          [p.task],
        )
      ).rows;
    },
  ),
  post(
    "/tasks/:task/managers",
    "setManager",
    z.strictObject({ actor: id, enabled: z.boolean() }),
    async ({ db, user, params: p }, b) => {
      const t = await taskOwner(db, p.task!, user);
      requireThat(b.actor !== t.owner_id);
      if (b.enabled) {
        requireThat(
          (
            await db.query(
              "select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=$1 and b.actor=$2 and not b.revoked",
              [p.task, b.actor],
            )
          ).rowCount,
        );
        await db.query(
          "insert into task_managers(task,actor) values($1,$2) on conflict do nothing",
          [p.task, b.actor],
        );
        if (t.teaching)
          await withdrawUnstartedTeachingWork(db, p.task!, b.actor);
      } else {
        requireThat(t.owner_id === user);
        await db.query("delete from task_managers where task=$1 and actor=$2", [
          p.task,
          b.actor,
        ]);
      }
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
          `select t.id,t.title,t.owner_id as "creatorId",p.display creator,p.avatar as "creatorAvatar",t.owner_id=$1 as created,t.teaching,t.workflow,
 exists(select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=t.id and b.actor=$1 and not b.revoked) participating,
 task_manager(t,$1) as "canManage"
 from tasks t join people p on p.id=t.owner_id where not t.archived and (task_manager(t,$1) or exists(select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=t.id and b.actor=$1 and not b.revoked))`,
          [user],
        )
      ).rows,
  ),
  get(
    "/tasks/:task/progress",
    "taskProgress",
    async ({ db, user, params: p }) => {
      const t = await taskOwner(db, p.task!, user);
      const rows = await progress(db, user, p.task!);
      if (!t.teaching) return rows;
      const lessons = await lessonProgress(db, p.task!);
      return rows.map((row) => ({
        ...row,
        lesson: lessons.get(row.id) ?? null,
      }));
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
      requireThat(
        !(
          await db.query(
            "select 1 from tasks where id=$1 and task_manager(tasks,$2)",
            [p.task, p.actor],
          )
        ).rowCount,
      );
      await db.query("delete from task_reviewers where task=$1 and actor=$2", [
        p.task,
        p.actor,
      ]);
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
      {
        const lock = await db.query(
          "select id from tasks where id=(select task from cases where id=$1) and not archived and task_manager(tasks,$2) for no key update",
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
      if (b.action !== "reschedule") {
        const siblings = await db.query(
          "select id from cases where task=$1 and id<>$2 order by id for update",
          [c.task, c.id],
        );
        for (const { id } of siblings.rows) {
          const other = await itemAccess(db, id, user, "schedule");
          const close = b.action === "close";
          if (other.closed === close || (!close && other.current_final))
            continue;
          await db.query(
            "update cases set epoch=epoch+1,closed=$2,last_close=case when $2 then epoch end where id=$1",
            [id, close],
          );
          await announce(db, other, b.action);
          if (close) await autoFinalize(db, id);
        }
      }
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
