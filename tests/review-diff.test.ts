import { describe, expect, it } from "vitest";
import type { ArgumentDocument } from "../packages/annotation-engine/src/index.ts";
import {
  applyDiffChoice,
  buildDiffItems,
  diffChoice,
  diffSummary,
} from "../apps/workbench/src/reviewDiff";
import labor from "../packages/contracts/examples/labor.json";

function doc(
  text: string,
  annotations: ArgumentDocument["annotations"],
  relations: ArgumentDocument["relations"] = [],
): ArgumentDocument {
  const base = JSON.parse(JSON.stringify(labor)) as ArgumentDocument;
  return {
    ...base,
    source: {
      ...base.source,
      revisionId: "rev-1",
      text,
      reasoningSpan: [0, Array.from(text).length],
    },
    annotations,
    relations,
    layout: {},
  };
}

const text = "甲乙丙丁戊己庚辛壬癸";

describe("reviewDiff", () => {
  it("detects label differences and adopts either side without breaking references", () => {
    const left = doc(text, [
      { id: "l1", span: [0, 2], label: "SF" },
      { id: "l2", span: [2, 4], label: "GF" },
    ]);
    const right = doc(text, [
      { id: "r1", span: [0, 2], label: "SM" },
      { id: "r2", span: [2, 4], label: "GF" },
    ]);
    const items = buildDiffItems(left, right, false);
    expect(items).toHaveLength(1);
    expect(items[0]!.kind).toBe("label");
    expect(items[0]!.summary).toBe("标签不同");
    const draft = doc(
      text,
      [
        { id: "d1", span: [0, 2], label: "GF" },
        { id: "d2", span: [2, 4], label: "GF" },
      ],
      [{ id: "rel1", kind: "S", args: ["d1", "d2"] }],
    );
    expect(diffChoice(items[0]!, draft, false)).toBe("custom");
    const appliedLeft = applyDiffChoice(draft, items[0]!, "left", false, left);
    expect(appliedLeft.ok).toBe(true);
    if (!appliedLeft.ok) return;
    const updated = appliedLeft.doc.annotations.find((a) => a.id === "d1");
    expect(updated?.label).toBe("SF");
    expect(appliedLeft.doc.relations[0]!.args).toEqual(["d1", "d2"]);
    expect(diffChoice(items[0]!, appliedLeft.doc, false)).toBe("left");
    const appliedRight = applyDiffChoice(
      appliedLeft.doc,
      items[0]!,
      "right",
      false,
      right,
    );
    expect(appliedRight.ok).toBe(true);
    if (!appliedRight.ok) return;
    expect(appliedRight.doc.annotations.find((a) => a.id === "d1")?.label).toBe(
      "SM",
    );
    expect(diffChoice(items[0]!, appliedRight.doc, false)).toBe("right");
  });

  it("adopts boundary changes while remapping relation references to new ids", () => {
    const left = doc(text, [{ id: "l1", span: [0, 2], label: "SF" }]);
    const right = doc(text, [{ id: "r1", span: [0, 3], label: "SF" }]);
    const items = buildDiffItems(left, right, false);
    expect(items).toHaveLength(1);
    expect(items[0]!.kind).toBe("boundary");
    const draft = doc(
      text,
      [{ id: "d1", span: [0, 2], label: "SF" }],
      [{ id: "rel", kind: "S", args: ["d1", null] }],
    );
    const result = applyDiffChoice(draft, items[0]!, "right", false, right);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const mark = result.doc.annotations[0]!;
    expect(mark.span).toEqual([0, 3]);
    expect(result.doc.relations[0]!.args[0]).toBe(mark.id);
    expect(
      result.doc.relations[0]!.args.every(
        (arg) =>
          arg === null || result.doc.annotations.some((a) => a.id === arg),
      ),
    ).toBe(true);
  });

  it("removes missing marks from the draft and blocks unsafe removal when referenced", () => {
    const left = doc(text, [{ id: "l1", span: [0, 2], label: "SF" }]);
    const right = doc(text, []);
    const items = buildDiffItems(left, right, false);
    expect(items[0]!.kind).toBe("missing-right");
    const referenced = doc(
      text,
      [{ id: "d1", span: [0, 2], label: "SF" }],
      [{ id: "rel", kind: "S", args: ["d1", null] }],
    );
    const blocked = applyDiffChoice(
      referenced,
      items[0]!,
      "right",
      false,
      right,
    );
    expect(blocked.ok).toBe(false);
    const unreferenced = doc(text, [{ id: "d1", span: [0, 2], label: "SF" }]);
    const removed = applyDiffChoice(
      unreferenced,
      items[0]!,
      "right",
      false,
      right,
    );
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.doc.annotations).toHaveLength(0);
    const adoptedLeft = applyDiffChoice(
      doc(text, []),
      items[0]!,
      "left",
      false,
      left,
    );
    expect(adoptedLeft.ok).toBe(true);
    if (adoptedLeft.ok)
      expect(adoptedLeft.doc.annotations[0]!.span).toEqual([0, 2]);
  });

  it("handles one-to-many boundary overlap without duplicating ids", () => {
    const left = doc(text, [{ id: "l1", span: [0, 4], label: "SF" }]);
    const right = doc(text, [
      { id: "r1", span: [0, 2], label: "SF" },
      { id: "r2", span: [2, 4], label: "GF" },
    ]);
    const items = buildDiffItems(left, right, false);
    expect(items).toHaveLength(1);
    expect(items[0]!.kind).toBe("overlap");
    const draft = doc(text, [{ id: "d1", span: [0, 4], label: "SF" }]);
    const applied = applyDiffChoice(draft, items[0]!, "right", false, right);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.doc.annotations.map((a) => a.span)).toEqual([
      [0, 2],
      [2, 4],
    ]);
    expect(new Set(applied.doc.annotations.map((a) => a.id)).size).toBe(2);
    const back = applyDiffChoice(applied.doc, items[0]!, "left", false, left);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.doc.annotations).toHaveLength(1);
    expect(back.doc.annotations[0]!.span).toEqual([0, 4]);
  });

  it("classifies and applies relation kind, direction and structure differences", () => {
    const marks: ArgumentDocument["annotations"] = [
      { id: "p1", span: [0, 2], label: "SF" },
      { id: "p2", span: [2, 4], label: "GF" },
      { id: "p3", span: [4, 6], label: "SM" },
    ];
    const leftKind = doc(text, marks, [
      { id: "l", kind: "S", args: ["p1", "p2"] },
    ]);
    const rightKind = doc(text, marks, [
      { id: "r", kind: "A", args: ["p1", "p2"] },
    ]);
    const kindItems = buildDiffItems(leftKind, rightKind, false);
    expect(kindItems).toHaveLength(1);
    expect(kindItems[0]!.kind).toBe("relation-kind");
    const draft = doc(text, marks, [
      { id: "d", kind: "S", args: ["p1", "p2"] },
    ]);
    expect(diffChoice(kindItems[0]!, draft, false)).toBe("left");
    const applied = applyDiffChoice(
      draft,
      kindItems[0]!,
      "right",
      false,
      rightKind,
    );
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.doc.relations).toHaveLength(1);
    expect(applied.doc.relations[0]!.kind).toBe("A");
    expect(diffChoice(kindItems[0]!, applied.doc, false)).toBe("right");
    // Adopting the same side twice does not duplicate the relation.
    const again = applyDiffChoice(
      applied.doc,
      kindItems[0]!,
      "right",
      false,
      rightKind,
    );
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.doc.relations).toHaveLength(1);

    const leftDir = doc(text, marks, [
      { id: "l", kind: "S", args: ["p1", "p2"] },
    ]);
    const rightDir = doc(text, marks, [
      { id: "r", kind: "S", args: ["p2", "p1"] },
    ]);
    const dirItems = buildDiffItems(leftDir, rightDir, false);
    expect(dirItems).toHaveLength(1);
    expect(dirItems[0]!.kind).toBe("relation-direction");

    const leftStruct = doc(text, marks, [
      { id: "n", kind: "J", args: ["p2", "p3"] },
      { id: "l", kind: "S", args: ["p1", "n"] },
    ]);
    const rightStruct = doc(text, marks, [
      { id: "n", kind: "A", args: ["p2", "p3"] },
      { id: "r", kind: "S", args: ["p1", "n"] },
    ]);
    const structItems = buildDiffItems(leftStruct, rightStruct, false);
    expect(structItems.length).toBeGreaterThanOrEqual(1);
    expect(structItems.some((item) => item.kind.startsWith("relation-"))).toBe(
      true,
    );
    const emptyDraft = doc(text, marks, []);
    const adopted = applyDiffChoice(
      emptyDraft,
      structItems.find((item) => item.summary === "关系结构不同")!,
      "right",
      false,
      rightStruct,
    );
    expect(adopted.ok).toBe(true);
    if (!adopted.ok) return;
    expect(adopted.doc.relations).toHaveLength(2);
    const roots = adopted.doc.relations.filter(
      (relation) => relation.kind === "S",
    );
    expect(roots).toHaveLength(1);
    expect(roots[0]!.args[1]).not.toBeNull();
    expect(
      adopted.doc.relations.some(
        (relation) =>
          relation.id === roots[0]!.args[1] && relation.kind === "A",
      ),
    ).toBe(true);
  });

  it("reports missing relations and requires referenced propositions in the draft", () => {
    const marks: ArgumentDocument["annotations"] = [
      { id: "p1", span: [0, 2], label: "SF" },
      { id: "p2", span: [2, 4], label: "GF" },
    ];
    const left = doc(text, marks, [{ id: "l", kind: "S", args: ["p1", "p2"] }]);
    const right = doc(text, marks, []);
    const items = buildDiffItems(left, right, false);
    expect(items).toHaveLength(1);
    expect(items[0]!.kind).toBe("relation-missing-right");
    expect(diffChoice(items[0]!, right, false)).toBe("pending");
    expect(diffChoice(items[0]!, right, false, new Set([items[0]!.id]))).toBe(
      "right",
    );
    const withoutMarks = doc(text, [], []);
    const blocked = applyDiffChoice(
      withoutMarks,
      items[0]!,
      "left",
      false,
      left,
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toContain("不存在的命题");
    const withMarks = doc(text, marks, []);
    const added = applyDiffChoice(withMarks, items[0]!, "left", false, left);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.doc.relations).toHaveLength(1);
    const removed = applyDiffChoice(
      added.doc,
      items[0]!,
      "right",
      false,
      right,
    );
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.doc.relations).toHaveLength(0);
  });

  it("summarizes processed and pending differences", () => {
    const left = doc(text, [
      { id: "l1", span: [0, 2], label: "SF" },
      { id: "l2", span: [2, 4], label: "GF" },
    ]);
    const right = doc(text, [
      { id: "r1", span: [0, 2], label: "SM" },
      { id: "r2", span: [2, 4], label: "GF" },
      { id: "r3", span: [4, 6], label: "SM" },
    ]);
    const items = buildDiffItems(left, right, false);
    expect(items).toHaveLength(2);
    const emptyDraft = doc(text, []);
    const summaryEmpty = diffSummary(items, emptyDraft, false);
    expect(summaryEmpty).toMatchObject({ pending: 2, left: 0, right: 0 });
    const draft = doc(text, [{ id: "d1", span: [0, 2], label: "SM" }]);
    const summary = diffSummary(items, draft, false);
    expect(summary).toMatchObject({ pending: 1, left: 0, right: 1 });
    expect(
      diffSummary(items, draft, false, new Set([items[1]!.id])),
    ).toMatchObject({ pending: 0, left: 1, right: 1 });
  });
  it("protects manual marks spanning two differences", () => {
    const left = doc(text, [
      { id: "a", span: [0, 3], label: null },
      { id: "b", span: [5, 8], label: null },
    ]);
    const right = doc(text, [
      { id: "c", span: [0, 2], label: null },
      { id: "d", span: [5, 7], label: null },
    ]);
    const draft = doc(text, [{ id: "manual", span: [0, 8], label: null }]);
    const items = buildDiffItems(left, right, true);
    expect(items).toHaveLength(2);
    for (const item of items)
      expect(applyDiffChoice(draft, item, "left", true, left)).toMatchObject({
        ok: false,
      });
    expect(draft.annotations[0]!.span).toEqual([0, 8]);
  });
});
