import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { Window } from "happy-dom";
import { expect, test, vi, onTestFinished } from "vitest";
import { createApp } from "../apps/server/src/app.ts";
import { digest } from "../apps/server/src/db.ts";
import { fixture } from "../scripts/server-fixture.mts";
import { wechatFixture } from "./wechat-handoff.ts";

const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");

function base64url(buffer: Buffer) {
  return buffer
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function setup() {
  const schema = "arg_page_" + randomUUID().replaceAll("-", "");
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
  return {
    pool,
    url,
    close: async () => {
      await app.close();
      await pool.query("drop schema " + schema + " cascade");
      await pool.end();
    },
  };
}

async function waitFor(label: string, check: () => boolean, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw Error("Timed out: " + label);
}

type PageOptions = {
  serverUrl: string;
  authorizeUrl: URL;
  phoneToken: string;
  sessionToken?: string;
  failPollOnce?: boolean;
};

async function loadAuthorizePage(options: PageOptions) {
  const page = await fetch(options.authorizeUrl, {
    headers: { Accept: "text/html" },
  });
  expect(page.status).toBe(200);
  const html = await page.text();
  const bodyMatch = /<body>([\s\S]*)<\/body>/i.exec(html);
  const scriptMatch = /<script>([\s\S]*)<\/script>/i.exec(html);
  if (!bodyMatch || !scriptMatch) throw new Error("authorization page missing");
  const body = bodyMatch[1]!;
  const script = scriptMatch[1]!;
  const win = new Window({ url: options.authorizeUrl.toString() });
  win.document.body.innerHTML = body.replace(/<script[\s\S]*?<\/script>/gi, "");
  let navigated: string | null = null;
  Object.defineProperty(win, "location", {
    configurable: true,
    value: {
      get href() {
        return navigated ?? options.authorizeUrl.toString();
      },
      set href(value: string) {
        navigated = value;
      },
    },
  });
  if (options.sessionToken)
    win.sessionStorage.setItem("arg.session.token", options.sessionToken);
  const calls: string[] = [];
  let failedPoll = false;
  const fetchWindow = win as unknown as {
    fetch: (input: string, init?: RequestInit) => Promise<Response>;
  };
  fetchWindow.fetch = async (input, init) => {
    const target = new URL(String(input), options.serverUrl).toString();
    calls.push(target);
    if (
      options.failPollOnce &&
      !failedPoll &&
      target.endsWith("/oauth/device/poll")
    ) {
      failedPoll = true;
      return new Response(JSON.stringify({ code: "UNAVAILABLE" }), {
        status: 410,
        headers: { "Content-Type": "application/json" },
      });
    }
    const res = await globalThis.fetch(target, init);
    const text = await res.text();
    if (target.endsWith("/oauth/device/start") && res.ok) {
      const value = JSON.parse(text) as { requestId: string };
      const approved = await globalThis.fetch(
        options.serverUrl + "/sessions/device/" + value.requestId + "/decision",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + options.phoneToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ decision: "approve" }),
        },
      );
      expect(approved.status).toBe(200);
    }
    return new Response(text, {
      status: res.status,
      headers: new Headers(res.headers),
    });
  };
  win.eval(script);
  const element = (id: string) =>
    win.document.getElementById(id) as unknown as HTMLElement;
  return { win, calls, navigated: () => navigated, element };
}

function authorizeUrl(
  serverUrl: string,
  clientId: string,
  redirectUri: string,
  challenge: string,
) {
  return new URL(
    serverUrl +
      "/oauth/authorize?" +
      new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope: "arg:read",
        state: "page-state",
      }).toString(),
  );
}

