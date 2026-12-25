import type { Client } from "./client";
import * as session from "./session";
import { wxTransport } from "./transport";

export interface Env {
  name: "mock" | "test";
  label: string;
  baseUrl: string;
  mockToken: string | null;
}

export const ENVS: Record<Env["name"], Env> = {
  mock: {
    name: "mock",
    label: "本机 Mock（仅开发者工具可用）",
    baseUrl: "http://127.0.0.1:4310",
    mockToken: "demo-student",
  },
  test: {
    name: "test",
    label: "ARG 测试服务",
    baseUrl: "https://arg.imjhy.com/api",
    mockToken: null,
  },
};

export function selectEnv(
  version: string | undefined,
  platform: string | undefined,
): Env["name"] {
  if (version === "trial" || version === "release") return "test";
  if (version === "develop" && platform && platform !== "devtools")
    return "test";
  return "mock";
}

function detectEnv(): Env["name"] {
  try {
    if (typeof wx === "undefined") return "mock";
    const version = wx.getAccountInfoSync?.().miniProgram?.envVersion;
    const platform = wx.getSystemInfoSync?.().platform;
    return selectEnv(version, platform);
  } catch {
    // Fall back to local mock when the host cannot report its version.
  }
  return "mock";
}

// 开发者工具模拟器使用本机 Mock；真机预览、体验版和正式版连接测试服务并使用真实微信会话。
const ACTIVE_ENV: Env["name"] = detectEnv();

export const env: Env = ENVS[ACTIVE_ENV];

export const client: Client = {
  baseUrl: env.baseUrl,
  transport: wxTransport,
  getToken: () => env.mockToken ?? session.getToken(),
};
