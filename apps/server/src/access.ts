import { type Db, type Doc, uid, requireThat, type Model } from "./db.ts";
import type { Role, Stage } from "@arg/domain";
import { autoFinalize } from "./autofinal.ts";
export type Item = {
  id: string;
  task: string;
  title: string;
  owner_id: string;
  creator: string;
  manager: boolean;
  teaching: boolean;
  teacher: string | null;
  workflow: boolean;
  question: Doc;
  starting_point: Doc | null;
  stage: Stage;
  deadline: Date | null;
  closed: boolean;
  epoch: number;
  last_close: number | null;
  reminded_epoch: number | null;
  current_final: string | null;
  exported_final: string | null;
};
export type Copy = {
  id: string;
  head: string;
  duty: Role;
  actor: string;
  inviter: string;
  active: boolean;
};
export async function itemAccess(
  db: Db,
  item: string,
  user: string,
  manager: boolean | "schedule" | "teacher" = false,
): Promise<Item> {
  const result = (
    await db.query(
      "select c.*,t.title,t.owner_id,t.teacher,t.workflow,t.teaching,task_manager(t,$2) manager,p.display creator from cases c join tasks t on c.task=t.id join people p on p.id=t.owner_id where c.id=$1 and not t.archived for update of c",
      [item, user],
    )
  ).rows[0];
  requireThat(result);
  if (manager === "teacher") requireThat(result.teaching && result.manager);
  else if (manager)
    requireThat(
      result.owner_id === user || (manager === "schedule" && result.manager),
    );
  if (
    !result.closed &&
    result.deadline &&
    result.deadline.getTime() <= Date.now()
  ) {
    await db.query(
      "update cases set closed=true,epoch=epoch+1,last_close=epoch where id=$1",
      [item],
    );
    result.closed = true;
    result.last_close = result.epoch;
    result.epoch++;
    await announce(db, result, "closed");
    const final = await autoFinalize(db, result.id);
    if (final) result.current_final = final;
  }
  return result;
}
export async function owned(db: Db, user: string, copy: string) {
  const key = (
    await db.query("select item from assignments where id=$1 and actor=$2", [
      copy,
      user,
    ])
  ).rows[0];
  requireThat(key);
  const item = await itemAccess(db, key.item, user);
  const a = (
    await db.query(
      "select a.*,p.display inviter from assignments a join people p on p.id=a.sender where a.id=$1 and a.active",
      [copy],
    )
  ).rows[0] as Copy;
  requireThat(a);
  return { a, item };
}
export function details(item: Item, duty: Role, inviter: string) {
  return {
    taskId: item.task,
    title: item.title,
    role: duty,
    inviter,
    creatorId: item.owner_id,
    creator: item.creator,
    deadline: item.deadline?.toISOString() ?? null,
    stage: item.stage,
    closed: item.closed,
  };
}
export async function summary(
  db: Db,
  item: Item,
  a: Copy,
): Promise<Model["Assignment"]> {
  const last = (
    await db.query(
      "select version from submissions where copy=$1 and stage=$2 order by seq desc limit 1",
      [a.id, item.stage],
    )
  ).rows[0];
  const stats = await itemProgressStats(db, item);
  return {
    ...details(item, a.duty, a.inviter),
    id: a.id,
    actions: actions(a.duty, item.closed),
    epoch: item.epoch,
    documentId: item.question.documentId,
    taskDocumentId: item.id,
    versionId: a.head,
    submittedVersionId: last?.version ?? null,
    workflow: item.workflow,
    finalized: item.current_final !== null,
    reviewReady: a.duty === "reviewer" && (await reviewReadyValue(db, item)),
    ...stats,
  };
}

async function effectiveAnnotatorCount(db: Db, item: string, stage: string) {
  return (
    await db.query<{ n: number }>(
      `select count(distinct a.actor)::int n from assignments a
       where a.item=$1 and a.active and a.duty<>'reviewer' and exists(
         select 1 from submissions s where s.copy=a.id and s.stage=$2)`,
      [item, stage],
    )
  ).rows[0]!.n;
}

