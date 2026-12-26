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

it("creates an isolated view of the sample data for the trial session", () => {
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

it("opens the trial case without network calls or local library writes", () => {
  const send = vi.fn(async () => {
    throw new Error("体验案例不应请求服务端");
  });
  vi.stubGlobal("fetch", send);
  const workbench = useWorkbench();
  const sample = findSample("sample-labor")!;
  workbench.openSample(sample);
  expect(workbench.active.value).toMatchObject({
    id: "sample-labor",
    title: "劳务合同纠纷案",
    sample: true,
    trial: true,
  });
  expect(workbench.active.value?.document).toEqual(labor);
  expect(workbench.tabs.value).toEqual(["sample-labor"]);
  expect(workbench.saveStatus.value).toBe("体验模式 · 修改仅保留在当前会话");
  expect(send).not.toHaveBeenCalled();
});

it("allows trying edits on the trial case without affecting built-in data", () => {
  const workbench = useWorkbench();
  const sample = findSample("sample-labor")!;
  workbench.openSample(sample);
  const active = workbench.active.value!;
  const changed: ArgumentDocument = {
    ...active.document,
    annotations: active.document.annotations.map((item, index) =>
      index === 0 ? { ...item, label: "GF" } : item,
    ),
  };
  workbench.edit(changed, "修改命题标签");
  expect(workbench.active.value?.document.annotations[0]?.label).toBe("GF");
  expect(sample.document.annotations[0]?.label).toBe(
    labor.annotations[0]?.label,
  );
  workbench.openSample(sample);
  expect(workbench.active.value?.document.annotations[0]?.label).toBe("GF");
  workbench.resetTrial(sample);
  expect(workbench.active.value?.document).toEqual(labor);
  expect(workbench.notice.value).toBe("已重置体验案例");
});

it("creates a formal cloud document only through an explicit signed-in action", async () => {
  const created = {
    ...labor,
    documentId: "cloud-1",
    versionId: "cloud-v1",
    metadata: { ...labor.metadata, title: "劳务合同纠纷案" },
  };
  const requests: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, init });
      if (url === "/api/documents" && init?.method === "POST")
        return Response.json(created);
      if (url === "/api/documents/cloud-1")
        return Response.json({
          document: created,
          history: [
            {
              id: "cloud-v1",
              parent: null,
              author: "student",
              created: "2026-01-01T00:00:00Z",
            },
          ],
        });
      throw new Error(`Unexpected request ${url}`);
    }),
  );
  const workbench = useWorkbench();
  workbench.token.value = "session";
  workbench.owner.value = "student";
  const sample = findSample("sample-labor")!;
  workbench.openSample(sample);
  workbench.edit(
    {
      ...workbench.active.value!.document,
      layout: { ...workbench.active.value!.document.layout, p101: [1, 2] },
    },
    "移动节点",
  );
  const title = await workbench.copySample(sample, true);
  expect(title).toBe("劳务合同纠纷案");
  expect(workbench.library.value.some(({ id }) => id === "cloud-1")).toBe(true);
  expect(workbench.active.value?.id).toBe("cloud-1");
  expect(workbench.library.value.some(({ id }) => id === "sample-labor")).toBe(
    false,
  );
  const write = requests.find(
    ({ url, init }) => url === "/api/documents" && init?.method === "POST",
  );
  expect(write).toBeDefined();
  const body = JSON.parse(String(write?.init?.body)) as {
    operationId: string;
    document: ArgumentDocument;
  };
  expect(body.operationId).toBeTruthy();
  expect(body.document.metadata.title).toBe("劳务合同纠纷案");
  expect(body.document.layout.p101).toEqual([1, 2]);
  expect(workbench.library.value[0]).toMatchObject({
    id: "cloud-1",
    title: "劳务合同纠纷案",
    dirty: false,
    savedVersion: "cloud-v1",
  });
});
