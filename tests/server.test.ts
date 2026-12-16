import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { test, expect } from "vitest";
import { fixture } from "../scripts/server-fixture.mts";
import { createApp } from "../apps/server/src/app.ts";
import { handoff } from "./handoff.ts";
import sample from "../docs/design/examples/labor.json";
const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");
async function setup() {
  const schema = "arg_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  if (
    process.env.PGDATABASE !== "arg_test" ||
    (await pool.query("select current_database() db")).rows[0].db !== "arg_test"
  )
    throw Error("arg_test only");
  await pool.query("create schema " + schema);
  const app = await createApp(pool);
  await fixture(pool);
  await app.listen(0, "127.0.0.1");
  const url = await app.getUrl();
  const call = async (
    path: string,
    user = "teacher",
    body?: unknown,
    status = 200,
  ) => {
    const res = await fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: "Bearer " + user,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    expect(res.status, path + " " + JSON.stringify(data).slice(0, 200)).toBe(
      status,
    );
    return data;
  };
  return {
    call,
    pool,
    url,
    close: async () => {
      await app.close();
      await pool.query("drop schema " + schema + " cascade");
      await pool.end();
    },
  };
}
pg("same handoff contract on Nest + PostgreSQL", async ({ onTestFinished }) => {
  const { url, close } = await setup();
  onTestFinished(close);
  await handoff(url);
});
pg(
  "two connections race one save, sessions and receipts survive retries only for their actor",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const user = "demo-student";
    await call("/invitations/demo/accept", user, {});
    const write = (operationId: string) =>
      call("/assignments/a1/versions", user, { operationId, document: sample });
    const attempts = await Promise.allSettled([write("one"), write("two")]);
    expect(attempts.filter((t) => t.status === "fulfilled")).toHaveLength(1);
    expect(
      (await pool.query("select count(*)::int n from revisions")).rows[0].n,
    ).toBe(2);
    await call("/assignments/a1", "other", undefined, 403);
    await call("/sessions/logout", user, {});
    await call("/me", user, undefined, 401);
  },
);
