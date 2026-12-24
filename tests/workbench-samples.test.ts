import { afterEach, expect, it, vi } from "vitest";
import {
  builtinSamples,
  findSample,
  sampleEntry,
} from "../apps/workbench/src/samples";
import { useWorkbench } from "../apps/workbench/src/useWorkbench";
import labor from "../packages/contracts/examples/labor.json";
import type { ArgumentDocument } from "../packages/annotation-engine/src/index";

afterEach(() => {
  vi.unstubAllGlobals();
});

function environment(initial = "[]") {
  let disk = initial;
  const readLibrary = vi.fn(async () => disk);
  const writeLibrary = vi.fn(async (_owner: string, content: string) => {
    disk = content;
  });
  const send = vi.fn(async () => {
    throw new Error("示例文书不应请求服务端");
  });
  vi.stubGlobal("window", {
    argDesktop: { readLibrary, writeLibrary },
  });
  vi.stubGlobal("fetch", send);
  return {
    workbench: useWorkbench(),
    readLibrary,
    writeLibrary,
    send,
    snapshot: () => disk,
    stored: () =>
      JSON.parse(disk) as {
        id: string;
        sample?: boolean;
        document: ArgumentDocument;
      }[],
  };
}

it("registers the shared labor case as a frozen built-in sample", () => {
  const sample = findSample("sample-labor");
  expect(sample).toBeDefined();
  expect(sample?.title).toBe("劳务合同纠纷案");
  expect(sample?.description).toContain("劳务合同纠纷");
  expect(sample?.document.annotations).toHaveLength(labor.annotations.length);
  expect(sample?.document.relations).toHaveLength(labor.relations.length);
  expect(sample?.document.source.text).toBe(labor.source.text);
  expect(Object.isFrozen(builtinSamples)).toBe(true);
  expect(Object.isFrozen(sample?.document)).toBe(true);
  expect(Object.isFrozen(sample?.document.annotations)).toBe(true);
  const original = JSON.stringify(sample?.document);
  Reflect.set(sample!.document, "documentId", "changed");
  Reflect.set(sample!.document.annotations[0]!, "label", "X");
  expect(JSON.stringify(sample?.document)).toBe(original);
  expect(findSample("missing")).toBeUndefined();
});

it("creates an isolated read-only view of the sample data", () => {
  const sample = findSample("sample-labor")!;
  const entry = sampleEntry(sample);
  expect(entry).toMatchObject({
    id: "sample-labor",
    title: "劳务合同纠纷案",
    sample: true,
  });
  expect(entry.document).not.toBe(sample.document);
  expect(entry.document).toEqual(sample.document);
  entry.document.layout.p101 = [1, 2];
  expect(sample.document.layout.p101).toEqual([90, 60]);
});

it.each([
  ["local", ""],
  ["student", "session"],
])(
  "opens the built-in sample in the %s workspace without writes or network calls",
  async (owner, credential) => {
    const env = environment();
    await env.workbench.load(owner);
    env.workbench.token.value = credential;
    const sample = findSample("sample-labor")!;
    env.workbench.openSample(sample);
    expect(env.workbench.owner.value).toBe(owner);
    expect(env.workbench.active.value).toMatchObject({
      id: "sample-labor",
      title: "劳务合同纠纷案",
      sample: true,
    });
    expect(env.workbench.active.value?.document).toEqual(labor);
    expect(env.workbench.tabs.value).toEqual(["sample-labor"]);
    expect(env.writeLibrary).not.toHaveBeenCalled();
    expect(env.send).not.toHaveBeenCalled();
  },
);

it("keeps the sample read-only in the workbench", async () => {
  const env = environment();
  await env.workbench.load("local");
  const sample = findSample("sample-labor")!;
  env.workbench.openSample(sample);
  const active = env.workbench.active.value!;
  env.workbench.edit(
    {
      ...active.document,
      metadata: { ...active.document.metadata, court: "篡改法院" },
    },
    "篡改样例",
  );
  env.workbench.checkpoint(active);
  expect(env.workbench.active.value?.document).toEqual(labor);
  expect(env.workbench.travel("undo")).toBeNull();
  await env.workbench.remove(active);
  expect(
    env.workbench.library.value.some(({ id }) => id === "sample-labor"),
  ).toBe(true);
  expect(env.workbench.notice.value).toContain("只读");
  expect(env.writeLibrary).not.toHaveBeenCalled();
  expect(env.send).not.toHaveBeenCalled();
});

