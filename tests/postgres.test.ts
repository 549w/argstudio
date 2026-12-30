import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, expect } from "vitest";
import { Client, Pool } from "pg";
import { digest, migrate } from "../apps/server/src/db.ts";
import labor from "../packages/contracts/examples/labor.json" with { type: "json" };

// Test-only schema. Does not define application tables or migrations.
test.skipIf(process.env.ARG_TEST_PG !== "1")(
  "PostgreSQL: retries and concurrent version updates",
  async () => {
    const schema = "arg_probe_" + randomUUID().replaceAll("-", "");
    const a = new Client(),
      b = new Client();
    await a.connect();
    try {
      await b.connect();
      expect(["arg_test"]).toContain(
        (await a.query("select current_database() as db")).rows[0].db,
      );
      await a.query(`CREATE SCHEMA ${schema}`);
      try {
        await a.query(
          `CREATE TABLE ${schema}.receipts(op text primary key, version integer not null)`,
        );
        const insert = (c: Client) =>
          c.query(
            `INSERT INTO ${schema}.receipts VALUES ($1,7) ON CONFLICT DO NOTHING`,
            ["demo"],
          );
        const update = (c: Client) =>
          c.query(
            `UPDATE ${schema}.receipts SET version=8 WHERE op=$1 AND version=7`,
            ["demo"],
          );
        for (const action of [insert, update]) {
          const pair = await Promise.all([action(a), action(b)]);
          expect(pair.map((r) => r.rowCount).sort()).toEqual([0, 1]);
        }
        expect(
          (await b.query(`SELECT version FROM ${schema}.receipts`)).rows,
        ).toEqual([{ version: 8 }]);
      } finally {
        await a.query(`DROP SCHEMA ${schema} CASCADE`);
      }
    } finally {
      await Promise.all([a.end(), b.end()]);
    }
  },
);

