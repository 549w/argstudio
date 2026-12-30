import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { type Db, type Doc, uid, valid, current, requireThat } from "./db.ts";
import { id, versionId, get, post, empty, type Context } from "./http.ts";
import {
  itemAccess,
  owned,
  requireIndependentAcrossTask,
  requireIndependentSubmission,
  type Item,
} from "./access.ts";
import { notifyLessonReleased, notifyStudentReview } from "./noticeModel.ts";
import { policy, from, resolve } from "./tasks.ts";
import { revision } from "./documents.ts";
import { compare } from "./matching.ts";
import type { TeachingPolicy } from "@arg/domain";
type Lesson = {
  answer_ref: string;
  answer: Doc;
  policy: TeachingPolicy;
  released: boolean;
};
async function lesson(db: Db, c: Item): Promise<Lesson> {
  requireThat(c.teaching);
  return (await db.query("select * from lessons where item=$1", [c.id]))
    .rows[0];
}
export async function configurePolicy(
  db: Db,
  user: string,
  item: string,
  b: { feedback: "live" | "submitted" | "manual"; record: boolean },
) {
  const c = await itemAccess(db, item, user, "teacher");
  const l = await lesson(db, c);
  await db.query("update lessons set policy=$1,released=$2 where item=$3", [
    b,
    l.policy.feedback === b.feedback && l.released,
    c.id,
  ]);
  if (l.policy.feedback !== b.feedback || l.policy.record !== b.record)
    await db.query(
      "insert into lesson_policy_history(item,changed,feedback,record) values($1,clock_timestamp(),$2,$3)",
      [c.id, b.feedback, b.record],
    );
  return b;
}
async function gradingAccess(db: Db, user: string, item: string) {
  const c = await itemAccess(db, item, user);
  await requireIndependentSubmission(db, c, user);
  requireThat(
    c.teaching &&
      (c.manager ||
        (
          await db.query(
            "select 1 from assignments where item=$1 and actor=$2 and duty='reviewer' and active",
            [item, user],
          )
        ).rowCount),
  );
  return c;
}
export async function currentLessonAnswer(db: Db, user: string, item: string) {
  const c = await itemAccess(db, item, user, "teacher");
  await requireIndependentSubmission(db, c, user);
  const l = await lesson(db, c);
  return { answerRef: l.answer_ref, answer: l.answer };
}

export async function replaceLessonAnswer(
  db: Db,
  user: string,
  item: string,
  expected: string,
  source: Parameters<typeof resolve>[2],
) {
  const c = await itemAccess(db, item, user, "teacher"),
    l = await lesson(db, c);
  await requireIndependentSubmission(db, c, user);
  current(l.answer_ref === expected);
  const d = await resolve(db, user, source);
  valid(
    isDeepStrictEqual(d.source, c.question.source) &&
      isDeepStrictEqual(d.notation, c.question.notation),
  );
  valid(d.annotations.length > 0, "answer.annotations");
  const answerRef = uid();
  await db.query(
    "update lessons set answer=$1,released=false,answer_ref=$3 where item=$2",
    [d, c.id, answerRef],
  );
  return { version: d.versionId, answerRef };
}

export async function gradeSubmission(
  db: Db,
  user: string,
  item: string,
  submission: string,
  review?: string,
) {
  const c = await gradingAccess(db, user, item);
  const l = await lesson(db, c);
  const s = await findSubmission(db, c.id, submission);
  if (review) {
    const old = await latestReport(db, s.id);
    valid(old);
    const saved = await record(db, s.id, user, { ...old.report, review });
    const visible = l.policy.feedback !== "manual" || l.released;
    if (visible)
      await notifyStudentReview(db, {
        task: c.task,
        item: c.id,
        initiator: user,
        submission: s.id,
      });
    return saved;
  }
  return record(db, s.id, user, await grade(l, s.body));
}
export async function releaseLessonFeedback(
  db: Db,
  user: string,
  item: string,
) {
  const c = await itemAccess(db, item, user, "teacher");
  const l = await lesson(db, c);
  valid(l.policy.feedback === "manual");
  if (!l.released) {
    await db.query("update lessons set released=true where item=$1", [c.id]);
    await notifyLessonReleased(db, {
      task: c.task,
      item: c.id,
      initiator: user,
    });
  }
  return { released: true };
}
async function versionRecordingAllowed(
  db: Db,
  item: string,
  copy: string,
  version: string,
) {
  const row = (
    await db.query<{ allowed: boolean }>(
      `select coalesce((
         select h.record from lesson_policy_history h
         where h.item=$1 and h.changed <= r.created
         order by h.changed desc limit 1
       ), false) as allowed
       from revisions r where r.copy=$2 and r.id=$3`,
      [item, copy, version],
    )
  ).rows[0];
  return row?.allowed === true;
}

