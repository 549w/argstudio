import { get } from "./http.ts";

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
        delegate: string | null;
      }>(
        `select t.id,t.title,t.owner_id,t.teacher,t.delegate from tasks t
         where not t.archived and (
           t.owner_id=$1 or t.delegate=$1 or t.teacher=$1 or exists (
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
             p.id = any($3::text[]) or exists (
               select 1 from acceptances b join invitations i on i.id=b.invitation
               where i.task=$1 and b.actor=p.id and not b.revoked) or exists (
               select 1 from assignments a join cases c on c.id=a.item
               where c.task=$1 and a.actor=p.id and a.active))
           order by p.display,p.id`,
          [task.id, user, [task.owner_id, task.teacher, task.delegate]],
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
