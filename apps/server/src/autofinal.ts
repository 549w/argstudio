import { identicalDocuments } from "@arg/domain";
import { type Db, uid } from "./db.ts";
import { diagnostics } from "./validation.ts";
import { effectiveSubmissions } from "./effectiveSubmissions.ts";

type ClosedCase = {
  id: string;
  task: string;
  stage: string;
  epoch: number;
  current_final: string | null;
  closed: boolean;
  teaching: boolean;
};

function validForFinal(doc: Parameters<typeof diagnostics>[0]) {
  try {
    return diagnostics(doc).length === 0;
  } catch {
    return false;
  }
}

// DD-019: after a non-teaching final annotation close, at least two distinct
// active annotators must have identical, schema-valid latest submissions.
// Cutting, teaching and revoked assignments never trigger this rule.
export async function autoFinalize(db: Db, item: string) {
  const c = (
    await db.query<ClosedCase>(
      `select c.id,c.task,c.stage,c.epoch,c.current_final,c.closed,t.teaching
       from cases c join tasks t on t.id=c.task where c.id=$1 for update of c`,
      [item],
    )
  ).rows[0];
  if (!c || !c.closed || c.teaching || c.stage === "cut" || c.current_final)
    return null;
  const rows = await effectiveSubmissions(db, c.id, c.stage);
  if (rows.length < 2) return null;
  if (!rows.every((row) => validForFinal(row.body))) return null;
  const first = rows[0]!.body;
  if (!rows.every((row) => identicalDocuments(first, row.body))) return null;
  const prior = await db.query(
    "select 1 from decisions where item=$1 and stage=$2 and method='automatic' and epoch=$3",
    [c.id, c.stage, c.epoch],
  );
  if (prior.rowCount) return null;
  const key = uid();
  const result = { ...first, versionId: uid() };
  await db.query(
    `insert into decisions(id,item,stage,reviewer,reviewed,result,reason,previous,agreement,method,epoch)
     values($1,$2,$3,'system',$4,$5,$6,$7,null,'automatic',$8)`,
    [
      key,
      c.id,
      c.stage,
      rows.map((row) => row.id),
      result,
      "完全一致 · 自动入库",
      c.current_final,
      c.epoch,
    ],
  );
  const updated = await db.query(
    "update cases set current_final=$1 where id=$2 and current_final is null and closed and epoch=$3",
    [key, c.id, c.epoch],
  );
  if (!updated.rowCount) {
    await db.query("delete from decisions where id=$1", [key]);
    return null;
  }
  await db.query(
    `insert into notices(id,actor,task,kind,copy)
     select gen_random_uuid()::text,a.actor,$2,'finalized',a.id from assignments a
     where a.item=$1 and a.active`,
    [c.id, c.task],
  );
  return key;
}
