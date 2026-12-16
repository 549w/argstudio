import { Pool } from "pg";
import { migrate } from "./db.ts";
const pool = new Pool();
try {
  await migrate(pool);
} finally {
  await pool.end();
}
