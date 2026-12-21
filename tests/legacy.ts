import { readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import { strict as assert } from "node:assert";
import { packResults } from "../apps/server/src/exchange.ts";
import type { Doc } from "../apps/server/src/db.ts";
import { digest, transaction } from "../apps/server/src/db.ts";
import sample from "../packages/contracts/examples/labor.json" with { type: "json" };
async function install(db: PoolClient, start: number, end: number) {
  for (let i = start; i <= end; i++) {
    const name = String(i).padStart(3, "0") + ".sql";
    const sql = (
      await readFile(
        new URL("../apps/server/migrations/" + name, import.meta.url),
        "utf8",
      )
    ).replaceAll("\r\n", "\n");
    await db.query(sql);
    await db.query("insert into migrations values($1,$2)", [name, digest(sql)]);
  }
}

// Reconstruct a populated pre-upgrade schema. No production data or deployment credentials.
export async function legacy(pool: Pool) {
  await transaction(pool, async (db) => {
    await db.query(
      "create table migrations(name text primary key,checksum text not null)",
    );
    await install(db, 1, 5);
    await db.query(`insert into people values('old','Old','mini:old'),('judge','Judge',null);
 insert into spaces values('shared','retired','old');
 insert into members(space,actor) values('shared','old');
 insert into sessions values ('${digest("old")}','old',now()+interval '1 hour')`);
    for (const copy of ["personal", "joint", "work"]) {
      await db.query(
        "insert into revisions(copy,id,author,body,phase) values($1,'ver-07','old',$2,'annotation')",
        [copy, sample],
      );
    }
    await db.query(
      "insert into revisions(copy,id,parent,author,body) values('personal','ver-08','ver-07','old',$1)",
      [{ ...sample, versionId: "ver-08" }],
    );
    await db.query(
      "insert into tasks(id,title,owner_id,workflow,teaching,notation) values('prior','case','old',false,false,$1)",
      [sample.notation],
    );
    await db.query(
      "insert into cases(id,task,question,stage,closed) values('prior-item','prior',$1,'annotation',true)",
      [sample],
    );
    await db.query(`insert into library values('personal','old',null,'ver-08',null),('joint','old','shared','ver-07',null);
 insert into invitations values('prior-link','prior-item','old','old','annotator',now()+interval '1 hour',false,'work');
 insert into assignments values('work','prior-item','old','annotator','ver-07',true);
 insert into submissions(id,copy,version,stage) values('sub','work','ver-07','annotation')`);
    await db.query(
      "insert into decisions(id,item,stage,reviewer,reviewed,result,reason) values('final','prior-item','annotation','judge',array['sub'],$1,'verified')",
      [sample],
    );
    await db.query(
      "update cases set current_final='final' where id='prior-item'",
    );
  });
}

export async function legacy010(pool: Pool) {
  await legacy(pool);
  await transaction(pool, async (db) => {
    await install(db, 6, 10);
    await db.query(`
      insert into submissions(id,copy,version,stage) values('cut-sub','work','ver-07','cut');
      insert into reviews(id,item,actor,category,reason,targets) values
      ('note','prior-item','judge','label','internal',array['sub']),
      ('early','prior-item','judge','cut','earlier stage',array['cut-sub']);
      insert into tasks(id,title,owner_id,workflow,teaching,notation,teacher)
        select 'lesson','old exercise','judge',false,true,notation,'judge' from tasks where id='prior';
      insert into cases(id,task,question,stage)
        select 'exercise','lesson',question,'annotation' from cases where id='prior-item';
      insert into lessons(item,answer,policy,answer_ref)
        select 'exercise',question,'{"feedback":"manual","mode":"practice","grading":"rules"}','00000000-0000-4000-8000-000000000010' from cases where id='exercise';
      insert into revisions(copy,id,author,body,phase)
        select 'student-work',id,author,body,phase from revisions where copy='work';
      insert into assignments(id,item,actor,duty,head,sender)
        values('student-work','exercise','old','student','ver-07','judge');
      insert into submissions(id,copy,version,stage) values('practice','student-work','ver-07','annotation');
      insert into grades(id,submission,by_actor,report)
        select 'grade','practice','judge',jsonb_build_object('answerRef',answer_ref,'reference',answer,'workVersion','ver-07') from lessons where item='exercise';`);
  });
}

// Used both by Vitest and after restarting a restored PostgreSQL data directory.
export async function verifyHistory(pool: Pool) {
  assert.deepEqual(
    (
      await pool.query(`select r.id,r.stage,r.outcome,r.feedback,r.anchors,r.reason,s.version
    from reviews r join submissions s on r.targets[1]=s.id and r.stage=s.stage
    where r.item='prior-item' order by r.id`)
    ).rows,
    [
      {
        id: "early",
        stage: "cut",
        outcome: "comment",
        feedback: null,
        anchors: [],
        reason: "earlier stage",
        version: "ver-07",
      },
      {
        id: "note",
        stage: "annotation",
        outcome: "comment",
        feedback: null,
        anchors: [],
        reason: "internal",
        version: "ver-07",
      },
    ],
  );
  const final =
    await pool.query(`select d.id,d.reviewer,r.author,r.body from cases c join decisions d on c.current_final=d.id
    join submissions s on s.id=any(d.reviewed) join revisions r on (r.copy,r.id)=(s.copy,s.version)
    where c.id='prior-item' and d.result=r.body`);
  assert.deepEqual(final.rows, [
    { id: "final", reviewer: "judge", author: "old", body: sample },
  ]);
  const progress =
    await pool.query(`select p.submission,g.id,p.version from student_progress p
    join grades g on g.submission=p.submission join lessons l on l.item=p.item
    where p.item='exercise' and g.report->>'answerRef'=l.answer_ref::text and g.report->'reference'=l.answer`);
  assert.deepEqual(progress.rows, [
    { submission: "practice", id: "grade", version: "ver-07" },
  ]);
  assert.equal(
    (await pool.query("select head from library where id='personal'")).rows[0]
      .head,
    "ver-08",
  );
}

// Recreate a populated schema before failure_code existed. Use the ZIP writer
// to produce real XLSX and JSON files, not an arbitrary byte-string payload.
export async function legacy013(pool: Pool) {
  await legacy(pool);
  const manifest = {
    format: "zip" as const,
    entries: [
      {
        name: "旧包",
        source: { assignment: "work", version: "ver-07" },
        document: sample as unknown as Doc,
      },
    ],
  };
  const bytes = await packResults(manifest);
  await transaction(pool, async (db) => {
    await install(db, 6, 13);
    await db.query(
      `insert into exports(id,actor,manifest,state,payload)
      values('historic','old',$1,'ready',$2),('pending','old',$1,'queued',null)`,
      [manifest, bytes],
    );
    await db.query(
      "insert into downloads(job,actor,created) values('historic','old','2026-01-02T03:04:05Z')",
    );
  });
  return bytes;
}

// A live, unsubmitted copy alongside the historic completed cases. Its old
// due notice must not acquire either an epoch or consent during migration.
export async function legacy016(pool: Pool) {
  await legacy010(pool);
  await transaction(pool, async (db) => {
    await install(db, 11, 16);
    await db.query(`
   insert into cases(id,task,question,stage,deadline,reminded_epoch)
   select 'old-open','prior',question,'annotation',now()+interval '6 hours',0 from cases where id='prior-item';
   insert into revisions(copy,id,author,body,phase)
   select 'old-copy',id,author,body,phase from revisions where copy='work';
   insert into assignments(id,item,actor,duty,head,sender)
   values('old-copy','old-open','old','annotator','ver-07','old');
   insert into subscriptions(actor,allowed) values('old',true);
   insert into notices(id,actor,task,copy,kind) values('old-due','old','prior','old-copy','due');
  `);
  });
}
