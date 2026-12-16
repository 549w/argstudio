import { type Db, type Doc, uid, requireThat, type Model } from "./db.ts";
import { spaceAccess } from "./identity.ts";
import type { Role, Stage } from "@arg/domain";
export type Item = {
  id: string;
  task: string;
  space: string | null;
  title: string;
  owner_id: string;
  teaching: boolean;
  teacher: string | null;
  workflow: boolean;
  question: Doc;
  starting_point: Doc | null;
  stage: Stage;
  deadline: Date | null;
  closed: boolean;
  epoch: number;
  current_final: string | null;
  space_name: string;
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
      "select c.*,t.title,t.space,t.owner_id,t.teacher,t.workflow,t.teaching,coalesce(s.title,'个人') space_name from cases c join tasks t on c.task=t.id left join spaces s on t.space=s.id where c.id=$1 for update of c",
      [item],
    )
  ).rows[0];
  requireThat(result);
  if (manager === "teacher") requireThat(result.teacher === user);
  else if (manager && result.owner_id !== user) {
    requireThat(manager === "schedule" && result.space);
    await spaceAccess(db, result.space, user, "manageTasks");
  }
  if (result.space) await spaceAccess(db, result.space, user);
  if (
    !result.closed &&
    result.deadline &&
    result.deadline.getTime() <= Date.now()
  ) {
    await db.query("update cases set closed=true,epoch=epoch+1 where id=$1", [
      item,
    ]);
    result.closed = true;
    result.epoch++;
    await announce(db, result, "closed");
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
      "select a.*,p.display inviter from assignments a join invitations i on i.copy=a.id join people p on p.id=i.sender where a.id=$1 and a.active",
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
    space: item.space_name,
    role: duty,
    inviter,
    organizationId: item.space,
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
  return {
    ...details(item, a.duty, a.inviter),
    id: a.id,
    documentId: item.question.documentId,
    taskDocumentId: item.id,
    versionId: a.head,
    submittedVersionId: last?.version ?? null,
  };
}
export async function notify(
  db: Db,
  task: string,
  actor: string,
  kind: string,
  copy?: string,
) {
  await db.query(
    "insert into notices(id,actor,task,kind,copy) values($1,$2,$3,$4,$5)",
    [uid(), actor, task, kind, copy],
  );
}
export async function announce(db: Db, item: Item, kind: string) {
  for (const a of (
    await db.query(
      "select id,actor from assignments where item=$1 and active",
      [item.id],
    )
  ).rows)
    await notify(db, item.task, a.actor, kind, a.id);
}
