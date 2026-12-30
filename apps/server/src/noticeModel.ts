import { reviewReadiness } from "@arg/domain";
import { type Db, uid } from "./db.ts";

type NoticeRow = {
  id: string;
  actor: string;
  task: string;
  kind: string;
  copy: string | null;
  invitation: string | null;
  initiator: string | null;
  count: number;
  group_key: string | null;
  data: Record<string, unknown>;
  seen: boolean;
  created: Date;
  updated: Date;
  resolved_at: Date | null;
  due_epoch: number | null;
  delivery: string;
};

async function lockTaskNotices(db: Db, task: string) {
  await db.query("select pg_advisory_xact_lock(hashtextextended($1,1))", [
    "notices:" + task,
  ]);
}

async function lockNoticeKey(db: Db, actor: string, key: string) {
  await db.query("select pg_advisory_xact_lock(hashtextextended($1,1))", [
    "notice:" + actor + ":" + key,
  ]);
}

async function findGrouped(
  db: Db,
  actor: string,
  key: string,
): Promise<NoticeRow | undefined> {
  return (
    await db.query<NoticeRow>(
      "select * from notices where actor=$1 and group_key=$2 for update",
      [actor, key],
    )
  ).rows[0];
}

async function insertNotice(
  db: Db,
  input: {
    actor: string;
    task: string;
    kind: string;
    copy?: string | null;
    invitation?: string | null;
    initiator?: string | null;
    count?: number;
    groupKey?: string | null;
    data?: Record<string, unknown>;
    dueEpoch?: number | null;
  },
) {
  const id = uid();
  await db.query(
    `insert into notices(id,actor,task,kind,copy,invitation,initiator,count,group_key,data,due_epoch,created,updated,seen,resolved_at)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp(),clock_timestamp(),false,null)`,
    [
      id,
      input.actor,
      input.task,
      input.kind,
      input.copy ?? null,
      input.invitation ?? null,
      input.initiator ?? null,
      input.count ?? 1,
      input.groupKey ?? null,
      JSON.stringify(input.data ?? {}),
      input.dueEpoch ?? null,
    ],
  );
  return id;
}

export async function notifyInvited(
  db: Db,
  input: {
    actor: string;
    task: string;
    invitation: string;
    initiator: string;
  },
) {
  if (input.actor === input.initiator) return;
  await insertNotice(db, {
    actor: input.actor,
    task: input.task,
    kind: "invited",
    invitation: input.invitation,
    initiator: input.initiator,
  });
}

// New annotation work. One notification per recipient for the whole batch;
// repeated batches while unread accumulate the count and keep the real actor.
export async function notifyAssigned(
  db: Db,
  input: {
    task: string;
    initiator: string | null;
    created: { actor: string; copy: string; item?: string }[];
  },
) {
  const byActor = new Map<string, { copy: string; items: string[] }[]>();
  for (const row of input.created) {
    if (input.initiator && row.actor === input.initiator) continue;
    const list = byActor.get(row.actor) ?? [];
    list.push({ copy: row.copy, items: row.item ? [row.item] : [] });
    byActor.set(row.actor, list);
  }
  for (const [actor, rows] of byActor) {
    const count = rows.length;
    await insertNotice(db, {
      actor,
      task: input.task,
      kind: "assigned",
      copy: count === 1 ? rows[0]!.copy : null,
      initiator: input.initiator,
      count,
      data: { itemIds: rows.flatMap((row) => row.items) },
    });
  }
}

async function activeTaskActors(db: Db, task: string): Promise<string[]> {
  return (
    await db.query<{ actor: string }>(
      `select distinct actor from (
         select b.actor from acceptances b join invitations i on i.id=b.invitation
           where i.task=$1 and not b.revoked and not b.declined
         union select a.actor from assignments a join cases c on c.id=a.item
           where c.task=$1 and a.active
       ) actors
       where not exists(select 1 from tasks t where t.id=$1 and t.owner_id=actors.actor)
         and not exists(select 1 from task_managers m where m.task=$1 and m.actor=actors.actor)
       order by actor`,
      [task],
    )
  ).rows.map((row) => row.actor);
}

