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

it("projects one unified version timeline from local, server and workflow records", () => {
  const savedDoc: ArgumentDocument = { ...base, versionId: "ver-3" };
  const versions = buildVersionHistory({
    current: savedDoc,
    updated: 5000,
    checkpoints: [
      { time: 1000, document: base, tags: ["initial"] },
      {
        time: 3000,
        document: { ...base, versionId: "ver-2" },
        tags: ["auto", "manual"],
      },
    ],
    savedVersion: "ver-3",
    serverVersions: [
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
  expect(versions[1]).toMatchObject({ server: true });
  expect(versions[1]?.tags).toEqual(expect.arrayContaining(["submitted"]));
  expect(versions[1]?.submissions).toHaveLength(1);
  expect(versions[2]?.tags).toContain("initial");
  expect(versions[2]?.document?.versionId).toBe("ver-1");
  expect(versionTagLabels.submitted).toBe("已提交");
  expect(versionName(versions[0]!)).toBe("当前版本");
  expect(versionName(versions[2]!)).toBe("初始版本");
  expect(versionDescription(versions[1]!)).toContain("3 个命题");
});

it("keeps conflict and assignment draft snapshots visible in the same history", () => {
  const conflict: ArgumentDocument = { ...base, versionId: "ver-c" };
  const versions = buildVersionHistory({
    current: base,
    updated: 9000,
    assignment: true,
    savedVersion: "ver-1",
    dirty: true,
    conflict,
    checkpoints: [
      { time: 8000, document: { ...base, versionId: "ver-draft" } },
      {
        time: 7000,
        document: { ...base, versionId: "ver-conflict" },
        tags: ["conflict"],
      },
    ],
    serverVersions: [
      {
        id: "ver-1",
        parent: null,
        author: "demo-student",
        created: "2026-01-01T00:00:00.000Z",
      },
    ],
  });
  expect(
    versions.find(({ versionId }) => versionId === "ver-c")?.tags,
  ).toContain("conflict");
  expect(
    versions.find(({ versionId }) => versionId === "ver-draft")?.tags,
  ).toContain("draft");
  expect(
    versions.find(({ versionId }) => versionId === "ver-conflict")?.tags,
  ).toContain("conflict");
  expect(versions.find(({ versionId }) => versionId === "ver-1")?.current).toBe(
    true,
  );
});

it("records initial, coalesced automatic and explicit local versions in real storage", async () => {
  let disk = "[]";
  vi.stubGlobal("window", {
    argDesktop: {
      readLibrary: async () => disk,
      writeLibrary: async (_owner: string, content: string) => {
        disk = content;
      },
    },
  });
  const workbench = useWorkbench();
  await workbench.load("owner");
  workbench.add("文书", base);
  await vi.waitFor(() => expect(JSON.parse(disk)).toHaveLength(1));
  let stored = JSON.parse(disk)[0] as {
    document: ArgumentDocument;
    checkpoints: { document: ArgumentDocument; tags?: string[] }[];
  };
  expect(stored.checkpoints.map(({ tags }) => tags)).toEqual([["initial"]]);
  workbench.edit({ ...base, layout: { p1: [10, 20] } });
  await vi.waitFor(() =>
    expect(JSON.parse(disk)[0].checkpoints[0].tags).toEqual(["auto"]),
  );
  workbench.edit({
    ...workbench.active.value!.document,
    layout: { p1: [11, 21] },
  });
  await vi.waitFor(() =>
    expect(JSON.parse(disk)[0].checkpoints[0].document.layout.p1).toEqual([
      11, 21,
    ]),
  );
  stored = JSON.parse(disk)[0];
  expect(stored.checkpoints).toHaveLength(2);
  expect(stored.checkpoints[0]?.tags).toEqual(["auto"]);
  expect(stored.checkpoints[0]?.document.versionId).toBe(
    stored.document.versionId,
  );
  workbench.checkpoint(workbench.active.value!);
  await vi.waitFor(() =>
    expect(JSON.parse(disk)[0].checkpoints[0].tags).toEqual(
      expect.arrayContaining(["auto", "manual"]),
    ),
  );
  stored = JSON.parse(disk)[0];
  expect(stored.checkpoints).toHaveLength(2);
  expect(stored.checkpoints[1]?.tags).toEqual(["initial"]);
});

it("keeps command labels across undo, redo and stale redo tokens", async () => {
  let disk = "[]";
  vi.stubGlobal("window", {
    argDesktop: {
      readLibrary: async () => disk,
      writeLibrary: async (_owner: string, content: string) => {
        disk = content;
      },
    },
  });
  const workbench = useWorkbench();
  await workbench.load("owner");
  const doc: ArgumentDocument = {
    ...base,
    source: { ...base.source, text: "甲𠮷乙丙丁", reasoningSpan: [0, 4] },
  };
  workbench.add("文书", doc);
  const changed: ArgumentDocument = {
    ...workbench.active.value!.document,
    annotations: workbench.active.value!.document.annotations.map((item) =>
      item.id === "p1" ? { ...item, label: "GF" } : item,
    ),
  };
  workbench.edit(changed, "修改命题标签 P1");
  const undone = workbench.travel("undo");
  expect(undone).toMatchObject({ label: "修改命题标签 P1" });
  expect(workbench.active.value?.document.annotations[0]?.label).toBe("SF");
  expect(workbench.travel("redo", "wrong-token")).toBeNull();
  const redone = workbench.travel("redo", undone!.token);
  expect(redone).toMatchObject({ label: "修改命题标签 P1" });
  expect(workbench.active.value?.document.annotations[0]?.label).toBe("GF");
  workbench.travel("undo");
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p1: [10, 20] } },
    "移动节点 P1",
  );
  expect(workbench.travel("redo", undone!.token)).toBeNull();
  expect(workbench.active.value?.document.layout.p1).toEqual([10, 20]);
});

