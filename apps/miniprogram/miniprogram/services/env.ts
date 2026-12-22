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

// 本机 Mock 调试保持 mock；真机预览或测试服务构建改为 test
const ACTIVE_ENV: Env["name"] = "mock";

export const env: Env = ENVS[ACTIVE_ENV];

export const client: Client = {
  baseUrl: env.baseUrl,
  transport: wxTransport,
  getToken: () => env.mockToken ?? session.getToken(),
};
