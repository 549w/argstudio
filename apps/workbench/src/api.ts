import type { components, operations } from "@arg/contracts";
import { readAssignment } from "./taskParticipation";

type Schema = components["schemas"];
type Save =
  operations["saveVersion"]["requestBody"]["content"]["application/json"];
type Submit =
  operations["submitVersion"]["requestBody"]["content"]["application/json"];

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    options?: ErrorOptions,
  ) {
    super(
      {
        UNAUTHENTICATED: "会话已失效，请重新微信登录",
        FORBIDDEN: "当前用户无权操作，请刷新分派或核对微信身份",
        CLOSED: "当前阶段已关闭，请在开放后刷新分派再提交",
        NOT_FOUND: "分派或目标版本已不可用",
        UNAVAILABLE: "邀请已失效",
        VERSION_CONFLICT: "云端已经有较新的版本，本机草稿已保留",
        OPERATION_CONFLICT: "此操作编号已用于不同内容",
        INVALID_REQUEST: "服务无法接受这份数据，请检查诊断",
      }[code] ?? "服务请求失败，请稍后重试",
      options,
    );
  }
}

export function isDefiniteSubmissionRejection(failure: unknown) {
  return (
    failure instanceof ApiError &&
    failure.status >= 400 &&
    failure.status < 500 &&
    ![401, 408, 425, 429].includes(failure.status) &&
    failure.code !== "UNKNOWN"
  );
}

export function assignmentApi(token: string) {
  const rawBase = import.meta.env.VITE_ARG_API_BASE_URL || "/api";
  const base = rawBase.replace(/\/$/, "");
  async function request<T>(path: string, body?: Save | Submit): Promise<T> {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as Partial<
        Schema["Error"]
      >;
      throw new ApiError(
        response.status === 401 ? "UNAUTHENTICATED" : (error.code ?? "UNKNOWN"),
        response.status,
      );
    }
    return response.json() as Promise<T>;
  }
  const route = (id: string) => `/assignments/${encodeURIComponent(id)}`;
  async function workspace(path: string, body?: Save) {
    const result = await request<Schema["Workspace"]>(path, body);
    return {
      assignment: readAssignment(result.assignment),
      document: result.document,
    };
  }
  return {
    list: async () =>
      (await request<Schema["Assignment"][]>("/assignments")).map(
        readAssignment,
      ),
    open: (id: string) => workspace(route(id)),
    save: (id: string, body: Save) => workspace(`${route(id)}/versions`, body),
    submit: (id: string, body: Submit) =>
      request<Schema["Submission"]>(`${route(id)}/submissions`, body),
  };
}

export const demoEnabled =
  import.meta.env.DEV || import.meta.env.MODE === "arg-demo";