async function pausedIntervals(db: Db, item: string, copy: string) {
  const startedRow = (
    await db.query<{ at: number | null }>(
      "select (extract(epoch from (min(created)))*1000)::float8 as at from revisions where copy=$1",
      [copy],
    )
  ).rows[0];
  if (startedRow?.at == null) return [];
  const started = startedRow.at;
  const history = (
    await db.query<{ from: number | null; record: boolean }>(
      `select case when changed='-infinity'::timestamptz then null
                   else (extract(epoch from (changed))*1000)::float8 end as "from",
              record
       from lesson_policy_history where item=$1 order by changed`,
      [item],
    )
  ).rows;
  const now = (
    await db.query<{ at: number }>(
      "select (extract(epoch from (clock_timestamp()))*1000)::float8 as at",
    )
  ).rows[0]!.at;
  const intervals: { from: number; to: number }[] = [];
  for (let i = 0; i < history.length; i += 1) {
    const row = history[i]!;
    if (row.record) continue;
    const endMs = history[i + 1]?.from ?? now;
    const from = Math.max(row.from === null ? started : row.from, started);
    const to = Math.min(endMs, now);
    if (to <= from) continue;
    const last = intervals.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else intervals.push({ from, to });
  }
  return intervals.map(({ from, to }) => ({
    from: Math.round(from),
    to: Math.round(to),
  }));
}

async function authorizedRecordedEvents(db: Db, item: string, copy: string) {
  return (
    await db.query<{ seq: number; atMs: number; action: EventAction }>(
      `select e.seq,e.at_ms::float8 as "atMs",e.action
       from events e
       join revisions r on r.copy=e.copy and r.id=e.action->>'version'
       where e.copy=$1
         and coalesce((
           select h.record from lesson_policy_history h
           where h.item=$2 and h.changed <= r.created
           order by h.changed desc limit 1
         ),false)
       order by e.seq`,
      [copy, item],
    )
  ).rows;
}
async function findSubmission(db: Db, item: string, sid: string) {
  const row = (
    await db.query(
      "select s.id,s.copy,r.body,a.actor from submissions s join assignments a on a.id=s.copy join revisions r on r.copy=s.copy and s.version=r.id where s.id=$1 and a.item=$2",
      [sid, item],
    )
  ).rows[0];
  requireThat(row);
  return row as { id: string; copy: string; body: Doc; actor: string };
}
async function recordedEvents(db: Db, copy: string) {
  return (
    await db.query(
      'select seq,at_ms::float8 as "atMs",action from events where copy=$1 order by seq',
      [copy],
    )
  ).rows as { seq: number }[];
}
async function grade(l: Lesson, work: Doc) {
  return {
    method: "rules",
    reference: l.answer,
    answerVersion: l.answer.versionId,
    answerRef: l.answer_ref,
    workVersion: work.versionId,
    differences: compare(l.answer, work),
  };
}
async function latestReport(db: Db, sid: string) {
  return (
    await db.query(
      "select id,report from grades where submission=$1 order by created desc limit 1",
      [sid],
    )
  ).rows[0];
}
async function record(db: Db, sid: string, user: string, report: object) {
  const key = uid();
  await db.query(
    "insert into grades(id,submission,report,by_actor) values($1,$2,$3,$4)",
    [key, sid, report, user],
  );
  return { id: key, report };
}
export async function automatic(db: Db, c: Item, work: Doc, sid: string) {
  if (!c.teaching) return;
  const l = await lesson(db, c);
  await record(db, sid, c.teacher!, await grade(l, work));
}

type EventAction = {
  kind: string;
  version: string;
  changes: Record<string, unknown>;
};

