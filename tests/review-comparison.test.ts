import { expect, it } from "vitest";
import type { ArgumentDocument } from "../packages/annotation-engine/src/index";
import source from "../packages/contracts/examples/labor.json";
import { compareMarks } from "../apps/workbench/src/reviewComparison";
const body = source as unknown as ArgumentDocument;
it("compares the first missing cut by position even when subsequent marks have different numbers", () => {
  const other = {
    ...body,
    annotations: body.annotations
      .slice(1)
      .map((a, i) => ({ ...a, id: "x" + i })),
  };
  const diff = compareMarks([{ body }, { body: other }], true).filter(
    (m) => m.different,
  );
  expect(diff).toHaveLength(1);
  expect(diff[0]).toMatchObject({
    text: "依法成立的合同，自成立时生效。",
    values: ["已划分", "未划分"],
  });
});
it("distinguishes label and nested relation changes from cuts", () => {
  const other = structuredClone(body);
  other.annotations[0]!.label = "SF";
  expect(
    compareMarks([{ body }, { body: other }], true).some((m) => m.different),
  ).toBe(false);
  expect(
    compareMarks([{ body }, { body: other }], false).filter((m) => m.different),
  ).toHaveLength(1);
  other.relations = [];
  expect(
    compareMarks([{ body }, { body: other }], false).filter(
      (m) => m.relation && m.different,
    ),
  ).toHaveLength(body.relations.length);
});
