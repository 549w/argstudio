import {
  displayNames,
  expression,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import type { components } from "@arg/contracts";

type GradeReport = components["schemas"]["GradeReport"];

export type TeachingDiffItem = {
  key: string;
  group: string;
  text: string;
  side: "work" | "reference";
  document: ArgumentDocument;
  id: string;
};

export function teachingLabelName(
  document: ArgumentDocument,
  label: string | null | undefined,
) {
  if (!label) return "待分类";
  return document.notation.labels[label] ?? label;
}

export function teachingElementText(document: ArgumentDocument, id: string) {
  const names = displayNames(document);
  const annotation = document.annotations.find((item) => item.id === id);
  const relation = document.relations.find((item) => item.id === id);
  const name = names.get(id) ?? id;
  if (annotation) {
    return `${name} · ${teachingLabelName(document, annotation.label)} · ${textAt(document.source.text, annotation.span)}`;
  }
  if (relation) return `${name} · ${expression(document, id)}`;
  return name;
}

export function hasTeachingTarget(
  document: ArgumentDocument | undefined,
  id: string,
) {
  if (!document) return false;
  return (
    document.annotations.some((item) => item.id === id) ||
    document.relations.some((item) => item.id === id)
  );
}

export function buildTeachingDiffItems(
  report: GradeReport | null | undefined,
  workDoc: ArgumentDocument | undefined,
  referenceDoc: ArgumentDocument | undefined,
): TeachingDiffItem[] {
  if (!report || !workDoc || !referenceDoc) return [];
  const differences = report.differences;
  const items: TeachingDiffItem[] = [];
  const add = (
    key: string,
    group: string,
    id: string,
    side: "work" | "reference",
    document: ArgumentDocument,
  ) => {
    items.push({
      key,
      group,
      id,
      side,
      document,
      text: teachingElementText(document, id),
    });
  };
  differences.boundaries.missing.forEach((id, index) =>
    add(
      `b-missing-${index}`,
      "命题边界 · 参考答案有而作答缺少",
      id,
      "reference",
      referenceDoc,
    ),
  );
  differences.boundaries.extra.forEach((id, index) =>
    add(`b-extra-${index}`, "命题边界 · 作答多出", id, "work", workDoc),
  );
  differences.boundaries.review.forEach((id, index) =>
    add(
      `b-review-${index}`,
      "命题边界 · 待人工核对",
      id,
      "reference",
      referenceDoc,
    ),
  );
  differences.labels.different.forEach((entry, index) => {
    const workMark = workDoc.annotations.find((item) => item.id === entry.work);
    const answerMark = referenceDoc.annotations.find(
      (item) => item.id === entry.answer,
    );
    const workName = displayNames(workDoc).get(entry.work) ?? entry.work;
    const answerName =
      displayNames(referenceDoc).get(entry.answer) ?? entry.answer;
    const workQuote = workMark
      ? textAt(workDoc.source.text, workMark.span)
      : "";
    const answerQuote = answerMark
      ? textAt(referenceDoc.source.text, answerMark.span)
      : "";
    items.push({
      key: `label-${index}`,
      group: "标签 · 与参考答案不同",
      side: "work",
      id: entry.work,
      document: workDoc,
      text: `作答 ${workName}「${workQuote}」标签 ${teachingLabelName(workDoc, workMark?.label)} ≠ 参考 ${answerName}「${answerQuote}」标签 ${teachingLabelName(referenceDoc, answerMark?.label)}`,
    });
  });
  differences.relations.missing.forEach((id, index) =>
    add(
      `r-missing-${index}`,
      "关系 · 参考答案有而作答缺少",
      id,
      "reference",
      referenceDoc,
    ),
  );
  differences.relations.extra.forEach((id, index) =>
    add(`r-extra-${index}`, "关系 · 作答多出", id, "work", workDoc),
  );
  differences.relations.unresolved.forEach((id, index) =>
    add(`r-unresolved-${index}`, "关系 · 待人工核对", id, "work", workDoc),
  );
  return items;
}
