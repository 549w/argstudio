import "reflect-metadata";
import {
  Controller,
  Delete,
  Get,
  Post,
  Module,
  Req,
  HttpCode,
  HttpException,
  Header,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { json } from "express";
import type { Request } from "express";
import { Pool } from "pg";
import { ZodError } from "zod";
import { Failure, transaction, valid, requireThat } from "./db.ts";
import { identify } from "./identity.ts";
import { routes, isPublic } from "./routes.ts";
import {
  importBodyLimit,
  OutsideTransaction,
  OAuthFailure,
  versionId,
  type Endpoint,
  type Providers,
} from "./http.ts";
import { publicOrigin } from "./oauth.ts";
import { createOAuthHttp, createMcpHttp } from "./mcp.ts";
import { oauthBody, mcpJsonBody } from "./oauthBody.ts";

// Each route definition is also used to publish the request schema. Apply Nest
// decorators at registration so the same sources run under native Node TS.
function controller(pool: Pool, route: Endpoint, providers: Providers) {
  class Action {
    async run(req: Request) {
      try {
        const token =
          /^Bearer ([^ ]+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
        const params = req.params as Record<string, string>;
        const query = req.query as Record<string, unknown>;
        valid(
          Object.entries(params).every(([name, v]) =>
            name === "version"
              ? versionId.safeParse(v).success
              : v.length <= 200 && !v.includes("\0"),
          ),
        );
        const action = await transaction(pool, async (db) => {
          const user = isPublic(route.name)
            ? ""
            : await identify(db, token, route.name === "logout");
          return route.run(
            {
              db,
              user,
              token,
              params,
              query,
              providers,
              origin: publicOrigin(req),
            },
            req.body ?? {},
          );
        });
        if (!(action instanceof OutsideTransaction)) return action;
        const result = await action.perform();
        let completed: unknown;
        try {
          completed = await transaction(pool, async (db) => {
            const actor = isPublic(route.name) ? "" : await identify(db, token);
            requireThat(actor === action.actor, 401, "UNAUTHENTICATED");
            return action.finish(db, result);
          });
        } catch (error) {
          if (action.abandon) {
            try {
              await transaction(pool, (db) => action.abandon!(db, result));
            } catch {
              console.error("Request cleanup failed", route.name);
            }
          }
          throw error;
        }
        // A failed job must commit its status before the HTTP error is raised.
        if (completed instanceof Failure || completed instanceof OAuthFailure)
          throw completed;
        return completed;
      } catch (err) {
        if (err instanceof OAuthFailure)
          throw new HttpException(
            { error: err.error, error_description: err.description },
            err.status,
          );
        if (err instanceof Failure)
          throw new HttpException(
            { code: err.code, issues: err.issues },
            err.status,
          );
        const code = (err as { code?: string }).code;
        if (
          err instanceof ZodError ||
          ["23503", "22P02", "22021", "22003", "22007"].includes(code ?? "")
        )
          throw new HttpException({ code: "INVALID_REQUEST" }, 400);
        if (["23505", "40P01", "40001"].includes(code ?? ""))
          throw new HttpException({ code: "VERSION_CONFLICT" }, 409);
        console.error("Request failed", route.name, code ?? "unknown");
        throw new HttpException({ code: "INTERNAL_ERROR" }, 500);
      }
    }
  }
  Object.defineProperty(Action, "name", { value: route.name + "Controller" });
  Controller()(Action);
  const proto = Action.prototype,
    desc = Object.getOwnPropertyDescriptor(proto, "run")!;
  Req()(proto, "run", 0);
  for (const decorator of [
    route.method === "get"
      ? Get(route.path)
      : route.method === "delete"
        ? Delete(route.path)
        : Post(route.path),
    HttpCode(route.name === "registerOAuthClient" ? 201 : 200),
    Header("Cache-Control", "no-store"),
  ])
    decorator(proto, "run", desc);
  return Action;
}
export async function createApp(pool: Pool, providers: Providers = {}) {
  class ServerModule {}
  Module({ controllers: routes.map((r) => controller(pool, r, providers)) })(
    ServerModule,
  );
  const app = await NestFactory.create<NestExpressApplication>(ServerModule, {
    logger: false,
    abortOnError: false,
    bodyParser: false,
  });
  app.use(oauthBody);
  app.use("/mcp", mcpJsonBody);
  app.use("/imports", json({ limit: importBodyLimit }));
  app.useBodyParser("json", { limit: "10mb" });
  const instance = app.getHttpAdapter().getInstance();
  createOAuthHttp(instance, pool);
  createMcpHttp(instance, pool, providers);
  app.enableShutdownHooks();
  return app;
}
