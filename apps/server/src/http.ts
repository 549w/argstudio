import { checkVersion, versionSchema } from "./validation.ts";
import { z } from "zod";
import type { Db } from "./db.ts";
// Include the Base64 expansion and room for the JSON envelope.
export const zipLimit = 24 * 1024 * 1024;
export const importBodyLimit = 4 * Math.ceil(zipLimit / 3) + 1024;
export const id = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[\p{L}\p{N}_.-]+$/u);
export const versionId = z
  .string()
  .refine((value) => checkVersion(value))
  .meta(versionSchema);
export const title = z.string().trim().min(1).max(240);
export const empty = z.strictObject({});
export type Providers = {
  wechat?: (code: string) => Promise<unknown>;
  eligible?: (request: {
    actor: string;
    invitation: string;
    proof: string;
  }) => Promise<boolean>;
};
export type Context = {
  providers: Providers;
  db: Db;
  user: string;
  params: Record<string, string>;
  query?: Record<string, unknown>;
  token: string;
  origin?: string;
};
export class OAuthFailure extends Error {
  status: number;
  error: string;
  description: string;
  constructor(status: number, error: string, description: string) {
    super(error);
    this.status = status;
    this.error = error;
    this.description = description;
  }
}
// Never retain a database client during remote calls or packaging. The
// second transaction rechecks the session before the resource-specific guard.
export class OutsideTransaction<T> {
  readonly actor: string;
  readonly perform: () => Promise<T>;
  readonly finish: (db: Db, result: T) => Promise<unknown>;
  readonly abandon?: (db: Db, result: T) => Promise<unknown>;
  constructor(
    actor: string,
    perform: () => Promise<T>,
    finish: (db: Db, result: T) => Promise<unknown>,
    abandon?: (db: Db, result: T) => Promise<unknown>,
  ) {
    this.actor = actor;
    this.perform = perform;
    this.finish = finish;
    this.abandon = abandon;
  }
}
export interface Endpoint {
  path: string;
  method: "get" | "post" | "delete";
  name: string;
  schema: z.ZodType;
  run: (ctx: Context, input: unknown) => Promise<unknown>;
}
export function endpoint<S extends z.ZodType>(
  method: Endpoint["method"],
  path: string,
  name: string,
  schema: S,
  run: (ctx: Context, input: z.output<S>) => Promise<unknown>,
): Endpoint {
  return {
    method,
    path,
    name,
    schema,
    run: (ctx, body) => {
      const parsed = schema.safeParse(body);
      if (parsed.success) return run(ctx, parsed.data);
      if (name.startsWith("oauth") || name === "registerOAuthClient")
        throw new OAuthFailure(
          400,
          name === "registerOAuthClient"
            ? "invalid_client_metadata"
            : "invalid_request",
          parsed.error.issues[0]?.path.join(".") || "invalid input",
        );
      return run(ctx, schema.parse(body));
    },
  };
}
export const get = (
  path: string,
  name: string,
  run: (ctx: Context) => Promise<unknown>,
) => endpoint("get", path, name, empty, run);
export const post = <S extends z.ZodType>(
  path: string,
  name: string,
  schema: S,
  run: (ctx: Context, input: z.output<S>) => Promise<unknown>,
) => endpoint("post", path, name, schema, run);
export const del = (
  path: string,
  name: string,
  run: (ctx: Context) => Promise<unknown>,
) => endpoint("delete", path, name, empty, run);
