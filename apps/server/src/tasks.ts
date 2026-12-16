import { z } from "zod";
import { isDeepStrictEqual as same } from "node:util";
import { id, title, post, get } from "./http.ts";
import { type Db, type Doc, requireThat, uid, valid, current } from "./db.ts";
import { library, revision } from "./documents.ts";
import { validate, question, documentInput } from "./validation.ts";
import { spaceAccess } from "./identity.ts";
import { itemAccess, announce, notify, owned, summary } from "./access.ts";
export const policy = z.strictObject({
  mode: z.enum(["demo", "practice"]),
  feedback: z.enum(["live", "submitted", "manual"]),
  grading: z.enum(["rules", "ai"]),
  studentAI: z.boolean().default(false),
  record: z.boolean().default(true),
});
export const from = z.union([
  z.strictObject({ document: documentInput }),
  z.strictObject({ library: id, version: id }),
  z.strictObject({ assignment: id, version: id }),
  z.strictObject({ decision: id, item: id }),
]);
const material = z.strictObject({
  from,
  answer: from.optional(),
  deadline: z.iso.datetime().optional(),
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
async function taskOwner(db: Db, task: string, user: string, govern = false) {
  const t = (
    await db.query("select * from tasks where id=$1 for update", [task])
  ).rows[0];
  requireThat(t);
  if (t.owner_id !== user) {
    requireThat(govern && t.space);
    await spaceAccess(db, t.space, user, "manageTasks");
  }
  if (t.space) await spaceAccess(db, t.space, user);
  return t;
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
  valid(same(t.notation, d.notation) && t.teaching === !!b.answer);
  const item = uid(),
    origin = "document" in b.from ? { upload: true } : b.from;
  await db.query(
    "insert into cases(id,task,question,stage,deadline,origin) values($1,$2,$3,$4,$5,$6)",
    [
      item,
      task,
      question(d),
      t.workflow ? "cut" : "annotation",
      b.deadline,
      origin,
    ],
  );
  if (b.answer) {
    requireThat(t.teacher === user);
    const answer = await resolve(db, user, b.answer);
    valid(same(answer.source, d.source) && same(answer.notation, d.notation));
    const settings =
      teaching ??
      (
        await db.query(
          "select l.policy from lessons l join cases c on c.id=l.item where c.task=$1 order by c.id limit 1",
          [task],
        )
      ).rows[0].policy;
    await db.query("insert into lessons(item,answer,policy) values($1,$2,$3)", [
      item,
      answer,
      settings,
    ]);
  }
  return item;
}
const targets = z
  .array(
    z.strictObject({
      actor: id,
      duty: z.enum(["annotator", "student", "reviewer"]),
      kind: title.optional(),
    }),
  )
  .min(1)
  .max(100);
async function distribute(
  db: Db,
  task: string,
  user: string,
  items: string[],
  targetsIn: z.infer<typeof targets>,
  expires?: string,
) {
  const t = await taskOwner(db, task, user);
  const invitations = [];
  valid(items.length * targetsIn.length <= 1000);
  for (const item of [...new Set(items)].sort()) {
    const c = await itemAccess(db, item, user, true);
    valid(c.task === task && !c.closed && !c.current_final);
    for (const target of targetsIn) {
      if (target.kind && target.kind !== c.question.metadata.kind) continue;
      valid(
        target.duty === "reviewer" ||
          target.duty === (t.teaching ? "student" : "annotator"),
      );
      if (t.space) await spaceAccess(db, t.space, target.actor);
      const existing = (
        await db.query(
          "select id,duty from invitations where item=$1 and actor=$2 and not revoked and expires>now() order by expires desc limit 1",
          [item, target.actor],
        )
      ).rows[0];
      if (existing) {
        current(existing.duty === target.duty);
        invitations.push({ item, actor: target.actor, id: existing.id });
        continue;
      }
      const token = uid();
      await db.query(
        "insert into invitations(id,item,actor,sender,duty,expires,copy) values($1,$2,$3,$4,$5,coalesce($6::timestamptz,now()+interval '7 days'),$7)",
        [token, item, target.actor, user, target.duty, expires, uid()],
      );
      await notify(db, task, target.actor, "invited");
      invitations.push({ id: token, item, actor: target.actor });
    }
  }
  valid(invitations.length);
  return invitations;
}
export const tasks = [
  post(
    "/tasks",
    "publishTask",
    z.strictObject({
      title,
      space: id.optional(),
      workflow: z.boolean().default(false),
      teaching: policy.optional(),
      materials: z.array(material).min(1).max(100),
      targets: targets.optional(),
    }),
    async ({ db, user }, b) => {
      if (b.space) await spaceAccess(db, b.space, user, "create");
      const task = uid(),
        items: string[] = [];
      for (const m of b.materials) {
        const d = await resolve(db, user, m.from);
        if (!items.length)
          await db.query(
            "insert into tasks values($1,$2,$3,$4,$5,$6,$7,case when $6 then $3 else null end)",
            [
              task,
              b.title,
              user,
              b.space,
              b.workflow,
              !!b.teaching,
              d.notation,
            ],
          );
        items.push(await addItem(db, task, user, m, d, b.teaching));
      }
      return {
        id: task,
        items,
        invitations: b.targets
          ? await distribute(db, task, user, items, b.targets)
          : [],
      };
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
      items: z.array(id).min(1),
      targets,
      expires: z.iso.datetime().optional(),
    }),
    ({ db, user, params: p }, b) =>
      distribute(db, p.task!, user, b.items, b.targets, b.expires),
  ),
  get(
    "/tasks",
    "myTasks",
    async ({ db, user }) =>
      (
        await db.query(
          "select distinct t.id,t.title,t.space,t.owner_id=$1 as created,t.teaching,t.workflow from tasks t join cases c on c.task=t.id left join assignments a on a.item=c.id and a.active and a.actor=$1 where (t.owner_id=$1 or t.teacher=$1 or a.id is not null or exists(select from spaces s where s.id=t.space and s.owner_id=$1)) and (t.space is null or exists(select from members m where m.actor=$1 and m.space=t.space and m.active))",
          [user],
        )
      ).rows,
  ),
  get(
    "/tasks/:task/progress",
    "taskProgress",
    async ({ db, user, params: p }) => {
      await taskOwner(db, p.task!, user, true);
      const rows = [];
      for (const { id } of (
        await db.query("select id from cases where task=$1 order by id", [
          p.task,
        ])
      ).rows) {
        const item = await itemAccess(db, id, user, "schedule");
        const participants = [];
        for (const a of (
          await db.query(
            "select a.*,p.display inviter from assignments a join invitations i on i.copy=a.id join people p on p.id=i.sender where a.item=$1 and a.active",
            [id],
          )
        ).rows)
          participants.push({
            ...(await summary(db, item, a)),
            actor: a.actor,
          });
        rows.push({
          id,
          stage: item.stage,
          epoch: item.epoch,
          deadline: item.deadline,
          closed: item.closed,
          final: item.current_final,
          participants,
        });
      }
      return rows;
    },
  ),
  post(
    "/tasks/:task/owner",
    "delegateTask",
    z.strictObject({ actor: id }),
    async ({ db, user, params: p }, b) => {
      const t = await taskOwner(db, p.task!, user, true);
      if (t.space) await spaceAccess(db, t.space, b.actor);
      // Reassignment changes scheduling duties only.
      await db.query("update tasks set owner_id=$1 where id=$2", [
        b.actor,
        p.task,
      ]);
      return { ok: true };
    },
  ),
  get(
    "/invitations",
    "pendingInvitations",
    async ({ db, user }) =>
      (
        await db.query(
          "select i.id,i.item from invitations i join cases c on c.id=i.item join tasks t on t.id=c.task where i.actor=$1 and not i.revoked and expires>now() and (t.space is null or exists(select from members m where m.space=t.space and m.actor=$1 and active)) and not exists(select from assignments a where a.item=i.item and a.actor=i.actor and a.active)",
          [user],
        )
      ).rows,
  ),
  post(
    "/items/:item/revoke",
    "revokeAccess",
    z.strictObject({ actor: id }),
    async ({ db, user, params: p }, b) => {
      const c = await itemAccess(db, p.item!, user, "schedule");
      await db.query(
        "update invitations set revoked=true where item=$1 and actor=$2",
        [c.id, b.actor],
      );
      await db.query(
        "update assignments set active=false where item=$1 and actor=$2",
        [c.id, b.actor],
      );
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
      const c = await itemAccess(db, p.item!, user, "schedule");
      current(c.epoch === b.epoch);
      if (b.action === "reschedule")
        valid(!c.closed && b.deadline !== undefined);
      if (b.deadline) valid(Date.parse(b.deadline) > Date.now());
      if (b.action === "close" && c.closed) return { epoch: c.epoch };
      await db.query(
        "update cases set epoch=epoch+1,closed=$2,deadline=$3 where id=$1",
        [
          c.id,
          b.action === "close",
          b.action === "close" ? c.deadline : (b.deadline ?? null),
        ],
      );
      await announce(db, c, b.action);
      return { epoch: c.epoch + 1 };
    },
  ),
];
