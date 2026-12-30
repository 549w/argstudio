import { diagram, pixels, encodeDiagram } from "./diagram.ts";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { zipSync, unzipSync } from "fflate";
import ExcelJS from "exceljs";
import {
  current,
  uid,
  Failure,
  type Db,
  type Doc,
  valid,
  requireThat,
} from "./db.ts";
import {
  itemAccess,
  owned,
  markExported,
  requireItemFinalAccess,
} from "./access.ts";
import {
  OutsideTransaction,
  zipLimit,
  get,
  post,
  id,
  empty,
  versionId,
} from "./http.ts";
import { library, revision, put, checkNotation } from "./documents.ts";
import { publishable, documentInput } from "./validation.ts";
const target = z.union([
  z.strictObject({ library: id, version: versionId }),
  z.strictObject({ assignment: id, version: versionId }),
  z.strictObject({ item: id, decision: id.optional() }),
]);
type Target = z.infer<typeof target>;
type Entry = {
  name: string;
  source: Target;
  document: Doc;
  diagram?: z.infer<typeof diagram>;
};
type Manifest = { entries: Entry[]; format: "json" | "zip" };
async function readTarget(db: Db, user: string, t: Target) {
  if ("library" in t) {
    await library(db, user, t.library);
    return revision(db, t.library, t.version);
  }
  if ("assignment" in t) {
    await owned(db, user, t.assignment);
    return revision(db, t.assignment, t.version);
  }
  const c = await itemAccess(db, t.item, user);
  if (c.owner_id !== user)
    requireThat(
      (
        await db.query(
          "select id from assignments where item=$1 and actor=$2 and active and duty='reviewer'",
          [c.id, user],
        )
      ).rowCount,
    );
  t.decision ??= c.current_final ?? undefined;
  const row = (
    await db.query(
      "select result from decisions where id=$1 and item=$2 and stage<>'cut'",
      [t.decision, c.id],
    )
  ).rows[0];
  requireThat(row);
  return row.result as Doc;
}
async function job(db: Db, user: string, key: string) {
  const r = (
    await db.query(
      "select manifest,state,payload,failure_code from exports where id=$1 and actor=$2 for update",
      [key, user],
    )
  ).rows[0];
  requireThat(r);
  const m: Manifest = r.manifest;
  for (const e of m.entries) {
    requireThat(same(await readTarget(db, user, e.source), e.document));
    publishable(e.document);
    await checkNotation(db, e.document.notation);
  }
  return {
    m,
    failureCode: r.failure_code,
    state: r.state as string,
    payload: r.payload as Buffer | null,
  };
}
export async function packResults(m: Manifest) {
  const files: Record<string, Uint8Array> = {};
  const book = new ExcelJS.Workbook();
  const listing = book.addWorksheet("成果清单");
  listing.addRow(["文件", "文书", "版本", "指南版本", "类型", "图示"]);
  for (const [
    i,
    { name, document: d, diagram: image },
  ] of m.entries.entries()) {
    const prefix = i + 1 + "-" + name + "/";
    const imagePath = image ? prefix + name + ".png" : "";
    if (image) files[imagePath] = encodeDiagram(image.png);
    files[prefix + name + ".json"] = Buffer.from(JSON.stringify(d));
    listing.addRow([
      name,
      d.documentId,
      d.versionId,
      d.notation.version,
      d.metadata.kind,
      imagePath,
    ]);
    const sheet = new ExcelJS.Workbook();
    const marks = sheet.addWorksheet("标注");
    marks.addRow(["标识", "起点", "终点", "标签", "原文"]);
    const text = Array.from(d.source.text);
    for (const a of d.annotations)
      marks.addRow([a.id, ...a.span, a.label, text.slice(...a.span).join("")]);
    const args = sheet.addWorksheet("关系操作数");
    args.addRow(["关系", "类型", "位置", "引用"]);
    for (const r of d.relations)
      r.args.forEach((x, j) => args.addRow([r.id, r.kind, j + 1, x]));
    const meta = sheet.addWorksheet("文书");
    for (const [k, v] of Object.entries(d.metadata))
      meta.addRow([k, Array.isArray(v) ? v.join("\n") : v]);
    files[prefix + name + ".xlsx"] = new Uint8Array(
      await sheet.xlsx.writeBuffer(),
    );
    const v = d.notation.version;
    const dir = process.env.GUIDE_DIR;
    requireThat(
      dir && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,63}$/.test(v),
      503,
      "UNAVAILABLE",
    );
    try {
      // A trusted operator pairs the original with its exact notation. Never select files from a client path.
      const spec = JSON.parse(await readFile(join(dir, v + ".json"), "utf8"));
      valid(same(spec, d.notation));
      files["指南-" + v + ".docx"] = await readFile(join(dir, v + ".docx"));
    } catch {
      requireThat(false, 503, "UNAVAILABLE");
    }
  }
  files["成果清单.xlsx"] = new Uint8Array(await book.xlsx.writeBuffer());
  valid(
    Object.values(files).reduce((n, file) => n + file.byteLength, 0) <=
      zipLimit,
    "ZIP exceeds import limit",
  );
  const archive = Buffer.from(zipSync(files, { level: 1 }));
  valid(archive.length <= zipLimit, "Compressed ZIP exceeds import limit");
  return archive;
}
function unpack(base64: string) {
  const docs: Doc[] = [];
  try {
    let total = 0,
      count = 0;
    const files = unzipSync(Buffer.from(base64, "base64"), {
      filter: (f) => {
        const name = f.name.replace(/^\.\//, "");
        valid(++count <= 250 && !name.includes("..") && !/^[\\/]|:/.test(name));
        total += f.originalSize;
        valid(total <= zipLimit);
        return name.endsWith(".json") && name !== "manifest.json";
      },
    });
    for (const file of Object.values(files)) {
      const d = documentInput.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file)),
      );
      publishable(d);
      docs.push(d);
    }
  } catch {
    valid(false, "Invalid ZIP or document");
  }
  valid(docs.length && docs.length <= 50);
  return docs;
}
export const exchange = [
  post(
    "/exports",
    "requestExport",
    z.strictObject({
      format: z.enum(["json", "zip"]),
      entries: z
        .array(
          z.strictObject({
            name: z.string().regex(/^[\p{L}\p{N}_-]{1,80}$/u),
            source: target,
            diagram: diagram.optional(),
          }),
        )
        .min(1)
        .max(50),
    }),
    async ({ db, user }, b) => {
      valid(b.format === "zip" || b.entries.length === 1);
      const entries: Entry[] = [];
      let totalPixels = 0;
      for (const entry of b.entries) {
        const document = await readTarget(db, user, entry.source);
        if (entry.diagram) {
          valid(b.format === "zip");
          current(
            entry.diagram.documentId === document.documentId &&
              entry.diagram.versionId === document.versionId,
          );
          totalPixels += pixels(entry.diagram.png);
          valid(totalPixels <= 12_000_000, "Diagram pixel budget exceeded");
        }
        publishable(document);
        await checkNotation(db, document.notation);
        entries.push({ ...entry, document });
      }
      const key = uid();
      await db.query(
        "insert into exports(id,actor,manifest,state) values($1,$2,$3,'queued')",
        [key, user, { entries, format: b.format }],
      );
      return { id: key, state: "queued" };
    },
  ),
  post(
    "/exports/:job/build",
    "buildExport",
    empty,
    async ({ db, user, params: p }) => {
      const { m, payload } = await job(db, user, p.job!);
      const done = { state: "ready", progress: 100 };
      if (payload) return done;
      return new OutsideTransaction(
        user,
        async () => {
          try {
            return m.format === "json"
              ? Buffer.from(JSON.stringify(m.entries[0]!.document))
              : await packResults(m);
          } catch (error) {
            return error instanceof Failure
              ? error
              : new Failure(500, "INTERNAL_ERROR");
          }
        },
        async (fresh, bytes) => {
          const latest = await job(fresh, user, p.job!);
          current(same(m, latest.m));
          if (latest.payload) return done;
          if (bytes instanceof Failure) {
            await fresh.query(
              "update exports set state='failed',failure_code=$1 where id=$2",
              [bytes.code, p.job],
            );
            return bytes;
          }
          await fresh.query(
            "update exports set state='ready',payload=$1,failure_code=null where id=$2",
            [bytes, p.job],
          );
          for (const entry of m.entries) {
            if ("item" in entry.source)
              await markExported(
                fresh,
                entry.source.item,
                entry.source.decision ?? null,
              );
          }
          return done;
        },
      );
    },
  ),
  get("/exports", "listExports", async ({ db, user }) => {
    const jobs = (
      await db.query<{
        id: string;
        manifest: Manifest;
        state: string;
        failure_code: string | null;
        created: Date;
      }>(
        "select id,manifest,state,failure_code,created from exports where actor=$1 order by created desc,id desc limit 100",
        [user],
      )
    ).rows;
    const result = [];
    for (const jobRow of jobs) {
      const downloads = (
        await db.query<{ actor: string; created: Date }>(
          "select actor,created from downloads where job=$1 order by created",
          [jobRow.id],
        )
      ).rows.map((row) => ({
        actor: row.actor,
        created: row.created.toISOString(),
      }));
      result.push({
        id: jobRow.id,
        format: jobRow.manifest.format,
        state: jobRow.state,
        failureCode: jobRow.failure_code,
        createdAt: jobRow.created.toISOString(),
        entries: jobRow.manifest.entries.map((entry) => ({
          name: entry.name,
          source: entry.source,
        })),
        downloads,
      });
    }
    return result;
  }),
  get(
    "/items/:item/final",
    "itemFinalResult",
    async ({ db, user, params: p }) => {
      const c = await requireItemFinalAccess(db, p.item!, user);
      requireThat(c.current_final, 404, "NOT_FOUND");
      const decision = (
        await db.query<{
          id: string;
          method: "manual" | "automatic";
          reviewer: string;
          reason: string;
          created: Date;
          result: Doc;
        }>(
          "select id,method,reviewer,reason,created,result from decisions where id=$1 and item=$2 and stage<>'cut'",
          [c.current_final, c.id],
        )
      ).rows[0];
      requireThat(decision, 404, "NOT_FOUND");
      return {
        itemId: c.id,
        taskId: c.task,
        stage: c.stage,
        final: {
          id: decision.id,
          method: decision.method,
          reviewer: decision.reviewer,
          reason: decision.reason,
          created: decision.created.toISOString(),
        },
        result: decision.result,
        exported: Boolean(
          c.current_final && c.exported_final === c.current_final,
        ),
        exportedFinal: c.exported_final ?? null,
      };
    },
  ),
  get("/exports/:job", "exportStatus", async ({ db, user, params: p }) => {
    const { state, payload, failureCode } = await job(db, user, p.job!);
    return {
      state,
      progress: payload ? 100 : 0,
      failureCode,
      retryable: state === "failed" && failureCode !== "INVALID_REQUEST",
      downloads: (
        await db.query("select actor,created from downloads where job=$1", [
          p.job,
        ])
      ).rows,
    };
  }),
  post(
    "/exports/:job/download",
    "downloadExport",
    empty,
    async ({ db, user, params: p }) => {
      const { m, payload } = await job(db, user, p.job!);
      requireThat(payload, 409, "UNAVAILABLE");
      await db.query("insert into downloads(job,actor) values($1,$2)", [
        p.job,
        user,
      ]);
      return {
        filename: m.entries[0]!.name + "." + m.format,
        base64: payload.toString("base64"),
      };
    },
  ),
  post(
    "/imports",
    "importResults",
    z.union([
      z.strictObject({ document: documentInput }),
      z.strictObject({ zip: z.base64().max(4 * Math.ceil(zipLimit / 3)) }),
    ]),
    async ({ db, user }, b) => {
      const docs = "zip" in b ? unpack(b.zip) : [b.document];
      const results = [];
      for (const d of docs) {
        publishable(d);
        results.push(await put(db, user, d));
      }
      return results;
    },
  ),
];
