import { diagnose } from "@arg/annotation-engine";
import { readFileSync } from "node:fs";
import Ajv from "ajv/dist/2020.js";
import { z } from "zod";
import { isDeepStrictEqual as same } from "node:util";
import { type Doc, valid, requireThat } from "./db.ts";
const schema = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/contracts/document.schema.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const ajv = new Ajv({ strict: false });
const check = ajv.compile<Doc>(schema);
// AJV counts Unicode code points. Use the document rule for request bodies and decoded routes too.
export const versionSchema = schema.properties.versionId;
export const checkVersion = ajv.compile<string>(versionSchema);
export const documentInput = z
  .custom<Doc>((v) => check(v))
  .describe("ARG_DOCUMENT_INPUT");
export function validate(d: Doc, locked?: Doc) {
  valid(check(d));
  if (locked)
    valid(
      d.documentId === locked.documentId &&
        same(d.source, locked.source) &&
        same(d.notation, locked.notation) &&
        same(d.metadata, locked.metadata),
    );
  const n = Array.from(d.source.text).length;
  for (const [a, b] of [
    d.source.reasoningSpan,
    ...d.annotations.map((a) => a.span),
  ])
    valid(a < b && b <= n);
  const ids = new Set([...d.annotations, ...d.relations].map((r) => r.id));
  valid(ids.size === d.annotations.length + d.relations.length);
  valid(Object.keys(d.layout).every((i) => ids.has(i)));
  for (const r of d.relations)
    valid(
      r.args.every((i) => i === null || ids.has(i)),
      r.id,
    );
}
export function diagnostics(d: Doc) {
  validate(d);
  // Guard graph depth before the shared recursive visitor processes untrusted documents.
  const relations = new Map(d.relations.map((r) => [r.id, r]));
  const depth = new Map<string, number>(),
    active = new Set<string>();
  function height(id: string, level: number): number {
    const r = relations.get(id);
    if (!r) return 0;
    if (level > 128 || active.has(id)) return 129;
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    active.add(id);
    let h = 1;
    for (const child of r.args)
      if (child) h = Math.max(h, 1 + height(child, level + 1));
    active.delete(id);
    depth.set(id, h);
    return h;
  }
  const unsafe = d.relations.filter((r) => height(r.id, 1) > 128);
  if (unsafe.length) return unsafe.map((r) => r.id);
  const issues = new Set(
    diagnose(d)
      .filter((x) => x.level === "error")
      .map((x) => x.id),
  );
  // Transport policy still excludes unknown operators and non-propositional support targets.
  for (const r of d.relations) {
    if (
      !["S", "A", "M", "J", "I"].includes(r.kind) ||
      (r.kind === "S" && relations.has(r.args[1] ?? ""))
    )
      issues.add(r.id);
  }
  return [...issues];
}
export function publishable(d: Doc) {
  const errors = diagnostics(d);
  requireThat(!errors.length, 422, "INVALID_SYNTAX", errors);
}
export function question(d: Doc): Doc {
  return { ...d, annotations: [], relations: [], layout: {} };
}
