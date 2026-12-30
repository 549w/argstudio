import { get } from "./http.ts";
import { requireThat, valid, type Db } from "./db.ts";

type Cursor = { t: string; a: string };
function encodeCursor(value: Cursor) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}
function decodeCursor(value: string): Cursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as Partial<Cursor>;
    valid(
      typeof parsed.t === "string" &&
        Number.isFinite(Date.parse(parsed.t)) &&
        typeof parsed.a === "string" &&
        parsed.a.length > 0,
      "cursor",
    );
    return { t: parsed.t as string, a: parsed.a };
  } catch {
    valid(false, "cursor");
    throw Error("unreachable");
  }
}
const single = (value: unknown): string | undefined => {
  if (Array.isArray(value)) return single(value[0]);
  return typeof value === "string" ? value : undefined;
};
async function taskAccessible(db: Db, task: string, user: string) {
  return Boolean(
    (
      await db.query(
        `select 1 from tasks t where t.id=$1 and not t.archived and (
           task_manager(t,$2) or exists(
             select 1 from acceptances b join invitations i on i.id=b.invitation
             where i.task=t.id and b.actor=$2 and not b.revoked and not b.declined)
         )`,
        [task, user],
      )
    ).rowCount,
  );
}

// People from tasks the current account can already view. Grouped by task and
// deduplicated across tasks; never a site-wide directory or address book.
export const members = [
  get("/history-members", "historyMembers", async ({ db, user }) => {
    const tasks = (
      await db.query<{
        id: string;
        title: string;
        owner_id: string;
        teacher: string | null;
      }>(
        `select t.id,t.title,t.owner_id,t.teacher from tasks t
         where not t.archived and (
           task_manager(t,$1) or exists (
             select 1 from acceptances b join invitations i on i.id=b.invitation
             where i.task=t.id and b.actor=$1 and not b.revoked))
         order by t.title,t.id`,
        [user],
      )
    ).rows;
    const grouped: {
      id: string;
      title: string;
      members: { actor: string; display: string; avatar: string | null }[];
    }[] = [];
    const people = new Map<
      string,
      {
        actor: string;
        display: string;
        avatar: string | null;
        tasks: { id: string; title: string }[];
      }
    >();
    for (const task of tasks) {
      const rows = (
        await db.query<{
          actor: string;
          display: string;
          avatar: string | null;
        }>(
          `select p.id actor,p.display,p.avatar from people p
           where p.id<>$2 and (
             p.id = any($3::text[]) or exists(select from task_managers m where m.task=$1 and m.actor=p.id) or exists (
               select 1 from acceptances b join invitations i on i.id=b.invitation
               where i.task=$1 and b.actor=p.id and not b.revoked) or exists (
               select 1 from assignments a join cases c on c.id=a.item
               where c.task=$1 and a.actor=p.id and a.active))
           order by p.display,p.id`,
          [task.id, user, [task.owner_id, task.teacher]],
        )
      ).rows;
      if (!rows.length) continue;
      const seen = new Set<string>();
      const list = rows.filter((row) => {
        if (seen.has(row.actor)) return false;
        seen.add(row.actor);
        const person = people.get(row.actor) ?? {
          ...row,
          tasks: [],
        };
        person.tasks.push({ id: task.id, title: task.title });
        people.set(row.actor, person);
        return true;
      });
      grouped.push({ id: task.id, title: task.title, members: list });
    }
    return {
      tasks: grouped,
      people: [...people.values()].sort((a, b) =>
        a.display.localeCompare(b.display, "zh-CN"),
      ),
    };
  }),
];