it("keeps reasoning span edits in the existing undo and redo history", async () => {
  let disk = "[]";
  vi.stubGlobal("window", {
    argDesktop: {
      readLibrary: async () => disk,
      writeLibrary: async (_owner: string, content: string) => {
        disk = content;
      },
    },
  });
  const workbench = useWorkbench();
  await workbench.load("owner");
  workbench.add("文书", base);
  const adjusted: ArgumentDocument = {
    ...workbench.active.value!.document,
    source: {
      ...workbench.active.value!.document.source,
      reasoningSpan: [0, 2],
    },
  };
  workbench.edit(adjusted, "调整理由范围");
  expect(workbench.active.value?.document.source.reasoningSpan).toEqual([0, 2]);
  const undone = workbench.travel("undo");
  expect(undone).toMatchObject({ label: "调整理由范围" });
  expect(workbench.active.value?.document.source.reasoningSpan).toEqual([0, 5]);
  const redone = workbench.travel("redo", undone!.token);
  expect(redone).toMatchObject({ label: "调整理由范围" });
  expect(workbench.active.value?.document.source.reasoningSpan).toEqual([0, 2]);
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

it("disambiguates same-named documents while keeping independent identities", async () => {
  expect(uniqueTitle("劳务案", [])).toBe("劳务案");
  expect(uniqueTitle("劳务案", ["劳务案"])).toBe("劳务案（2）");
  expect(uniqueTitle("劳务案", ["劳务案", "劳务案（2）"])).toBe("劳务案（3）");
  expect(uniqueTitle("劳务案（2）", ["劳务案", "劳务案（2）"])).toBe(
    "劳务案（3）",
  );
  expect(uniqueTitle("   ", [])).toBe("未命名文书");
  let disk = "[]";
  vi.stubGlobal("window", {
    argDesktop: {
      readLibrary: async () => disk,
      writeLibrary: async (_owner: string, content: string) => {
        disk = content;
      },
    },
  });
  const workbench = useWorkbench();
  await workbench.load("owner");
  const custom = {
    ...structuredClone(defaultNotation),
    version: "local-2026",
  };
  const first = documentFromSource(base, custom);
  const second = documentFromSource(base, custom);
  const firstTitle = workbench.add("劳务案 · 规范 local-2026", first);
  const secondTitle = workbench.add("劳务案 · 规范 local-2026", second);
  expect(firstTitle).toBe("劳务案 · 规范 local-2026");
  expect(secondTitle).toBe("劳务案 · 规范 local-2026（2）");
  expect(workbench.library.value).toHaveLength(2);
  expect(workbench.library.value[0]?.id).not.toBe(
    workbench.library.value[1]?.id,
  );
  expect(first.documentId).not.toBe(second.documentId);
  expect(workbench.library.value[0]?.document.notation.version).toBe(
    "local-2026",
  );
  await vi.waitFor(() => expect(JSON.parse(disk)).toHaveLength(2));
  const removedId = workbench.library.value[0]!.id;
  await workbench.remove(workbench.library.value[0]!);
  expect(workbench.library.value).toHaveLength(1);
  await vi.waitFor(() =>
    expect(
      (JSON.parse(disk) as { id: string }[]).some(({ id }) => id === removedId),
    ).toBe(false),
  );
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
