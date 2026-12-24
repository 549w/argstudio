import { describe, expect, it } from "vitest";
import {
  defaultNotation,
  type ArgumentDocument,
} from "../packages/annotation-engine/src/index";
import {
  matchRelationShortcut,
  relationShortcutMap,
  relationTypeChoices,
} from "../apps/workbench/src/relationMenu";

const base: ArgumentDocument = {
  formatVersion: "draft-02",
  documentId: "doc",
  versionId: "ver",
  source: { revisionId: "rev", text: "甲乙丙丁", reasoningSpan: [0, 4] },
  metadata: { kind: "原始判决书" },
  notation: defaultNotation,
  annotations: [
    { id: "p1", span: [0, 1], label: "SF" },
    { id: "p2", span: [1, 2], label: "SM" },
  ],
  relations: [],
  layout: {},
};

describe("canvas relation type menu", () => {
  it("maps each relation code to a stable displayed keyboard shortcut", () => {
    expect([...relationShortcutMap(["S", "A", "J", "M", "I"])]).toEqual([
      ["S", "S"],
      ["A", "A"],
      ["J", "J"],
      ["M", "M"],
      ["I", "I"],
    ]);
    expect([...relationShortcutMap(["custom-one", "custom-two"])]).toEqual([
      ["custom-one", "1"],
      ["custom-two", "2"],
    ]);
  });

  it("enables valid two-operand relations and explains domain errors", () => {
    const doc: ArgumentDocument = {
      ...base,
      relations: [
        { id: "j1", kind: "J", args: ["p1", "p2"] },
        { id: "s1", kind: "S", args: ["p1", "p2"] },
      ],
    };
    const choices = relationTypeChoices(doc, ["p1", "p2"]);
    expect(choices.map(({ code }) => code)).toEqual(["S", "A", "J", "M", "I"]);
    const byCode = new Map(choices.map((choice) => [choice.code, choice]));
    expect(byCode.get("S")?.error).toBe("已存在操作数相同的关系");
    expect(byCode.get("J")?.error).toBe("已存在操作数相同的关系");
    expect(byCode.get("A")?.error).toBeNull();
    expect(byCode.get("A")?.description).toBe("前者反对后者");
    expect(byCode.get("I")?.error).toBeNull();
    expect(byCode.get("I")?.description).toBe("多个命题表达同一判断");
    expect(matchRelationShortcut(choices, "a")?.code).toBe("A");
    expect(matchRelationShortcut(choices, "J")?.code).toBe("J");
    expect(matchRelationShortcut(choices, "Enter")).toBeUndefined();
  });

  it("rejects invalid operands such as same-proposition I relations", () => {
    const doc: ArgumentDocument = {
      ...base,
      relations: [{ id: "j1", kind: "J", args: ["p1", "p2"] }],
    };
    const withRelation = relationTypeChoices(doc, ["p1", "j1"]);
    const iChoice = withRelation.find(({ code }) => code === "I");
    const jChoice = withRelation.find(({ code }) => code === "J");
    expect(iChoice?.error).toBe("同一关系仅连接命题");
    expect(jChoice?.error).toBeNull();
    expect(relationTypeChoices(doc, ["p1"])[0]?.error).toBe(
      "至少需要两个操作数",
    );
    const three = relationTypeChoices(doc, ["p1", "p2", "j1"]);
    expect(three.find(({ code }) => code === "S")?.error).toBe(
      "需要两个操作数",
    );
    expect(three.find(({ code }) => code === "J")?.error).toBeNull();
  });
});
