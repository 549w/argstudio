import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { type Db, type Doc, uid, valid, current, requireThat } from "./db.ts";
import {
  OutsideTransaction,
  id,
  versionId,
  get,
  post,
  empty,
  type Context,
} from "./http.ts";
import { itemAccess, owned, announce, type Item } from "./access.ts";
import { policy, from, resolve } from "./tasks.ts";
import { revision } from "./documents.ts";
import { compare } from "./matching.ts";
import { critique } from "./ai.ts";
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
    method: l.policy.grading,
    reference: l.answer,
    answerVersion: l.answer.versionId,
    answerRef: l.answer_ref,
    workVersion: work.versionId,
    differences: compare(l.answer, work),
    ...(l.policy.grading === "ai"
      ? { evaluation: await critique(work, l.answer) }
      : {}),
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
async function unchangedLesson(db: Db, item: Item, before: Lesson) {
  const latest = await lesson(db, item);
  current(
    latest.answer_ref === before.answer_ref &&
      latest.released === before.released &&
      isDeepStrictEqual(latest.policy, before.policy),
  );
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
  if (l.policy.grading === "rules")
    await record(db, sid, c.teacher!, await grade(l, work));
}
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
    "select id from tasks where id=$1 and teacher=$2 and teaching and not archived for share",
    [p.task, user],
  );
  requireThat(authorized.rowCount);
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
        "select id from tasks where id=any($1::text[]) and teacher=$2 and teaching and not archived for share",
        [ids, user],
      );
      requireThat(granted.rowCount === ids.length);
      return (
        await db.query(
          `select c.task,c.id item,
 exists(select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=c.task and b.actor=$1 and i.duty='student' and not b.revoked) participating,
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
  get(
    "/items/:item/answer",
    "currentAnswer",
    async ({ db, user, params: p }) => {
      const c = await itemAccess(db, p.item!, user, "teacher");
      const l = await lesson(db, c);
      return { answerRef: l.answer_ref, answer: l.answer };
    },
  ),
  post(
    "/items/:item/answer",
    "replaceAnswer",
    z.strictObject({ expected: id, answer: from }),
    async ({ db, user, params: p }, b) => {
      const c = await itemAccess(db, p.item!, user, "teacher"),
        l = await lesson(db, c);
      current(l.answer_ref === b.expected);
      const d = await resolve(db, user, b.answer);
      valid(
        isDeepStrictEqual(d.source, c.question.source) &&
          isDeepStrictEqual(d.notation, c.question.notation),
      );
      const answerRef = uid();
      await db.query(
        "update lessons set answer=$1,released=false,answer_ref=$3 where item=$2",
        [d, c.id, answerRef],
      );
      return { version: d.versionId, answerRef };
    },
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
    async ({ db, user, params: p }, b) => {
      const c = await itemAccess(db, p.item!, user, "teacher");
      const l = await lesson(db, c);
      await db.query("update lessons set policy=$1,released=$2 where item=$3", [
        b,
        l.policy.feedback === b.feedback && l.released,
        c.id,
      ]);
      return b;
    },
  ),
  post(
    "/items/:item/release",
    "releaseLesson",
    empty,
    async ({ db, user, params: p }) => {
      const c = await itemAccess(db, p.item!, user, "teacher");
      const l = await lesson(db, c);
      valid(l.policy.feedback === "manual");
      if (!l.released) {
        await db.query("update lessons set released=true where item=$1", [
          c.id,
        ]);
        await announce(db, c, "released");
      }
      return { released: true };
    },
  ),
  post(
    "/assignments/:id/feedback",
    "feedback",
    z.strictObject({ submission: id.optional() }),
    async ({ db, user, params: p }, b) => {
      const { item, a } = await owned(db, user, p.id!);
      const l = await lesson(db, item);
      requireThat(
        a.duty === "student" && (l.policy.feedback !== "manual" || l.released),
      );
      if (!b.submission) {
        requireThat(
          l.policy.feedback === "live" ||
            (l.policy.mode === "demo" && l.released),
        );
        const work = await revision(db, a.id, a.head);
        if (l.policy.grading === "ai")
          return new OutsideTransaction(
            user,
            () => grade(l, work),
            async (fresh, report) => {
              const latest = await owned(fresh, user, a.id);
              current(latest.a.head === a.head);
              await unchangedLesson(fresh, latest.item, l);
              return { answer: l.answer, report };
            },
          );
        return { answer: l.answer, report: await grade(l, work) };
      }
      const s = await findSubmission(db, item.id, b.submission);
      requireThat(s.copy === a.id);
      const existing = await latestReport(db, s.id);
      if (!existing && l.policy.grading === "ai")
        return new OutsideTransaction(
          user,
          () => grade(l, s.body),
          async (fresh, report) => {
            const latest = await owned(fresh, user, a.id);
            await unchangedLesson(fresh, latest.item, l);
            // Another feedback request may have stored its result in the meantime.
            const prior = await latestReport(fresh, s.id);
            const saved =
              prior ?? (await record(fresh, s.id, item.teacher!, report));
            return {
              answer: saved.report.reference ?? l.answer,
              report: saved.report,
            };
          },
        );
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
    async ({ db, user, params: p }, b) => {
      const c = await itemAccess(db, p.item!, user, "teacher"),
        l = await lesson(db, c);
      const s = await findSubmission(db, c.id, b.submission);
      if (b.review) {
        const old = await latestReport(db, s.id);
        valid(old);
        return record(db, s.id, user, { ...old.report, review: b.review });
      }
      if (l.policy.grading === "ai") {
        const previous = await latestReport(db, s.id);
        return new OutsideTransaction(
          user,
          () => grade(l, s.body),
          async (fresh, report) => {
            const latest = await itemAccess(fresh, c.id, user, "teacher");
            await unchangedLesson(fresh, latest, l);
            current((await latestReport(fresh, s.id))?.id === previous?.id);
            return record(fresh, s.id, user, report);
          },
        );
      }
      return record(db, s.id, user, await grade(l, s.body));
    },
  ),
  get(
    "/items/:item/grades/:submission",
    "gradeHistory",
    async ({ db, user, params: p }) => {
      const c = await itemAccess(db, p.item!, user, "teacher"),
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
      requireThat(a.duty === "student");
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
      requireThat(a.duty === "student" && l.policy.record);
      for (const e of b.events) {
        await revision(db, a.id, e.action.version);
        const r = await db.query(
          "insert into events values($1,$2,$3,$4) on conflict(copy,seq) do update set seq=excluded.seq where events.action=excluded.action and events.at_ms=excluded.at_ms",
          [a.id, e.seq, e.atMs, e.action],
        );
        current(r.rowCount);
      }
      return { accepted: b.events.length };
    },
  ),
  get(
    "/items/:item/replay/:copy",
    "replay",
    async ({ db, user, params: p }) => {
      const c = await itemAccess(db, p.item!, user, "teacher");
      await lesson(db, c);
      requireThat(
        (
          await db.query("select 1 from assignments where id=$1 and item=$2", [
            p.copy,
            c.id,
          ])
        ).rowCount,
      );
      const events = await recordedEvents(db, p.copy!);
      const gaps = [];
      let next = 1;
      for (const e of events) {
        if (e.seq !== next) gaps.push([next, e.seq - 1]);
        next = e.seq + 1;
      }
      return {
        events,
        gaps,
        versions: (
          await db.query(
            "select body from revisions where copy=$1 order by created",
            [p.copy],
          )
        ).rows.map((r) => r.body),
      };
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
