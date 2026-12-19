import type { Annotation, ArgumentDocument } from "@arg/annotation-engine";

export function compareVersions(
  reference: ArgumentDocument,
  attempt: ArgumentDocument,
) {
  if (
    reference.source.text !== attempt.source.text ||
    reference.notation.version !== attempt.notation.version
  ) {
    throw new Error("请使用原文和规范版本相同的两份文书");
  }
  function bySpan(items: Annotation[]) {
    const result = new Map<string, Annotation[]>();
    for (const item of items) {
      const key = item.span.join(":");
      const bucket = result.get(key) ?? [];
      bucket.push(item);
      result.set(key, bucket);
    }
    return result;
  }
  const refBySpan = bySpan(reference.annotations);
  const attemptBySpan = bySpan(attempt.annotations);
  const boundaryKeys = new Set([...refBySpan.keys(), ...attemptBySpan.keys()]);
  const points = Array.from(reference.source.text);
  const passage = ({ span }: Annotation) => points.slice(...span).join("");
  const refIds = new Map<string, string>();
  const attemptIds = new Map<string, string>();
  let matches = 0;
  let boundariesTotal = 0;
  const boundaries: string[] = [];
  const labels: string[] = [];
  for (const span of boundaryKeys) {
    const expected = refBySpan.get(span) ?? [];
    const actual = attemptBySpan.get(span) ?? [];
    boundariesTotal += Math.max(expected.length, actual.length);
    if (!expected.length || !actual.length) {
      for (const fragment of [...expected, ...actual]) {
        boundaries.push(
          `${expected.length ? "参考独有" : "作答独有"}：${passage(fragment)}（${fragment.id}）`,
        );
      }
      continue;
    }
    const [a] = expected;
    const [b] = actual;
    if (expected.length !== 1 || actual.length !== 1) {
      const labelsWithIds = (items: Annotation[]) =>
        items.map(({ id, label }) => `${id} ${label ?? "待分类"}`).join("、");
      boundaries.push(
        `待人工核对：${passage(a!)} · 参考 ${labelsWithIds(expected)} / 作答 ${labelsWithIds(actual)}`,
      );
      continue;
    }
    matches++;
    refIds.set(a!.id, span);
    attemptIds.set(b!.id, span);
    if (a!.label !== b!.label)
      labels.push(
        `${passage(a!)} · 参考 ${a!.label ?? "待分类"} / 作答 ${b!.label ?? "待分类"}`,
      );
  }
  function signatures(doc: ArgumentDocument, spans: Map<string, string>) {
    const relations = new Map(
      doc.relations.map((relation) => [relation.id, relation]),
    );
    const visit = (
      id: string | null,
      path: ReadonlySet<string>,
    ): string | undefined => {
      if (id === null || path.has(id)) return undefined;
      const relation = relations.get(id);
      if (!relation) return spans.get(id);
      const next = new Set(path).add(id);
      const args = relation.args.map((operand) => visit(operand, next));
      if (args.some((arg) => arg === undefined)) return undefined;
      if (relation.kind === "J" || relation.kind === "I") args.sort();
      return `${relation.kind}(${args.join(", ")})`;
    };
    return doc.relations.map(({ id, kind }) => ({
      id,
      kind,
      key: visit(id, new Set()),
    }));
  }
  const pool = new Map<string, string[]>();
  const relationships: string[] = [];
  for (const { id, kind, key } of signatures(reference, refIds)) {
    if (key === undefined)
      relationships.push(`参考关系 ${id}（${kind}）待核对端点`);
    else pool.set(key, [...(pool.get(key) ?? []), id]);
  }
  for (const { id, kind, key } of signatures(attempt, attemptIds)) {
    if (key === undefined)
      relationships.push(`作答关系 ${id}（${kind}）待核对端点`);
    else if (!pool.get(key)?.pop())
      relationships.push(`作答独有：${key}（${id}）`);
  }
  for (const [key, ids] of pool) {
    for (const id of ids) relationships.push(`参考独有：${key}（${id}）`);
  }
  return {
    agreement: boundariesTotal ? (matches * 100) / boundariesTotal : 0,
    boundaries,
    labels,
    relationships,
  };
}
