import type { Db, Doc } from "./db.ts";

export type EffectiveSubmission = {
  id: string;
  copy: string;
  actor: string;
  display: string;
  version: string;
  stage: string;
  created: Date;
  body: Doc;
};

// One definition of the current effective submission set: active non-reviewer
// assignments for the case's current stage, latest submission per person.
// Revoked assignments stay in history but never enter current decisions or
// automatic agreement checks.
export async function effectiveSubmissions(
  db: Db,
  item: string,
  stage: string,
): Promise<EffectiveSubmission[]> {
  return (
    await db.query<EffectiveSubmission>(
      `select distinct on (a.actor) s.id,a.actor,p.display,s.copy,s.version,s.stage,s.created,r.body
       from submissions s
       join assignments a on a.id=s.copy
       join people p on p.id=a.actor join revisions r on r.copy=s.copy and r.id=s.version
       where a.item=$1 and a.active and a.duty<>'reviewer' and s.stage=$2
       order by a.actor,s.seq desc`,
      [item, stage],
    )
  ).rows;
}