export const collaborators = [
  get("/collaborators", "collaborators", async ({ db, user, query }) => {
    const q = single(query?.q)?.trim() ?? "";
    valid(q.length <= 80, "q");
    const rawLimit = single(query?.limit);
    let limit = 20;
    if (rawLimit !== undefined) {
      valid(/^\d+$/.test(rawLimit), "limit");
      limit = Number(rawLimit);
      valid(limit >= 1 && limit <= 50, "limit");
    }
    const task = single(query?.task)?.trim() || null;
    let excludeTask = "00000000-0000-0000-0000-000000000000";
    if (task) {
      valid(task.length <= 200, "task");
      requireThat(await taskAccessible(db, task, user), 403, "FORBIDDEN");
      excludeTask = task;
    }
    const cursorRaw = single(query?.cursor);
    const cursor = cursorRaw ? decodeCursor(cursorRaw) : null;
    const params: unknown[] = [
      user,
      excludeTask,
      q,
      cursor?.t ?? null,
      cursor?.a ?? null,
      limit + 1,
    ];
    const rows = (
      await db.query<{
        actor: string;
        display: string;
        avatar: string | null;
        last_at: Date;
        shared_count: number;
      }>(
        `with accessible_tasks as (
           select t.id,t.created_at,t.owner_id,t.teacher
           from tasks t
           where not t.archived and (
             task_manager(t,$1) or exists(
               select 1 from acceptances b join invitations i on i.id=b.invitation
               where i.task=t.id and b.actor=$1 and not b.revoked and not b.declined)
           )
         ),
         task_members as (
           select t.id task,t.owner_id actor from accessible_tasks t
           union select t.id,t.teacher from accessible_tasks t where t.teacher is not null
           union select t.id,m.actor from accessible_tasks t join task_managers m on m.task=t.id
           union select t.id,r.actor from accessible_tasks t join task_reviewers r on r.task=t.id
           union select t.id,b.actor from accessible_tasks t
             join invitations i on i.task=t.id
             join acceptances b on b.invitation=i.id
             where not b.revoked and not b.declined
           union select t.id,a.actor from accessible_tasks t
             join cases c on c.task=t.id join assignments a on a.item=c.id where a.active
         ),
         activities as (
           select tm.task,tm.actor,t.created_at at
           from task_members tm join accessible_tasks t on t.id=tm.task
           union all
           select i.task,b.actor,b.accepted
           from acceptances b join invitations i on i.id=b.invitation
           join accessible_tasks t on t.id=i.task
           where not b.revoked and not b.declined
           union all
           select c.task,a.actor,s.created
           from submissions s join assignments a on a.id=s.copy
           join cases c on c.id=a.item join accessible_tasks t on t.id=c.task
           union all
           select c.task,d.reviewer,d.created
           from decisions d join cases c on c.id=d.item
           join accessible_tasks t on t.id=c.task
           union all
           select c.task,rv.actor,rv.created
           from reviews rv join cases c on c.id=rv.item
           join accessible_tasks t on t.id=c.task
           union all
           select c.task,r.author,r.created
           from revisions r join assignments a on a.id=r.copy
           join cases c on c.id=a.item join accessible_tasks t on t.id=c.task
         ),
         visible_people as (
           select tm.actor,count(distinct tm.task)::int shared_count
           from task_members tm
           where tm.actor<>$1
             and not (tm.task=$2::text and tm.actor in (
               select tm2.actor from task_members tm2 where tm2.task=$2::text
             ))
           group by tm.actor
         ),
         latest as (
           select actor,max(at) last_at from activities
           where actor<>$1
           group by actor
         )
         select v.actor,p.display,p.avatar,l.last_at,v.shared_count
         from visible_people v join latest l on l.actor=v.actor
         join people p on p.id=v.actor
         where ($3::text='' or strpos(lower(p.display),lower($3::text))>0)
           and not exists(select 1 from task_members tm where tm.task=$2::text and tm.actor=v.actor)
           and ($4::timestamptz is null or l.last_at < $4::timestamptz
             or (l.last_at = $4::timestamptz and l.actor > $5::text))
         order by l.last_at desc,v.actor asc
         limit $6`,
        params,
      )
    ).rows;
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      people: page.map((row) => ({
        actor: row.actor,
        display: row.display,
        avatar: row.avatar,
        lastCollaboratedAt: row.last_at.toISOString(),
        sharedTaskCount: row.shared_count,
      })),
      nextCursor:
        hasMore && last
          ? encodeCursor({ t: last.last_at.toISOString(), a: last.actor })
          : null,
    };
  }),
];