// Task-level schedule changes are aggregated by task and actor; a new change
// by the same manager updates the existing entry and marks it unread.
export async function notifyTaskSchedule(
  db: Db,
  input: {
    task: string;
    kind: "closed" | "reopen" | "reschedule";
    initiator: string | null;
    deadline?: Date | null;
  },
) {
  const actors = await activeTaskActors(db, input.task);
  const deadline = input.deadline ? input.deadline.toISOString() : null;
  for (const actor of actors) {
    if (input.initiator && actor === input.initiator) continue;
    const key =
      input.kind + ":" + input.task + ":" + (input.initiator ?? "system");
    await lockNoticeKey(db, actor, key);
    const existing = await findGrouped(db, actor, key);
    const data = { deadline };
    if (existing) {
      await db.query(
        `update notices set kind=$2,copy=null,invitation=null,initiator=$3,
           count=1,data=$4,seen=false,resolved_at=null,updated=clock_timestamp()
         where id=$1`,
        [existing.id, input.kind, input.initiator, JSON.stringify(data)],
      );
    } else {
      await insertNotice(db, {
        actor,
        task: input.task,
        kind: input.kind,
        initiator: input.initiator,
        count: 1,
        groupKey: key,
        data,
      });
    }
  }
}

export async function notifyTaskClosed(
  db: Db,
  task: string,
  initiator: string | null = null,
) {
  await notifyTaskSchedule(db, { task, kind: "closed", initiator });
}

export async function notifyAligned(
  db: Db,
  input: { task: string; item: string; initiator: string },
) {
  const recipients = (
    await db.query<{ actor: string; copy: string }>(
      `select a.actor,a.id copy from assignments a
       where a.item=$1 and a.active and a.duty='annotator'
         and not exists(select 1 from submissions s where s.copy=a.id and s.stage='annotation')
       order by a.actor,a.id`,
      [input.item],
    )
  ).rows;
  const seen = new Set<string>();
  for (const row of recipients) {
    if (row.actor === input.initiator || seen.has(row.actor)) continue;
    seen.add(row.actor);
    const key = "aligned:" + input.task + ":" + input.initiator;
    await lockNoticeKey(db, row.actor, key);
    const existing = await findGrouped(db, row.actor, key);
    const unread = existing && !existing.seen && existing.resolved_at === null;
    const total = unread ? Math.max(0, existing!.count) + 1 : 1;
    const copy = total === 1 ? row.copy : null;
    const data = { itemIds: [input.item] };
    if (existing) {
      await db.query(
        `update notices set task=$2,kind='aligned',copy=$3,invitation=null,
           initiator=$4,count=$5,data=$6,seen=false,resolved_at=null,updated=clock_timestamp()
         where id=$1`,
        [
          existing.id,
          input.task,
          copy,
          input.initiator,
          total,
          JSON.stringify(data),
        ],
      );
    } else {
      await insertNotice(db, {
        actor: row.actor,
        task: input.task,
        kind: "aligned",
        copy,
        initiator: input.initiator,
        count: total,
        groupKey: key,
        data,
      });
    }
  }
}

export async function notifyFinalized(
  db: Db,
  input: {
    task: string;
    item: string;
    initiator: string | null;
  },
) {
  const recipients = (
    await db.query<{ actor: string; copy: string }>(
      `select a.actor,a.id copy from assignments a
       where a.item=$1 and a.active and a.duty='annotator'
       order by a.actor,a.id`,
      [input.item],
    )
  ).rows;
  const seen = new Set<string>();
  for (const row of recipients) {
    if (input.initiator && row.actor === input.initiator) continue;
    if (seen.has(row.actor)) continue;
    seen.add(row.actor);
    const key = "finalized:" + input.task + ":" + (input.initiator ?? "system");
    await lockNoticeKey(db, row.actor, key);
    const existing = await findGrouped(db, row.actor, key);
    const unread = existing && !existing.seen && existing.resolved_at === null;
    const oldIds =
      unread && Array.isArray(existing!.data?.itemIds)
        ? (existing!.data.itemIds as string[])
        : [];
    const ids = oldIds.includes(input.item) ? oldIds : [...oldIds, input.item];
    const total = unread ? ids.length : 1;
    const copy = total === 1 ? row.copy : null;
    const data = { itemIds: ids };
    if (existing) {
      await db.query(
        `update notices set task=$2,kind='finalized',copy=$3,invitation=null,
           initiator=$4,count=$5,data=$6,seen=false,resolved_at=null,updated=clock_timestamp()
         where id=$1`,
        [
          existing.id,
          input.task,
          copy,
          input.initiator,
          total,
          JSON.stringify(data),
        ],
      );
    } else {
      await insertNotice(db, {
        actor: row.actor,
        task: input.task,
        kind: "finalized",
        copy,
        initiator: input.initiator,
        count: total,
        groupKey: key,
        data,
      });
    }
  }
}

