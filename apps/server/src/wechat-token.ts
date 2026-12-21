import { z } from "zod";

const stableResponse = z.object({
  access_token: z.string().trim().min(1),
  expires_in: z.number().int().positive().max(7200),
});
let cached:
  { app: string; token: string; expires: number; refresh: number } | undefined;
let pending: Promise<string | undefined> | undefined;
let retryAt = 0;

export function automaticToken() {
  return process.env.WECHAT_TOKEN_AUTO === "on";
}
export function tokenConfigured() {
  return automaticToken()
    ? Boolean(
        process.env.WECHAT_APP_ID?.trim() &&
        process.env.WECHAT_APP_SECRET?.trim(),
      )
    : Boolean(process.env.WECHAT_ACCESS_TOKEN?.trim());
}
function current() {
  if (
    cached &&
    cached.app === process.env.WECHAT_APP_ID &&
    Date.now() < cached.expires
  )
    return cached.token;
  return undefined;
}

async function renew(app: string, secret: string) {
  const start = Date.now();
  try {
    const response = await fetch(
      "https://api.weixin.qq.com/cgi-bin/stable_token",
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(6000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "client_credential",
          appid: app,
          secret,
          force_refresh: false,
        }),
      },
    );
    if (!response.ok) throw Error();
    const data = stableResponse.parse(await response.json());
    const ttl = data.expires_in * 1000;
    const expires = start + ttl;
    if (expires <= Date.now()) throw Error();
    cached = {
      app,
      token: data.access_token,
      expires,
      refresh: expires - Math.min(240000, ttl / 2),
    };
    retryAt = 0;
    console.info("WeChat stable token refreshed, TTL (s)", data.expires_in);
  } catch {
    retryAt = Date.now() + 30000;
    console.warn("WeChat stable token refresh failed; retry in 30s");
  }
  return current();
}
export async function wechatToken() {
  if (!automaticToken())
    return process.env.WECHAT_ACCESS_TOKEN?.trim() || undefined;
  const app = process.env.WECHAT_APP_ID,
    secret = process.env.WECHAT_APP_SECRET;
  if (!app || !secret) return undefined;
  if (
    Date.now() < retryAt ||
    (current() && cached && Date.now() < cached.refresh)
  )
    return current();
  pending ??= renew(app, secret).finally(() => {
    pending = undefined;
  });
  return pending;
}

// Do not replay a notification. Its existing delivery queue owns retries.
export function checkTokenResult(token: string, code: unknown) {
  if (
    cached?.token === token &&
    (code === 40001 || code === 40014 || code === 42001)
  )
    cached = undefined;
}
export function scheduleWechatToken() {
  if (!automaticToken()) return;
  void wechatToken();
  return setInterval(() => void wechatToken(), 30000).unref();
}
