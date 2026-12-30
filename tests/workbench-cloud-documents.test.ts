import { afterEach, expect, it, vi } from "vitest";
import type { ArgumentDocument } from "../packages/annotation-engine/src/index";
import { createWorkbenchStore } from "../apps/workbench/src/state/workbenchStore";
import labor from "../packages/contracts/examples/labor.json";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Revision = {
  id: string;
  parent: string | null;
  author: string;
  created: string;
};

function cloudServer(initial: ArgumentDocument[] = []) {
  let seq = 0;
  const stamp = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++seq)).toISOString();
  const docs = new Map<
    string,
    {
      document: ArgumentDocument;
      history: Revision[];
      revisions: Map<string, ArgumentDocument>;
    }
  >();
  const operations = new Map<
    string,
    {
      request: string;
      result: ArgumentDocument;
      expectedHead: string;
      documentId: string;
    }
  >();
  const calls: string[] = [];
  const state = {
    expire: false,
    dropNextSaveResponse: false,
    conflictNextSave: false,
  };
  const seed = (document: ArgumentDocument) => {
    const id = `cloud-${docs.size + 1}`;
    const versionId = `v${++seq}`;
    const stored: ArgumentDocument = { ...document, documentId: id, versionId };
    const created = stamp();
    docs.set(id, {
      document: stored,
      history: [{ id: versionId, parent: null, author: "student", created }],
      revisions: new Map([[versionId, stored]]),
    });
    return stored;
  };
  for (const document of initial) seed(document);
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    const error = (status: number, code: string) =>
      Response.json({ code }, { status });
    if (url === "/api/me")
      return Response.json({
        id: "student",
        displayName: "学生",
        avatar: null,
      });
    if (
      url === "/api/tasks" ||
      url === "/api/assignments" ||
      url === "/api/invitations"
    )
      return Response.json([]);
    if (url === "/api/documents" && method === "GET") {
      if (state.expire) return error(401, "UNAUTHENTICATED");
      return Response.json(
        [...docs].map(([id, value]) => ({
          id,
          head: value.document.versionId,
          origin: null,
          metadata: value.document.metadata,
        })),
      );
    }
    if (url === "/api/documents" && method === "POST") {
      if (state.expire) return error(401, "UNAUTHENTICATED");
      const body = JSON.parse(String(init?.body)) as {
        operationId?: string;
        document: ArgumentDocument;
      };
      const stored = seed(body.document);
      return Response.json(stored);
    }
    const saveMatch = /^\/api\/documents\/([^/]+)\/versions$/.exec(url);
    if (saveMatch && method === "POST") {
      if (state.expire) return error(401, "UNAUTHENTICATED");
      const id = decodeURIComponent(saveMatch[1]!);
      const record = docs.get(id);
      if (!record) return error(403, "FORBIDDEN");
      const body = JSON.parse(String(init?.body)) as {
        operationId: string;
        expectedHead: string;
        document: ArgumentDocument;
      };
      const request = JSON.stringify(body);
      const known = operations.get(body.operationId);
      if (known) {
        if (known.request !== request) return error(409, "OPERATION_CONFLICT");
        return Response.json(known.result);
      }
      if (
        state.conflictNextSave ||
        body.expectedHead !== record.document.versionId
      ) {
        state.conflictNextSave = false;
        return error(409, "VERSION_CONFLICT");
      }
      if (body.document.documentId !== id) return error(400, "INVALID_REQUEST");
      if (!record.revisions.has(body.document.versionId))
        return error(409, "VERSION_CONFLICT");
      const next: ArgumentDocument = {
        ...body.document,
        versionId: `v${++seq}`,
      };
      record.document = next;
      record.revisions.set(next.versionId, next);
      record.history.push({
        id: next.versionId,
        parent: body.expectedHead,
        author: "student",
        created: stamp(),
      });
      operations.set(body.operationId, {
        request,
        result: next,
        expectedHead: body.expectedHead,
        documentId: id,
      });
      if (state.dropNextSaveResponse) {
        state.dropNextSaveResponse = false;
        throw new TypeError("network down");
      }
      return Response.json(next);
    }
    const receiptMatch =
      /^\/api\/documents\/([^/]+)\/operations\/([^/]+)$/.exec(url);
    if (receiptMatch && method === "GET") {
      const id = decodeURIComponent(receiptMatch[1]!);
      const op = decodeURIComponent(receiptMatch[2]!);
      const known = operations.get(op);
      if (!known || known.documentId !== id) return error(404, "NOT_FOUND");
      const record = docs.get(id);
      if (!record) return error(403, "FORBIDDEN");
      return Response.json({
        operationId: op,
        expectedHead: known.expectedHead,
        head: record.document.versionId,
        document: known.result,
        preservedBranch: false,
      });
    }
    const renameMatch = /^\/api\/documents\/([^/]+)\/rename$/.exec(url);
    if (renameMatch && method === "POST") {
      const id = decodeURIComponent(renameMatch[1]!);
      const record = docs.get(id);
      if (!record) return error(403, "FORBIDDEN");
      const body = JSON.parse(String(init?.body)) as { title: string };
      record.document = {
        ...record.document,
        metadata: { ...record.document.metadata, title: body.title },
      };
      record.revisions.set(record.document.versionId, record.document);
      return Response.json({ ok: true, title: body.title });
    }
    const copyMatch = /^\/api\/documents\/([^/]+)\/copy$/.exec(url);
    if (copyMatch && method === "POST") {
      const id = decodeURIComponent(copyMatch[1]!);
      const record = docs.get(id);
      if (!record) return error(403, "FORBIDDEN");
      const body = JSON.parse(String(init?.body)) as {
        version: string;
        title?: string;
        includeAnnotations?: boolean;
      };
      const source = record.revisions.get(body.version);
      if (!source) return error(409, "VERSION_CONFLICT");
      const copy = JSON.parse(JSON.stringify(source)) as ArgumentDocument;
      if (body.includeAnnotations === false) {
        copy.annotations = [];
        copy.relations = [];
        copy.layout = {};
      }
      if (body.title) copy.metadata = { ...copy.metadata, title: body.title };
      return Response.json(seed(copy));
    }
    const versionMatch = /^\/api\/documents\/([^/]+)\/versions\/([^/]+)$/.exec(
      url,
    );
    if (versionMatch && method === "GET") {
      const id = decodeURIComponent(versionMatch[1]!);
      const version = decodeURIComponent(versionMatch[2]!);
      const record = docs.get(id);
      if (!record) return error(403, "FORBIDDEN");
      const value = record.revisions.get(version);
      return value ? Response.json(value) : error(409, "VERSION_CONFLICT");
    }
    const docMatch = /^\/api\/documents\/([^/]+)$/.exec(url);
    if (docMatch) {
      const id = decodeURIComponent(docMatch[1]!);
      const record = docs.get(id);
      if (!record) return error(403, "FORBIDDEN");
      if (method === "DELETE") {
        docs.delete(id);
        return Response.json({ ok: true });
      }
      return Response.json({
        document: record.document,
        history: record.history,
      });
    }
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  return { fetchMock, docs, calls, state, operations };
}

