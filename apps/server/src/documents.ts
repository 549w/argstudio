import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { type Db, type Doc, uid, current, requireThat, valid } from "./db.ts";
import { actorAccess, spaceAccess } from "./identity.ts";
import { get, post, id } from "./http.ts";
import { validate, documentInput } from "./validation.ts";
export async function revision(
  db: Db,
  copy: string,
  version: string,
): Promise<Doc> {
  const row = (
    await db.query("select body from revisions where copy=$1 and id=$2", [
      copy,
      version,
    ])
  ).rows[0];
  current(row);
  return row.body;
}
export async function append(
  db: Db,
  copy: string,
  user: string,
  d: Doc,
  parent?: string,
) {
  validate(d);
  await db.query(
    "insert into revisions(copy,id,author,body,parent) values($1,$2,$3,$4,$5)",
    [copy, d.versionId, user, d, parent],
  );
}
export async function library(
  db: Db,
  user: string,
  copy: string,
  write = false,
) {
  const record = (
    await db.query("select * from library where id=$1 for update", [copy])
  ).rows[0];
  requireThat(record);
  await actorAccess(
    db,
    record.space,
    user,
    record.owner_id,
    write ? "edit" : undefined,
  );
  return record as {
    id: string;
    head: string;
    owner_id: string;
    space: string | null;
  };
}
export async function put(
  db: Db,
  user: string,
  d: Doc,
  space?: string | null,
  origin?: object,
) {
  if (space) await spaceAccess(db, space, user, "edit");
  const copy = uid(),
    doc = { ...d, documentId: copy, versionId: uid() };
  await append(db, copy, user, doc);
  await db.query("insert into library values($1,$2,$3,$4,$5)", [
    copy,
    user,
    space,
    doc.versionId,
    origin,
  ]);
  return doc;
}
export async function history(db: Db, copy: string) {
  return (
    await db.query(
      "select id,parent,created,author from revisions where copy=$1 order by created",
      [copy],
    )
  ).rows;
}
export const documents = [
  get(
    "/documents",
    "listDocuments",
    async ({ db, user }) =>
      (
        await db.query(
          "select l.id,l.space,l.head,l.origin,r.body->'metadata' as metadata from library l join revisions r on r.copy=l.id and r.id=l.head where (l.space is null and l.owner_id=$1) or exists(select from members m where m.space=l.space and m.actor=$1 and m.active)",
          [user],
        )
      ).rows,
  ),
  post(
    "/documents",
    "createDocument",
    z.strictObject({ document: documentInput, space: id.optional() }),
    ({ db, user }, b) => put(db, user, b.document, b.space),
  ),
  get("/documents/:copy", "readDocument", async ({ db, user, params: p }) => {
    const l = await library(db, user, p.copy!);
    return {
      document: await revision(db, l.id, l.head),
      history: await history(db, l.id),
    };
  }),
  get(
    "/documents/:copy/versions/:version",
    "readRevision",
    async ({ db, user, params: p }) => {
      const l = await library(db, user, p.copy!);
      return revision(db, l.id, p.version!);
    },
  ),
  post(
    "/documents/:copy/versions",
    "saveDocument",
    z.strictObject({
      operationId: id,
      expectedHead: id,
      document: documentInput,
      preserveBranch: z.boolean().default(false),
    }),
    async ({ db, user, params: p }, b) => {
      const l = await library(db, user, p.copy!, true);
      const previous = (
        await db.query(
          "select expected,body,result from library_writes where actor=$1 and copy=$2 and op=$3",
          [user, l.id, b.operationId],
        )
      ).rows[0];
      if (previous) {
        requireThat(
          previous.expected === b.expectedHead &&
            isDeepStrictEqual(previous.body, b),
          409,
          "OPERATION_CONFLICT",
        );
        return revision(db, l.id, previous.result);
      }
      current(l.head === b.expectedHead || b.preserveBranch);
      if (b.preserveBranch) valid(b.expectedHead === b.document.versionId);
      valid(l.id === b.document.documentId);
      const prior = await revision(db, l.id, b.document.versionId);
      const next = { ...b.document, versionId: uid() };
      next.source = {
        ...next.source,
        revisionId:
          prior.source.text !== next.source.text
            ? uid()
            : prior.source.revisionId,
      };
      await append(db, l.id, user, next, b.document.versionId);
      await db.query("insert into library_writes values($1,$2,$3,$4,$5,$6)", [
        user,
        l.id,
        b.operationId,
        b.expectedHead,
        b,
        next.versionId,
      ]);
      if (!b.preserveBranch)
        await db.query("update library set head=$1 where id=$2", [
          next.versionId,
          l.id,
        ]);
      return next;
    },
  ),
  post(
    "/documents/:copy/transfer",
    "transferDocument",
    z.strictObject({ version: id, move: z.boolean(), space: id.nullable() }),
    async ({ db, user, params: p }, b) => {
      const l = await library(db, user, p.copy!, b.move);
      if (!b.move)
        return put(db, user, await revision(db, l.id, b.version), b.space, {
          copy: l.id,
          version: b.version,
        });
      current(l.head === b.version);
      if (b.space) await spaceAccess(db, b.space, user, "edit");
      await db.query("update library set space=$1,owner_id=$2 where id=$3", [
        b.space,
        user,
        l.id,
      ]);
      return { id: l.id };
    },
  ),
  post(
    "/notations",
    "publishNotation",
    z.strictObject({
      version: id,
      labels: z.record(id, z.string().min(1)),
      relations: z.record(id, z.string().min(1)),
    }),
    async ({ db, user }, spec) => {
      await db.query("insert into notations values($1,$2,$3)", [
        spec.version,
        user,
        spec,
      ]);
      return spec;
    },
  ),
  get("/notations", "notations", async ({ db }) =>
    (await db.query("select spec from notations order by id")).rows.map(
      (r) => r.spec,
    ),
  ),
];
