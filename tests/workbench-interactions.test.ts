import { afterEach, expect, it, vi } from "vitest";
import { useWorkbench } from "../apps/workbench/src/useWorkbench";
import {
  defaultNotation,
  type ArgumentDocument,
} from "../packages/annotation-engine/src/index";
import {
  describeRevisionImpact,
  revisionImpact,
} from "../apps/workbench/src/documentText";
import {
  buildVersionHistory,
  versionDescription,
  versionName,
  versionTagLabels,
} from "../apps/workbench/src/versionHistory";
import { diagram, placeRelationNode } from "../apps/workbench/src/diagram";
import { documentFromSource } from "../apps/workbench/src/files";
import { uniqueTitle } from "../apps/workbench/src/library";
import { findSample } from "../apps/workbench/src/samples";

afterEach(() => {
  vi.unstubAllGlobals();
});

const base: ArgumentDocument = {
  formatVersion: "draft-02",
  documentId: "doc",
  versionId: "ver-1",
  source: { revisionId: "t1", text: "甲𠮷乙丙丁", reasoningSpan: [0, 5] },
  metadata: { kind: "原始判决书" },
  notation: defaultNotation,
  annotations: [
    { id: "p1", span: [0, 2], label: "SF" },
    { id: "p2", span: [2, 3], label: "SM" },
    { id: "p3", span: [3, 4], label: "GM-L" },
  ],
  relations: [{ id: "s", kind: "S", args: ["p1", "p2"] }],
  layout: {},
};

it("describes the impact of an in-place revision without mutating the document", () => {
  const impact = revisionImpact(base, "甲𠮷乙丙");
  expect(impact).toMatchObject({
    preserved: 3,
    adjusted: 0,
    removed: 0,
    openedOperands: 0,
    reasoningChanged: true,
  });
  expect(describeRevisionImpact(impact)).toContain("裁判理由范围将调整");
  expect(revisionImpact(base, "").error).toBe("文书原文不能为空");
  expect(revisionImpact(base, base.source.text)).toMatchObject({
    preserved: 3,
    adjusted: 0,
    removed: 0,
  });
  expect(revisionImpact(base, "甲丁")).toMatchObject({
    preserved: 0,
    adjusted: 1,
    removed: 2,
    openedOperands: 1,
  });
  expect(base.annotations).toHaveLength(3);
});

it("projects one unified cloud version timeline from server and workflow records", () => {
  const savedDoc: ArgumentDocument = { ...base, versionId: "ver-3" };
  const versions = buildVersionHistory({
    current: savedDoc,
    updated: 5000,
    savedVersion: "ver-3",
    serverVersions: [
      {
        id: "ver-1",
        parent: null,
        author: "demo-student",
        created: "2026-01-01T00:00:01.000Z",
      },
      {
        id: "ver-2",
        parent: "ver-1",
        author: "demo-student",
        created: "2026-01-01T00:00:02.000Z",
      },
      {
        id: "ver-3",
        parent: "ver-2",
        author: "demo-student",
        created: "2026-01-01T00:00:04.000Z",
      },
    ],
    submissions: [
      {
        id: "sub-1",
        version: "ver-2",
        stage: "annotation",
        created: "2026-01-01T00:00:03.000Z",
        operationId: "op-1",
      },
    ],
  });
  expect(versions.map(({ versionId }) => versionId)).toEqual([
    "ver-3",
    "ver-2",
    "ver-1",
  ]);
  expect(versions[0]).toMatchObject({
    current: true,
    savedVersion: true,
    tags: ["current"],
  });
  expect(versions[1]?.tags).toEqual(expect.arrayContaining(["submitted"]));
  expect(versions[1]?.submissions).toHaveLength(1);
  expect(versions[2]?.tags).toContain("initial");
  expect(versionTagLabels.submitted).toBe("已提交");
  expect(versionName(versions[0]!)).toBe("当前版本");
  expect(versionName(versions[2]!)).toBe("初始版本");
  expect(versionDescription(versions[0]!)).toContain("3 个命题");
  expect(Object.keys(versionTagLabels).sort()).toEqual([
    "current",
    "initial",
    "saved",
    "submitted",
  ]);
});

it("keeps trial edits in temporary state with undo and redo commands", () => {
  const workbench = useWorkbench();
  const sample = findSample("sample-labor")!;
  workbench.openSample(sample);
  const original = workbench.active.value!.document;
  const changed: ArgumentDocument = {
    ...original,
    annotations: original.annotations.map((item) =>
      item.id === original.annotations[0]!.id ? { ...item, label: "GF" } : item,
    ),
  };
  workbench.edit(changed, "修改命题标签");
  expect(workbench.active.value!.document.annotations[0]?.label).toBe("GF");
  const undone = workbench.travel("undo");
  expect(undone).toMatchObject({ label: "修改命题标签" });
  expect(workbench.active.value!.document.annotations[0]?.label).toBe(
    original.annotations[0]?.label,
  );
  expect(workbench.travel("redo", "wrong-token")).toBeNull();
  const redone = workbench.travel("redo", undone!.token);
  expect(redone).toMatchObject({ label: "修改命题标签" });
  expect(workbench.active.value!.document.annotations[0]?.label).toBe("GF");
  expect(workbench.saveStatus.value).toBe("体验模式 · 修改仅保留在当前会话");
  expect(sample.document.annotations[0]?.label).toBe(
    original.annotations[0]?.label,
  );
});

