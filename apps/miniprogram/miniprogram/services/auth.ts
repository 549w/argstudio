import { logoutSession, wechatLogin } from "./api";
import { ApiError, type Client } from "./client";
import { env } from "./env";
import * as session from "./session";

export function requiresWechatLogin(error: unknown): boolean {
  return (
    env.mockToken === null &&
    error instanceof ApiError &&
    error.code === "UNAUTHENTICATED"
  );
}

export function requestWechatCode(): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.login({
      success: (res) => {
        if (res.code) resolve(res.code);
        else reject(new ApiError("UNKNOWN"));
      },
      fail: () => reject(new ApiError("NETWORK")),
    });
  });
}

export async function loginWithWechat(
  client: Client,
  getCode: () => Promise<string> = requestWechatCode,
) {
  const code = await getCode();
  const result = await wechatLogin(client, code);
  session.setToken(result.token);
  if (result.needsProfile) wx.navigateTo({ url: "/pages/identity/index" });
  return result;
}

export async function logout(client: Client): Promise<void> {
  try {
    await logoutSession(client);
  } catch {
    // 服务端注销失败也要清掉本地令牌，避免切换账号后残留
  } finally {
    session.clearToken();
  }
}
