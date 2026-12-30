import type { Db } from "./db.ts";

export async function lessonProgress(db: Db, task: string) {
  return new Map(
    (
      await db.query<{
        item: string;
        feedback: string;
        released: boolean;
        graded: number;
      }>(
        `select l.item,l.policy->>'feedback' feedback,l.released,
           (select count(distinct a.actor)::int from assignments a
            join lateral (select id from submissions s
              where s.copy=a.id and s.stage=c.stage order by s.seq desc limit 1) latest on true
            where a.item=l.item and a.active and a.duty<>'reviewer'
              and exists(select 1 from grades g where g.submission=latest.id)) graded
         from lessons l join cases c on c.id=l.item where c.task=$1 order by l.item`,
        [task],
      )
    ).rows.map((row) => [
      row.item,
      {
        feedback: row.feedback,
        released: row.released,
        graded: row.graded,
      },
    ]),
  );
}
