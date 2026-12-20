import type { components } from "@arg/contracts";
import type { RawResponse, Transport } from "./transport";

type Model = components["schemas"];

export type ApiErrorCode = Model["Error"]["code"] | "NETWORK" | "UNKNOWN";

export class ApiError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    public readonly status?: number,
  ) {
    super(code);
    this.name = "ApiError";
  }
}

export interface Client {
  baseUrl: string;
  getToken: () => string | null;
  transport: Transport;
}

export async function callApi<T>(
  client: Client,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<T> {
  let res: RawResponse;
  try {
    res = await client.transport({
      method,
      url: client.baseUrl + path,
      token: client.getToken(),
      body,
    });
  } catch {
    throw new ApiError("NETWORK");
  }
  if (res.status >= 200 && res.status < 300) return res.body as T;
  throw new ApiError(readErrorCode(res), res.status);
}

// 穷举契约错误码：契约新增错误码时这里会编译失败，提醒同步文案
const ERROR_CODES: Record<Model["Error"]["code"], true> = {
  UNAUTHENTICATED: true,
  FORBIDDEN: true,
  UNAVAILABLE: true,
  NOT_FOUND: true,
  INVALID_REQUEST: true,
  VERSION_CONFLICT: true,
  OPERATION_CONFLICT: true,
  CLOSED: true,
  INVALID_SYNTAX: true,
  AI_PAUSED: true,
  PROVIDER_UNAVAILABLE: true,
  INTERNAL_ERROR: true,
  LIMIT_EXCEEDED: true,
};

function isErrorCode(code: string): code is Model["Error"]["code"] {
  return Object.prototype.hasOwnProperty.call(ERROR_CODES, code);
}

function readErrorCode(res: RawResponse): ApiErrorCode {
  const code = (res.body as { code?: unknown } | null)?.code;
  return typeof code === "string" && isErrorCode(code) ? code : "UNKNOWN";
}
