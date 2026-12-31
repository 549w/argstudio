import { subscriptionConfig } from "./notifications.ts";
import { automatic } from "./teaching.ts";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import {
  type Db,
  canonical,
  digest,
  current,
  requireThat,
  uid,
  valid,
} from "./db.ts";
import { list, owned, summary } from "./access.ts";
import {
  notificationRows,
  syncDueNotices,
  syncReviewReady,
} from "./noticeModel.ts";
import { append, revision, history, put } from "./documents.ts";
import { validate, documentInput } from "./validation.ts";
import { get, post, empty, id, versionId, type Context } from "./http.ts";
// Promoting a teaching task member to manager should not keep automatic
// student work that they never started. Submitted history is preserved.
export async function withdrawUnstartedTeachingWork(
  db: Db,
  task: string,
  actor: string,
) {
  await db.query(
    `update assignments set active=false
     where actor=$2 and duty='annotator' and active
       and item in (select id from cases where task=$1)
       and not exists(select 1 from submissions s where s.copy=assignments.id)`,
    [task, actor],
  );
}

const save = z.strictObject({ operationId: id, document: documentInput });
const submit = z.strictObject({ operationId: id, versionId });
async function write(
  { db, user, params: p }: Context,
  b: z.infer<typeof save> | z.infer<typeof submit>,
) {
  const { a, item } = await owned(db, user, p.id!);
  const request = digest(JSON.stringify(canonical([a.id, b])));
  await db.query("select pg_advisory_xact_lock(hashtextextended($1,1))", [
    user + ":" + b.operationId,
  ]);
  const prior = (
    await db.query(
      "select request,result from operations where actor=$1 and id=$2",
      [user, b.operationId],
    )
  ).rows[0];
  if (prior) {
    requireThat(prior.request === request, 409, "OPERATION_CONFLICT");
    return prior.result;
  }
  let result;
  if ("document" in b) {
    current(b.document.versionId === a.head);
    validate(b.document, item.question);
    const next = { ...b.document, versionId: uid() };
    await append(db, a.id, user, next, a.head, item.stage);
    await db.query("update assignments set head=$1 where id=$2", [
      next.versionId,
      a.id,
    ]);
    a.head = next.versionId;
    result = { assignment: await summary(db, item, a), document: next };
  } else {
    requireThat(!item.closed && a.duty !== "reviewer", 409, "CLOSED");
    current(
      (
        await db.query("select phase from revisions where copy=$1 and id=$2", [
          a.id,
          b.versionId,
        ])
      ).rows[0]?.phase === item.stage,
    );
    const d = await revision(db, a.id, b.versionId);
    valid(isDeepStrictEqual(d.source, item.question.source));
    result = { id: uid(), assignmentId: a.id, versionId: d.versionId };
    await db.query(
      "insert into submissions(id,copy,version,stage) values($1,$2,$3,$4)",
      [result.id, a.id, d.versionId, item.stage],
    );
    const meta = (
      await db.query<{ number: number; created: Date }>(
        "select count(*)::int number,max(created) created from submissions where copy=$1 and stage=$2",
        [a.id, item.stage],
      )
    ).rows[0]!;
    result = {
      ...result,
      number: meta.number,
      created: meta.created.toISOString(),
    };
    await automatic(db, item, d, result.id);
    await syncDueNotices(db, item.task);
    if (!item.teaching) await syncReviewReady(db, item.task);
  }
  await db.query("insert into operations values($1,$2,$3,$4,$5)", [
    user,
    b.operationId,
    request,
    a.id,
    result,
  ]);
  return result;
}
async function notices(db: Db, user: string, key?: string) {
  return notificationRows(db, user, key, Boolean(key));
}
export const assignments = [
  get(
    "/tasks/:task/next",
    "nextAssignment",
    async ({ db, user, params: p }) => {
      const mine = (await list(db, user)).filter((a) => a.taskId === p.task);
      requireThat(
        mine.length ||
          (
            await db.query(
              "select 1 from acceptances b join invitations i on i.id=b.invitation join tasks t on t.id=i.task where b.actor=$1 and not b.revoked and t.id=$2 and not t.archived",
              [user, p.task],
            )
          ).rowCount,
      );
      return {
        assignment:
          mine.find((a) => a.actions.submit && a.submittedVersionId === null) ??
          null,
      };
    },
  ),
  get("/assignments", "listMyAssignments", ({ db, user }) => list(db, user)),
  get("/assignments/:id", "openAssignment", async ({ db, user, params: p }) => {
    const { a, item } = await owned(db, user, p.id!);
    return {
      assignment: await summary(db, item, a),
      document: await revision(db, a.id, a.head),
    };
  }),
  get(
    "/assignments/:id/history",
    "assignmentHistory",
    async ({ db, user, params: p }) => {
      const { a } = await owned(db, user, p.id!);
      return {
        versions: await history(db, a.id),
        submissions: (
          await db.query(
            `select s.id,s.version,s.stage,s.created,o.id as "operationId"
             from submissions s left join operations o
               on o.actor=$2 and o.copy=s.copy and o.result->>'id'=s.id
             where s.copy=$1 order by s.seq`,
            [a.id, user],
          )
        ).rows,
      };
    },
  ),
  get(
    "/assignments/:id/versions/:version",
    "assignmentVersion",
    async ({ db, user, params: p }) => {
      const { a } = await owned(db, user, p.id!);
      return revision(db, a.id, p.version!);
    },
  ),
  post("/assignments/:id/versions", "saveVersion", save, write),
  post("/assignments/:id/submissions", "submitVersion", submit, write),
  post(
    "/assignments/:id/save-as",
    "retainCopy",
    z.strictObject({ version: versionId }),
    async ({ db, user, params: p }, b) => {
      const { a, item } = await owned(db, user, p.id!);
      return put(db, user, await revision(db, a.id, b.version), {
        task: item.task,
        assignment: a.id,
        inviter: a.inviter,
      });
    },
  ),
  get("/operations/:id", "receipt", async ({ db, user, params: p }) => {
    const row = (
      await db.query(
        "select copy,result from operations where actor=$1 and id=$2",
        [user, p.id],
      )
    ).rows[0];
    requireThat(row, 404, "NOT_FOUND");
    await owned(db, user, row.copy);
    return row.result;
  }),
  get("/notifications", "listNotifications", ({ db, user }) =>
    notices(db, user),
  ),
  get("/notifications/:id", "openNotice", async ({ db, user, params: p }) => {
    const [n] = await notices(db, user, p.id);
    requireThat(n);
    return n;
  }),
  post(
    "/notifications/read-all",
    "markAllRead",
    empty,
    async ({ db, user }) => {
      const result = await db.query(
        "update notices set seen=true where actor=$1 and not seen and resolved_at is null and exists(select from visible_notices v where v.id=notices.id and v.actor=$1)",
        [user],
      );
      return { ok: true, count: result.rowCount ?? 0 };
    },
  ),
  post(
    "/notifications/:id/read",
    "markRead",
    empty,
    async ({ db, user, params: p }) => {
      requireThat(
        (
          await db.query(
            "update notices set seen=true where actor=$1 and id=$2 and exists(select from visible_notices where id=$2 and actor=$1)",
            [user, p.id],
          )
        ).rowCount,
      );
      return { ok: true };
    },
  ),
  get("/subscriptions/config", "subscriptionConfig", async () =>
    subscriptionConfig(),
  ),
  get("/subscriptions", "readSubscription", async ({ db, user }) => ({
    allowed:
      (
        await db.query("select allowed from subscriptions where actor=$1", [
          user,
        ])
      ).rows[0]?.allowed ?? false,
  })),
  post(
    "/subscriptions",
    "subscription",
    z.strictObject({
      allowed: z.boolean(),
      deadline: z
        .strictObject({
          assignmentId: id,
          epoch: z.int().min(0),
          templateId: id,
        })
        .optional(),
    }),
    async ({ db, user }, b) => {
      await db.query(
        "insert into subscriptions values($1,$2) on conflict(actor) do update set allowed=excluded.allowed",
        [user, b.allowed],
      );
      if (!b.allowed) {
        valid(!b.deadline);
        await db.query("delete from deadline_grants where actor=$1", [user]);
      } else if (b.deadline) {
        const { assignmentId, epoch, templateId } = b.deadline;
        const { a, item } = await owned(db, user, assignmentId);
        requireThat(a.duty !== "reviewer");
        current(
          item.epoch === epoch &&
            !item.closed &&
            !!item.deadline &&
            templateId === subscriptionConfig().templateId,
        );
        const state = await summary(db, item, a);
        current(!state.submittedVersionId);
        current(
          !(
            await db.query(
              `select 1 from notices
               where actor=$1 and task=$2 and kind='due' and resolved_at is null
                 and delivery<>'pending'
                 and (copy=$3 or data->'copies' ? $3)`,
              [user, item.task, assignmentId],
            )
          ).rowCount,
        );
        await db.query(
          "insert into deadline_grants(copy,actor,epoch,template) values($1,$2,$3,$4) on conflict(copy) do update set epoch=excluded.epoch,template=excluded.template,actor=excluded.actor",
          [assignmentId, user, epoch, templateId],
        );
        // A late acceptance may have missed the case-wide deadline poll;
        // aggregate/resolve in-app due reminders from current grants/copies.
        await syncDueNotices(db, item.task);
      }
      return { allowed: b.allowed };
    },
  ),
];
