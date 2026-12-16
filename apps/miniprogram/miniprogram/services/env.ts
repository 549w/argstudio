import { type Client, callApi } from "./client";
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
    label: "测试服务",
    baseUrl: "https://arg-test.example.invalid",
    mockToken: null,
  },
};

export const env: Env = ENVS.mock;

export const client: Client = {
  baseUrl: env.baseUrl,
  transport: wxTransport,
  getToken: () => env.mockToken ?? session.getToken(),
};

export function identityText(): string {
  if (env.mockToken) {
    return "模拟身份 " + env.mockToken + "（仅本机联调，不是正式登录）";
  }
  return session.getToken() ? "已登录" : "未登录";
}

export function apiGet<T>(path: string): Promise<T> {
  return callApi<T>(client, "GET", path);
}

export function apiPost<T>(path: string, body?: unknown): Promise<T> {
  return callApi<T>(client, "POST", path, body);
}