async function notifyGroupedReview(
  db: Db,
  input: {
    actor: string;
    task: string;
    initiator: string;
    keyKind: string;
    keyScope: string;
    copy: string | null;
    count?: number;
    data?: Record<string, unknown>;
  },
) {
  if (input.actor === input.initiator) return;
  const key =
    input.keyKind +
    ":" +
    input.task +
    ":" +
    input.keyScope +
    ":" +
    input.initiator;
  await lockNoticeKey(db, input.actor, key);
  const existing = await findGrouped(db, input.actor, key);
  const unread = existing && !existing.seen && existing.resolved_at === null;
  const total = unread
    ? Math.max(0, existing!.count) + (input.count ?? 1)
    : (input.count ?? 1);
  const copy = total === 1 ? input.copy : null;
  const data = input.data ?? {};
  if (existing) {
    await db.query(
      `update notices set task=$2,kind=$3,copy=$4,invitation=null,initiator=$5,
         count=$6,data=$7,seen=false,resolved_at=null,updated=clock_timestamp()
       where id=$1`,
      [
        existing.id,
        input.task,
        input.keyKind,
        copy,
        input.initiator,
        total,
        JSON.stringify(data),
      ],
    );
  } else {
    await insertNotice(db, {
      actor: input.actor,
      task: input.task,
      kind: input.keyKind,
      copy,
      initiator: input.initiator,
      count: total,
      groupKey: key,
      data,
    });
  }
}

// Targeted feedback or review notes. Feedback goes to the submission author;
// broader review notes go to other reviewers of the item (deduplicated).
export async function notifyReview(
  db: Db,
  input: {
    task: string;
    item: string;
    initiator: string;
    targets: string[];
    feedback?: string | null;
  },
) {
  if (input.feedback && input.targets.length) {
    const authors = (
      await db.query<{ actor: string; copy: string }>(
        `select distinct a.actor,a.id copy from submissions s join assignments a on a.id=s.copy
         where s.id=any($1::text[]) and a.item=$2 order by a.actor,a.id`,
        [input.targets, input.item],
      )
    ).rows;
    const seen = new Set<string>();
    for (const author of authors) {
      if (author.actor === input.initiator || seen.has(author.actor)) continue;
      seen.add(author.actor);
      await notifyGroupedReview(db, {
        actor: author.actor,
        task: input.task,
        initiator: input.initiator,
        keyKind: "review",
        keyScope: input.item + ":" + author.actor,
        copy: author.copy,
      });
    }
    return;
  }
  const reviewers = (
    await db.query<{ actor: string }>(
      `select distinct actor from (
         select actor from task_reviewers where task=$1
         union select a.actor from assignments a join cases c on c.id=a.item
           where c.task=$1 and a.active and a.duty='reviewer'
       ) actors where actor<>$2 order by actor`,
      [input.task, input.initiator],
    )
  ).rows;
  for (const reviewer of reviewers) {
    await notifyGroupedReview(db, {
      actor: reviewer.actor,
      task: input.task,
      initiator: input.initiator,
      keyKind: "review",
      keyScope: input.item,
      copy: null,
    });
  }
}

export async function notifyStudentReview(
  db: Db,
  input: {
    task: string;
    item: string;
    initiator: string;
    submission: string;
  },
) {
  const author = (
    await db.query<{ actor: string; copy: string }>(
      `select a.actor,a.id copy from submissions s join assignments a on a.id=s.copy
       where s.id=$1 and a.item=$2`,
      [input.submission, input.item],
    )
  ).rows[0];
  if (!author) return;
  await notifyGroupedReview(db, {
    actor: author.actor,
    task: input.task,
    initiator: input.initiator,
    keyKind: "review",
    keyScope: input.item + ":" + author.actor,
    copy: author.copy,
  });
}

