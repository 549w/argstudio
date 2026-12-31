import { isDeepStrictEqual as same } from "node:util";
import { cutAgreement } from "@arg/domain";
import { z } from "zod";
import { type Db, type Doc, uid, current, valid, requireThat } from "./db.ts";
import {
  type Item,
  owned,
  requireIndependentSubmission,
  stageReadyForReview,
  stageSubmissionState,
} from "./access.ts";
import {
  notifyAligned,
  notifyFinalized,
  notifyReview,
  syncDueNotices,
  syncReviewReady,
} from "./noticeModel.ts";
import { appendCopies, revision, checkNotation } from "./documents.ts";
import { get, post, id, versionId, type Context } from "./http.ts";
import { compare } from "./matching.ts";
import { publishable } from "./validation.ts";
import { effectiveSubmissions } from "./effectiveSubmissions.ts";
async function reviewed(db: Db, c: Item) {
  return effectiveSubmissions(db, c.id, c.stage);
}
function agreement(rows: { actor: string; body: Doc }[]) {
  return rows.flatMap((a, i) =>
    rows.slice(i + 1).map((b) => ({
      actors: [a.actor, b.actor],
      ...cutAgreement(a.body.annotations, b.body.annotations),
    })),
  );
}
async function reviewer({ db, user, params: p }: Context) {
  const { item, a } = await owned(db, user, p.id!);
  requireThat(a.duty === "reviewer");
  await requireIndependentSubmission(db, item, user);
  return { item, a };
}
async function authority(ctx: Context) {
  const { item, a } = await reviewer(ctx);
  return { item, a, rows: await reviewed(ctx.db, item) };
}
const targets = z.array(id).min(1);
const reason = z.string().trim().min(1).max(4000);
const reviewAnchor = z.strictObject({
  submission: id,
  element: z.string().min(1).optional(),
  start: z.int().min(0).optional(),
  end: z.int().min(0).optional(),
  quote: z.string().min(1).max(4000).optional(),
  occurrence: z.int().min(1).optional(),
});
function verify(expected: string[], ids: string[]) {
  const selected = new Set(expected);
  current(
    expected.length === ids.length &&
      selected.size === expected.length &&
      ids.every((id) => selected.has(id)),
  );
}
function spans(doc: Doc) {
  return doc.annotations.map((a) => a.span.join(":")).sort();
}
export const decisionInput = z.strictObject({
  epoch: z.int(),
  targets,
  expectedFinal: id.nullable(),
  version: versionId,
  reason,
});
export type DecisionInput = z.infer<typeof decisionInput>;

export async function prepareDecision(
  db: Db,
  user: string,
  id: string,
  b: DecisionInput,
) {
  const { item: c, a } = await owned(db, user, id);
  requireThat(a.duty === "reviewer");
  await requireIndependentSubmission(db, c, user);
  const rows = await reviewed(db, c);
  const ready = await stageReadyForReview(db, c);
  current(
    ready &&
      c.epoch === b.epoch &&
      c.current_final === b.expectedFinal &&
      b.version === a.head,
  );
  requireThat(rows.length > 0, 409, "VERSION_CONFLICT");
  verify(
    b.targets,
    rows.map((r) => r.id),
  );
  // Cutting remains a collaborative stage; final annotation accepts one or
  // more effective submissions through explicit human confirmation.
  if (c.stage === "cut" && !c.teaching)
    valid(rows.length >= 2, "Two independent submissions required");
  const cut = c.stage === "cut";
  const d = await revision(db, a.id, b.version);
  if (!cut) {
    publishable(d);
    await checkNotation(db, d.notation);
    if (c.current_final) {
      const prior = (
        await db.query("select result from decisions where id=$1", [
          c.current_final,
        ])
      ).rows[0].result;
      current(!same({ ...prior, versionId: d.versionId }, d));
    }
  } else valid(d.annotations.length > 0);
  return { item: c, assignment: a, rows, cut, doc: d };
}