function environment() {
  const pending = new Map<string, string>();
  vi.stubGlobal("window", {
    argDesktop: {
      readLibrary: async () => "[]",
      writeLibrary: async () => undefined,
      readPending: async (owner: string) => pending.get(owner) ?? null,
      writePending: async (owner: string, content: string) => {
        pending.set(owner, content);
      },
    },
  });
  return pending;
}

it("creates, opens, edits, autosaves and reopens an authoritative cloud document", async () => {
  environment();
  const server = cloudServer();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "student" });
  expect(workbench.token.value).toBe("student");
  expect(workbench.library.value).toEqual([]);

  const source = { ...(labor as unknown as ArgumentDocument) };
  const created = await workbench.createDocument("案件甲", source);
  expect(created.id).toBe("cloud-1");
  expect(created.title).toBe("案件甲");
  expect(created.savedVersion).toBe("v1");
  expect(created.dirty).toBe(false);
  expect(created.cloud?.history).toHaveLength(1);
  expect(server.docs.get("cloud-1")?.document.metadata.title).toBe("案件甲");

  workbench.open(created.id);
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [1, 2] } },
    "移动节点",
  );
  expect(workbench.active.value?.dirty).toBe(true);
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("saved"), {
    timeout: 3000,
  });
  expect(workbench.active.value?.savedVersion).not.toBe("v1");
  expect(server.docs.get("cloud-1")?.document.layout.p101).toEqual([1, 2]);
  expect(workbench.active.value?.cloud?.history).toHaveLength(2);

  const before = server.operations.size;
  expect(await workbench.saveCurrent(workbench.active.value!)).toBe(false);
  expect(workbench.notice.value).toBe("当前内容已是已保存版本");
  expect(server.operations.size).toBe(before);

  const reloaded = createWorkbenchStore();
  await reloaded.signInDevice({ id: "student", token: "student" });
  expect(reloaded.library.value).toHaveLength(1);
  expect(reloaded.library.value[0]?.document.layout.p101).toEqual([1, 2]);
  expect(reloaded.library.value[0]?.cloud?.history).toHaveLength(2);
});

