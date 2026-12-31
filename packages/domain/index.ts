export * from "./progress.ts";
export * from "./allocation.ts";
export * from "./matching.ts";

export type Role = "annotator" | "reviewer";
export type Stage = "cut" | "annotation" | "review" | "graph";
export interface TeachingPolicy {
  feedback: "live" | "submitted" | "manual";
  record: boolean;
}

type Segments = readonly { span: readonly number[] }[];
// Provisional pairwise Dice on distinct, exact intervals. No label, element
// ID or relation contributes. A warning does not veto human confirmation.
export function cutAgreement(left: Segments, right: Segments) {
  const keys = (items: Segments) => new Set(items.map((x) => x.span.join(":")));
  const a = keys(left),
    b = keys(right);
  const total = a.size + b.size;
  const ratio = total
    ? (2 * [...a].filter((key) => b.has(key)).length) / total
    : null;
  return { ratio, warn: ratio === null || ratio <= 0.8 };
}

type CanonicalDocument = {
  source: { revisionId: string; reasoningSpan: readonly number[] };
  notation: unknown;
  annotations: readonly {
    id: string;
    span: readonly number[];
    label: string | null;
  }[];
  relations: readonly {
    id: string;
    kind: string;
    args: readonly (string | null)[];
  }[];
};

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, stable(item)]),
    );
  return value;
}

// Semantic identity for automatic agreement: source revision, reason range,
// notation, annotation spans/labels and full nested relation structure count.
// Internal ids, authors, times and layout deliberately do not participate.
export function canonicalDocument(doc: CanonicalDocument): string {
  const annotationKeys = new Map<string, string>();
  const annotations = doc.annotations
    .map((item) => {
      const key = `${item.span[0]}:${item.span[1]}:${item.label ?? ""}`;
      annotationKeys.set(item.id, key);
      return key;
    })
    .sort();
  const relations = new Map(doc.relations.map((item) => [item.id, item]));
  const cache = new Map<string, string>();
  const active = new Set<string>();
  function signature(id: string): string {
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    const relation = relations.get(id);
    if (!relation) return "?";
    if (active.has(id)) return "↻";
    active.add(id);
    const args = relation.args.map((arg) =>
      arg === null ? "□" : (annotationKeys.get(arg) ?? signature(arg)),
    );
    if (relation.kind === "I" || relation.kind === "J") args.sort();
    active.delete(id);
    const value = `${relation.kind}(${args.join(",")})`;
    cache.set(id, value);
    return value;
  }
  const relationSignatures = doc.relations
    .map((item) => signature(item.id))
    .sort();
  return JSON.stringify({
    revisionId: doc.source.revisionId,
    reasoningSpan: [...doc.source.reasoningSpan],
    notation: stable(doc.notation),
    annotations,
    relations: relationSignatures,
  });
}

export function identicalDocuments(
  left: CanonicalDocument,
  right: CanonicalDocument,
): boolean {
  return canonicalDocument(left) === canonicalDocument(right);
}
