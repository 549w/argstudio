import { Pool } from "pg";
import { pathToFileURL } from "node:url";
import sample from "../packages/contracts/examples/labor.json" with { type: "json" };
import { migrate, transaction, digest } from "../apps/server/src/db.ts";
import { question } from "../apps/server/src/validation.ts";
import type { Doc } from "../apps/server/src/db.ts";
export async function requireTestDatabase(pool: Pool) {
  if (
    process.env.NODE_ENV === "production" ||
    process.env.ARG_TEST_PG !== "1" ||
    process.env.PGDATABASE !== "arg_test" ||
    !["127.0.0.1", "localhost"].includes(process.env.PGHOST ?? "") ||
    (await pool.query("select current_database() db")).rows[0].db !== "arg_test"
  )
    throw Error("Use only an isolated local arg_test database");
}

export async function fixture(pool: Pool) {
  await requireTestDatabase(pool);
  await migrate(pool);
  await transaction(pool, async (db) => {
    for (const actor of [
      "demo-student",
      "other",
      "teacher",
      "reviewer",
      "reviewer2",
      "delegate",
      "unrelated",
    ]) {
      await db.query("insert into people(id,display) values($1,$1)", [actor]);
      await db.query(
        "insert into sessions values($1,$2,now()+interval '1 hour')",
        [digest(actor), actor],
      );
    }
    await db.query(
      "insert into tasks(id,title,owner_id,workflow,teaching,notation) values('t1','劳务合同案练习','teacher',false,false,$1)",
      [sample.notation],
    );
    await db.query(
      "insert into cases(id,task,question,stage) values('td1','t1',$1,'annotation')",
      [question(sample as unknown as Doc)],
    );
    await db.query(
      "insert into invitations(id,item,actor,sender,duty,expires,initial_copy,task) values('demo','td1','demo-student','teacher','annotator',now()+interval '1 day','a1','t1')",
    );
  });
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const pool = new Pool();
  try {
    await fixture(pool);
  } finally {
    await pool.end();
  }
}
