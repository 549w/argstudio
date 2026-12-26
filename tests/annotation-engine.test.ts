import { describe, expect, it } from "vitest";
import {
  defaultNotation,
  diagnose,
  displayNames,
  expression,
  findDuplicateRelation,
  isNotationLocked,
  pointToUtf16,
  referencesElement,
  removeElements,
  reviseText,
  textAt,
  utf16ToPoint,
  validateRelationChange,
  type ArgumentDocument,
} from "../packages/annotation-engine/src/index";

const document: ArgumentDocument = {
  formatVersion: "draft-02",
  documentId: "doc",
  versionId: "v1",
  source: { revisionId: "t1", text: "甲𠮷乙丙丁", reasoningSpan: [0, 5] },
  metadata: { kind: "原始判决书" },
  notation: defaultNotation,
  annotations: [
    { id: "p1", span: [0, 2], label: null },
    { id: "p2", span: [2, 3], label: "SM" },
    { id: "p3", span: [3, 4], label: "GM-L" },
    { id: "p4", span: [4, 5], label: "SF" },
  ],
  relations: [
    { id: "j", kind: "J", args: ["p1", "p2"] },
    { id: "m", kind: "M", args: ["j", "p3"] },
    { id: "s", kind: "S", args: ["m", "p4"] },
  ],
  layout: {},
};

describe("argument editing", () => {
  it("maps text selection and changes offsets using Unicode code points", () => {
    expect(pointToUtf16(document.source.text, 2)).toBe(3);
    expect(utf16ToPoint(document.source.text, 3)).toBe(2);
    const updated = reviseText(document, [0, 0], "𠮷", "t2");
    expect(updated.annotations[0]?.span).toEqual([1, 3]);
    expect(textAt(updated.source.text, updated.annotations[0]!.span)).toBe(
      "甲𠮷",
    );
    expect(updated.relations).toEqual(document.relations);
  });

  it("keeps partially deleted marks and opens only direct relation operands", () => {
    const updated = reviseText(document, [1, 4], "", "t2");
    expect(updated.source.text).toBe("甲丁");
    expect(updated.annotations.map(({ id, span }) => [id, span])).toEqual([
      ["p1", [0, 1]],
      ["p4", [1, 2]],
    ]);
    expect(updated.relations.map(({ args }) => args)).toEqual([
      ["p1", null],
      ["j", null],
      ["m", "p4"],
    ]);
    expect(expression(updated, "s")).toContain("M(J(");
    expect(
      diagnose(updated).filter(({ level }) => level === "error"),
    ).toHaveLength(2);
    expect(document.annotations).toHaveLength(4);
  });

  it("preserves nested meaning when nodes move, and diagnoses open operands", () => {
    const moved: ArgumentDocument = { ...document, layout: { p3: [55, 88] } };
    expect(expression(moved, "s")).toBe("S(M(J(P1, P2), P3), P4)");
    const result = removeElements(moved, new Set(["m"]));
    expect(result.relations.at(-1)?.args).toEqual([null, "p4"]);
    expect(diagnose(result)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "s", level: "error" }),
      ]),
    );
  });

  it("never renders raw element ids when a name mapping is missing", () => {
    expect(expression(document, "missing-internal-id")).toBe("?");
    const cyclic: ArgumentDocument = {
      ...document,
      relations: [
        ...document.relations,
        { id: "cycle-id", kind: "I", args: ["cycle-id", "p1"] },
      ],
    };
    const rendered = expression(cyclic, "cycle-id", new Map([["p1", "P1"]]));
    expect(rendered).toContain("↻关系");
    expect(rendered).not.toContain("cycle-id");
  });

  it("reports overlapping spans without merging them or rejecting an unclassified operand", () => {
    const changed: ArgumentDocument = {
      ...document,
      annotations: [
        { id: "overlap", span: [1, 3], label: "SF" },
        ...document.annotations,
      ],
    };
    expect(displayNames(changed).get("overlap")).toBe("P2");
    expect(
      diagnose(changed).filter(({ level }) => level === "error"),
    ).toHaveLength(0);
    expect(
      diagnose(changed).filter(({ message }) => message.includes("重叠")),
    ).toHaveLength(2);
    expect(changed.relations[0]?.args).toEqual(["p1", "p2"]);
  });

  it("validates relation edits for cycles, duplicates and same-level operands", () => {
    expect(validateRelationChange(document, "S", ["p1", "p2"])).toBeNull();
    expect(validateRelationChange(document, "I", ["p1", "p2"])).toBeNull();
    expect(validateRelationChange(document, "I", ["p1", "j"])).toContain(
      "同一关系仅连接命题",
    );
    expect(validateRelationChange(document, "S", ["p1", "p1"])).toContain(
      "重复引用",
    );
    expect(validateRelationChange(document, "S", ["missing", "p2"])).toContain(
      "引用失效",
    );
    expect(validateRelationChange(document, "S", ["j", "p2"])).toBeNull();
    expect(findDuplicateRelation(document, "J", ["p2", "p1"])?.id).toBe("j");
    expect(
      findDuplicateRelation(document, "J", ["p2", "p1"], "j"),
    ).toBeUndefined();
    expect(referencesElement(document, "s", "p1")).toBe(true);
    expect(validateRelationChange(document, "M", ["j", "p3"])).toBe(
      "已存在操作数相同的关系",
    );
    expect(
      validateRelationChange(document, "M", ["j", "p3"], { id: "m" }),
    ).toBeNull();
    expect(
      validateRelationChange(document, "S", ["s", "p4"], { id: "s" }),
    ).toContain("间接引用自身");
    expect(
      validateRelationChange(document, "J", ["j", "p4"], { id: "j" }),
    ).toContain("直接或间接引用");
    expect(
      validateRelationChange(document, "J", ["m", "p1"], {
        id: "m",
        checkDuplicate: false,
      }),
    ).toContain("引用自身");
    expect(validateRelationChange(document, "S", ["p1"])).toBe(
      "需要两个操作数",
    );
    expect(validateRelationChange(document, "J", ["p1"])).toBe(
      "至少需要两个操作数",
    );
    expect(validateRelationChange(document, "S", ["p1", "p2", "p4"])).toBe(
      "需要两个操作数",
    );
    expect(isNotationLocked(document)).toBe(true);
    expect(
      isNotationLocked({ ...document, annotations: [], relations: [] }),
    ).toBe(false);
  });
});