export async function decideCase(
  db: Db,
  user: string,
  id: string,
  b: DecisionInput,
) {
  const { item: c, rows, cut, doc: d } = await prepareDecision(db, user, id, b);
  const result = cut
    ? {
        ...d,
        versionId: uid(),
        annotations: d.annotations.map((x) => ({ ...x, label: null })),
        relations: [],
        layout: {},
      }
    : d;
  const key = uid();
  await db.query(
    "insert into decisions(id,item,stage,reviewer,reviewed,result,reason,previous,agreement,method,epoch) values($1,$2,$3,$4,$5,$6,$7,$8,$9,'manual',$10)",
    [
      key,
      c.id,
      c.stage,
      user,
      b.targets,
      result,
      b.reason,
      c.current_final,
      cut ? JSON.stringify(agreement(rows)) : null,
      c.epoch,
    ],
  );
  if (cut) {
    const taskState = (
      await db.query<{ submission_closed: boolean; deadline: Date | null }>(
        "select submission_closed,deadline from tasks where id=$1",
        [c.task],
      )
    ).rows[0]!;
    const closedAfter =
      taskState.submission_closed ||
      Boolean(
        (c.deadline && c.deadline.getTime() <= Date.now()) ||
        (taskState.deadline && taskState.deadline.getTime() <= Date.now()),
      );
    await db.query(
      "update cases set epoch=epoch+1,stage='annotation',starting_point=$1,closed=$3 where id=$2",
      [result, c.id, closedAfter],
    );
    const copies = await db.query(
      "select id,head from assignments where item=$1 and active",
      [c.id],
    );
    await appendCopies(
      db,
      copies.rows.map((r) => ({ copy: r.id, user, parent: r.head })),
      result,
      "annotation",
    );
    await db.query("update assignments set head=$1 where item=$2 and active", [
      result.versionId,
      c.id,
    ]);
    await notifyAligned(db, {
      task: c.task,
      item: c.id,
      initiator: user,
    });
    await syncReviewReady(db, c.task);
    await syncDueNotices(db, c.task);
  } else {
    await db.query(
      "update cases set current_final=$1,closed=true,last_close=case when closed then last_close else epoch end,epoch=epoch+1 where id=$2",
      [key, c.id],
    );
    await notifyFinalized(db, {
      task: c.task,
      item: c.id,
      initiator: user,
    });
    await syncReviewReady(db, c.task);
    await syncDueNotices(db, c.task);
  }
  return { id: key, result, epoch: c.epoch + 1 };
}