test.skipIf(process.env.ARG_TEST_PG !== "1")(
  "PostgreSQL: empty migration and upgrade from 020 preserve business data",
  async () => {
    const schema = "arg_mig_" + randomUUID().replaceAll("-", "");
    const emptySchema = "arg_empty_" + randomUUID().replaceAll("-", "");
    const pool = new Pool({ options: "-c search_path=" + schema, max: 2 });
    const empty = new Pool({
      options: "-c search_path=" + emptySchema,
      max: 2,
    });
    try {
      expect(
        (await pool.query("select current_database() db")).rows[0].db,
      ).toBe("arg_test");
      await pool.query(`CREATE SCHEMA ${schema}`);
      await pool.query(`CREATE SCHEMA ${emptySchema}`);
      // Build the 020 schema exactly as the historical migrations did.
      await pool.query(
        "create table migrations(name text primary key, checksum text not null)",
      );
      for (let i = 1; i <= 20; i += 1) {
        const name = String(i).padStart(3, "0") + ".sql";
        const sql = (
          await readFile(
            new URL("../apps/server/migrations/" + name, import.meta.url),
            "utf8",
          )
        ).replaceAll("\r\n", "\n");
        await pool.query(sql);
        await pool.query("insert into migrations values($1,$2)", [
          name,
          digest(sql),
        ]);
      }
      // Populate representative pre-021 business data.
      await pool.query(
        "insert into people(id,display,wechat) values('u1','老师','mini:u1'),('u2','学生',null)",
      );
      await pool.query(
        "insert into sessions(digest,actor,expires) values($1,'u1',now()+interval '1 hour')",
        [digest("t1")],
      );
      await pool.query(
        "insert into revisions(copy,id,author,body,phase) values('doc1','v1','u1',$1,'annotation')",
        [labor],
      );
      await pool.query(
        "insert into library(id,owner_id,head,origin) values('doc1','u1','v1',null)",
      );
      await pool.query(
        "insert into tasks(id,title,owner_id,workflow,teaching,notation,teacher) values('task1','旧任务','u1',false,true,$1,'u1')",
        [labor.notation],
      );
      await pool.query(
        "insert into cases(id,task,question,stage) values('case1','task1',$1,'annotation')",
        [labor],
      );
      await pool.query(
        "insert into lessons(item,answer,policy,answer_ref) values('case1',$1,$2,$3)",
        [
          labor,
          JSON.stringify({
            feedback: "manual",
            mode: "practice",
            grading: "ai",
            studentAI: true,
            record: false,
          }),
          "00000000-0000-4000-8000-000000000010",
        ],
      );
      await pool.query(
        "insert into decisions(id,item,stage,reviewer,reviewed,result,reason) values('d1','case1','annotation','u1',array['sub1'],$1,'historical')",
        [labor],
      );
      await migrate(pool);
      const names = (
        await pool.query("select name from migrations order by name")
      ).rows.map((row: { name: string }) => row.name);
      expect(names).toHaveLength(34);
      expect(names.at(-1)).toBe("034.sql");
      expect(
        (await pool.query("select to_regclass('rosters') is null as dropped"))
          .rows[0].dropped,
      ).toBe(true);
      expect(
        (await pool.query("select name from migrations order by name")).rows,
      ).toEqual(
        (await pool.query("select name from migrations order by name")).rows,
      );
      // Forward migration preserves data and normalizes stored policy.
      expect(
        (await pool.query("select policy from lessons where item='case1'"))
          .rows[0].policy,
      ).toEqual({ feedback: "manual", record: false });
      expect(
        (await pool.query("select display,avatar from people where id='u1'"))
          .rows[0],
      ).toEqual({ display: "老师", avatar: null });
      expect(
        (await pool.query("select head from library where id='doc1'")).rows[0]
          .head,
      ).toBe("v1");
      expect(
        (await pool.query("select method,epoch from decisions where id='d1'"))
          .rows[0],
      ).toEqual({ method: "manual", epoch: null });
      expect(
        (await pool.query("select display from people where id='system'"))
          .rows[0].display,
      ).toBe("系统");
      for (const table of [
        "oauth_clients",
        "oauth_grants",
        "oauth_codes",
        "oauth_tokens",
        "agent_previews",
        "agent_batches",
        "agent_confirmations",
        "agent_operations",
        "share_codes",
      ])
        expect(
          (await pool.query("select count(*)::int n from " + table)).rows[0].n,
        ).toBe(0);
      // 026 backfills teaching policy history and relaxes share scene invitations.
      expect(
        (
          await pool.query(
            "select feedback,record from lesson_policy_history where item='case1'",
          )
        ).rows,
      ).toEqual([{ feedback: "manual", record: false }]);
      const columns = (
        await pool.query(
          "select table_name,column_name,is_nullable from information_schema.columns where table_schema=current_schema() and ((table_name='agent_confirmations' and column_name in ('client','grant_id','summary_client')) or (table_name='agent_batches' and column_name in ('client','grant_id')) or (table_name='agent_previews' and column_name in ('client','grant_id')) or (table_name='share_codes' and column_name in ('invitation','open_invitation'))) order by table_name,column_name",
        )
      ).rows;
      expect(columns).toHaveLength(7);
      expect(
        columns.filter((row: { table_name: string }) =>
          ["share_codes"].includes(row.table_name),
        ),
      ).toEqual([]);
      // A fresh empty schema migrates to the same final version.
      await migrate(empty);
      const fresh = (
        await empty.query("select name from migrations order by name")
      ).rows.map((row: { name: string }) => row.name);
      expect(fresh).toEqual(names);
      await migrate(empty);
      expect(
        (await empty.query("select count(*)::int n from migrations")).rows[0].n,
      ).toBe(34);
    } finally {
      await pool.query("drop schema if exists " + schema + " cascade");
      await pool.query("drop schema if exists " + emptySchema + " cascade");
      await Promise.all([pool.end(), empty.end()]);
    }
  },
  30000,
);