it("copies source and annotations into an independent persisted document", async () => {
  const env = environment();
  await env.workbench.load("local");
  const sample = findSample("sample-labor")!;
  env.workbench.openSample(sample);
  const created = env.workbench.copySample(sample);
  expect(created).toBe("劳务合同纠纷案（副本）");
  const copy = env.workbench.active.value!;
  expect(copy.sample).toBeUndefined();
  expect(copy.id).not.toBe(sample.id);
  expect(copy.id).not.toBe(sample.document.documentId);
  expect(copy.assignment).toBeUndefined();
  expect(copy.origin).toBeUndefined();
  expect(copy.document.documentId).not.toBe(sample.document.documentId);
  expect(copy.document.versionId).not.toBe(sample.document.versionId);
  expect(copy.document.source).toEqual(sample.document.source);
  expect(copy.document.metadata).toEqual(sample.document.metadata);
  expect(copy.document.notation).toEqual(sample.document.notation);
  expect(copy.document.annotations).toEqual(sample.document.annotations);
  expect(copy.document.relations).toEqual(sample.document.relations);
  expect(copy.document.layout).toEqual(sample.document.layout);
  expect(env.workbench.library.value).toHaveLength(2);
  await vi.waitFor(() => expect(env.stored()).toHaveLength(1));
  expect(env.stored()[0]).toMatchObject({ id: copy.id });
  expect(env.stored()[0]?.sample).toBeUndefined();
  expect(env.send).not.toHaveBeenCalled();

  const originalVersion = copy.document.versionId;
  env.workbench.edit(
    {
      ...copy.document,
      layout: { ...copy.document.layout, p101: [1, 2] },
    },
    "移动节点 P101",
  );
  const edited = env.workbench.active.value!;
  expect(edited.id).toBe(copy.id);
  expect(edited.document.layout.p101).toEqual([1, 2]);
  expect(edited.document.versionId).not.toBe(originalVersion);
  expect(
    env.workbench.library.value.find(({ id }) => id === "sample-labor")
      ?.document.layout.p101,
  ).toEqual([90, 60]);
  expect(sample.document.layout.p101).toEqual([90, 60]);
  await vi.waitFor(() =>
    expect(env.stored()[0]?.document.layout.p101).toEqual([1, 2]),
  );
  expect(JSON.stringify(sample.document)).toBe(JSON.stringify(labor));

  const restoredEnvironment = environment(env.snapshot());
  const restored = restoredEnvironment.workbench;
  await restored.load("local");
  expect(restored.library.value).toHaveLength(1);
  expect(restored.library.value[0]).toMatchObject({
    id: copy.id,
    title: "劳务合同纠纷案（副本）",
  });
  expect(restored.library.value[0]?.document.layout.p101).toEqual([1, 2]);
  restored.open(copy.id);
  expect(restored.active.value?.document.layout.p101).toEqual([1, 2]);
  restored.openSample(sample);
  expect(restored.active.value?.sample).toBe(true);
  expect(restored.active.value?.document.layout.p101).toEqual([90, 60]);
});

it("copies directly from the library without opening or persisting the sample", async () => {
  const env = environment();
  await env.workbench.load("local");
  const sample = findSample("sample-labor")!;
  const first = env.workbench.copySample(sample);
  expect(first).toBe("劳务合同纠纷案（副本）");
  expect(env.workbench.active.value?.sample).toBeUndefined();
  expect(env.workbench.library.value).toHaveLength(1);
  expect(env.workbench.library.value[0]?.id).not.toBe("sample-labor");
  expect(env.workbench.library.value[0]?.origin).toBeUndefined();
  await vi.waitFor(() => expect(env.stored()).toHaveLength(1));
  expect(env.stored().some(({ id }) => id === "sample-labor")).toBe(false);
  expect(env.workbench.copySample(sample)).toBe("劳务合同纠纷案（副本）（2）");
  expect(env.send).not.toHaveBeenCalled();
});

it("stores a signed-in copy under the personal owner without creating cloud data", async () => {
  const env = environment();
  await env.workbench.load("student");
  env.workbench.token.value = "session";
  const sample = findSample("sample-labor")!;
  env.workbench.copySample(sample);
  await vi.waitFor(() =>
    expect(env.writeLibrary).toHaveBeenCalledWith(
      "student",
      expect.any(String),
    ),
  );
  expect(env.readLibrary).toHaveBeenCalledWith("student");
  expect(env.send).not.toHaveBeenCalled();
});
