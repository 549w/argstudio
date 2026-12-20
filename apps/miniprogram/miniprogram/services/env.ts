import type { Client } from "./client";
import * as session from "./session";
import { wxTransport } from "./transport";

export interface Env {
  name: "mock" | "test";
  label: string;
  baseUrl: string;
  mockToken: string | null;
  reminderTemplate?: string;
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
