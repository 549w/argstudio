import { randomUUID } from "node:crypto";
import { test, expect } from "vitest";
import { Client } from "pg";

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
