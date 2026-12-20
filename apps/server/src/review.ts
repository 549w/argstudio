import { isDeepStrictEqual as same } from "node:util";
import { z } from "zod";
import { type Db, type Doc, uid, current, valid, requireThat } from "./db.ts";
import { type Item, owned, announce } from "./access.ts";
import { appendCopies, revision, checkNotation } from "./documents.ts";
import { get, post, id, versionId, type Context } from "./http.ts";
import { compare } from "./matching.ts";
import { publishable } from "./validation.ts";
async function reviewed(db: Db, c: Item) {
  return (
    await db.query<{ id: string; actor: string; version: string; body: Doc }>(
      "select distinct on (a.actor) s.id,a.actor,s.version,r.body from submissions s join assignments a on a.id=s.copy join revisions r on r.copy=s.copy and r.id=s.version where a.item=$1 and s.stage=$2 order by a.actor,s.seq desc",
      [c.id, c.stage],
    )
  ).rows;
}
// Provisional pairwise Dice coefficient; no automatic acceptance threshold.
function agreement(rows: { actor: string; body: Doc }[]) {
  const pairs = [];
  for (const [i, a] of rows.entries()) {
    const left = new Set(a.body.annotations.map((x) => x.span.join(":")));
    for (const b of rows.slice(i + 1)) {
      const right = new Set(b.body.annotations.map((x) => x.span.join(":")));
      const n = left.size + right.size;
      const ratio = n
        ? (2 * [...left].filter((x) => right.has(x)).length) / n
        : null;
      pairs.push({
        actors: [a.actor, b.actor],
        ratio,
        warn: ratio === null || ratio <= 0.8,
      });
    }
  }
  return pairs;
}
async function reviewer({ db, user, params: p }: Context) {
  const { item, a } = await owned(db, user, p.id!);
  requireThat(a.duty === "reviewer");
  return { item, a };
}
async function authority(ctx: Context) {
  const { item, a } = await reviewer(ctx);
  return { item, a, rows: await reviewed(ctx.db, item) };
}
const targets = z.array(id).min(1);
const reason = z.string().trim().min(1).max(4000);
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
 where s.id=$1 and a.item=$2`,
          [ctx.params.submission, item.id],
        )
      ).rows[0];
      requireThat(source, 404, "NOT_FOUND");
      return source;
    },
  ),
  get("/assignments/:id/comparison", "compareSubmissions", async (ctx) => {
    const { item: c, rows } = await authority(ctx);
    return {
      closed: c.closed,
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
      anchors: z
        .array(z.strictObject({ submission: id, element: z.string().min(1) }))
        .max(1000)
        .default([]),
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
      for (const { submission, element } of b.anchors) {
        valid(b.targets.includes(submission));
        const source = sources.get(submission)!;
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
          JSON.stringify(b.anchors),
          b.outcome,
          b.resolves,
          b.feedback,
        ],
      );
      await announce(
        ctx.db,
        item,
        "review",
        b.feedback ? { submission: b.targets[0] } : { reviewers: true },
      );
      return { id: key };
    },
  ),
  post(
    "/assignments/:id/decisions",
    "decideCase",
    z.strictObject({
      epoch: z.int(),
      targets,
      expectedFinal: id.nullable(),
      version: versionId,
      reason,
    }),
    async (ctx, b) => {
      const { db, user } = ctx;
      const { a, item: c, rows } = await authority(ctx);
      current(
        c.closed &&
          c.epoch === b.epoch &&
          c.current_final === b.expectedFinal &&
          b.version === a.head,
      );
      verify(
        b.targets,
        rows.map((r) => r.id),
      );
      if (c.workflow && !c.teaching)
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
        "insert into decisions(id,item,stage,reviewer,reviewed,result,reason,previous,agreement) values($1,$2,$3,$4,$5,$6,$7,$8,$9)",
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
        ],
      );
      if (cut) {
        await db.query(
          "update cases set epoch=epoch+1,stage='annotation',starting_point=$1,closed=false,deadline=null where id=$2",
          [result, c.id],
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
        await db.query(
          "update assignments set head=$1 where item=$2 and active",
          [result.versionId, c.id],
        );
      } else
        await db.query(
          "update cases set current_final=$1,epoch=epoch+1 where id=$2",
          [key, c.id],
        );
      await announce(db, c, cut ? "aligned" : "finalized");
      return { id: key, result, epoch: c.epoch + 1 };
    },
  ),
];
