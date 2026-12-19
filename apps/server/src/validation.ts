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
const check = new Ajv({ strict: false }).compile<Doc>(schema);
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
  const issues = new Set<string>();
  const nodes = new Map(d.annotations.map((a) => [a.id, a.label]));
  const rels = new Map(d.relations.map((r) => [r.id, r]));
  const non = new Set(["IS", "AS", "SS", "JG", "JD", "Non-O"]);
  for (const a of d.annotations)
    if (a.label !== null && !Object.hasOwn(d.notation.labels, a.label))
      issues.add(a.id);
  const seen = new Set<string>(),
    stack = new Set<string>();
  function visit(id: string) {
    if (seen.has(id)) return;
    if (stack.has(id) || stack.size > 128) {
      issues.add(id);
      return;
    }
    const r = rels.get(id);
    if (!r) return;
    stack.add(id);
    if (
      !Object.hasOwn(d.notation.relations, r.kind) ||
      !["S", "A", "M", "J", "I"].includes(r.kind) ||
      (["J", "I"].includes(r.kind) ? r.args.length < 2 : r.args.length !== 2) ||
      new Set(r.args).size !== r.args.length
    )
      issues.add(id);
    for (const [i, a] of r.args.entries()) {
      if (!a || non.has(nodes.get(a) ?? "")) {
        issues.add(id);
        continue;
      }
      const label = nodes.get(a);
      if (
        r.kind === "M" &&
        label &&
        (i === 0 ? /^(GM-|GF$)/.test(label) : /^(SM|SF$)/.test(label))
      )
        issues.add(id);
      const child = rels.get(a);
      if (child) {
        if (
          r.kind === "I" ||
          (r.kind === "S" && i === 1) ||
          (r.kind === "M" && i === 1)
        )
          issues.add(id);
        visit(a);
      }
    }
    stack.delete(id);
    seen.add(id);
  }
  for (const id of rels.keys()) visit(id);
  return [...issues];
}
export function publishable(d: Doc) {
  const errors = diagnostics(d);
  requireThat(!errors.length, 422, "INVALID_SYNTAX", errors);
}
export function question(d: Doc): Doc {
  return { ...d, annotations: [], relations: [], layout: {} };
}
