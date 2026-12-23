import { Pool, type PoolClient } from "pg";
import { readFile, readdir } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import type { components } from "@arg/contracts";
export type Model = components["schemas"];
export type Doc = Model["Document"];
export type Db = PoolClient;
export const uid = () => randomUUID() as string;
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
export function canonical(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x === "object")
    return Object.fromEntries(
      Object.entries(x)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return x;
}
export class Failure extends Error {
  status: number;
  code: Model["Error"]["code"];
  issues?: string[];
  constructor(status: number, code: Model["Error"]["code"], issues?: string[]) {
    super(code);
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}
export function requireThat(
  value: unknown,
  status = 403,
  code: Model["Error"]["code"] = "FORBIDDEN",
  issues?: string[],
): asserts value {
  if (!value) throw new Failure(status, code, issues);
}
export function valid(value: unknown, issue?: string): asserts value {
  requireThat(value, 400, "INVALID_REQUEST", issue ? [issue] : undefined);
}
export function current(value: unknown): asserts value {
  requireThat(value, 409, "VERSION_CONFLICT");
}
export async function transaction<T>(pool: Pool, run: (db: Db) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("begin");
    const result = await run(db);
    await db.query("commit");
    return result;
  } catch (e) {
    await db.query("rollback");
    throw e;
  } finally {
    db.release();
  }
}
export async function migrate(pool: Pool) {
  const dir = new URL("../migrations/", import.meta.url);
  await transaction(pool, async (db) => {
    await db.query("select pg_advisory_xact_lock(54790331)");
    await db.query(
      "create table if not exists migrations(name text primary key, checksum text not null)",
    );
    for (const f of (await readdir(dir))
      .filter((x) => x.endsWith(".sql"))
      .sort()) {
      const sql = (await readFile(new URL(f, dir), "utf8")).replaceAll(
        "\r\n",
        "\n",
      );
      const old = (
        await db.query("select checksum from migrations where name=$1", [f])
      ).rows[0];
      if (old) {
        if (old.checksum !== digest(sql))
          throw Error("Modified migration: " + f);
        continue;
      }
      await db.query(sql);
      await db.query("insert into migrations values($1,$2)", [f, digest(sql)]);
    }
  });
}
