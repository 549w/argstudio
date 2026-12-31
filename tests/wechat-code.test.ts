import { afterEach, expect, test, vi } from "vitest";
import {
  createDeviceCode,
  createShareLink,
} from "../apps/server/src/wechat-code.ts";

const scene = "a".repeat(32);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubFetch(
  response: (
    input: string | URL,
    init?: RequestInit,
  ) => Response | Promise<Response>,
) {
  const fetch = vi.fn((input: string | URL, init?: RequestInit) =>
    response(input, init),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test("rejects a scene that cannot fit in the mini program code", async () => {
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
  const fetch = stubFetch(() => new Response());
  expect(await createDeviceCode("not-hex")).toBeNull();
  expect(await createDeviceCode("a".repeat(33))).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test("requests an unlimited mini program code and returns an image data URL", async () => {
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
  vi.stubEnv("WECHAT_DEVICE_CODE_ENV", "");
  const fetch = stubFetch(
    () =>
      new Response(Buffer.from("png-bytes"), {
        headers: { "Content-Type": "image/png" },
      }),
  );
  expect(await createDeviceCode(scene)).toBe(
    "data:image/png;base64," + Buffer.from("png-bytes").toString("base64"),
  );
  const [url, init] = fetch.mock.calls[0]!;
  const parsed = new URL(url);
  expect(parsed.origin + parsed.pathname).toBe(
    "https://api.weixin.qq.com/wxa/getwxacodeunlimit",
  );
  expect(parsed.searchParams.get("access_token")).toBe("test-only");
  expect(init).toMatchObject({ method: "POST", redirect: "error" });
  expect(JSON.parse(String(init?.body))).toMatchObject({
    scene,
    page: "pages/device-login/index",
    check_path: true,
    env_version: "release",
  });
});

test("opens trial versions without checking a published page", async () => {
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
  vi.stubEnv("WECHAT_DEVICE_CODE_ENV", "trial");
  const fetch = stubFetch(
    () =>
      new Response(Buffer.from("jpeg-bytes"), {
        headers: { "Content-Type": "image/jpeg" },
      }),
  );
  expect(await createDeviceCode(scene)).toMatch(/^data:image\/jpeg;base64,/);
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
    check_path: false,
    env_version: "trial",
  });
});

test("reports platform rejection without exposing credentials", async () => {
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
  stubFetch(() => Response.json({ errcode: 85412, errmsg: "unverified" }));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await createDeviceCode(scene)).toBeNull();
  expect(warn.mock.calls).toEqual([
    ["WeChat mini program code failed, errcode", 85412],
  ]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("test-only");
});

test("fails closed when the token is missing or the response is not an image", async () => {
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "");
  const unused = stubFetch(() => new Response());
  expect(await createDeviceCode(scene)).toBeNull();
  expect(unused).not.toHaveBeenCalled();
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
  stubFetch(() => new Response("not an image", { status: 200 }));
  expect(await createDeviceCode(scene)).toBeNull();
  stubFetch(
    () =>
      new Response(Buffer.alloc(2 * 1024 * 1024 + 1), {
        headers: { "Content-Type": "image/png" },
      }),
  );
  expect(await createDeviceCode(scene)).toBeNull();
  stubFetch(() => new Response("down", { status: 500 }));
  expect(await createDeviceCode(scene)).toBeNull();
});

test("creates a 7-day manager share URL Link with the configured mini program version", async () => {
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
  vi.stubEnv("WECHAT_DEVICE_CODE_ENV", "trial");
  const fetch = stubFetch(() =>
    Response.json({
      errcode: 0,
      url_link: "https://wxaurl.cn/share-fixture",
    }),
  );
  expect(await createShareLink("pages/share/index", "scene=abc123")).toBe(
    "https://wxaurl.cn/share-fixture",
  );
  const [url, init] = fetch.mock.calls[0]!;
  const parsed = new URL(url);
  expect(parsed.origin + parsed.pathname).toBe(
    "https://api.weixin.qq.com/wxa/generate_urllink",
  );
  expect(parsed.searchParams.get("access_token")).toBe("test-only");
  expect(init).toMatchObject({ method: "POST", redirect: "error" });
  expect(JSON.parse(String(init?.body))).toEqual({
    path: "pages/share/index",
    query: "scene=abc123",
    expire_type: 1,
    expire_interval: 7,
    env_version: "trial",
  });
});

test("fails closed for unexpected URL Link hosts, platform errors and missing credentials", async () => {
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  stubFetch(() =>
    Response.json({ errcode: 0, url_link: "https://evil.example/share" }),
  );
  expect(await createShareLink("pages/share/index", "scene=abc")).toBeNull();
  stubFetch(() => Response.json({ errcode: 40212, errmsg: "invalid" }));
  expect(await createShareLink("pages/share/index", "scene=abc")).toBeNull();
  stubFetch(() => new Response("down", { status: 500 }));
  expect(await createShareLink("pages/share/index", "scene=abc")).toBeNull();
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "");
  const unused = stubFetch(() => new Response());
  expect(await createShareLink("pages/share/index", "scene=abc")).toBeNull();
  expect(unused).not.toHaveBeenCalled();
  warn.mockRestore();
});
