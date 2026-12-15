import { textAt, type ArgumentDocument } from "@arg/annotation-engine";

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
  const key = (span: [number, number]) => span.join(":");
  const refBySpan = new Map(
    reference.annotations.map((item) => [key(item.span), item]),
  );
  const attemptBySpan = new Map(
    attempt.annotations.map((item) => [key(item.span), item]),
  );
  const boundaryKeys = new Set([...refBySpan.keys(), ...attemptBySpan.keys()]);
  let matches = 0;
  const boundaries: string[] = [];
  const labels: string[] = [];
  for (const span of boundaryKeys) {
    const expected = refBySpan.get(span);
    const actual = attemptBySpan.get(span);
    if (!expected || !actual) {
      const fragment = (expected ?? actual)!;
      boundaries.push(
        `${expected ? "参考独有" : "作答独有"}：${textAt(reference.source.text, fragment.span)}`,
      );
    } else {
      matches++;
      if (expected.label !== actual.label)
        labels.push(
          `${textAt(reference.source.text, expected.span)} · 参考 ${expected.label ?? "待分类"} / 作答 ${actual.label ?? "待分类"}`,
        );
    }
  }
  function signatures(doc: ArgumentDocument) {
    const spans = new Map(
      doc.annotations.map(({ id, span }) => [id, key(span)]),
    );
    const relations = new Map(
      doc.relations.map((relation) => [relation.id, relation]),
    );
    const visit = (id: string | null, path: ReadonlySet<string>): string => {
      if (id === null) return "□";
      if (path.has(id)) return "↻";
      const relation = relations.get(id);
      if (!relation) return spans.get(id) ?? "?";
      const next = new Set(path).add(id);
      const args = relation.args.map((operand) => visit(operand, next));
      if (relation.kind === "J" || relation.kind === "I") args.sort();
      return `${relation.kind}(${args.join(", ")})`;
    };
    return new Set(doc.relations.map(({ id }) => visit(id, new Set())));
  }
  const expected = signatures(reference);
  const actual = signatures(attempt);
  const relationships = [
    ...[...expected]
      .filter((item) => !actual.has(item))
      .map((item) => `参考独有：${item}`),
    ...[...actual]
      .filter((item) => !expected.has(item))
      .map((item) => `作答独有：${item}`),
  ];
  return {
    agreement: boundaryKeys.size ? (matches * 100) / boundaryKeys.size : 0,
    boundaries,
    labels,
    relationships,
  };
}
