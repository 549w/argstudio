import { afterEach, beforeEach, expect, test, vi } from "vitest";
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv("WECHAT_TOKEN_AUTO", "on");
  vi.stubEnv("WECHAT_APP_ID", "sample");
  vi.stubEnv("WECHAT_APP_SECRET", "private");
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "manual");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const token = (value: string, seconds = 7200) =>
  Response.json({ access_token: value, expires_in: seconds });
test("timer rotates without traffic and shares one request with callers", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(token("a"))
    .mockResolvedValueOnce(token("b"));
  vi.stubGlobal("fetch", fetch);
  const api = await import("../apps/server/src/wechat-token");
  const timer = api.scheduleWechatToken();
  expect(await Promise.all([api.wechatToken(), api.wechatToken()])).toEqual([
    "a",
    "a",
  ]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetch.mock.calls[0]![1].body).force_refresh).toBe(false);
  await vi.advanceTimersByTimeAsync(6959999);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  api.checkTokenResult("a", 42001);
  expect(await api.wechatToken()).toBe("b");
  clearInterval(timer);
});
test("refresh failure backs off and never serves expired or manual tokens", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(token("a", 60))
    .mockRejectedValueOnce(Error("private"))
    .mockResolvedValueOnce(Response.json({ errcode: 40013 }))
    .mockResolvedValueOnce(token("b"));
  vi.stubGlobal("fetch", fetch);
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { wechatToken } = await import("../apps/server/src/wechat-token");
  expect(await wechatToken()).toBe("a");
  vi.advanceTimersByTime(30000);
  expect(await wechatToken()).toBe("a");
  vi.advanceTimersByTime(30000);
  expect(await wechatToken()).toBeUndefined();
  expect(await wechatToken()).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(3);
  vi.advanceTimersByTime(30000);
  expect(await wechatToken()).toBe("b");
  expect(JSON.stringify(log.mock.calls)).not.toContain("private");
});
test("a rejected activity token is invalidated without replay", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(token("a"))
    .mockResolvedValueOnce(Response.json({ errcode: 40014 }))
    .mockResolvedValueOnce(token("b"));
  vi.stubGlobal("fetch", fetch);
  const { createActivity } = await import("../apps/server/src/private-message");
  expect(await createActivity()).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1]![0]).toContain("access_token=a");
  const { wechatToken } = await import("../apps/server/src/wechat-token");
  expect(await wechatToken()).toBe("b");
});
