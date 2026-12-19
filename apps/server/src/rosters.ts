import { z } from "zod";
import { get, post, title, id } from "./http.ts";
import { type Db, uid, requireThat } from "./db.ts";

const entry = z.strictObject({
  name: title,
  number: title,
  actor: id.optional(),
});
type Entry = z.output<typeof entry>;
async function roster(db: Db, teacher: string, key: string) {
  const r = (
    await db.query("select entries from rosters where teacher=$1 and id=$2", [
      teacher,
      key,
    ])
  ).rows[0];
  requireThat(r);
  return r.entries as Entry[];
}
// Names and student numbers are hints only. Only the teacher's explicit actor mapping can match a row.
function reconcile(
  entries: Entry[],
  students: { actor: string; submitted: boolean }[],
) {
  const people = new Map(students.map((s) => [s.actor, s.submitted]));
  const duplicates = (k: keyof Entry) => {
    const seen = new Set<string>(),
      repeated = new Set<string>();
    for (const row of entries) {
      const value = row[k];
      if (!value) continue;
      if (seen.has(value)) repeated.add(value);
      seen.add(value);
    }
    return repeated;
  };
  const names = duplicates("name"),
    numbers = duplicates("number"),
    actors = duplicates("actor");
  const matched = new Set<string>();
  const rows = entries.map((e) => {
    const issues: string[] = [];
    if (names.has(e.name)) issues.push("duplicateName");
    if (numbers.has(e.number)) issues.push("duplicateNumber");
    if (e.actor && actors.has(e.actor)) issues.push("actorConflict");
    if (!e.actor) issues.push("unmatched");
    const status =
      e.actor && people.has(e.actor)
        ? people.get(e.actor)
          ? "submitted"
          : "accepted"
        : "notAccepted";
    if (e.actor && !issues.length) matched.add(e.actor);
    return { ...e, status: issues.length ? "check" : status, issues };
  });
  return { rows, unmatched: students.filter((s) => !matched.has(s.actor)) };
}
export const rosters = [
  post(
    "/rosters",
    "saveRoster",
    z.strictObject({ title, entries: z.array(entry).min(1).max(3000) }),
    async ({ db, user }, b) => {
      const key = uid();
      await db.query("insert into rosters values($1,$2,$3,$4)", [
        key,
        user,
        b.title,
        JSON.stringify(b.entries),
      ]);
      return { id: key };
    },
  ),
  get(
    "/rosters",
    "listRosters",
    async ({ db, user }) =>
      (
        await db.query(
          "select id,title,entries from rosters where teacher=$1 order by title,id",
          [user],
        )
      ).rows,
  ),
  get(
    "/tasks/:task/rosters/:roster",
    "checkRoster",
    async ({ db, user, params: p }) => {
      const entries = await roster(db, user, p.roster!);
      requireThat(
        (
          await db.query(
            "select id from tasks where id=$1 and teacher=$2 and teaching and not archived",
            [p.task, user],
          )
        ).rowCount,
      );
      const students = (
        await db.query(
          `select distinct b.actor,exists(select 1 from submissions s join assignments a on a.id=s.copy join cases c on c.id=a.item
 where a.actor=b.actor and a.duty='student' and c.task=i.task) submitted
 from acceptances b join invitations i on i.id=b.invitation where i.task=$1 and not b.revoked and i.duty='student'`,
          [p.task],
        )
      ).rows;
      return reconcile(entries, students);
    },
  ),
];
