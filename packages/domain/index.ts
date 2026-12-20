export type Role = "annotator" | "student" | "reviewer";
export type Stage = "cut" | "annotation" | "review" | "graph";
export interface TeachingPolicy {
  mode: "demo" | "practice";
  feedback: "live" | "submitted" | "manual";
  grading: "rules" | "ai";
  studentAI: boolean;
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
