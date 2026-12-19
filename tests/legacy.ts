import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { digest, transaction } from "../apps/server/src/db.ts";
import sample from "../packages/contracts/examples/labor.json";

// Reconstruct a populated pre-upgrade schema. No production data or deployment credentials.
export async function legacy(pool: Pool) {
  await transaction(pool, async (db) => {
    await db.query(
      "create table migrations(name text primary key,checksum text not null)",
    );
    for (const name of [
      "001.sql",
      "002.sql",
      "003.sql",
      "004.sql",
      "005.sql",
    ]) {
      const sql = (
        await readFile(
          new URL("../apps/server/migrations/" + name, import.meta.url),
          "utf8",
        )
      ).replaceAll("\r\n", "\n");
      await db.query(sql);
      await db.query("insert into migrations values($1,$2)", [
        name,
        digest(sql),
      ]);
    }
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