export async function notifyLessonReleased(
  db: Db,
  input: { task: string; item: string; initiator: string },
) {
  const recipients = (
    await db.query<{ actor: string; copy: string }>(
      `select distinct on (a.actor) a.actor,a.id copy from assignments a
       where a.item=$1 and a.active and a.duty='annotator'
       order by a.actor,a.id`,
      [input.item],
    )
  ).rows;
  for (const row of recipients) {
    if (row.actor === input.initiator) continue;
    await notifyGroupedReview(db, {
      actor: row.actor,
      task: input.task,
      initiator: input.initiator,
      keyKind: "released",
      keyScope: input.item,
      copy: row.copy,
      count: 1,
      data: { itemId: input.item },
    });
  }
}

// Single source of truth for pending review-ready todo notifications:
// recompute the currently ready documents and merge/resolve the per-reviewer
// task aggregate. Idempotent and safe under concurrent submissions.
export async function syncReviewReady(db: Db, task: string) {
  await lockTaskNotices(db, task);
  const taskRow = (
    await db.query<{ teaching: boolean; archived: boolean }>(
      "select teaching,archived from tasks where id=$1",
      [task],
    )
  ).rows[0];
  if (!taskRow || taskRow.archived || taskRow.teaching) {
    await db.query(
      `update notices set seen=true,resolved_at=clock_timestamp(),count=0,data='{"itemIds":[]}'::jsonb
       where task=$1 and kind='review-ready' and resolved_at is null`,
      [task],
    );
    return;
  }
  const items = (
    await db.query<{
      id: string;
      stage: string;
      current_final: string | null;
      closed: boolean;
      assigned: number;
      submitted: number;
    }>(
      `select c.id,c.stage,c.current_final,
         (c.closed or (c.deadline is not null and c.deadline <= clock_timestamp())
          or t.submission_closed) closed,
         (select count(distinct a.actor)::int from assignments a
          where a.item=c.id and a.active and a.duty='annotator') assigned,
         (select count(distinct a.actor)::int from assignments a
          where a.item=c.id and a.active and a.duty='annotator' and exists(
            select 1 from submissions s where s.copy=a.id and s.stage=c.stage)) submitted
       from cases c join tasks t on t.id=c.task where c.task=$1 order by c.id`,
      [task],
    )
  ).rows;
  const readyIds = items
    .filter((item) =>
      reviewReadiness({
        teaching: false,
        stage: item.stage,
        final: item.current_final,
        closed: item.closed,
        assigned: item.assigned,
        submitted: item.submitted,
        effectiveSubmitted: item.submitted,
      }),
    )
    .map((item) => item.id)
    .sort();
  const reviewers = (
    await db.query<{ actor: string }>(
      `select distinct actor from (
         select actor from task_reviewers where task=$1
         union select a.actor from assignments a join cases c on c.id=a.item
           where c.task=$1 and a.active and a.duty='reviewer'
       ) actors order by actor`,
      [task],
    )
  ).rows.map((row) => row.actor);
  const reviewerSet = new Set(reviewers);
  const existing = (
    await db.query<NoticeRow>(
      "select * from notices where task=$1 and kind='review-ready' order by actor",
      [task],
    )
  ).rows;
  for (const row of existing) {
    if (!reviewerSet.has(row.actor) && row.resolved_at === null) {
      await db.query(
        `update notices set seen=true,resolved_at=clock_timestamp(),count=0,data='{"itemIds":[]}'::jsonb
         where id=$1`,
        [row.id],
      );
    }
  }
  for (const actor of reviewers) {
    const key = "review-ready:" + task;
    await lockNoticeKey(db, actor, key);
    const row = (
      await db.query<NoticeRow>(
        "select * from notices where actor=$1 and group_key=$2 for update",
        [actor, key],
      )
    ).rows[0];
    const oldIds =
      row && row.resolved_at === null && Array.isArray(row.data?.itemIds)
        ? (row.data.itemIds as string[]).slice().sort()
        : [];
    const newIds = readyIds.filter((id) => !oldIds.includes(id));
    const sameSet =
      oldIds.length === readyIds.length &&
      oldIds.every((id, index) => id === readyIds[index]);
    if (!readyIds.length) {
      if (row && row.resolved_at === null) {
        await db.query(
          `update notices set seen=true,resolved_at=clock_timestamp(),count=0,data='{"itemIds":[]}'::jsonb
           where id=$1`,
          [row.id],
        );
      }
      continue;
    }
    if (row && row.resolved_at === null && newIds.length === 0) {
      if (!sameSet) {
        await db.query("update notices set count=$2,data=$3 where id=$1", [
          row.id,
          readyIds.length,
          JSON.stringify({ itemIds: readyIds }),
        ]);
      }
      continue;
    }
    const data = { itemIds: readyIds };
    if (row) {
      await db.query(
        `update notices set kind='review-ready',copy=null,invitation=null,initiator=null,
           count=$2,data=$3,seen=false,resolved_at=null,updated=clock_timestamp()
         where id=$1`,
        [row.id, readyIds.length, JSON.stringify(data)],
      );
    } else {
      await insertNotice(db, {
        actor,
        task,
        kind: "review-ready",
        count: readyIds.length,
        groupKey: key,
        data,
      });
    }
  }
}

