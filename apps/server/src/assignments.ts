import { automatic } from "./teaching.ts";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { digest, type Db, current, requireThat, uid, valid } from "./db.ts";
import { itemAccess, owned, details, summary, notify } from "./access.ts";
import { append, revision, history, put } from "./documents.ts";
import { validate, documentInput } from "./validation.ts";
import { get, post, empty, id, type Context } from "./http.ts";
export async function invitation(
  { db, user, params: p }: Context,
  accept: boolean,
) {
  const key = (
    await db.query("select item,actor from invitations where id=$1", [p.id])
  ).rows[0];
  requireThat(key, 410, "UNAVAILABLE");
  requireThat(key.actor === user);
  const item = await itemAccess(db, key.item, user);
  const i = (
    await db.query(
      "select i.*,p.display inviter from invitations i join people p on p.id=i.sender where i.id=$1",
      [p.id],
    )
  ).rows[0];
  requireThat(!i.revoked && i.expires > new Date(), 410, "UNAVAILABLE");
  const existing = (
    await db.query(
      "select * from assignments where item=$1 and actor=$2 and active",
      [item.id, user],
    )
  ).rows[0];
  if (!accept)
    return {
      ...details(item, i.duty, i.inviter),
      status: existing ? "accepted" : "pending",
    };
  if (!existing) {
    requireThat(!item.closed && !item.current_final, 409, "CLOSED");
    const initial = item.starting_point ?? item.question;
    await append(db, i.copy, user, initial);
    await db.query("update revisions set phase=$1 where copy=$2 and id=$3", [
      item.stage,
      i.copy,
      initial.versionId,
    ]);
    await db.query(
      "insert into assignments(id,item,actor,duty,head) values($1,$2,$3,$4,$5)",
      [i.copy, item.id, user, i.duty, initial.versionId],
    );
    await notify(db, item.task, user, "assigned", i.copy);
  }
  const { a } = await owned(db, user, existing?.id ?? i.copy);
  return summary(db, item, a);
}
async function list(db: Db, user: string) {
  const items = (
    await db.query(
      "select a.id from assignments a join cases c on c.id=a.item join tasks t on t.id=c.task where a.actor=$1 and a.active and (t.space is null or exists(select from members m where m.space=t.space and m.actor=$1 and m.active)) order by c.id",
      [user],
    )
  ).rows;
  const result = [];
  for (const { id } of items) {
    const { a, item } = await owned(db, user, id);
    result.push(await summary(db, item, a));
  }
  return result;
}
function canonical(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x === "object")
    return Object.fromEntries(
      Object.entries(x)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return x;
}
const save = z.strictObject({ operationId: id, document: documentInput });
const submit = z.strictObject({ operationId: id, versionId: id });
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
    await append(db, a.id, user, next, a.head);
    await db.query("update revisions set phase=$1 where copy=$2 and id=$3", [
      item.stage,
      a.id,
      next.versionId,
    ]);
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
    await automatic(db, item, d, result.id);
    await notify(db, item.task, item.owner_id, "submitted");
    for (const r of (
      await db.query(
        "select id,actor from assignments where item=$1 and duty='reviewer' and active",
        [item.id],
      )
    ).rows)
      await notify(db, item.task, r.actor, "review-ready", r.id);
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
export const assignments = [
  get("/invitations/:id", "previewInvitation", (ctx) => invitation(ctx, false)),
  post("/invitations/:id/accept", "acceptInvitation", empty, (ctx) =>
    invitation(ctx, true),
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
            "select id,version,stage,created from submissions where copy=$1 order by seq",
            [a.id],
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
    z.strictObject({ version: id }),
    async ({ db, user, params: p }, b) => {
      const { a, item } = await owned(db, user, p.id!);
      return put(db, user, await revision(db, a.id, b.version), null, {
        task: item.task,
        assignment: a.id,
        inviter: a.inviter,
        space: item.space,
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
  get(
    "/notifications",
    "listNotifications",
    async ({ db, user }) =>
      (
        await db.query(
          'select id,task as "taskId",kind,copy as "assignmentId",seen as read,created as "createdAt" from notices where actor=$1 order by created desc',
          [user],
        )
      ).rows,
  ),
  post(
    "/notifications/:id/read",
    "markRead",
    empty,
    async ({ db, user, params: p }) => {
      requireThat(
        (
          await db.query(
            "update notices set seen=true where actor=$1 and id=$2",
            [user, p.id],
          )
        ).rowCount,
      );
      return { ok: true };
    },
  ),
  post(
    "/subscriptions",
    "subscription",
    z.strictObject({ allowed: z.boolean() }),
    async ({ db, user }, b) => {
      await db.query(
        "insert into subscriptions values($1,$2) on conflict(actor) do update set allowed=excluded.allowed",
        [user, b.allowed],
      );
      return b;
    },
  ),
];