export async function stageSubmissionState(db: Db, item: Item) {
  return (
    await db.query<{ assigned: number; submitted: number }>(
      `select
        (select count(distinct actor)::int from assignments
         where item=$1 and active and duty='annotator') assigned,
        (select count(distinct a.actor)::int from assignments a
         where a.item=$1 and a.active and a.duty='annotator' and exists(
           select 1 from submissions s where s.copy=a.id and s.stage=$2)) submitted`,
      [item.id, item.stage],
    )
  ).rows[0]!;
}

export async function stageReadyForReview(db: Db, item: Item) {
  if (item.closed) return true;
  if (item.teaching) return false;
  const state = await stageSubmissionState(db, item);
  return state.assigned > 0 && state.submitted >= state.assigned;
}

export async function reviewReadyValue(db: Db, item: Item) {
  if (item.teaching || item.current_final) return false;
  const count = await effectiveAnnotatorCount(db, item.id, item.stage);
  const minimum = item.stage === "cut" ? 2 : 1;
  if (item.closed) return count >= minimum;
  const state = await stageSubmissionState(db, item);
  return (
    state.assigned > 0 && state.submitted >= state.assigned && count >= minimum
  );
}
export async function itemProgressStats(db: Db, item: Item) {
  const counts = (
    await db.query<{ assignedCount: number; submittedCount: number }>(
      `select
        (select count(distinct actor)::int from assignments
         where item=$1 and active and duty='annotator') "assignedCount",
        (select count(distinct a.actor)::int from assignments a
         where a.item=$1 and a.active and a.duty='annotator' and exists(
           select 1 from submissions s where s.copy=a.id and s.stage=$2)) "submittedCount"`,
      [item.id, item.stage],
    )
  ).rows[0]!;
  return {
    ...counts,
    effectiveSubmittedCount: counts.submittedCount,
    exported: Boolean(
      item.current_final && item.exported_final === item.current_final,
    ),
  };
}

export async function markExported(db: Db, item: string) {
  await db.query(
    "update cases set exported_final=current_final where id=$1 and current_final is not null",
    [item],
  );
}