// Aggregated near-deadline reminders by task. The notice row also carries the
// WeChat push delivery state (delivery/attempts/next_try).
export async function syncDueNotices(db: Db, task: string) {
  await lockTaskNotices(db, task);
  const taskRow = (
    await db.query<{
      deadline: Date | null;
      submission_closed: boolean;
      archived: boolean;
    }>("select deadline,submission_closed,archived from tasks where id=$1", [
      task,
    ])
  ).rows[0];
  const eligible =
    taskRow &&
    !taskRow.archived &&
    !taskRow.submission_closed &&
    taskRow.deadline &&
    taskRow.deadline.getTime() > Date.now() &&
    taskRow.deadline.getTime() <= Date.now() + 24 * 3600 * 1000
      ? (
          await db.query<{
            copy: string;
            actor: string;
            item: string;
            epoch: number;
            deadline: Date;
          }>(
            `select a.id copy,a.actor,c.id item,c.epoch,c.deadline
             from assignments a join cases c on c.id=a.item join tasks t on t.id=c.task
             where c.task=$1 and t.id=$1 and a.active and a.duty='annotator'
               and not t.archived and not t.submission_closed
               and t.deadline is not null and t.deadline>clock_timestamp()
               and t.deadline<=clock_timestamp()+interval '24 hours'
               and c.deadline is not null and c.deadline>clock_timestamp()
               and c.deadline<=clock_timestamp()+interval '24 hours'
               and not c.closed and c.current_final is null
               and not exists(select 1 from submissions s where s.copy=a.id and s.stage=c.stage)
             order by a.actor,a.id`,
            [task],
          )
        ).rows
      : [];
  const groups = new Map<
    string,
    {
      actor: string;
      copies: string[];
      items: string[];
      epochs: number[];
      deadline: Date;
    }
  >();
  for (const row of eligible) {
    const group = groups.get(row.actor) ?? {
      actor: row.actor,
      copies: [],
      items: [],
      epochs: [],
      deadline: row.deadline,
    };
    group.copies.push(row.copy);
    group.items.push(row.item);
    group.epochs.push(row.epoch);
    if (row.deadline.getTime() < group.deadline.getTime())
      group.deadline = row.deadline;
    groups.set(row.actor, group);
  }
  const unresolved = (
    await db.query<NoticeRow>(
      "select * from notices where task=$1 and kind='due' and resolved_at is null order by actor,created,id",
      [task],
    )
  ).rows;
  const keepKeys = new Map<string, string>();
  for (const group of groups.values()) {
    const epoch = Math.max(...group.epochs);
    const deadline = group.deadline.toISOString();
    const key = `due:${task}:${epoch}:${deadline}`;
    keepKeys.set(group.actor + ":" + key, deadline);
  }
  for (const row of unresolved) {
    if (row.group_key && keepKeys.has(row.actor + ":" + row.group_key))
      continue;
    await db.query(
      "update notices set seen=true,resolved_at=clock_timestamp() where id=$1",
      [row.id],
    );
  }
  for (const group of groups.values()) {
    const epoch = Math.max(...group.epochs);
    const deadline = group.deadline.toISOString();
    const key = `due:${task}:${epoch}:${deadline}`;
    const existing = (
      await db.query<NoticeRow>(
        "select * from notices where actor=$1 and group_key=$2 for update",
        [group.actor, key],
      )
    ).rows[0];
    const count = group.copies.length;
    const copy = count === 1 ? group.copies[0]! : null;
    const data = {
      deadline,
      itemIds: group.items,
      copies: group.copies,
    };
    if (existing) {
      if (existing.resolved_at !== null) continue;
      const oldCopies = Array.isArray(existing.data?.copies)
        ? (existing.data.copies as string[])
        : [];
      const added = group.copies.some((id) => !oldCopies.includes(id));
      await db.query(
        `update notices set copy=$2,count=$3,data=$4,due_epoch=$5,
           seen=case when $6 then false else seen end,
           resolved_at=null,
           updated=case when $6 then clock_timestamp() else updated end,
           delivery=case when $6 then 'pending' else delivery end,
           attempts=case when $6 then 0 else attempts end,
           next_try=case when $6 then clock_timestamp() else next_try end
         where id=$1`,
        [existing.id, copy, count, JSON.stringify(data), epoch, added],
      );
    } else {
      await db.query(
        `insert into notices(id,actor,task,kind,copy,initiator,count,group_key,data,due_epoch,created,updated,seen,resolved_at,delivery)
         values($1,$2,$3,'due',$4,null,$5,$6,$7,$8,clock_timestamp(),clock_timestamp(),false,null,'pending')`,
        [
          uid(),
          group.actor,
          task,
          copy,
          count,
          key,
          JSON.stringify(data),
          epoch,
        ],
      );
    }
  }
}

