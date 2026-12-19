import { afterEach, expect, it, vi } from "vitest";
import type { ArgumentDocument } from "../packages/annotation-engine/src/index";
import { useWorkbench } from "../apps/workbench/src/useWorkbench";
import type { LocalEntry } from "../apps/workbench/src/library";
import labor from "../packages/contracts/examples/labor.json";

afterEach(() => {
  vi.unstubAllGlobals();
});

function scenario() {
  const document = labor as unknown as ArgumentDocument;
  const assignment = {
    id: "a1",
    taskId: "t1",
    title: "劳务案",
    documentId: document.documentId,
    versionId: document.versionId,
  };
  let disk = JSON.stringify([
    {
      id: "assignment-a1",
      title: assignment.title,
      assignment,
      document,
      savedVersion: document.versionId,
      updated: 1,
    },
  ]);
  vi.stubGlobal("window", {
    argDesktop: {
      readLibrary: async () => disk,
      writeLibrary: async (_owner: string, data: string) => {
        disk = data;
      },
    },
  });
  const saves: ArgumentDocument[] = [];
  const submits: { operationId: string; versionId: string }[] = [];
  let onSave = async () => {};
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/versions")) {
      saves.push(body.document);
      const versionId = "saved-" + saves.length;
      await onSave();
      return Response.json({
        assignment: { ...assignment, versionId },
        document: { ...body.document, versionId },
      });
    }
    if (!url.endsWith("/submissions")) throw Error(url);
    submits.push(body);
    return Response.json({
      id: "s1",
      assignmentId: "a1",
      versionId: body.versionId,
    });
  });
  async function open() {
    const w = useWorkbench();
    await w.load("student");
    w.token.value = "student";
    w.open("assignment-a1");
    return w;
  }
  return {
    open,
    saves,
    submits,
    stored: () => JSON.parse(disk)[0] as LocalEntry,
    delay: (callback: () => Promise<void>) => {
      onSave = callback;
    },
  };
}

it("blocks a stale window instead of submitting another window's draft", async () => {
  const s = scenario(),
    a = await s.open(),
    b = await s.open();
  a.edit({ ...a.active.value!.document, layout: { p108: [1, 2] } });
  await vi.waitFor(() => expect(a.localStatus.value).toBe("已保存到本机"));
  b.edit({ ...b.active.value!.document, layout: { p108: [3, 4] } });
  await vi.waitFor(() => expect(b.localStatus.value).toBe("已保存到本机"));
  await a.submit(a.active.value!);
  expect(s.saves).toHaveLength(0);
  expect(s.submits).toHaveLength(0);
  expect(a.localStatus.value).not.toBe("本机保存失败");
  expect(a.notice.value).toContain("另一窗口");
  expect(a.active.value!.document.layout.p108).toEqual([1, 2]);
  expect(s.stored().document.layout.p108).toEqual([3, 4]);
  expect(s.stored().checkpoints?.[0]?.document.layout.p108).toEqual([1, 2]);
});

it("submits only the clicked snapshot while later edits remain dirty", async () => {
  const s = scenario(),
    w = await s.open();
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  s.delay(() => gate);
  w.edit({ ...w.active.value!.document, layout: { p108: [1, 2] } });
  const sending = w.submit(w.active.value!);
  await vi.waitFor(() => expect(s.saves).toHaveLength(1));
  w.edit({ ...w.active.value!.document, layout: { p108: [3, 4] } });
  resume();
  await sending;
  expect(s.saves.map((d) => d.layout.p108)).toEqual([[1, 2]]);
  expect(s.submits.map((x) => x.versionId)).toEqual(["saved-1"]);
  expect(s.stored().dirty).toBe(true);
  expect(s.stored().document.layout.p108).toEqual([3, 4]);
  await w.submit(w.active.value!);
  expect(s.submits.map((x) => x.versionId)).toEqual(["saved-1", "saved-2"]);
});