pg(
  "OAuth authorization page reuses ARG login, supports cancel, expiry retry and real consent JavaScript",
  async () => {
    const server = await setup();
    onTestFinished(server.close);
    wechatFixture(onTestFinished);
    vi.stubEnv("WECHAT_DEVICE_LOGIN", "isolated");
    await (
      await fetch(server.url + "/sessions/wechat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "first" }),
      })
    ).json();
    for (const actor of ["teacher", "other"]) {
      await server.pool.query("update people set wechat=$2 where id=$1", [
        actor,
        "mini:" + actor,
      ]);
      await server.pool.query(
        "insert into sessions(digest,actor,expires,channel) values($1,$2,now()+interval '1 hour','wechat')",
        [digest("mp-" + actor), actor],
      );
    }
    const registered = await fetch(server.url + "/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "页面测试客户端",
        redirect_uris: ["http://127.0.0.1:9990/cb"],
      }),
    });
    expect(registered.status).toBe(201);
    const client = (await registered.json()) as { client_id: string };
    const redirectUri = "http://127.0.0.1:9990/cb";
    const verifier = base64url(randomBytes(32));
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const url = authorizeUrl(
      server.url,
      client.client_id,
      redirectUri,
      challenge,
    );

    // 1. An existing ARG site session is reused without showing QR login, and
    // rejecting consent returns to the client with access_denied + state.
    const reuse = await loadAuthorizePage({
      serverUrl: server.url,
      authorizeUrl: url,
      phoneToken: "mp-teacher",
      sessionToken: "mp-teacher",
    });
    await waitFor(
      "consent from existing session",
      () => !reuse.element("consent-panel").classList.contains("hidden"),
    );
    expect(
      reuse.calls.some((call) => call.endsWith("/oauth/device/start")),
    ).toBe(false);
    expect(reuse.element("account-name").textContent).toBe("teacher");
    reuse.element("deny").click();
    await waitFor("deny redirect", () => reuse.navigated() !== null);
    const denied = new URL(reuse.navigated()!);
    expect(denied.origin + denied.pathname).toBe(redirectUri);
    expect(denied.searchParams.get("error")).toBe("access_denied");
    expect(denied.searchParams.get("state")).toBe("page-state");

    // 2. Cancelling a QR login also returns to the client with access_denied.
    const cancelled = await loadAuthorizePage({
      serverUrl: server.url,
      authorizeUrl: url,
      phoneToken: "mp-teacher",
    });
    await waitFor(
      "qr started",
      () =>
        cancelled.calls.some((call) => call.endsWith("/oauth/device/start")) &&
        cancelled.element("qr-status").textContent.includes("等待微信扫码"),
    );
    cancelled.element("cancel-login").click();
    await waitFor("cancel redirect", () => cancelled.navigated() !== null);
    const cancelledUrl = new URL(cancelled.navigated()!);
    expect(cancelledUrl.searchParams.get("error")).toBe("access_denied");
    expect(cancelledUrl.searchParams.get("state")).toBe("page-state");

    // 3. An expired/rejected poll shows the retry entry; retrying obtains a new
    // code and completes consent with a real authorization code exchange.
    const retried = await loadAuthorizePage({
      serverUrl: server.url,
      authorizeUrl: url,
      phoneToken: "mp-teacher",
      failPollOnce: true,
    });
    await waitFor(
      "poll failure retry visible",
      () =>
        !retried.element("retry-login").classList.contains("hidden") &&
        (retried.element("error-text").textContent ?? "").includes(
          "重新获取小程序码",
        ),
    );
    expect(retried.navigated()).toBeNull();
    retried.element("retry-login").click();
    await waitFor(
      "consent after retry",
      () => !retried.element("consent-panel").classList.contains("hidden"),
      12000,
    );
    retried.element("approve").click();
    await waitFor("approve redirect", () => retried.navigated() !== null);
    const approved = new URL(retried.navigated()!);
    expect(approved.searchParams.get("state")).toBe("page-state");
    const code = approved.searchParams.get("code")!;
    expect(code).toBeTruthy();
    const exchanged = await fetch(server.url + "/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    });
    expect(exchanged.status).toBe(200);
    const tokens = await exchanged.json();
    expect(tokens.scope).toBe("arg:read");
  },
  60000,
);