export const review = [
  get(
    "/assignments/:id/workflow",
    "assignmentWorkflow",
    async ({ db, user, params: p }) => {
      const { item, a } = await owned(db, user, p.id!);
      const doc = await revision(db, a.id, a.head);
      const aligned = item.starting_point;
      const warnings: string[] = [];
      if (
        item.stage === "cut" &&
        (doc.relations.length || doc.annotations.some((x) => x.label !== null))
      )
        warnings.push("EARLY_ANNOTATIONS");
      if (aligned && !same(spans(doc), spans(aligned)))
        warnings.push("BOUNDARIES_CHANGED");
      const feedback =
        a.duty === "annotator" && !item.teaching
          ? (
              await db.query(
                `select r.id,r.created,r.category,r.feedback,s.id submission,s.version,s.stage,
       r.anchors
       from reviews r join submissions s on s.id=any(r.targets)
       where r.item=$1 and s.copy=$2 and r.feedback is not null order by r.created,r.id`,
                [item.id, a.id],
              )
            ).rows.map(({ anchors, ...row }) => ({
              ...row,
              elements: anchors
                .filter(
                  (a: { submission: string }) =>
                    a.submission === row.submission,
                )
                .map((a: { element: string }) => a.element),
            }))
          : [];
      return {
        workflow: item.workflow,
        stage: item.stage,
        versionId: a.head,
        alignedVersion: aligned?.versionId ?? null,
        warnings,
        feedback,
      };
    },
  ),
  // Only expose the caller's own copy from the actual decision. A later
  // resubmission during a reopening must not change the comparison.
  get(
    "/assignments/:id/final",
    "readFinal",
    async ({ db, user, params: p }) => {
      const { item, a } = await owned(db, user, p.id!);
      requireThat(a.duty === "annotator" && !item.teaching);
      const row = (
        await db.query<{
          decision: string;
          result: Doc;
          submission: string | null;
          work: Doc | null;
        }>(
          `select d.id decision,d.result,s.id submission,r.body work
      from decisions d left join submissions s on s.id=any(d.reviewed) and s.copy=$3
      left join revisions r on r.copy=s.copy and r.id=s.version
      where d.item=$1 and d.id=$2 and d.stage='annotation'`,
          [item.id, item.current_final, a.id],
        )
      ).rows[0];
      requireThat(row, 404, "NOT_FOUND");
      return {
        ...row,
        differences: row.work ? compare(row.result, row.work) : null,
      };
    },
  ),
  get(
    "/assignments/:id/review-sources/:submission",
    "reviewSource",
    async (ctx) => {
      const { item } = await reviewer(ctx);
      const source = (
        await ctx.db.query(
          `select s.id,s.stage,s.created,s.version,a.actor,r.body from submissions s
 join assignments a on a.id=s.copy join revisions r on r.copy=s.copy and r.id=s.version
 where s.id=$1 and a.item=$2 and (
   (a.active and a.duty<>'reviewer' and s.stage=(select stage from cases where id=$2))
   or exists(select 1 from decisions d where d.item=$2 and s.id=any(d.reviewed))
   or exists(select 1 from reviews rv where rv.item=$2 and s.id=any(rv.targets))
 )`,
          [ctx.params.submission, item.id],
        )
      ).rows[0];
      requireThat(source, 404, "NOT_FOUND");
      return source;
    },
  ),
  get("/assignments/:id/comparison", "compareSubmissions", async (ctx) => {
    const { item: c, rows } = await authority(ctx);
    const state = await stageSubmissionState(ctx.db, c);
    return {
      closed: c.closed,
      ready: await stageReadyForReview(ctx.db, c),
      assigned: state.assigned,
      submitted: state.submitted,
      epoch: c.epoch,
      stage: c.stage,
      current: c.current_final,
      rows,
      agreement: c.stage === "cut" ? agreement(rows) : [],
      decisions: (
        await ctx.db.query(
          "select * from decisions where item=$1 order by created",
          [c.id],
        )
      ).rows,
      notes: (
        await ctx.db.query(
          "select *,stage=$2 and targets <@ $3::text[] as current from reviews where item=$1 order by created,id",
          [c.id, c.stage, rows.map((r) => r.id)],
        )
      ).rows,
    };
  }),
  post(
    "/assignments/:id/reviews",
    "recordReview",
    z.strictObject({
      category: z.enum(["cut", "label", "relation", "graph", "expert"]),
      reason,
      targets,
      anchors: z.array(reviewAnchor).max(1000).default([]),
      outcome: z
        .enum(["comment", "approved", "changes", "disputed", "resolved"])
        .default("comment"),
      resolves: id.optional(),
      feedback: reason.optional(),
    }),
    async (ctx, b) => {
      const { item, rows } = await authority(ctx);
      // Public comments are opt-in, per submission, and never bypass teaching policy.
      if (b.feedback) valid(!item.teaching && b.targets.length === 1);
      valid(new Set(b.targets).size === b.targets.length);
      valid((b.outcome === "resolved") === !!b.resolves);
      if (b.resolves) {
        const prior = (
          await ctx.db.query(
            "select targets from reviews where id=$1 and item=$2 and stage=$3 and outcome='disputed'",
            [b.resolves, item.id, item.stage],
          )
        ).rows[0];
        valid(prior);
        verify(b.targets, prior.targets);
      }
      const sources = new Map(rows.map((r) => [r.id, r.body]));
      current(b.targets.every((x) => sources.has(x)));
      const normalizedAnchors: {
        submission: string;
        element?: string;
        start?: number;
        end?: number;
        quote?: string;
      }[] = [];
      for (const anchor of b.anchors) {
        const { submission, element } = anchor;
        valid(b.targets.includes(submission));
        const source = sources.get(submission)!;
        const points = Array.from(source.source.text);
        const hasRange = anchor.start !== undefined || anchor.end !== undefined;
        if (element !== undefined) {
          valid(
            !hasRange &&
              anchor.quote === undefined &&
              anchor.occurrence === undefined,
            "anchor",
          );
          const mark = source.annotations.some((a) => a.id === element);
          const relation = source.relations.some((r) => r.id === element);
          valid(
            b.category === "relation"
              ? relation
              : b.category === "cut" || b.category === "label"
                ? mark
                : mark || relation,
            element,
          );
          normalizedAnchors.push({ submission, element });
          continue;
        }
        let start = anchor.start;
        let end = anchor.end;
        if (start === undefined || end === undefined) {
          valid(
            start === undefined &&
              end === undefined &&
              anchor.quote !== undefined,
            "anchor",
          );
          const query = Array.from(anchor.quote!);
          const matches: number[] = [];
          for (
            let index = 0;
            index + query.length <= points.length;
            index += 1
          ) {
            let equal = true;
            for (let offset = 0; offset < query.length; offset += 1) {
              if (points[index + offset] !== query[offset]) {
                equal = false;
                break;
              }
            }
            if (equal) matches.push(index);
          }
          valid(matches.length > 0, "anchor quote not found in source text");
          if (matches.length > 1) {
            const occurrence = anchor.occurrence;
            valid(
              occurrence !== undefined &&
                occurrence >= 1 &&
                occurrence <= matches.length,
              `anchor quote is ambiguous (${matches.length} matches at code point offsets ${matches.join(", ")}); specify occurrence or start/end`,
            );
            start = matches[occurrence! - 1]!;
          } else {
            valid(
              anchor.occurrence === undefined || anchor.occurrence === 1,
              "anchor occurrence out of range",
            );
            start = matches[0]!;
          }
          end = start! + query.length;
          normalizedAnchors.push({
            submission,
            start: start!,
            end,
            quote: anchor.quote!,
          });
          continue;
        }
        valid(start! >= 0 && end! > start! && end! <= points.length, "anchor");
        if (anchor.quote !== undefined)
          valid(points.slice(start!, end!).join("") === anchor.quote, "anchor");
        valid(anchor.occurrence === undefined, "anchor");
        normalizedAnchors.push({
          submission,
          start: start!,
          end: end!,
          ...(anchor.quote !== undefined ? { quote: anchor.quote } : {}),
        });
      }
      const key = uid();
      await ctx.db.query(
        "insert into reviews(id,item,actor,category,reason,targets,stage,anchors,outcome,resolves,feedback) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [
          key,
          item.id,
          ctx.user,
          b.category,
          b.reason,
          b.targets,
          item.stage,
          JSON.stringify(normalizedAnchors),
          b.outcome,
          b.resolves,
          b.feedback,
        ],
      );
      await notifyReview(ctx.db, {
        task: item.task,
        item: item.id,
        initiator: ctx.user,
        targets: b.targets,
        feedback: b.feedback ?? null,
      });
      return { id: key };
    },
  ),
  post("/assignments/:id/decisions", "decideCase", decisionInput, (ctx, b) =>
    decideCase(ctx.db, ctx.user, ctx.params.id!, b),
  ),
];