export async function resolveDueForTask(db: Db, task: string) {
  await db.query(
    "update notices set seen=true,resolved_at=clock_timestamp() where task=$1 and kind='due' and resolved_at is null",
    [task],
  );
}

export async function resolveAlignedForActor(
  db: Db,
  task: string,
  actor: string,
) {
  await db.query(
    "update notices set seen=true,resolved_at=clock_timestamp() where task=$1 and kind='aligned' and actor=$2 and resolved_at is null",
    [task, actor],
  );
}

export async function resolveTeachingSubmitted(db: Db, task: string) {
  await db.query(
    "update notices set seen=true,resolved_at=clock_timestamp() where task=$1 and kind='submitted' and resolved_at is null",
    [task],
  );
}

// Notification read API row shape keeps legacy fields and adds initiator,
// count, deadline, resolved and navigation target.
export async function notificationRows(
  db: Db,
  user: string,
  id?: string,
  includeResolved = false,
) {
  void includeResolved;
  const rows = (
    await db.query<{
      id: string;
      kind: string;
      task: string;
      taskTitle: string;
      copy: string | null;
      invitation: string | null;
      seen: boolean;
      count: number;
      created: Date;
      updated: Date;
      resolved_at: Date | null;
      initiator: string | null;
      initiatorDisplay: string | null;
      initiatorAvatar: string | null;
      deadline: string | null;
    }>(
      `select n.id,n.kind,n.task,t.title as "taskTitle",n.copy,n.invitation,n.seen,
              n.count,n.created,n.updated,n.resolved_at,n.initiator,
              p.display as "initiatorDisplay",p.avatar as "initiatorAvatar",
              n.data->>'deadline' as deadline
       from visible_notices n join tasks t on t.id=n.task
       left join people p on p.id=n.initiator
       where n.actor=$1 and ($2::text is null or n.id=$2)
       order by n.updated desc,n.id desc`,
      [user, id ?? null],
    )
  ).rows;
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    taskId: row.task,
    taskTitle: row.taskTitle,
    assignmentId: row.copy,
    invitationId: row.invitation,
    read: row.seen,
    count: row.count,
    initiator: row.initiator
      ? {
          id: row.initiator,
          displayName: row.initiatorDisplay ?? "成员",
          avatar: row.initiatorAvatar,
        }
      : null,
    deadline: row.deadline,
    resolved: row.resolved_at !== null,
    createdAt: row.created.toISOString(),
    updatedAt: row.updated.toISOString(),
    target: row.invitation
      ? { type: "invitation" as const, id: row.invitation }
      : row.copy
        ? { type: "assignment" as const, id: row.copy }
        : { type: "task" as const, id: row.task },
  }));
}
