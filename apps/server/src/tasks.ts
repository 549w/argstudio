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
import { itemAccess, owned, progress } from "./access.ts";
import { lessonProgress } from "./lessonProgress.ts";
import { withdrawUnstartedTeachingWork } from "./assignments.ts";
import { autoFinalize } from "./autofinal.ts";
import {
  notifyTaskClosed,
  notifyTaskSchedule,
  syncDueNotices,
  syncReviewReady,
} from "./noticeModel.ts";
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
  const expired = deadline ? new Date(deadline).getTime() <= Date.now() : false;
  const closed = Boolean(t.submission_closed || expired);
  const item = uid(),
    origin = "document" in b.from ? { upload: true } : b.from;
  const clean = question(d);
  // Teaching copies are independent clean documents with their own identity;
  // the reference version stays in the teaching extension only.
  if (t.teaching) clean.documentId = uid();
  await db.query(
    "insert into cases(id,task,question,stage,deadline,origin,closed) values($1,$2,$3,$4,$5,$6,$7)",
    [
      item,
      task,
      clean,
      t.workflow ? "cut" : "annotation",
      deadline ?? null,
      origin,
      closed,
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
  if (t.teaching) await allocateTeachingNewItem(db, task, item, user);
  return item;
}

export async function ensureRemovableParticipant(
  db: Db,
  task: { id: string; owner_id: string },
  user: string,
  actor: string,
) {
  requireThat(actor !== task.owner_id);
  const targetManager = (
    await db.query("select 1 from task_managers where task=$1 and actor=$2", [
      task.id,
      actor,
    ])
  ).rowCount;
  if (targetManager) requireThat(task.owner_id === user);
}

export async function removeParticipant(
  db: Db,
  user: string,
  task: string,
  actor: string,
) {
  const t = await taskOwner(db, task, user);
  await ensureRemovableParticipant(db, t, user, actor);
  await db.query("delete from task_managers where task=$1 and actor=$2", [
    task,
    actor,
  ]);
  await db.query("delete from task_reviewers where task=$1 and actor=$2", [
    task,
    actor,
  ]);
  // Lock invitations before cases, in the same order as acceptance.
  await db.query(
    "select id from invitations where task=$1 order by id for update",
    [task],
  );
  await db.query("select id from cases where task=$1 order by id for update", [
    task,
  ]);
  await db.query(
    "update invitations set revoked=true where task=$1 and actor=$2",
    [task, actor],
  );
  await db.query(
    "insert into acceptances(invitation,actor,revoked) select id,$2,true from invitations where task=$1 and (actor is null or actor=$2) on conflict(invitation,actor) do update set revoked=true",
    [task, actor],
  );
  await db.query(
    "update assignments set active=false where actor=$2 and item in(select id from cases where task=$1)",
    [task, actor],
  );
  await syncReviewReady(db, task);
  await syncDueNotices(db, task);
  return { ok: true };
}

const publishInput = z.strictObject({
  title,

  creatorReviews: z.boolean().optional(),
  workflow: z.boolean().default(false),
  teaching: policy.optional(),
  targeted: z.boolean().default(false),
  deadline: z.iso.datetime().optional(),
  materials: z.array(material).max(100).default([]),
  targets: targets.optional(),
});
type PublishInput = z.output<typeof publishInput>;

export async function publishTask(db: Db, user: string, b: PublishInput) {
  valid(!b.targeted || Boolean(b.teaching), "targeted");
  if (b.deadline) valid(Date.parse(b.deadline) > Date.now(), "deadline");
  const task = uid(),
    items: string[] = [];
  await db.query(
    "insert into tasks(id,title,owner_id,workflow,teaching,notation,teacher,deadline,lesson_defaults,creator_reviews,targeted) values($1,$2,$3,$4,$5,null,case when $5 then $3 else null end,$6,$7,$8,$9)",
    [
      task,
      b.title,
      user,
      b.workflow,
      !!b.teaching,
      b.deadline ?? null,
      b.teaching ?? null,
      !!b.creatorReviews,
      !!b.targeted,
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

type ScheduleTask = {
  id: string;
  owner_id: string;
  workflow: boolean;
  teaching: boolean;
  targeted: boolean;
  deadline: Date | null;
  submission_closed: boolean;
  schedule_epoch: number;
  manager?: boolean;
};

export type TaskCapabilities = {
  isCreator: boolean;
  manage: boolean;
  manageManagers: boolean;
  invite: boolean;
  addDocuments: boolean;
  allocate: boolean;
  manageReviewers: boolean;
  manageSchedule: boolean;
  manageSubmissions: boolean;
  removeParticipants: boolean;
  review: boolean;
};

export async function capabilitiesFor(
  db: Db,
  task: Pick<ScheduleTask, "id" | "owner_id" | "manager">,
  user: string,
): Promise<TaskCapabilities> {
  const isCreator = task.owner_id === user;
  const manage = isCreator || Boolean(task.manager);
  const review = Boolean(
    (
      await db.query(
        "select 1 from task_reviewers where task=$1 and actor=$2",
        [task.id, user],
      )
    ).rowCount,
  );
  return {
    isCreator,
    manage,
    manageManagers: isCreator,
    invite: manage,
    addDocuments: manage,
    allocate: manage,
    manageReviewers: manage,
    manageSchedule: manage,
    manageSubmissions: manage,
    removeParticipants: manage,
    review,
  };
}

async function scheduleState(db: Db, task: ScheduleTask) {
  const counts = (
    await db.query<{
      items: number;
      openItems: number;
      closedItems: number;
      finalizedItems: number;
      exportedItems: number;
    }>(
      `select count(*)::int items,
        count(*) filter (where not (c.closed or $2::boolean or (c.deadline is not null and c.deadline<=clock_timestamp())))::int "openItems",
        count(*) filter (where (c.closed or $2::boolean or (c.deadline is not null and c.deadline<=clock_timestamp())))::int "closedItems",
        count(*) filter (where c.current_final is not null)::int "finalizedItems",
        count(*) filter (where c.current_final is not null and c.exported_final=c.current_final)::int "exportedItems"
       from cases c where c.task=$1`,
      [task.id, task.submission_closed],
    )
  ).rows[0]!;
  const expired = Boolean(
    task.deadline && task.deadline.getTime() <= Date.now(),
  );
  return {
    taskId: task.id,
    deadline: task.deadline ? task.deadline.toISOString() : null,
    submissionClosed: task.submission_closed,
    expired,
    open: !task.submission_closed && !expired,
    epoch: task.schedule_epoch,
    counts,
  };
}

async function readableTaskSchedule(db: Db, task: string, user: string) {
  const row = (
    await db.query<ScheduleTask>(
      `select t.id,t.owner_id,t.workflow,t.teaching,t.targeted,t.deadline,t.submission_closed,t.schedule_epoch,
              task_manager(t,$2) manager
       from tasks t where t.id=$1 and not t.archived`,
      [task, user],
    )
  ).rows[0];
  requireThat(row);
  const participant = await db.query(
    "select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=$1 and b.actor=$2 and not b.revoked",
    [task, user],
  );
  requireThat(row.manager || participant.rowCount);
  return row;
}

type ScheduleAction = "reschedule" | "close" | "reopen";

async function mutateTaskSchedule(
  db: Db,
  user: string,
  task: string,
  action: ScheduleAction,
  deadline: string | null | undefined,
  expectedEpoch?: number,
) {
  const t = (await taskOwner(db, task, user)) as ScheduleTask;
  if (action === "close" && t.submission_closed) {
    return { state: await scheduleState(db, t), changed: false };
  }
  if (expectedEpoch !== undefined) current(t.schedule_epoch === expectedEpoch);
  if (action === "reschedule") valid(deadline !== undefined, "deadline");
  if (action === "close" && deadline !== undefined) valid(false, "deadline");
  if (deadline !== undefined && deadline !== null) {
    valid(Number.isFinite(Date.parse(deadline)), "deadline");
    valid(Date.parse(deadline) > Date.now(), "deadline");
  }
  const oldDeadline = t.deadline;
  let nextDeadline: Date | null;
  if (action === "reschedule") {
    nextDeadline = deadline ? new Date(deadline) : null;
  } else if (action === "reopen" && deadline !== undefined) {
    nextDeadline = deadline ? new Date(deadline) : null;
  } else if (
    action === "reopen" &&
    oldDeadline &&
    oldDeadline.getTime() <= Date.now()
  ) {
    nextDeadline = null;
  } else {
    nextDeadline = oldDeadline;
  }
  const nextClosed =
    action === "close"
      ? true
      : action === "reopen"
        ? false
        : t.submission_closed;
  const deadlineChanged =
    (oldDeadline?.getTime() ?? null) !== (nextDeadline?.getTime() ?? null);
  const stateChanged = nextClosed !== t.submission_closed || deadlineChanged;
  const nextEpoch = stateChanged ? t.schedule_epoch + 1 : t.schedule_epoch;
  const cases = (
    await db.query<{
      id: string;
      closed: boolean;
      epoch: number;
      current_final: string | null;
      deadline: Date | null;
      stage: string;
      teaching: boolean;
    }>(
      `select c.id,c.closed,c.epoch,c.current_final,c.deadline,c.stage,t.teaching
       from cases c join tasks t on t.id=c.task
       where c.task=$1 order by c.id for update of c`,
      [task],
    )
  ).rows;
  const expiredAfter = Boolean(
    nextDeadline && nextDeadline.getTime() <= Date.now(),
  );
  const newlyClosed: string[] = [];
  const taskClosedNow = nextClosed || expiredAfter;
  for (const c of cases) {
    const finalized = c.current_final !== null;
    const desiredClosed = finalized || taskClosedNow;
    const wasDeadline = c.deadline?.getTime() ?? null;
    const deadlineForCase = nextDeadline?.getTime() ?? null;
    if (finalized) {
      const bump =
        stateChanged && (action === "reopen" || action === "reschedule");
      if (deadlineForCase !== wasDeadline || bump) {
        await db.query(
          "update cases set deadline=$1,epoch=epoch+$2 where id=$3",
          [nextDeadline, bump ? 1 : 0, c.id],
        );
      }
      continue;
    }
    const caseDeadlineChanged = deadlineForCase !== wasDeadline;
    const closedChanged = desiredClosed !== c.closed;
    if (!closedChanged && !caseDeadlineChanged) continue;
    const epoch = c.epoch + 1;
    if (desiredClosed && !c.closed) newlyClosed.push(c.id);
    await db.query(
      `update cases set deadline=$2,closed=$3,epoch=$4,
         last_close=case when $3 and not closed then epoch else last_close end
       where id=$1`,
      [c.id, nextDeadline, desiredClosed, epoch],
    );
  }
  if (stateChanged) {
    await db.query(
      "update tasks set deadline=$2,submission_closed=$3,schedule_epoch=$4 where id=$1",
      [task, nextDeadline, nextClosed, nextEpoch],
    );
  }
  if (action === "close") {
    for (const c of cases) {
      if (c.current_final === null) {
        const fresh = await db.query<{ closed: boolean }>(
          "select closed from cases where id=$1",
          [c.id],
        );
        if (fresh.rows[0]?.closed) {
          const final = await autoFinalize(db, c.id);
          if (final) newlyClosed.push(c.id);
        }
      }
    }
  }
  if (!stateChanged && action !== "reschedule" && !newlyClosed.length) {
    return {
      state: await scheduleState(db, {
        ...t,
        deadline: nextDeadline,
        submission_closed: nextClosed,
        schedule_epoch: nextEpoch,
      }),
      changed: false,
    };
  }
  if (action === "close") {
    await notifyTaskClosed(db, task, user);
  } else if (action === "reopen") {
    await notifyTaskSchedule(db, { task, kind: "reopen", initiator: user });
  } else {
    await notifyTaskSchedule(db, {
      task,
      kind: "reschedule",
      initiator: user,
      deadline: nextDeadline,
    });
  }
  await syncReviewReady(db, task);
  await syncDueNotices(db, task);
  const updated = {
    ...t,
    deadline: nextDeadline,
    submission_closed: nextClosed,
    schedule_epoch: nextEpoch,
  };
  return {
    state: await scheduleState(db, updated),
    changed: true,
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
      requireThat(t.owner_id === user);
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
    "/tasks/:task/rename",
    "renameTask",
    z.strictObject({ title }),
    async ({ db, user, params: p }, b) => {
      await taskOwner(db, p.task!, user);
      await db.query("update tasks set title=$2 where id=$1", [
        p.task,
        b.title,
      ]);
      return { ok: true, title: b.title };
    },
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
      items: z.array(id).max(2000).default([]),
      targets,
      expires: z.iso.datetime().optional(),
    }),
    ({ db, user, params: p }, b) =>
      distribute(db, p.task!, user, b.items, b.targets, b.expires),
  ),
  get("/tasks", "myTasks", async ({ db, user }) => {
    const rows = (
      await db.query(
        `select t.id,t.title,t.owner_id as "creatorId",p.display creator,p.avatar as "creatorAvatar",t.owner_id=$1 as created,t.teaching,t.workflow,t.targeted,
 t.deadline,t.submission_closed as "submissionClosed",
 (t.deadline is not null and t.deadline<=clock_timestamp()) expired,
 exists(select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=t.id and b.actor=$1 and not b.revoked) participating,
 task_manager(t,$1) as "canManage",
 t.owner_id=$1 as "isCreator",
 exists(select 1 from task_reviewers r where r.task=t.id and r.actor=$1) as review
 from tasks t join people p on p.id=t.owner_id where not t.archived and (task_manager(t,$1) or exists(select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=t.id and b.actor=$1 and not b.revoked))`,
        [user],
      )
    ).rows;
    return rows.map((row) => {
      const isCreator = Boolean(row.isCreator);
      const manage = Boolean(row.canManage);
      return {
        ...row,
        deadline: row.deadline ? new Date(row.deadline).toISOString() : null,
        capabilities: {
          isCreator,
          manage,
          manageManagers: isCreator,
          invite: manage,
          addDocuments: manage,
          allocate: manage,
          manageReviewers: manage,
          manageSchedule: manage,
          manageSubmissions: manage,
          removeParticipants: manage,
          review: Boolean(row.review),
        },
      };
    });
  }),
  get(
    "/tasks/:task/schedule",
    "readTaskSchedule",
    async ({ db, user, params: p }) => {
      const row = await readableTaskSchedule(db, p.task!, user);
      return {
        ...(await scheduleState(db, row)),
        capabilities: await capabilitiesFor(db, row, user),
      };
    },
  ),
  post(
    "/tasks/:task/schedule",
    "setTaskSchedule",
    z.strictObject({
      expectedEpoch: z.int().min(0),
      action: z.enum(["close", "reopen", "reschedule"]),
      deadline: z.iso.datetime().nullable().optional(),
    }),
    async ({ db, user, params: p }, b) => {
      await mutateTaskSchedule(
        db,
        user,
        p.task!,
        b.action,
        b.deadline,
        b.expectedEpoch,
      );
      const row = await readableTaskSchedule(db, p.task!, user);
      return {
        ...(await scheduleState(db, row)),
        capabilities: await capabilitiesFor(db, row, user),
      };
    },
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
    async ({ db, user, params: p }) =>
      removeParticipant(db, user, p.task!, p.actor!),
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
      if (b.actor === c.owner_id) requireThat(user === c.owner_id);
      else {
        const targetManager = (
          await db.query(
            "select 1 from task_managers where task=$1 and actor=$2",
            [c.task, b.actor],
          )
        ).rowCount;
        if (targetManager) requireThat(c.owner_id === user);
      }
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
      await syncReviewReady(db, c.task);
      await syncDueNotices(db, c.task);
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
      if (b.action === "close") {
        if (c.closed && c.epoch === b.epoch + 1 && c.last_close === b.epoch)
          return { epoch: c.epoch };
        current(c.epoch === b.epoch);
        if (c.closed) return { epoch: c.epoch };
      } else {
        current(c.epoch === b.epoch);
        if (b.action === "reschedule")
          valid(!c.closed && b.deadline !== undefined);
      }
      await mutateTaskSchedule(
        db,
        user,
        c.task,
        b.action,
        b.deadline,
        undefined,
      );
      const fresh = await db.query<{ epoch: number }>(
        "select epoch from cases where id=$1",
        [c.id],
      );
      return { epoch: fresh.rows[0]!.epoch };
    },
  ),
  get(
    "/items/:item/document",
    "itemDocument",
    async ({ db, user, params: p }) => {
      const c = await itemAccess(db, p.item!, user);
      requireThat(c.owner_id === user || c.manager, 403, "FORBIDDEN");
      let final: {
        id: string;
        reason: string;
        created: string;
        result: Doc;
      } | null = null;
      if (c.current_final) {
        const row = (
          await db.query<{
            id: string;
            reason: string;
            created: Date;
            result: Doc;
          }>(
            "select id,reason,created,result from decisions where id=$1 and item=$2 and stage<>'cut'",
            [c.current_final, c.id],
          )
        ).rows[0];
        if (row)
          final = {
            id: row.id,
            reason: row.reason,
            created: row.created.toISOString(),
            result: row.result,
          };
      }
      return {
        itemId: c.id,
        taskId: c.task,
        taskTitle: c.title,
        stage: c.stage,
        closed: Boolean(c.closed),
        document: c.question as Doc,
        final,
      };
    },
  ),
];
