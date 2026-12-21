import { scheduleWechatToken } from "./wechat-token.ts";
import { schedule } from "./notifications.ts";
import { Pool } from "pg";
import { createApp } from "./app.ts";
const pool = new Pool();
pool.on("error", (e) => console.error(e.name));
const app = await createApp(pool);
await app.listen(
  Number(process.env.PORT ?? 4311),
  process.env.HOST ?? "127.0.0.1",
);
schedule(pool);
scheduleWechatToken();
