import { createCipheriv, randomBytes } from "node:crypto";
import { vi } from "vitest";
import { wxTransport } from "../apps/miniprogram/miniprogram/services/transport";
import { type Client } from "../apps/miniprogram/miniprogram/services/client";

// Stub the platform only. Application traffic still reaches Nest over HTTP.
export function wechatFixture(onTestFinished: (fn: () => void) => void) {
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  vi.stubEnv("WECHAT_APP_ID", "mini");
  vi.stubEnv("WECHAT_APP_SECRET", "test-only");
  vi.stubEnv("WECHAT_ACCESS_TOKEN", "test-only");
  vi.stubEnv("WECHAT_SESSION_WRAP_KEY", randomBytes(32).toString("base64"));
  const original = globalThis.fetch;
  const key = randomBytes(16);
  let count = 0;
  const codes: Array<{
    scene: string;
    page: string;
    envVersion: string;
    checkPath: boolean;
  }> = [];
  const hooks: {
    duringIssue?: () => Promise<void>;
    duringLink?: () => Promise<void>;
    codeError?: number | "throw";
    linkError?: number | "throw";
  } = {};
  vi.stubGlobal("fetch", async (input: string, options: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1") return original(input, options);
    if (url.origin !== "https://api.weixin.qq.com")
      throw Error("unexpected host");
    if (url.pathname === "/sns/jscode2session") {
      const first = url.searchParams.get("js_code") === "first";
      return Response.json({
        openid: "one-person",
        session_key: (first ? key : randomBytes(16)).toString("base64"),
      });
    }
    if (
      url.pathname === "/wxa/getwxacodeunlimit" ||
      url.pathname === "/wxa/generate_urllink" ||
      url.pathname === "/cgi-bin/message/wxopen/activityid/create"
    ) {
      if (url.searchParams.get("access_token") !== "test-only")
        throw Error("unknown adapter");
    } else throw Error("unknown adapter");
    if (url.pathname === "/wxa/generate_urllink") {
      const body = JSON.parse(String(options.body));
      await hooks.duringLink?.();
      if (hooks.linkError === "throw") throw Error("link network failure");
      if (typeof hooks.linkError === "number")
        return Response.json({ errcode: hooks.linkError, errmsg: "fixture" });
      return Response.json({
        errcode: 0,
        url_link:
          "https://wxaurl.cn/fixture?path=" +
          encodeURIComponent(body.path) +
          "&query=" +
          encodeURIComponent(body.query),
      });
    }
    if (url.pathname === "/wxa/getwxacodeunlimit") {
      const body = JSON.parse(String(options.body));
      codes.push({
        scene: body.scene,
        page: body.page,
        envVersion: body.env_version,
        checkPath: body.check_path,
      });
      if (hooks.codeError === "throw") throw Error("code network failure");
      if (typeof hooks.codeError === "number")
        return Response.json({ errcode: hooks.codeError, errmsg: "fixture" });
      return new Response(Buffer.from("mini-code"), {
        headers: { "Content-Type": "image/png" },
      });
    }
    const activity_id = "private-" + ++count;
    await hooks.duringIssue?.();
    return Response.json({
      errcode: 0,
      activity_id,
      expiration_time: Math.floor(Date.now() / 1000) + 3600,
    });
  });

  function proof(activityId: string, appid = "mini") {
    const iv = randomBytes(16);
    const cipher = createCipheriv("aes-128-cbc", key, iv);
    const encryptedData = Buffer.concat([
      cipher.update(JSON.stringify({ activityId, watermark: { appid } })),
      cipher.final(),
    ]).toString("base64");
    return { privateMessage: { encryptedData, iv: iv.toString("base64") } };
  }

  return {
    proof,
    key,
    hooks,
    codes,
    get count() {
      return count;
    },
  };
}

export function phone(
  baseUrl: string,
  invitation?: string,
  evidence?: { encryptedData: string; iv: string },
) {
  const state = {
    token: null as string | null,
    loseNextAcceptance: false,
    subscribe: false,
  };
  const client: Client = {
    baseUrl,
    getToken: () => state.token,
    transport: wxTransport,
  };
  vi.stubGlobal("wx", {
    getEnterOptionsSync: () => ({
      path: "pages/invitation/index",
      query: { id: invitation },
      shareTicket: "fixture",
    }),
    authPrivateMessage({
      shareTicket,
      success,
    }: WechatMiniprogram.AuthPrivateMessageOption) {
      if (!evidence) throw Error("missing private card fixture");
      success!({ valid: shareTicket === "fixture", ...evidence, errMsg: "ok" });
    },
    requestSubscribeMessage({
      tmplIds,
      success,
    }: WechatMiniprogram.RequestSubscribeMessageOption) {
      success!({
        errMsg: "ok",
        [tmplIds[0]!]: state.subscribe ? "accept" : "reject",
      });
    },
    async request(req: {
      url: string;
      method: string;
      header: Record<string, string>;
      data?: string;
      success: (r: { statusCode: number; data: unknown }) => void;
      fail: (err: unknown) => void;
    }) {
      try {
        if (!req.url.startsWith(baseUrl + "/"))
          throw new Error("unexpected host");
        const res = await fetch(req.url, {
          method: req.method,
          headers: req.header,
          body: req.data,
        });
        const data = await res.json();
        if (state.loseNextAcceptance && res.ok && req.url.endsWith("/accept")) {
          state.loseNextAcceptance = false;
          return req.fail(new Error("response lost after commit"));
        }
        req.success({ statusCode: res.status, data });
      } catch (error) {
        req.fail(error);
      }
    },
  });
  return { client, state };
}