export function actions(role: Role, closed: boolean) {
  return {
    save: true,
    submit: role !== "reviewer" && !closed,
    compare: role === "reviewer",
    decide: role === "reviewer" && closed,
  };
}
// A single snapshot for the participating list and exact invitation recovery.
export async function list(db: Db, user: string, invitation?: string) {
  const rows = await assignmentRows(db, user, invitation);
  return rows.map(assignmentSummary);
}
async function assignmentRows(
  db: Db,
  user: string,
  invitation?: string,
  managedTask?: string,
) {
  const rows = (
    await db.query(
      `select a.id,a.actor,a.head,a.duty,p.display inviter,t.id task,t.title,t.owner_id,t.workflow,t.teaching,o.display creator,
 c.id item,c.question->>'documentId' document,c.deadline,c.stage,c.epoch,c.current_final final,
 (select count(distinct a2.actor)::int from assignments a2
  where a2.item=c.id and a2.active and a2.duty<>'reviewer' and exists(
    select 1 from submissions s where s.copy=a2.id and s.stage=c.stage)) "effectiveCount",
 (select count(distinct a2.actor)::int from assignments a2
  where a2.item=c.id and a2.active and a2.duty='annotator') "assignedCount",
 coalesce(c.current_final is not null and c.exported_final=c.current_final, false) exported,
 c.closed or coalesce(c.deadline<=clock_timestamp(),false) closed,
 (select version from submissions where copy=a.id and stage=c.stage order by seq desc limit 1) submitted
 from assignments a join cases c on c.id=a.item join tasks t on t.id=c.task join people p on p.id=a.sender join people o on o.id=t.owner_id
 where (($3::text is null and a.actor=$1) or (t.id=$3 and task_manager(t,$1))) and a.active and not t.archived and ($2::text is null or exists
 (select 1 from allocations al where al.invitation=$2 and al.actor=$1 and al.copy=a.id)) order by c.id,a.id`,
      [user, invitation, managedTask],
    )
  ).rows;
  return rows;
}
function assignmentSummary(
  r: Awaited<ReturnType<typeof assignmentRows>>[number],
): Model["Assignment"] {
  return {
    ...details(r, r.duty, r.inviter),
    id: r.id,
    taskDocumentId: r.item,
    documentId: r.document,
    versionId: r.head,
    submittedVersionId: r.submitted,
    actions: actions(r.duty, r.closed),
    epoch: r.epoch,
    workflow: r.workflow,
    finalized: r.final !== null,
    reviewReady:
      r.duty === "reviewer" &&
      !r.teaching &&
      !r.final &&
      (r.closed
        ? r.effectiveCount >= (r.stage === "cut" ? 2 : 1)
        : r.assignedCount > 0 &&
          r.effectiveCount >= r.assignedCount &&
          r.effectiveCount >= (r.stage === "cut" ? 2 : 1)),
    assignedCount: r.assignedCount,
    submittedCount: r.effectiveCount,
    effectiveSubmittedCount: r.effectiveCount,
    exported: Boolean(r.exported),
  };
}
export async function progress(db: Db, user: string, task: string) {
  // Advance the epoch and send notices only for newly expired items.
  const expired = await db.query(
    "select id from cases where task=$1 and not closed and deadline<=clock_timestamp() order by id",
    [task],
  );
  for (const row of expired.rows) await itemAccess(db, row.id, user);
  const groups = new Map<string, Model["Participant"][]>();
  for (const row of await assignmentRows(db, user, undefined, task)) {
    const group = groups.get(row.item) ?? [];
    group.push({ ...assignmentSummary(row), actor: row.actor });
    groups.set(row.item, group);
  }
  const cases = await db.query(
    `select id,stage,deadline,epoch,closed or coalesce(deadline<=clock_timestamp(),false) closed,current_final final,
 coalesce(current_final is not null and exported_final=current_final, false) exported,
 question->>'documentId' as "documentId",coalesce(question->'metadata','{}'::jsonb) metadata,
 coalesce(question->'metadata'->>'kind', question->>'kind', '') kind from cases where task=$1 order by id`,
    [task],
  );
  return cases.rows.map((c) => {
    const participants = groups.get(c.id) ?? [];
    const editors = participants.filter((a) => a.role !== "reviewer");
    const submittedActors = new Set(
      editors.filter((a) => a.submittedVersionId !== null).map((a) => a.actor),
    );
    return {
      ...c,
      participants,
      assigned: editors.length,
      submitted: submittedActors.size,
      effectiveSubmitted: submittedActors.size,
      reviewers: participants.length - editors.length,
      lesson: null as {
        feedback: string;
        released: boolean;
        graded: number;
      } | null,
    };
  });
}
export async function notify(
  db: Db,
  task: string,
  actor: string,
  kind: string,
  copy?: string,
  invitation?: string,
) {
  await db.query(
    "insert into notices(id,actor,task,kind,copy,invitation) values($1,$2,$3,$4,$5,$6)",
    [uid(), actor, task, kind, copy, invitation],
  );
}
export async function announce(
  db: Db,
  item: Item,
  kind: string,
  audience: {
    submission?: string;
    copies?: string[];
    reviewers?: boolean;
  } = {},
) {
  await db.query(
    `insert into notices(id,actor,task,kind,copy,due_epoch)
    select gen_random_uuid()::text,a.actor,$2,$3,a.id,$7 from assignments a
    where a.item=$1 and a.active and ($5::text[] is null or a.id=any($5))
    and (not $6::boolean or a.duty='reviewer') and ($4::text is null or exists(
      select 1 from submissions s where s.id=$4 and s.copy=a.id))`,
    [
      item.id,
      item.task,
      kind,
      audience.submission,
      audience.copies,
      audience.reviewers ?? false,
      kind === "due" ? item.epoch : null,
    ],
  );
}

// During independent work a second role must not reveal the other copies.
export async function requireIndependentSubmission(
  db: Db,
  item: Item,
  user: string,
) {
  if (item.closed) return;
  const pending = await db.query(
    `select 1 from assignments a where a.item=$1 and a.actor=$2 and a.active and a.duty='annotator' and not exists(select from submissions s where s.copy=a.id and s.stage=$3)`,
    [item.id, user, item.stage],
  );
  requireThat(!pending.rowCount);
}