it("keeps unsaved edits on network failure and retries idempotently", async () => {
  environment();
  const server = cloudServer();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "student" });
  const created = await workbench.createDocument(
    "案件乙",
    labor as unknown as ArgumentDocument,
  );
  workbench.open(created.id);
  server.state.dropNextSaveResponse = true;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [3, 4] } },
    "移动节点",
  );
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 3000,
  });
  expect(workbench.active.value?.dirty).toBe(true);
  expect(workbench.saveStatus.value).toBe(
    "网络已断开，修改已暂存，联网后自动同步",
  );
  const pending = server.operations.size;
  expect(pending).toBe(1);
  expect(server.docs.get(created.id)?.document.layout.p101).toEqual([3, 4]);

  const saved = await workbench.saveCurrent(workbench.active.value!);
  expect(saved).toBe(true);
  expect(workbench.active.value?.dirty).toBe(false);
  expect(workbench.active.value?.sync).toBe("saved");
  expect(server.operations.size).toBe(pending);
  expect(workbench.active.value?.cloud?.history).toHaveLength(2);
});

it("reports a cloud version conflict without overwriting the newer version", async () => {
  environment();
  const server = cloudServer();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "student" });
  const created = await workbench.createDocument(
    "案件丙",
    labor as unknown as ArgumentDocument,
  );
  workbench.open(created.id);
  server.state.conflictNextSave = true;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [5, 6] } },
    "移动节点",
  );
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("error"), {
    timeout: 3000,
  });
  expect(workbench.active.value?.syncError).toBe(
    "云端已有较新版本，请刷新后重试",
  );
  expect(workbench.active.value?.dirty).toBe(true);
  expect(server.docs.get(created.id)?.document.versionId).toBe("v1");
});

it("expires the session on 401, keeps edits, and resumes saving after re-login", async () => {
  environment();
  const server = cloudServer();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "student" });
  const created = await workbench.createDocument(
    "案件丁",
    labor as unknown as ArgumentDocument,
  );
  workbench.open(created.id);
  server.state.expire = true;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [7, 8] } },
    "移动节点",
  );
  await vi.waitFor(() => expect(workbench.sessionExpired.value).toBe(true), {
    timeout: 3000,
  });
  expect(workbench.token.value).toBe("");
  expect(workbench.active.value?.dirty).toBe(true);
  expect(workbench.active.value?.document.layout.p101).toEqual([7, 8]);
  server.state.expire = false;
  await workbench.signInDevice({ id: "student", token: "student-2" });
  expect(workbench.sessionExpired.value).toBe(false);
  expect(workbench.token.value).toBe("student-2");
  await vi.waitFor(() => expect(workbench.active.value?.dirty).toBe(false), {
    timeout: 3000,
  });
  expect(server.docs.get(created.id)?.document.layout.p101).toEqual([7, 8]);
});

it("copies a cloud document into a uniquely named independent document", async () => {
  environment();
  const server = cloudServer([
    {
      ...(labor as unknown as ArgumentDocument),
      metadata: { ...labor.metadata, title: "案件戊" },
    },
  ]);
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "student" });
  const original = workbench.library.value[0]!;
  await workbench.duplicate(original, undefined, false);
  expect(workbench.library.value).toHaveLength(2);
  const copy = workbench.library.value[0]!;
  expect(copy.id).not.toBe(original.id);
  expect(copy.title).toBe("案件戊（2）");
  expect(copy.document.documentId).toBe(copy.id);
  expect(copy.cloud?.origin).toEqual({
    copy: original.id,
    version: original.cloud?.head,
  });
});

it("deletes a cloud document", async () => {
  environment();
  const server = cloudServer();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "student" });
  const created = await workbench.createDocument(
    "案件己",
    labor as unknown as ArgumentDocument,
  );
  workbench.open(created.id);
  await workbench.remove(created);
  expect(workbench.library.value).toHaveLength(0);
  expect(workbench.tabs.value).toEqual([]);
  expect(server.calls).toContain(`DELETE /api/documents/${created.id}`);
  expect(workbench.notice.value).toBe("已删除《案件己》");
});

