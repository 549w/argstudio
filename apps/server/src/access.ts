import { type Db, type Doc, requireThat, type Model } from "./db.ts";
import {
  researchDocumentProgress,
  reviewReadiness,
  type Role,
  type Stage,
} from "@arg/domain";
import { autoFinalize } from "./autofinal.ts";
import {
  notifyTaskClosed,
  syncDueNotices,
  syncReviewReady,
} from "./noticeModel.ts";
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
  submission_closed: boolean;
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
      "select c.*,t.title,t.owner_id,t.teacher,t.workflow,t.teaching,t.submission_closed,task_manager(t,$2) manager,p.display creator from cases c join tasks t on c.task=t.id join people p on p.id=t.owner_id where c.id=$1 and not t.archived for update of c",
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
    await notifyTaskClosed(db, result.task, null);
    const final = await autoFinalize(db, result.id);
    if (final) result.current_final = final;
    await syncReviewReady(db, result.task);
    await syncDueNotices(db, result.task);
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
export type SubmissionCounts = {
  assigned: number;
  submitted: number;
  effectiveSubmitted: number;
};
export async function documentCounts(
  db: Db,
  item: string,
  stage: string,
): Promise<SubmissionCounts> {
  const row = (
    await db.query<{ assigned: number; submitted: number }>(
      `select
        (select count(distinct actor)::int from assignments
         where item=$1 and active and duty='annotator') assigned,
        (select count(distinct a.actor)::int from assignments a
         where a.item=$1 and a.active and a.duty='annotator' and exists(
           select 1 from submissions s where s.copy=a.id and s.stage=$2)) submitted`,
      [item, stage],
    )
  ).rows[0]!;
  return {
    assigned: row.assigned,
    submitted: row.submitted,
    effectiveSubmitted: row.submitted,
  };
}
function readinessInput(item: Item, counts: SubmissionCounts) {
  return {
    teaching: item.teaching,
    stage: item.stage,
    final: item.current_final,
    closed: item.closed,
    assigned: counts.assigned,
    submitted: counts.submitted,
    effectiveSubmitted: counts.effectiveSubmitted,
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
  const counts = await documentCounts(db, item.id, item.stage);
  const input = readinessInput(item, counts);
  const canDecide =
    item.teaching && item.stage !== "cut"
      ? item.closed
      : reviewReadiness({ ...input, teaching: false }, true);
  const reviewReady = a.duty === "reviewer" ? reviewReadiness(input) : false;
  const exported = Boolean(
    item.current_final && item.exported_final === item.current_final,
  );
  return {
    ...details(item, a.duty, a.inviter),
    id: a.id,
    actions: actions(a.duty, item.closed, canDecide),
    epoch: item.epoch,
    documentId: item.question.documentId,
    taskDocumentId: item.id,
    versionId: a.head,
    submittedVersionId: last?.version ?? null,
    workflow: item.workflow,
    finalized: item.current_final !== null,
    reviewReady,
    assignedCount: counts.assigned,
    submittedCount: counts.submitted,
    effectiveSubmittedCount: counts.effectiveSubmitted,
    exported,
  };
}
export async function stageSubmissionState(db: Db, item: Item) {
  const counts = await documentCounts(db, item.id, item.stage);
  return { assigned: counts.assigned, submitted: counts.submitted };
}
export async function stageReadyForReview(db: Db, item: Item) {
  if (item.teaching && item.stage !== "cut") return item.closed;
  const counts = await documentCounts(db, item.id, item.stage);
  return reviewReadiness(
    { ...readinessInput(item, counts), teaching: false },
    true,
  );
}
export async function reviewReadyValue(db: Db, item: Item) {
  const counts = await documentCounts(db, item.id, item.stage);
  return reviewReadiness(readinessInput(item, counts));
}
export async function itemProgressStats(db: Db, item: Item) {
  const counts = await documentCounts(db, item.id, item.stage);
  return {
    assignedCount: counts.assigned,
    submittedCount: counts.submitted,
    effectiveSubmittedCount: counts.effectiveSubmitted,
    exported: Boolean(
      item.current_final && item.exported_final === item.current_final,
    ),
  };
}
export async function markExported(
  db: Db,
  item: string,
  decision?: string | null,
) {
  if (decision) {
    await db.query(
      "update cases set exported_final=$2 where id=$1 and current_final=$2",
      [item, decision],
    );
  } else {
    await db.query(
      "update cases set exported_final=current_final where id=$1 and current_final is not null",
      [item],
    );
  }
}
export function actions(role: Role, closed: boolean, canDecide = false) {
  return {
    save: true,
    submit: role !== "reviewer" && !closed,
    compare: role === "reviewer",
    decide: role === "reviewer" && canDecide,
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
  where a2.item=c.id and a2.active and a2.duty='annotator' and exists(
    select 1 from submissions s where s.copy=a2.id and s.stage=c.stage)) "effectiveCount",
 (select count(distinct a2.actor)::int from assignments a2
  where a2.item=c.id and a2.active and a2.duty='annotator') "assignedCount",
 coalesce(c.current_final is not null and c.exported_final=c.current_final, false) exported,
 (c.closed or t.submission_closed or (c.deadline is not null and c.deadline<=clock_timestamp())) closed,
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
  const input = {
    teaching: r.teaching,
    stage: r.stage,
    final: r.final,
    closed: r.closed,
    assigned: r.assignedCount,
    submitted: r.effectiveCount,
    effectiveSubmitted: r.effectiveCount,
  };
  const canDecide =
    r.teaching && r.stage !== "cut"
      ? r.closed
      : reviewReadiness({ ...input, teaching: false }, true);
  return {
    ...details(r, r.duty, r.inviter),
    id: r.id,
    taskDocumentId: r.item,
    documentId: r.document,
    versionId: r.head,
    submittedVersionId: r.submitted,
    actions: actions(r.duty, r.closed, canDecide),
    epoch: r.epoch,
    workflow: r.workflow,
    finalized: r.final !== null,
    reviewReady: r.duty === "reviewer" && reviewReadiness(input),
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
    `select c.id,c.stage,c.deadline,c.epoch,
 coalesce(c.closed or t.submission_closed or (c.deadline is not null and c.deadline<=clock_timestamp()),false) closed,
 c.current_final final,
 coalesce(c.current_final is not null and c.exported_final=c.current_final, false) exported,
 c.question->>'documentId' as "documentId",coalesce(c.question->'metadata','{}'::jsonb) metadata,
 coalesce(c.question->'metadata'->>'kind', c.question->>'kind', '') kind,
 t.workflow,t.teaching
 from cases c join tasks t on t.id=c.task where c.task=$1 order by c.id`,
    [task],
  );
  return cases.rows.map((c) => {
    const participants = groups.get(c.id) ?? [];
    const editors = participants.filter((a) => a.role !== "reviewer");
    const assignedActors = new Set(editors.map((a) => a.actor));
    const submittedActors = new Set(
      editors.filter((a) => a.submittedVersionId !== null).map((a) => a.actor),
    );
    const assigned = assignedActors.size;
    const submitted = submittedActors.size;
    const input = {
      teaching: c.teaching,
      workflow: c.workflow,
      stage: c.stage,
      closed: c.closed,
      final: c.final,
      assigned,
      submitted,
      effectiveSubmitted: submitted,
      exported: c.exported,
    };
    const docProgress = researchDocumentProgress(input);
    const reviewReady = reviewReadiness({
      teaching: c.teaching,
      stage: c.stage,
      final: c.final,
      closed: c.closed,
      assigned,
      submitted,
      effectiveSubmitted: submitted,
    });
    return {
      id: c.id,
      stage: c.stage,
      deadline: c.deadline,
      epoch: c.epoch,
      closed: c.closed,
      final: c.final,
      exported: c.exported,
      documentId: c.documentId,
      metadata: c.metadata,
      kind: c.kind,
      participants,
      assigned,
      submitted,
      effectiveSubmitted: submitted,
      reviewers: participants.length - editors.length,
      reviewReady,
      progress: docProgress,
      lesson: null as {
        feedback: string;
        released: boolean;
        graded: number;
      } | null,
    };
  });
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

export async function requireIndependentAcrossTask(
  db: Db,
  task: string,
  user: string,
) {
  const pending = await db.query(
    `select 1 from assignments a join cases c on c.id=a.item
     where c.task=$1 and a.actor=$2 and a.active and a.duty='annotator'
       and not c.closed and c.current_final is null
       and not exists(select 1 from submissions s where s.copy=a.id and s.stage=c.stage)`,
    [task, user],
  );
  requireThat(!pending.rowCount);
}

export async function requireItemFinalAccess(
  db: Db,
  item: string,
  user: string,
) {
  const c = await itemAccess(db, item, user);
  if (!c.manager) {
    const row = await db.query(
      `select 1 from task_reviewers r where r.task=$1 and r.actor=$2
       union all
       select 1 from assignments a where a.item=$3 and a.actor=$2 and a.active
       limit 1`,
      [c.task, user, c.id],
    );
    requireThat(row.rowCount);
  }
  return c;
}