it("keeps reasoning span edits in the existing undo and redo history", () => {
  const workbench = useWorkbench();
  workbench.openSample(findSample("sample-labor")!);
  const active = workbench.active.value!;
  const adjusted: ArgumentDocument = {
    ...active.document,
    source: { ...active.document.source, reasoningSpan: [0, 10] },
  };
  workbench.edit(adjusted, "调整理由范围");
  expect(workbench.active.value?.document.source.reasoningSpan).toEqual([
    0, 10,
  ]);
  const undone = workbench.travel("undo");
  expect(undone).toMatchObject({ label: "调整理由范围" });
  expect(workbench.active.value?.document.source.reasoningSpan).toEqual(
    active.document.source.reasoningSpan,
  );
  const redone = workbench.travel("redo", undone!.token);
  expect(redone).toMatchObject({ label: "调整理由范围" });
  expect(workbench.active.value?.document.source.reasoningSpan).toEqual([
    0, 10,
  ]);
});

it("places a new relation close to its operands without covering nearby nodes", () => {
  const closeDoc: ArgumentDocument = {
    ...base,
    annotations: [
      { id: "a", span: [0, 1], label: "SF" },
      { id: "b", span: [1, 2], label: "SF" },
    ],
    relations: [],
    layout: { a: [100, 100], b: [100, 146] },
  };
  const position = placeRelationNode(closeDoc, "S", ["a", "b"]);
  const box = { x: position[0], y: position[1], width: 36, height: 36 };
  const midpoint = { x: 132, y: 143 };
  const center = { x: box.x + 18, y: box.y + 18 };
  expect(Math.hypot(center.x - midpoint.x, center.y - midpoint.y)).toBeLessThan(
    120,
  );
  for (const shape of diagram(closeDoc).shapes) {
    const overlaps =
      box.x < shape.x + shape.width &&
      box.x + box.width > shape.x &&
      box.y < shape.y + shape.height &&
      box.y + box.height > shape.y;
    expect(overlaps).toBe(false);
  }
});

it("uses the geometric center for multiple operands and avoids a blocked midpoint", () => {
  const spaced: ArgumentDocument = {
    ...base,
    annotations: [
      { id: "a", span: [0, 1], label: "SF" },
      { id: "b", span: [1, 2], label: "SF" },
      { id: "c", span: [2, 3], label: "SF" },
    ],
    relations: [{ id: "j", kind: "J", args: ["a", "b"] }],
    layout: { a: [100, 100], b: [360, 100], c: [230, 280], j: [212, 100] },
  };
  const position = placeRelationNode(spaced, "J", ["a", "b", "c"], "next");
  const box = { x: position[0], y: position[1], width: 36, height: 36 };
  const center = { x: box.x + 18, y: box.y + 18 };
  const centroid = {
    x: (132 + 392 + 262) / 3,
    y: (120 + 120 + 300) / 3,
  };
  expect(Math.hypot(center.x - centroid.x, center.y - centroid.y)).toBeLessThan(
    100,
  );
  for (const shape of diagram(spaced).shapes) {
    const overlaps =
      box.x < shape.x + shape.width &&
      box.x + box.width > shape.x &&
      box.y < shape.y + shape.height &&
      box.y + box.height > shape.y;
    expect(overlaps).toBe(false);
  }
});

it("disambiguates same-named documents", () => {
  expect(uniqueTitle("劳务案", [])).toBe("劳务案");
  expect(uniqueTitle("劳务案", ["劳务案"])).toBe("劳务案（2）");
  expect(uniqueTitle("劳务案", ["劳务案", "劳务案（2）"])).toBe("劳务案（3）");
  expect(uniqueTitle("劳务案（2）", ["劳务案", "劳务案（2）"])).toBe(
    "劳务案（3）",
  );
  expect(uniqueTitle("   ", [])).toBe("未命名文书");
});

it("derives an independent empty document bound to the chosen notation", () => {
  const custom = {
    ...structuredClone(defaultNotation),
    version: "local-test",
    labels: { ...defaultNotation.labels, EXTRA: "实验标签" },
  };
  const derived = documentFromSource(base, custom);
  expect(derived.documentId).not.toBe(base.documentId);
  expect(derived.versionId).not.toBe(base.versionId);
  expect(derived.source).toEqual(base.source);
  expect(derived.metadata).toEqual(base.metadata);
  expect(derived.notation).toEqual(custom);
  expect(derived.annotations).toEqual([]);
  expect(derived.relations).toEqual([]);
  expect(derived.layout).toEqual({});
  expect(base.annotations).toHaveLength(3);
  expect(base.notation).toEqual(defaultNotation);
});
