import { afterEach, expect, it, vi } from "vitest";
import type { ArgumentDocument } from "../packages/annotation-engine/src/index";
import { createWorkbenchStore } from "../apps/workbench/src/state/workbenchStore";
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
  let disk = "[]";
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
    if (url === "/api/me") return Response.json({ id: "student" });
    if (url === "/api/tasks") return Response.json([]);
    if (url === "/api/assignments") return Response.json([assignment]);
    if (url === "/api/invitations") return Response.json([]);
    if (url === "/api/documents") return Response.json([]);
    if (url.endsWith("/history"))
      return Response.json({ versions: [], submissions: [] });
    if (url.endsWith("/events"))
      return Response.json({ ok: true, events: [], recording: false });
    if (url.endsWith("/workflow"))
      return Response.json({
        workflow: false,
        stage: "annotation",
        versionId: document.versionId,
        alignedVersion: null,
        warnings: [],
        feedback: [],
      });
    if (url.endsWith("/versions") && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      saves.push(body.document);
      const versionId = "saved-" + saves.length;
      await onSave();
      return Response.json({
        assignment: { ...assignment, versionId },
        document: { ...body.document, versionId },
      });
    }
    if (url === "/api/assignments/a1" && (!init || init.method === "GET"))
      return Response.json({ assignment, document });
    if (!url.endsWith("/submissions")) throw Error(url);
    const body = JSON.parse(String(init.body));
    submits.push(body);
    return Response.json({
      id: "s1",
      assignmentId: "a1",
      versionId: body.versionId,
    });
  });
  async function open() {
    const w = createWorkbenchStore();
    await w.signInDevice({ id: "student", token: "student" });
    const target = w.assignments.value.find(({ id }) => id === "a1")!;
    await w.openAssignment(target);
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
  await vi.waitFor(() =>
    expect(s.stored().document.layout.p108).toEqual([1, 2]),
  );
  b.edit({ ...b.active.value!.document, layout: { p108: [3, 4] } });
  await vi.waitFor(() =>
    expect(s.stored().document.layout.p108).toEqual([3, 4]),
  );
  await a.submit(a.active.value!);
  expect(s.saves).toHaveLength(0);
  expect(s.submits).toHaveLength(0);
  expect(a.notice.value).toContain("另一窗口");
  expect(a.active.value!.document.layout.p108).toEqual([1, 2]);
  expect(s.stored().document.layout.p108).toEqual([3, 4]);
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
  await vi.waitFor(() =>
    expect(s.stored().document.layout.p108).toEqual([3, 4]),
  );
  expect(s.saves.map((d) => d.layout.p108)).toEqual([[1, 2]]);
  expect(s.submits.map((x) => x.versionId)).toEqual(["saved-1"]);
  expect(s.stored().dirty).toBe(true);
  await w.submit(w.active.value!);
  expect(s.submits.map((x) => x.versionId)).toEqual(["saved-1", "saved-2"]);
});
