import { defaultNotation } from "@arg/annotation-engine";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  type Db,
  type Doc,
  canonical,
  digest,
  uid,
  current,
  requireThat,
  valid,
} from "./db.ts";
import { get, post, del, id, title, versionId } from "./http.ts";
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
// The original labor example published only these seven entries of the same built-in guide.
// Compare the exact known projection, never arbitrary subsets or changed definitions.
const laborNotation = {
  version: "1.2",
  labels: { "GM-L": "法律条文", SM: "个别规范判断", SF: "个别事实判断" },
  relations: { J: "组合", M: "匹配", S: "支持", A: "反对" },
};
function registeredMeaning(spec: Doc["notation"]) {
  return isDeepStrictEqual(spec, laborNotation) &&
    defaultNotation.version === spec.version
    ? defaultNotation
    : spec;
}
export async function checkNotation(db: Db, spec: Doc["notation"]) {
  const result = await db.query(
    "insert into notation_versions(id,spec) values($1,$2) on conflict(id) do nothing",
    [spec.version, registeredMeaning(spec)],
  );
  if (!result.rowCount) {
    const r = await db.query("select spec from notation_versions where id=$1", [
      spec.version,
    ]);
    valid(
      isDeepStrictEqual(
        registeredMeaning(r.rows[0].spec),
        registeredMeaning(spec),
      ),
      "notation.version",
    );
  }
}
export async function append(
  db: Db,
  copy: string,
  user: string,
  d: Doc,
  parent?: string,
  phase?: string,
) {
  await appendCopies(db, [{ copy, user, parent }], d, phase);
}
// A single immutable payload may start many independent histories. Keep
// copy, author and parent arrays in the same order and validate only once.
export async function appendCopies(
  db: Db,
  records: { copy: string; user: string; parent?: string }[],
  d: Doc,
  phase?: string,
) {
  if (!records.length) return;
  validate(d);
  await checkNotation(db, d.notation);
  await db.query(
    `insert into revisions(copy,id,author,body,parent,phase)
    select unnest($1::text[]),$2,unnest($3::text[]),$4,unnest($5::text[]),$6`,
    [
      records.map((r) => r.copy),
      d.versionId,
      records.map((r) => r.user),
      d,
      records.map((r) => r.parent ?? null),
      phase,
    ],
  );
}
export async function library(
  db: Db,
  user: string,
  copy: string,
  write = false,
) {
  const record = (
    await db.query(
      write
        ? "select * from library where id=$1 and owner_id=$2 and legacy_collection is null and archived_at is null for update"
        : "select * from library where id=$1 and owner_id=$2 and legacy_collection is null and archived_at is null",
      [copy, user],
    )
  ).rows[0];
  requireThat(record);
  return record as {
    id: string;
    head: string;
    owner_id: string;
  };
}
export async function put(db: Db, user: string, d: Doc, origin?: object) {
  const copy = uid(),
    doc = { ...d, documentId: copy, versionId: uid() };
  await append(db, copy, user, doc);
  await db.query(
    "insert into library(id,owner_id,head,origin) values($1,$2,$3,$4)",
    [copy, user, doc.versionId, origin],
  );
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
    "/documents/:copy/operations/:op",
    "documentReceipt",
    async ({ db, user, params: p }) => {
      const l = await library(db, user, p.copy!);
      const r = (
        await db.query(
          "select expected,result,body from library_writes where actor=$1 and copy=$2 and op=$3",
          [user, l.id, p.op],
        )
      ).rows[0];
      requireThat(r, 404, "NOT_FOUND");
      return {
        operationId: p.op,
        expectedHead: r.expected,
        head: l.head,
        document: await revision(db, l.id, r.result),
        preservedBranch: r.body.preserveBranch === true,
      };
    },
  ),
  get(
    "/documents",
    "listDocuments",
    async ({ db, user }) =>
      (
        await db.query(
          "select l.id,l.head,l.origin,r.body->'metadata' as metadata from library l join revisions r on r.copy=l.id and r.id=l.head where l.legacy_collection is null and l.archived_at is null and l.owner_id=$1",
          [user],
        )
      ).rows,
  ),
  post(
    "/documents",
    "createDocument",
    z.strictObject({ operationId: id.optional(), document: documentInput }),
    async ({ db, user }, b) => {
      if (!b.operationId) return put(db, user, b.document);
      const request = digest(JSON.stringify(canonical(b.document)));
      await db.query("select pg_advisory_xact_lock(hashtextextended($1,1))", [
        user + ":" + b.operationId,
      ]);
      const prior = (
        await db.query(
          "select request,result from document_creates where actor=$1 and id=$2",
          [user, b.operationId],
        )
      ).rows[0];
      if (prior) {
        requireThat(prior.request === request, 409, "OPERATION_CONFLICT");
        return prior.result;
      }
      const result = await put(db, user, b.document);
      await db.query("insert into document_creates values($1,$2,$3,$4,$5)", [
        user,
        b.operationId,
        request,
        result.documentId,
        result,
      ]);
      return result;
    },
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
    "/documents/:copy/rename",
    "renameDocument",
    z.strictObject({ title }),
    async ({ db, user, params: p }, b) => {
      const l = await library(db, user, p.copy!, true);
      const doc = await revision(db, l.id, l.head);
      const next = {
        ...doc,
        metadata: { ...doc.metadata, title: b.title },
      };
      validate(next);
      await db.query(
        "update revisions set body=$3::jsonb where copy=$1 and id=$2",
        [l.id, l.head, JSON.stringify(next)],
      );
      return { ok: true, title: b.title };
    },
  ),
  post(
    "/documents/:copy/copy",
    "copyDocument",
    z.strictObject({
      version: versionId,
      title: title.optional(),
      includeAnnotations: z.boolean().default(true),
      notation: z
        .strictObject({
          version: id,
          labels: z.record(id, z.string().min(1)),
          relations: z.record(id, z.string().min(1)),
        })
        .optional(),
    }),
    async ({ db, user, params: p }, b) => {
      const l = await library(db, user, p.copy!);
      const source = await revision(db, l.id, b.version);
      const notation =
        !b.includeAnnotations && b.notation ? b.notation : source.notation;
      if (!b.includeAnnotations && b.notation)
        await checkNotation(db, notation);
      const metadata = b.title
        ? { ...source.metadata, title: b.title }
        : source.metadata;
      if (!b.includeAnnotations) {
        return put(
          db,
          user,
          {
            ...source,
            metadata,
            notation,
            annotations: [],
            relations: [],
            layout: {},
          },
          { copy: l.id, version: b.version },
        );
      }
      const ids = new Map<string, string>();
      for (const annotation of source.annotations)
        ids.set(annotation.id, uid());
      for (const relation of source.relations) ids.set(relation.id, uid());
      const remap = (id: string | null) =>
        id === null ? null : (ids.get(id) ?? id);
      const copied = {
        ...source,
        metadata,
        notation,
        annotations: source.annotations.map((annotation) => ({
          ...annotation,
          id: ids.get(annotation.id)!,
        })),
        relations: source.relations.map((relation) => ({
          ...relation,
          id: ids.get(relation.id)!,
          args: relation.args.map(remap),
        })),
        layout: Object.fromEntries(
          Object.entries(source.layout).flatMap(([key, position]) =>
            ids.has(key) ? [[ids.get(key)!, position]] : [],
          ),
        ),
      };
      return put(db, user, copied, { copy: l.id, version: b.version });
    },
  ),
  del("/documents/:copy", "deleteDocument", async ({ db, user, params: p }) => {
    const l = await library(db, user, p.copy!, true);
    await db.query(
      "update library set archived_at=clock_timestamp() where id=$1 and archived_at is null",
      [l.id],
    );
    return { ok: true };
  }),
  post(
    "/notations",
    "publishNotation",
    z.strictObject({
      version: id,
      labels: z.record(id, z.string().min(1)),
      relations: z.record(id, z.string().min(1)),
    }),
    async ({ db, user }, spec) => {
      await checkNotation(db, spec);
      await db.query(
        "insert into notations(id,publisher,spec,maintained_by) values($1,$2,$3,$4)",
        [spec.version, user, spec, user],
      );
      return spec;
    },
  ),
  get("/notations", "notations", async ({ db }) =>
    (await db.query("select spec from notations order by id")).rows.map(
      (r) => r.spec,
    ),
  ),
];