const event = z.strictObject({
  seq: z.int().positive().max(2147483647),
  atMs: z.int().nonnegative(),
  action: z.strictObject({
    kind: z.enum([
      "mark",
      "link",
      "delete",
      "undo",
      "redo",
      "checkpoint",
      "move",
      "edit",
      "agent",
    ]),
    version: versionId,
    changes: z.record(z.string(), z.unknown()),
  }),
});
const learningFilter = z.strictObject({
  actor: id.optional(),
  metadata: z
    .record(
      z.string().min(1),
      z.union([z.string(), z.array(z.string()).min(1)]),
    )
    .optional(),
});
// Read the whole class from one snapshot. Merely viewing progress must not
// acquire each case's submission lock or hydrate every copy's full document.
async function classLearning(
  { db, user, params: p }: Context,
  filter: z.infer<typeof learningFilter> = {},
) {
  const authorized = await db.query(
    "select id from tasks where id=$1 and task_manager(tasks,$2) and teaching and not archived for share",
    [p.task, user],
  );
  requireThat(authorized.rowCount);
  await requireIndependentAcrossTask(db, p.task!, user);
  const result = await db.query(
    `select c.id item,c.stage,c.question->'metadata' metadata,
 coalesce(jsonb_agg(jsonb_build_object('actor',a.actor,'copy',a.copy,'submission',a.submission,
 'version',a.version,'report',g.report) order by a.actor) filter(where a.copy is not null),'[]'::jsonb) students,
 count(a.submission)::int submitted,count(g.report)::int graded
 from cases c left join student_progress a on a.item=c.id
 left join lateral (select report from grades where submission=a.submission order by created desc limit 1) g on true
 where c.task=$1 and ($2::text is null or a.actor=$2) and (c.question->'metadata') @> $3::jsonb
 group by c.id order by c.id`,
    [p.task, filter.actor, filter.metadata ?? {}],
  );
  return result.rows;
}
export const teaching = [
  // DD-030 candidate. Each exercise must be authorized even when the selection mixes teachers.
  post(
    "/learning/comparison",
    "compareLearning",
    z.strictObject({ actor: id, tasks: z.array(id).min(1).max(50) }),
    async ({ db, user }, b) => {
      const ids = [...new Set(b.tasks)];
      const granted = await db.query(
        "select id from tasks where id=any($1::text[]) and task_manager(tasks,$2) and teaching and not archived for share",
        [ids, user],
      );
      requireThat(granted.rowCount === ids.length);
      for (const task of ids)
        await requireIndependentAcrossTask(db, task, user);
      return (
        await db.query(
          `select c.task,c.id item,
 exists(select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=c.task and b.actor=$1 and i.duty='annotator' and not b.revoked) participating,
 c.stage,a.copy,a.submission,a.version,g.report,
 exists(select 1 from events e where e.copy=a.copy) as "hasRecording"
 from cases c left join student_progress a on a.item=c.id and a.actor=$1
 left join lateral (select report from grades where submission=a.submission order by created desc limit 1) g on true
 where c.task=any($2::text[]) order by c.task,c.id`,
          [b.actor, ids],
        )
      ).rows;
    },
  ),
  get("/items/:item/answer", "currentAnswer", ({ db, user, params: p }) =>
    currentLessonAnswer(db, user, p.item!),
  ),
  post(
    "/items/:item/answer",
    "replaceAnswer",
    z.strictObject({ expected: id, answer: from }),
    ({ db, user, params: p }, b) =>
      replaceLessonAnswer(db, user, p.item!, b.expected, b.answer),
  ),
  get(
    "/assignments/:id/policy",
    "readPolicy",
    async ({ db, user, params: p }) => {
      const { item } = await owned(db, user, p.id!);
      const l = await lesson(db, item);
      return { policy: l.policy, released: l.released };
    },
  ),
  get(
    "/items/:item/policy",
    "readItemPolicy",
    async ({ db, user, params: p }) => {
      const c = await itemAccess(db, p.item!, user, "teacher");
      const l = await lesson(db, c);
      return { policy: l.policy, released: l.released };
    },
  ),
  post(
    "/items/:item/policy",
    "configureLesson",
    policy,
    ({ db, user, params: p }, b) => configurePolicy(db, user, p.item!, b),
  ),
  post(
    "/items/:item/release",
    "releaseLesson",
    empty,
    ({ db, user, params: p }) => releaseLessonFeedback(db, user, p.item!),
  ),
  post(
    "/assignments/:id/feedback",
    "feedback",
    z.strictObject({ submission: id.optional() }),
    async ({ db, user, params: p }, b) => {
      const { item, a } = await owned(db, user, p.id!);
      const l = await lesson(db, item);
      requireThat(
        a.duty === "annotator" &&
          (l.policy.feedback !== "manual" || l.released),
      );
      if (!b.submission) {
        requireThat(l.policy.feedback === "live");
        const work = await revision(db, a.id, a.head);
        return { answer: l.answer, report: await grade(l, work) };
      }
      const s = await findSubmission(db, item.id, b.submission);
      requireThat(s.copy === a.id);
      const existing = await latestReport(db, s.id);
      const report =
        existing?.report ??
        (await record(db, s.id, item.teacher!, await grade(l, s.body))).report;
      return { answer: report.reference ?? l.answer, report };
    },
  ),
  post(
    "/items/:item/grade",
    "gradeSubmission",
    z.strictObject({
      submission: id,
      review: z.string().trim().min(1).max(4000).optional(),
    }),
    ({ db, user, params: p }, b) =>
      gradeSubmission(db, user, p.item!, b.submission, b.review),
  ),
  get(
    "/items/:item/grades/:submission",
    "gradeHistory",
    async ({ db, user, params: p }) => {
      const c = await gradingAccess(db, user, p.item!),
        l = await lesson(db, c),
        s = await findSubmission(db, c.id, p.submission!);
      return {
        answer: l.answer,
        work: s.body,
        grades: (
          await db.query(
            "select * from grades where submission=$1 order by created",
            [s.id],
          )
        ).rows,
      };
    },
  ),
  get(
    "/assignments/:id/events",
    "readEvents",
    async ({ db, user, params: p }) => {
      const { item, a } = await owned(db, user, p.id!);
      await lesson(db, item);
      requireThat(a.duty === "annotator");
      const events = await recordedEvents(db, a.id);
      const last = events.at(-1);
      return { events, nextSeq: last ? last.seq + 1 : 1 };
    },
  ),
  post(
    "/assignments/:id/events",
    "captureEvents",
    z.strictObject({ events: z.array(event).min(1).max(200) }),
    async ({ db, user, params: p }, b) => {
      const { item, a } = await owned(db, user, p.id!);
      const l = await lesson(db, item);
      requireThat(a.duty === "annotator" && l.policy.record);
      let accepted = 0;
      let discarded = 0;
      for (const e of b.events) {
        if (
          !(await versionRecordingAllowed(db, item.id, a.id, e.action.version))
        ) {
          // The version was created while recording was disabled, or is not
          // part of this assignment. Never trust client-supplied event time.
          discarded += 1;
          continue;
        }
        const r = await db.query(
          "insert into events values($1,$2,$3,$4) on conflict(copy,seq) do update set seq=excluded.seq where events.action=excluded.action and events.at_ms=excluded.at_ms",
          [a.id, e.seq, e.atMs, e.action],
        );
        current(r.rowCount);
        accepted += 1;
      }
      return { accepted, discarded };
    },
  ),
  get(
    "/items/:item/replay/:copy",
    "replay",
    async ({ db, user, params: p }) => {
      const c = await itemAccess(db, p.item!, user, "teacher");
      await requireIndependentSubmission(db, c, user);
      await lesson(db, c);
      requireThat(
        (
          await db.query(
            "select 1 from assignments where id=$1 and item=$2 and duty='annotator'",
            [p.copy, c.id],
          )
        ).rowCount,
      );
      const events = await authorizedRecordedEvents(db, c.id, p.copy!);
      const gaps: number[][] = [];
      let next = 1;
      for (const e of events) {
        if (e.seq !== next) gaps.push([next, e.seq - 1]);
        next = e.seq + 1;
      }
      // Only versions referenced by legally recorded events are replayable;
      // revisions saved while recording was off stay in normal history but are
      // not disclosed through teaching replay.
      const referenced = (
        await db.query<{ created: Date; body: Doc }>(
          `select distinct on (r.id) r.id,r.created,r.body
           from events e join revisions r
             on r.copy=e.copy and r.id=e.action->>'version'
           where e.copy=$1
             and coalesce((
               select h.record from lesson_policy_history h
               where h.item=$2 and h.changed <= r.created
               order by h.changed desc limit 1
             ),false)
           order by r.id`,
          [p.copy, c.id],
        )
      ).rows.sort((a, b) => a.created.getTime() - b.created.getTime());
      return {
        events,
        gaps,
        paused: await pausedIntervals(db, c.id, p.copy!),
        versions: referenced.map((r) => r.body),
      };
    },
  ),
  get(
    "/items/:item/submissions/:submission",
    "teachingSubmission",
    async ({ db, user, params: p }) => {
      const c = await itemAccess(db, p.item!, user, "teacher");
      await requireIndependentSubmission(db, c, user);
      const source = (
        await db.query(
          `select s.id,s.stage,s.created,s.version,a.actor,a.id copy,r.body
           from submissions s
           join assignments a on a.id=s.copy
           join revisions r on r.copy=s.copy and r.id=s.version
           where s.id=$1 and a.item=$2`,
          [p.submission, c.id],
        )
      ).rows[0];
      requireThat(source, 404, "NOT_FOUND");
      return source;
    },
  ),
  get("/tasks/:task/learning", "classLearning", (ctx) => classLearning(ctx)),
  post(
    "/tasks/:task/learning/query",
    "filterLearning",
    learningFilter,
    classLearning,
  ),
];