test.skipIf(process.env.ARG_TEST_PG !== "1")(
  "PostgreSQL: upgrade from 025 preserves OAuth, agent, share and lesson data",
  async () => {
    const schema = "arg_up25_" + randomUUID().replaceAll("-", "");
    const pool = new Pool({ options: "-c search_path=" + schema, max: 2 });
    try {
      expect(
        (await pool.query("select current_database() db")).rows[0].db,
      ).toBe("arg_test");
      await pool.query(`CREATE SCHEMA ${schema}`);
      await pool.query(
        "create table migrations(name text primary key, checksum text not null)",
      );
      for (let i = 1; i <= 25; i += 1) {
        const name = String(i).padStart(3, "0") + ".sql";
        const sql = (
          await readFile(
            new URL("../apps/server/migrations/" + name, import.meta.url),
            "utf8",
          )
        ).replaceAll("\r\n", "\n");
        await pool.query(sql);
        await pool.query("insert into migrations values($1,$2)", [
          name,
          digest(sql),
        ]);
      }
      await pool.query(
        "insert into people(id,display,wechat) values('u1','老师','mini:u1')",
      );
      await pool.query(
        "insert into revisions(copy,id,author,body,phase) values('doc1','v1','u1',$1,'annotation')",
        [labor],
      );
      await pool.query(
        "insert into library(id,owner_id,head,origin) values('doc1','u1','v1',null)",
      );
      await pool.query(
        "insert into tasks(id,title,owner_id,workflow,teaching,notation,teacher) values('task1','旧任务','u1',false,true,$1,'u1')",
        [labor.notation],
      );
      await pool.query(
        "insert into cases(id,task,question,stage) values('case1','task1',$1,'annotation')",
        [labor],
      );
      await pool.query(
        "insert into lessons(item,answer,policy,answer_ref) values('case1',$1,$2,'00000000-0000-4000-8000-000000000010')",
        [labor, JSON.stringify({ feedback: "manual", record: true })],
      );
      await pool.query(
        "insert into oauth_clients(id,name,redirect_uris) values('c1','旧应用',array['http://127.0.0.1:9999/cb'])",
      );
      await pool.query(
        "insert into oauth_grants(id,actor,client,scope,resource) values('g1','u1','c1','arg:read','https://arg.example/mcp')",
      );
      await pool.query(
        "insert into agent_previews(id,actor,target_kind,target,base_version,request,result,diagnostics,expires) values('p1','u1','library','doc1','v1','req',$1,'[]',now()+interval '1 hour')",
        [labor],
      );
      await pool.query(
        "insert into agent_batches(id,actor,operation,preview,target_kind,target,base_version,result_version,previous) values('b1','u1','op','p1','library','doc1','v1','v1',$1)",
        [labor],
      );
      await pool.query(
        "insert into agent_confirmations(id,actor,action,target,content_digest,payload,summary,expires) values('k1','u1','invite','task1','digest','{}'::jsonb,'{}'::jsonb,now()+interval '1 hour')",
      );
      await pool.query(
        "insert into invitations(id,item,actor,sender,duty,expires,initial_copy,task) values('i1','case1','u1','u1','annotator',now()+interval '1 day','a1','task1')",
      );
      await pool.query(
        "insert into revisions(copy,id,author,body,phase) values('a1','v1','u1',$1,'annotation')",
        [labor],
      );
      await pool.query(
        "insert into assignments(id,item,actor,duty,head,sender) values('a1','case1','u1','annotator','v1','u1')",
      );
      await pool.query(
        "insert into share_codes(scene,task,invitation,actor,expires) values('scene1','task1','i1','u1',now()+interval '1 day')",
      );
      await migrate(pool);
      expect(
        (
          await pool.query(
            "select client,grant_id from agent_batches where id='b1'",
          )
        ).rows[0],
      ).toEqual({ client: null, grant_id: null });
      expect(
        (
          await pool.query(
            "select count(*)::int n from agent_confirmations where id='k1'",
          )
        ).rows[0].n,
      ).toBe(1);
      // 034 retires share scenes that referenced open invitations while
      // preserving the named invitation itself and its acceptance state.
      expect(
        (
          await pool.query(
            "select count(*)::int n from share_codes where scene='scene1'",
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (await pool.query("select revoked from invitations where id='i1'"))
          .rows[0].revoked,
      ).toBe(false);
      expect(
        (
          await pool.query(
            "select count(*)::int n from information_schema.columns where table_schema=current_schema() and table_name='share_codes' and column_name in ('invitation','open_invitation')",
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await pool.query(
            "select feedback,record,changed = '-infinity'::timestamptz as old from lesson_policy_history where item='case1'",
          )
        ).rows[0],
      ).toEqual({ feedback: "manual", record: true, old: true });
      // The partial unique index allows a new pending record for the same
      // operation while preserving legacy history rows.
      await pool.query(
        "insert into agent_confirmations(id,actor,action,target,content_digest,payload,summary,expires,client,grant_id,operation) values('k2','u1','invite','task1','d2','{}'::jsonb,'{}'::jsonb,now()+interval '1 hour','c1','g1','op')",
      );
      await pool.query(
        "insert into agent_confirmations(id,actor,action,target,content_digest,payload,summary,expires,client,grant_id,operation,status) values('k3','u1','invite','task1','d3','{}'::jsonb,'{}'::jsonb,now()+interval '1 hour','c1','g1','op','denied')",
      );
      await expect(
        pool.query(
          "insert into agent_confirmations(id,actor,action,target,content_digest,payload,summary,expires,client,grant_id,operation) values('k4','u1','invite','task1','d4','{}'::jsonb,'{}'::jsonb,now()+interval '1 hour','c1','g1','op')",
        ),
      ).rejects.toThrow();
      expect(
        (await pool.query("select activated_at from invitations where id='i1'"))
          .rows[0].activated_at,
      ).toBeInstanceOf(Date);
      expect(
        (await pool.query("select count(*)::int n from migrations")).rows[0].n,
      ).toBe(34);
    } finally {
      await pool.query("drop schema if exists " + schema + " cascade");
      await pool.end();
    }
  },
  30000,
);

test.skipIf(process.env.ARG_TEST_PG !== "1")(
  "PostgreSQL: upgrade from 026 adds share activation state and retires open invitations",
  async () => {
    const schema = "arg_up26_" + randomUUID().replaceAll("-", "");
    const pool = new Pool({ options: "-c search_path=" + schema, max: 2 });
    try {
      expect(
        (await pool.query("select current_database() db")).rows[0].db,
      ).toBe("arg_test");
      await pool.query(`CREATE SCHEMA ${schema}`);
      await pool.query(
        "create table migrations(name text primary key, checksum text not null)",
      );
      for (let i = 1; i <= 26; i += 1) {
        const name = String(i).padStart(3, "0") + ".sql";
        const sql = (
          await readFile(
            new URL("../apps/server/migrations/" + name, import.meta.url),
            "utf8",
          )
        ).replaceAll("\r\n", "\n");
        await pool.query(sql);
        await pool.query("insert into migrations values($1,$2)", [
          name,
          digest(sql),
        ]);
      }
      await pool.query(
        "insert into people(id,display,wechat) values('u1','老师','mini:u1')",
      );
      await pool.query(
        "insert into revisions(copy,id,author,body,phase) values('doc1','v1','u1',$1,'annotation')",
        [labor],
      );
      await pool.query(
        "insert into library(id,owner_id,head,origin) values('doc1','u1','v1',null)",
      );
      await pool.query(
        "insert into tasks(id,title,owner_id,workflow,teaching,notation,teacher) values('task1','旧任务','u1',false,true,$1,'u1')",
        [labor.notation],
      );
      await pool.query(
        "insert into cases(id,task,question,stage) values('case1','task1',$1,'annotation')",
        [labor],
      );
      await pool.query(
        "insert into invitations(id,item,actor,sender,duty,expires,initial_copy,task) values('i1','case1','u1','u1','annotator',now()+interval '1 day','a1','task1')",
      );
      await pool.query(
        "insert into invitations(id,task,item,actor,sender,duty,restricted,expires) values('i2','task1',null,null,'u1','annotator',false,now()+interval '1 day')",
      );
      await pool.query(
        "insert into share_codes(scene,task,invitation,actor,expires) values('scene1','task1','i1','u1',now()+interval '1 day')",
      );
      await migrate(pool);
      const rows = (
        await pool.query(
          "select id,revoked,activated_at from invitations order by id",
        )
      ).rows as Array<{
        id: string;
        revoked: boolean;
        activated_at: Date | null;
      }>;
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ id: "i1", revoked: false });
      expect(rows[1]).toMatchObject({ id: "i2", revoked: true });
      for (const row of rows) {
        expect(row.activated_at).toBeInstanceOf(Date);
      }
      expect(
        (await pool.query("select name from migrations where name='027.sql'"))
          .rowCount,
      ).toBe(1);
      await migrate(pool);
      expect(
        (await pool.query("select count(*)::int n from migrations")).rows[0].n,
      ).toBe(34);
    } finally {
      await pool.query("drop schema if exists " + schema + " cascade");
      await pool.end();
    }
  },
  30000,
);
