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

const ERROR_CODES: readonly Model["Error"]["code"][] = [
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "UNAVAILABLE",
  "NOT_FOUND",
  "INVALID_REQUEST",
  "VERSION_CONFLICT",
  "OPERATION_CONFLICT",
];

function readErrorCode(res: RawResponse): ApiErrorCode {
  const code = (res.body as { code?: unknown } | null)?.code;
  return typeof code === "string" &&
    (ERROR_CODES as readonly string[]).includes(code)
    ? (code as Model["Error"]["code"])
    : "UNKNOWN";
}