it("puts an assignment copy into the cloud personal library with source trace", async () => {
  environment();
  const document = labor as unknown as ArgumentDocument;
  const assignment = {
    id: "a1",
    taskId: "t1",
    title: "劳务案练习",
    documentId: document.documentId,
    versionId: document.versionId,
    creator: "张老师",
    creatorId: "teacher",
    inviter: "张老师",
    role: "annotator",
    deadline: null,
    stage: "annotation",
    closed: false,
    epoch: 0,
    actions: { save: true, submit: true, compare: false, decide: false },
    submittedVersionId: null,
    taskDocumentId: "td1",
  };
  const copied = {
    ...document,
    documentId: "cloud-1",
    versionId: "cloud-v1",
    metadata: { ...document.metadata, title: "劳务案练习" },
  };
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (url === "/api/me")
        return Response.json({
          id: "student",
          displayName: "学生",
          avatar: null,
        });
      if (url === "/api/tasks")
        return Response.json([
          {
            id: "t1",
            title: "劳务案练习",
            creatorId: "teacher",
            creator: "张老师",
            participating: true,
            canManage: false,
            created: false,
            teaching: false,
            workflow: false,
          },
        ]);
      if (url === "/api/assignments") return Response.json([assignment]);
      if (url === "/api/invitations" || url === "/api/documents")
        return Response.json([]);
      if (url === "/api/assignments/a1")
        return Response.json({ assignment, document });
      if (url === "/api/assignments/a1/save-as" && method === "POST")
        return Response.json(copied);
      if (url === "/api/documents/cloud-1")
        return Response.json({
          document: copied,
          history: [
            {
              id: "cloud-v1",
              parent: null,
              author: "student",
              created: "2026-01-01T00:00:00Z",
            },
          ],
        });
      if (
        url === "/api/assignments/a1/events" ||
        url === "/api/assignments/a1/policy"
      )
        return Response.json({ ok: true });
      throw new Error(`Unexpected request ${method} ${url}`);
    }),
  );
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "student" });
  await workbench.openAssignment(workbench.assignments.value[0]!);
  const entry = workbench.active.value!;
  expect(entry.assignment?.id).toBe("a1");
  await workbench.duplicate(entry, undefined, false);
  expect(workbench.library.value.some(({ id }) => id === "cloud-1")).toBe(true);
  const personal = workbench.library.value.find(({ id }) => id === "cloud-1")!;
  expect(personal.cloud?.origin).toEqual({
    task: "t1",
    assignment: "a1",
    inviter: "张老师",
  });
  expect(workbench.notice.value).toBe("已放入我的文书库：《劳务案练习》");
  expect(calls).toContain("POST /api/assignments/a1/save-as");
});

it("ignores old local-library data without scanning, migrating or writing it", async () => {
  const legacyDocument = {
    ...(labor as unknown as ArgumentDocument),
    documentId: "legacy-1",
    versionId: "legacy-v1",
  };
  const legacyEntry = {
    id: "legacy-1",
    title: "旧版文书",
    document: legacyDocument,
    updated: 1000,
  };
  const reads: string[] = [];
  const writes: string[] = [];
  vi.stubGlobal("window", {
    argDesktop: {
      readLibrary: async (owner: string) => {
        reads.push(owner);
        return owner === "local" ? JSON.stringify([legacyEntry]) : "[]";
      },
      writeLibrary: async (_owner: string, content: string) => {
        writes.push(content);
      },
      readPending: async () => null,
      writePending: async () => undefined,
    },
  });
  const server = cloudServer();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "student" });
  expect(workbench.library.value).toEqual([]);
  expect(reads).not.toContain("local");
  expect(writes).toEqual([]);
});

it("renames the current library entry even when the caller holds a stale reference", async () => {
  environment();
  const server = cloudServer([labor as unknown as ArgumentDocument]);
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "student" });
  const stale = workbench.library.value[0]!;
  await workbench.refresh();
  const current = workbench.library.value[0]!;
  expect(current).not.toBe(stale);
  await workbench.rename(stale, "重命名后的文书");
  expect(workbench.library.value[0]?.title).toBe("重命名后的文书");
  expect(workbench.library.value[0]?.document.metadata.title).toBe(
    "重命名后的文书",
  );
  expect(workbench.notice.value).toContain("重命名后的文书");
});
