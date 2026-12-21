import { expect, test } from "vitest";
import {
  pendingDisputes,
  exportName,
  agreementText,
} from "../apps/workbench/src/cloudRules";
import { cutAgreement } from "../packages/domain/index";
test("review offers only unresolved current disputes", () => {
  const note = { id: "a", current: true, outcome: "disputed", resolves: null };
  const open = { ...note, id: "b" };
  expect(
    pendingDisputes([
      note,
      open,
      { ...note, id: "c", current: false },
      { ...note, id: "d", outcome: "resolved", resolves: "a" },
    ]),
  ).toEqual([open]);
});
test("export defaults handle task punctuation and length", () => {
  expect(exportName("劳务案 · 恢复核对")).toBe("劳务案_恢复核对");
  expect(exportName("甲".repeat(90))).toHaveLength(80);
});
test("workbench displays shared cut agreement and reminders", () => {
  const marks = [0, 1, 2, 3, 4].map((n) => ({
    span: [n, n + 1] as [number, number],
  }));
  expect(agreementText(cutAgreement(marks, marks.slice(1)))).toBe("88.9%");
  expect(agreementText(cutAgreement([], []))).toContain("请复核");
  expect(agreementText(cutAgreement(marks.slice(1), marks.slice(1)))).toBe(
    "100.0%",
  );
});
