import { reviseTextTo, type ArgumentDocument } from "@arg/annotation-engine";

export type RevisionImpact = {
  preserved: number;
  adjusted: number;
  removed: number;
  openedOperands: number;
  reasoningChanged: boolean;
  error?: string;
};

export function normalizeSourceText(text: string) {
  return text.replace(/\r\n?/g, "\n");
}

export function revisionImpact(
  doc: ArgumentDocument,
  text: string,
): RevisionImpact {
  const normalized = normalizeSourceText(text);
  if (normalized === doc.source.text)
    return {
      preserved: doc.annotations.length,
      adjusted: 0,
      removed: 0,
      openedOperands: 0,
      reasoningChanged: false,
    };
  let next: ArgumentDocument;
  try {
    next = reviseTextTo(doc, normalized, "impact-preview");
  } catch (error) {
    return {
      preserved: 0,
      adjusted: 0,
      removed: 0,
      openedOperands: 0,
      reasoningChanged: false,
      error: error instanceof Error ? error.message : "无法应用原文修订",
    };
  }
  const afterAnnotations = new Map(
    next.annotations.map((annotation) => [annotation.id, annotation]),
  );
  let preserved = 0;
  let adjusted = 0;
  let removed = 0;
  for (const before of doc.annotations) {
    const after = afterAnnotations.get(before.id);
    if (!after) removed++;
    else if (
      after.span[0] !== before.span[0] ||
      after.span[1] !== before.span[1]
    )
      adjusted++;
    else preserved++;
  }
  const beforeRelations = new Map(
    doc.relations.map((relation) => [relation.id, relation.args]),
  );
  let openedOperands = 0;
  for (const after of next.relations) {
    const before = beforeRelations.get(after.id);
    if (!before) continue;
    after.args.forEach((arg, index) => {
      if (arg === null && before[index] !== null) openedOperands++;
    });
  }
  return {
    preserved,
    adjusted,
    removed,
    openedOperands,
    reasoningChanged:
      doc.source.reasoningSpan[0] !== next.source.reasoningSpan[0] ||
      doc.source.reasoningSpan[1] !== next.source.reasoningSpan[1],
  };
}

export function describeRevisionImpact(impact: RevisionImpact) {
  if (impact.error) return impact.error;
  const parts = [`保留 ${impact.preserved} 个命题`];
  if (impact.adjusted) parts.push(`调整 ${impact.adjusted} 个范围`);
  if (impact.removed) parts.push(`移除 ${impact.removed} 个命题`);
  if (impact.openedOperands)
    parts.push(`${impact.openedOperands} 个关系操作数将留空`);
  if (impact.reasoningChanged) parts.push("裁判理由范围将调整");
  return parts.join("，");
}
