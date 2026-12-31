import { afterEach, expect, it, vi } from "vitest";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import type { ArgumentDocument } from "../packages/annotation-engine/src/index";
import { createWorkbenchStore } from "../apps/workbench/src/state/workbenchStore";
import {
  clearPending,
  deletePending,
  loadPending,
  replacePending,
  savePending,
  type PendingWrite,
} from "../apps/workbench/src/pendingWrites";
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

function fakeWorkspace() {
  let seq = 0;
  const stamp = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++seq)).toISOString();
  const docs = new Map<
    string,
    {
      owner: string;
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
  const state = {
    dropBeforeSave: false,
    dropSave: false,
    holdSave: null as null | { promise: Promise<void>; entered: () => void },
    holdBeforeSave: null as null | {
      promise: Promise<void>;
      entered: () => void;
    },
    externalConflict: false,
  };
  const seed = (owner: string, document: ArgumentDocument, id?: string) => {
    const docId = id ?? `doc-${docs.size + 1}`;
    const versionId = `v${++seq}`;
    const stored = { ...document, documentId: docId, versionId };
    docs.set(docId, {
      owner,
      document: stored,
      history: [
        {
          id: versionId,
          parent: null,
          author: owner,
          created: stamp(),
        },
      ],
      revisions: new Map([[versionId, stored]]),
    });
    return stored;
  };
  const identities: Record<
    string,
    { id: string; displayName: string; avatar: string | null }
  > = {
    s1: { id: "student", displayName: "学生", avatar: null },
    s2: { id: "student", displayName: "学生", avatar: null },
    o1: { id: "other", displayName: "他人", avatar: null },
  };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const token = /^Bearer (.+)$/.exec(
      new Headers(init?.headers).get("Authorization") ?? "",
    )?.[1];
    const me = token ? identities[token] : undefined;
    if (!me) return Response.json({ code: "UNAUTHENTICATED" }, { status: 401 });
    const error = (status: number, code: string) =>
      Response.json({ code }, { status });
    if (url === "/api/me") return Response.json(me);
    if (url === "/api/me/profile" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as {
        displayName?: string;
        avatar?: string | null;
      };
      if (body.displayName !== undefined) me.displayName = body.displayName;
      if (body.avatar !== undefined) me.avatar = body.avatar;
      return Response.json(me);
    }
    if (
      url === "/api/tasks" ||
      url === "/api/assignments" ||
      url === "/api/invitations"
    )
      return Response.json([]);
    if (url === "/api/documents" && method === "GET") {
      return Response.json(
        [...docs]
          .filter(([, value]) => value.owner === me.id)
          .map(([id, value]) => ({
            id,
            head: value.document.versionId,
            origin: null,
            metadata: value.document.metadata,
          })),
      );
    }
    if (url === "/api/documents" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as {
        document: ArgumentDocument;
      };
      return Response.json(seed(me.id, body.document));
    }
    const receiptMatch =
      /^\/api\/documents\/([^/]+)\/operations\/([^/]+)$/.exec(url);
    if (receiptMatch && method === "GET") {
      const record = docs.get(decodeURIComponent(receiptMatch[1]!));
      if (!record || record.owner !== me.id) return error(403, "FORBIDDEN");
      const known = operations.get(decodeURIComponent(receiptMatch[2]!));
      if (!known || known.documentId !== record.document.documentId)
        return error(404, "NOT_FOUND");
      return Response.json({
        operationId: decodeURIComponent(receiptMatch[2]!),
        expectedHead: known.expectedHead,
        head: record.document.versionId,
        document: known.result,
        preservedBranch: false,
      });
    }
    const saveMatch = /^\/api\/documents\/([^/]+)\/versions$/.exec(url);
    if (saveMatch && method === "POST") {
      const id = decodeURIComponent(saveMatch[1]!);
      const record = docs.get(id);
      if (!record || record.owner !== me.id) return error(403, "FORBIDDEN");
      const body = JSON.parse(String(init?.body)) as {
        operationId: string;
        expectedHead: string;
        document: ArgumentDocument;
      };
      if (state.dropBeforeSave) {
        state.dropBeforeSave = false;
        throw new TypeError("offline");
      }
      const request = JSON.stringify(body);
      if (state.holdBeforeSave) {
        const hold = state.holdBeforeSave;
        state.holdBeforeSave = null;
        hold.entered();
        await hold.promise;
        if (state.dropBeforeSave) {
          state.dropBeforeSave = false;
          throw new TypeError("offline");
        }
      }
      const known = operations.get(body.operationId);
      if (known) {
        if (known.request !== request) return error(409, "OPERATION_CONFLICT");
        return Response.json(known.result);
      }
      if (
        state.externalConflict ||
        body.expectedHead !== record.document.versionId
      ) {
        state.externalConflict = false;
        return error(409, "VERSION_CONFLICT");
      }
      if (body.document.documentId !== id) return error(400, "INVALID_REQUEST");
      const next = { ...body.document, versionId: `v${++seq}` };
      record.document = next;
      record.revisions.set(next.versionId, next);
      record.history.push({
        id: next.versionId,
        parent: body.expectedHead,
        author: me.id,
        created: stamp(),
      });
      operations.set(body.operationId, {
        request,
        result: next,
        expectedHead: body.expectedHead,
        documentId: id,
      });
      const hold = state.holdSave;
      if (hold) {
        state.holdSave = null;
        hold.entered();
        await hold.promise;
      }
      if (state.dropSave) {
        state.dropSave = false;
        throw new TypeError("connection lost");
      }
      return Response.json(next);
    }
    const docMatch = /^\/api\/documents\/([^/]+)$/.exec(url);
    if (docMatch && method === "GET") {
      const record = docs.get(decodeURIComponent(docMatch[1]!));
      if (!record || record.owner !== me.id) return error(403, "FORBIDDEN");
      return Response.json({
        document: record.document,
        history: record.history,
      });
    }
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  return { fetchMock, docs, operations, state, seed, identities };
}

function desktopHost(initial: Record<string, string> = {}) {
  const files = new Map<string, string>(Object.entries(initial));
  const pending = new Map<string, string>();
  const calls: { readPending: string[]; writePending: string[] } = {
    readPending: [],
    writePending: [],
  };
  const host = {
    failWrite: false,
    files,
    pending,
    calls,
    argDesktop: {
      readLibrary: async (owner: string) => files.get("lib:" + owner) ?? "[]",
      writeLibrary: async (owner: string, content: string) => {
        files.set("lib:" + owner, content);
      },
      readPending: async (owner: string) => {
        calls.readPending.push(owner);
        return pending.get(owner) ?? null;
      },
      writePending: async (owner: string, content: string) => {
        calls.writePending.push(owner);
        if (host.failWrite) throw new Error("disk full");
        pending.set(owner, content);
      },
    },
  };
  vi.stubGlobal("window", { argDesktop: host.argDesktop });
  return host;
}

function pendingRecords(host: ReturnType<typeof desktopHost>, owner: string) {
  const raw = host.pending.get(owner);
  return raw ? (JSON.parse(raw) as Record<string, unknown>[]) : [];
}

const laborDoc = labor as unknown as ArgumentDocument;

it("stages unconfirmed edits by account, document, base version and operation id and replays idempotently", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件甲", laborDoc);
  workbench.open(created.id);
  server.state.dropBeforeSave = true;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [3, 4] } },
    "移动节点",
  );
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 3000,
  });
  expect(workbench.saveStatus.value).toBe(
    "网络已断开，修改已暂存，联网后自动同步",
  );
  const staged = pendingRecords(host, "student");
  expect(staged).toHaveLength(1);
  expect(staged[0]).toMatchObject({
    owner: "student",
    documentId: created.id,
    baseVersion: created.cloud?.head,
    operationId: expect.any(String),
    title: "案件甲",
  });
  expect((staged[0]!.document as ArgumentDocument).layout.p101).toEqual([3, 4]);

  // Reopen in the same account: the receipt is checked, the base version
  // matches, and the same operation retries once before clearing its buffer.
  const reopened = createWorkbenchStore();
  await reopened.signInDevice({ id: "student", token: "s2" });
  await vi.waitFor(() => expect(reopened.library.value[0]?.dirty).toBe(false), {
    timeout: 3000,
  });
  expect(server.docs.get(created.id)?.document.layout.p101).toEqual([3, 4]);
  expect(server.operations.size).toBe(1);
  expect(server.docs.get(created.id)?.history).toHaveLength(2);
  expect(pendingRecords(host, "student")).toEqual([]);
});

it("does not claim edits were staged when local storage write fails", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  host.failWrite = true;
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件乙", laborDoc);
  workbench.open(created.id);
  server.state.dropSave = true;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [1, 1] } },
    "移动节点",
  );
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("error"), {
    timeout: 3000,
  });
  expect(workbench.active.value?.syncError).toBe("修改未保存");
  expect(workbench.saveStatus.value).toBe("修改未保存");
  expect(workbench.active.value?.dirty).toBe(true);

  // The saved response can also be lost after the server committed: reopen
  // checks the receipt and clears the staged edit without another revision.
  host.failWrite = false;
  const server2 = fakeWorkspace();
  vi.stubGlobal("fetch", server2.fetchMock);
  const first = createWorkbenchStore();
  await first.signInDevice({ id: "student", token: "s1" });
  const doc = await first.createDocument("案件丙", laborDoc);
  first.open(doc.id);
  server2.state.dropSave = true;
  first.edit(
    { ...first.active.value!.document, layout: { p101: [8, 8] } },
    "移动节点",
  );
  await vi.waitFor(() => expect(first.active.value?.sync).toBe("offline"), {
    timeout: 3000,
  });
  expect(server2.operations.size).toBe(1);
  const second = createWorkbenchStore();
  await second.signInDevice({ id: "student", token: "s2" });
  await vi.waitFor(() => expect(second.library.value[0]?.dirty).toBe(false), {
    timeout: 3000,
  });
  expect(server2.operations.size).toBe(1);
  expect(server2.docs.get(doc.id)?.history).toHaveLength(2);
  expect(pendingRecords(host, "student")).toEqual([]);
});

it("keeps a staged edit on base-version conflict until the user reloads the cloud version", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件丁", laborDoc);
  workbench.open(created.id);
  server.state.dropBeforeSave = true;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [2, 2] } },
    "移动节点",
  );
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 3000,
  });
  // Another client advances the cloud head.
  const record = server.docs.get(created.id)!;
  const head = record.document.versionId;
  const external = {
    ...laborDoc,
    documentId: created.id,
    versionId: head,
    layout: { p101: [9, 9] },
  };
  const externalSave = await fetch(`/api/documents/${created.id}/versions`, {
    method: "POST",
    headers: {
      Authorization: "Bearer s2",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      operationId: "other-client",
      expectedHead: head,
      document: external,
    }),
  });
  expect(externalSave.status).toBe(200);
  expect(record.document.layout.p101).toEqual([9, 9]);

  const reopened = createWorkbenchStore();
  await reopened.signInDevice({ id: "student", token: "s2" });
  const reopenedEntry = reopened.library.value[0]!;
  expect(reopenedEntry.conflict).toBeTruthy();
  reopened.open(reopenedEntry.id);
  expect(reopenedEntry.document.layout.p101).toEqual([2, 2]);
  expect(reopened.saveStatus.value).toBe("云端已有较新版本，请刷新后重试");
  expect(server.docs.get(created.id)?.document.layout.p101).toEqual([9, 9]);
  expect(pendingRecords(host, "student")).toHaveLength(1);

  await reopened.reloadCloud(reopened.library.value[0]!);
  expect(reopened.library.value[0]?.document.layout.p101).toEqual([9, 9]);
  expect(reopened.library.value[0]?.conflict).toBeUndefined();
  expect(pendingRecords(host, "student")).toEqual([]);
});

it("isolates staged edits per account and confirms before discarding on logout", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件戊", laborDoc);
  workbench.open(created.id);
  server.state.dropSave = true;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [6, 6] } },
    "移动节点",
  );
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 3000,
  });
  // Logout is cancellable and keeps the buffer until explicitly discarded.
  expect(await workbench.signOut()).toBe(false);
  expect(workbench.token.value).toBe("s1");
  expect(pendingRecords(host, "student")).toHaveLength(1);
  expect(await workbench.signOut(true)).toBe(true);
  expect(workbench.token.value).toBe("");
  expect(pendingRecords(host, "student")).toEqual([]);

  // A staged edit for another account never appears in the new account.
  host.pending.set(
    "other",
    JSON.stringify([
      {
        owner: "other",
        documentId: "doc-other",
        baseVersion: "v-1",
        operationId: "other-op",
        document: laborDoc,
        title: "他人的文书",
        queuedAt: Date.now(),
      },
    ]),
  );
  const other = createWorkbenchStore();
  await other.signInDevice({ id: "other", token: "o1" });
  expect(other.library.value).toEqual([]);
  expect(pendingRecords(host, "other")).toHaveLength(1);
  expect(pendingRecords(host, "student")).toEqual([]);
});

it("uploads the latest edit after a save is still in flight and updates identity profile", async () => {
  const server = fakeWorkspace();
  desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件己", laborDoc);
  workbench.open(created.id);
  let enteredCalled = false;
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = () => {
      enteredCalled = true;
      resolve();
    };
  });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.state.holdSave = { promise: hold, entered };
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [1, 2] } },
    "移动节点",
  );
  await vi.waitFor(() => expect(enteredCalled).toBe(true), {
    timeout: 3500,
  });
  await enteredPromise;
  // Edit again while the first save is still waiting for its response.
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [5, 5] } },
    "移动节点",
  );
  release();
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("saved"), {
    timeout: 5000,
  });
  await vi.waitFor(
    () =>
      expect(server.docs.get(created.id)?.document.layout.p101).toEqual([5, 5]),
    { timeout: 3500 },
  );
  expect(workbench.active.value?.dirty).toBe(false);
  expect(server.docs.get(created.id)?.history.length).toBeGreaterThanOrEqual(3);

  const updated = await workbench.updateProfile({
    displayName: "新名称",
    avatar: null,
  });
  expect(updated?.displayName).toBe("新名称");
  expect(workbench.identity.value?.displayName).toBe("新名称");
  expect(server.identities.s1?.displayName).toBe("新名称");
}, 15000);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function readIndexedPending(owner: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("arg-workbench-temporary", 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("pendingRecords"))
        request.result.createObjectStore("pendingRecords", {
          keyPath: ["owner", "documentId", "operationId"],
        });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const rows = await new Promise<
      Array<{
        owner: string;
        documentId: string;
        record: Record<string, unknown>;
      }>
    >((resolve, reject) => {
      const request = db
        .transaction("pendingRecords")
        .objectStore("pendingRecords")
        .getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return rows.filter((row) => row.owner === owner).map((row) => row.record);
  } finally {
    db.close();
  }
}

it("keeps an isolated staged buffer when the document is deleted or access is lost before reconnect", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件删", laborDoc);
  workbench.open(created.id);
  server.state.dropSave = true;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [8, 8] } },
    "删除前编辑",
  );
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 3000,
  });
  const staged = pendingRecords(host, "student");
  expect(staged).toHaveLength(1);
  expect((staged[0]!.latestDocument as ArgumentDocument).layout.p101).toEqual([
    8, 8,
  ]);

  // The cloud document is deleted or access is revoked while offline.
  server.docs.delete(created.id);
  const reopened = createWorkbenchStore();
  await reopened.signInDevice({ id: "student", token: "s2" });
  expect(reopened.library.value).toEqual([]);
  expect(pendingRecords(host, "student")).toHaveLength(1);
  expect(reopened.active.value).toBeUndefined();

  // Another account sees neither the cloud record nor the isolated buffer.
  const other = createWorkbenchStore();
  await other.signInDevice({ id: "other", token: "o1" });
  expect(other.library.value).toEqual([]);
  expect(pendingRecords(host, "other")).toEqual([]);
  expect(pendingRecords(host, "student")).toHaveLength(1);
});

it("protects the latest edits B and C when save A fails after the server committed and survives reopen", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件庚", laborDoc);
  workbench.open(created.id);
  const hold = deferred();
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = () => {
      resolve();
    };
  });
  server.state.holdSave = { promise: hold.promise, entered };
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [1, 1] } },
    "编辑 A",
  );
  await enteredPromise;
  // Server has committed A; the user keeps editing while the response is pending.
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [2, 2] } },
    "编辑 B",
  );
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [3, 3] } },
    "编辑 C",
  );
  server.state.dropSave = true;
  hold.resolve();
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 4000,
  });
  expect(workbench.saveStatus.value).toBe(
    "网络已断开，修改已暂存，联网后自动同步",
  );
  const staged = pendingRecords(host, "student");
  expect(staged).toHaveLength(1);
  expect((staged[0]!.document as ArgumentDocument).layout.p101).toEqual([1, 1]);
  expect((staged[0]!.latestDocument as ArgumentDocument).layout.p101).toEqual([
    3, 3,
  ]);
  // Server committed A only; the client must not resend A under a new id.
  expect(server.docs.get(created.id)?.document.layout.p101).toEqual([1, 1]);
  expect(server.operations.size).toBe(1);

  // Reopen the same account in a fresh workbench: receipt finds A, then C is
  // saved against the new head with a new operation id.
  const reopened = createWorkbenchStore();
  await reopened.signInDevice({ id: "student", token: "s2" });
  await vi.waitFor(
    () =>
      expect(server.docs.get(created.id)?.document.layout.p101).toEqual([3, 3]),
    { timeout: 5000 },
  );
  await vi.waitFor(() => expect(reopened.library.value[0]?.dirty).toBe(false), {
    timeout: 4000,
  });
  expect(reopened.library.value[0]?.document.layout.p101).toEqual([3, 3]);
  expect(server.operations.size).toBe(2);
  expect(server.docs.get(created.id)?.history).toHaveLength(3);
  expect(pendingRecords(host, "student")).toEqual([]);
}, 20000);

it("retries undelivered A with its original operation id and then saves the later C", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件辛", laborDoc);
  workbench.open(created.id);
  const hold = deferred();
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = () => resolve();
  });
  server.state.holdBeforeSave = { promise: hold.promise, entered };
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [4, 4] } },
    "编辑 A",
  );
  await enteredPromise;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [5, 5] } },
    "编辑 B",
  );
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [6, 6] } },
    "编辑 C",
  );
  server.state.dropBeforeSave = true;
  hold.resolve();
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 4000,
  });
  // Nothing reached the server, but both A and C are durably staged.
  expect(server.operations.size).toBe(0);
  expect(server.docs.get(created.id)?.history).toHaveLength(1);
  const staged = pendingRecords(host, "student");
  expect(staged).toHaveLength(1);
  expect((staged[0]!.document as ArgumentDocument).layout.p101).toEqual([4, 4]);
  expect((staged[0]!.latestDocument as ArgumentDocument).layout.p101).toEqual([
    6, 6,
  ]);

  const reopened = createWorkbenchStore();
  await reopened.signInDevice({ id: "student", token: "s2" });
  await vi.waitFor(
    () =>
      expect(server.docs.get(created.id)?.document.layout.p101).toEqual([6, 6]),
    { timeout: 5000 },
  );
  await vi.waitFor(() => expect(reopened.library.value[0]?.dirty).toBe(false), {
    timeout: 4000,
  });
  expect(reopened.library.value[0]?.document.layout.p101).toEqual([6, 6]);
  expect(server.operations.size).toBe(2);
  const opKeys = [...server.operations.keys()];
  expect(opKeys).toContain(staged[0]!.operationId);
  expect(server.docs.get(created.id)?.history).toHaveLength(3);
  expect(pendingRecords(host, "student")).toEqual([]);
}, 20000);

it("writes the latest document to IndexedDB and reloads it after a crash-like reopen", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const server = fakeWorkspace();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件壬", laborDoc);
  workbench.open(created.id);
  const hold = deferred();
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = () => resolve();
  });
  server.state.holdSave = { promise: hold.promise, entered };
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [7, 7] } },
    "编辑 A",
  );
  await enteredPromise;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [8, 8] } },
    "编辑 B",
  );
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [9, 9] } },
    "编辑 C",
  );
  server.state.dropSave = true;
  hold.resolve();
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 4000,
  });
  // Read the raw IndexedDB content written by the browser storage path.
  const raw = await readIndexedPending("student");
  expect(raw).toHaveLength(1);
  expect(raw[0]).toMatchObject({
    owner: "student",
    documentId: created.id,
    title: "案件壬",
  });
  expect((raw[0]!.document as ArgumentDocument).layout.p101).toEqual([7, 7]);
  expect((raw[0]!.latestDocument as ArgumentDocument).layout.p101).toEqual([
    9, 9,
  ]);

  // "Reload the page": a fresh workbench reads only IndexedDB and recovers C.
  const reloaded = createWorkbenchStore();
  await reloaded.signInDevice({ id: "student", token: "s2" });
  await vi.waitFor(
    () =>
      expect(server.docs.get(created.id)?.document.layout.p101).toEqual([9, 9]),
    { timeout: 5000 },
  );
  await vi.waitFor(() => expect(reloaded.library.value[0]?.dirty).toBe(false), {
    timeout: 4000,
  });
  expect(reloaded.library.value[0]?.document.layout.p101).toEqual([9, 9]);
  expect(await readIndexedPending("student")).toEqual([]);
  expect(server.operations.size).toBe(2);
  expect(server.docs.get(created.id)?.history).toHaveLength(3);
}, 20000);

it("serializes staged writes so rapid offline edits never let an older buffer win", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件癸", laborDoc);
  workbench.open(created.id);
  server.state.dropBeforeSave = true;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [10, 10] } },
    "离线 A",
  );
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 4000,
  });
  // Hold the next storage write to force overlapping stage requests.
  const gate = deferred();
  const originalWrite = host.argDesktop.writePending;
  let calls = 0;
  const writes: string[] = [];
  host.argDesktop.writePending = async (owner: string, content: string) => {
    calls += 1;
    writes.push(content);
    if (calls === 1) await gate.promise;
    await originalWrite(owner, content);
  };
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [11, 11] } },
    "离线 B",
  );
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [12, 12] } },
    "离线 C",
  );
  await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(1), {
    timeout: 2000,
  });
  // The second write must wait for the first, not race ahead of it.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls).toBe(1);
  gate.resolve();
  await vi.waitFor(() => expect(calls).toBe(2), { timeout: 2000 });
  const latest = pendingRecords(host, "student")[0] as {
    latestDocument: ArgumentDocument;
  };
  expect(latest.latestDocument.layout.p101).toEqual([12, 12]);
}, 15000);

it("reports unsaved changes when IndexedDB and desktop storage are unavailable", async () => {
  vi.stubGlobal("indexedDB", undefined);
  const server = fakeWorkspace();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件子", laborDoc);
  workbench.open(created.id);
  server.state.dropBeforeSave = true;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [13, 13] } },
    "离线编辑",
  );
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("error"), {
    timeout: 4000,
  });
  expect(workbench.active.value?.syncError).toBe("修改未保存");
  expect(workbench.saveStatus.value).toBe("修改未保存");
  expect(workbench.active.value?.dirty).toBe(true);
});

function webLocks() {
  const held = new Map<string, { release: () => void; done: Promise<void> }>();
  return {
    locks: {
      request(
        name: string,
        options: { ifAvailable?: boolean; mode?: string } | undefined,
        callback: (lock: { name: string; mode: string } | null) => unknown,
      ): Promise<unknown> {
        const existing = held.get(name);
        if (existing) {
          if (options?.ifAvailable) return Promise.resolve(callback(null));
          return existing.done.then(() =>
            this.request(name, options, callback),
          );
        }
        let resolveDone!: () => void;
        const done = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        const entry = {
          done,
          release: () => {
            resolveDone();
            if (held.get(name) === entry) held.delete(name);
          },
        };
        held.set(name, entry);
        let result: unknown;
        try {
          result = callback({ name, mode: options?.mode ?? "exclusive" });
        } catch (error) {
          entry.release();
          return Promise.reject(error);
        }
        return Promise.resolve(result).finally(() => entry.release());
      },
    },
  };
}

it("coordinates editing across windows and recovers staged edits after takeover", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const shared = webLocks();
  vi.stubGlobal("document", {});
  vi.stubGlobal("navigator", { locks: shared.locks });
  const server = fakeWorkspace();
  vi.stubGlobal("fetch", server.fetchMock);
  const first = createWorkbenchStore();
  await first.signInDevice({ id: "student", token: "s1" });
  const created = await first.createDocument("共享文书", laborDoc);
  await first.open(created.id);
  expect(first.editAccess(created.id)).toBe("owned");
  const second = createWorkbenchStore();
  await second.signInDevice({ id: "student", token: "s2" });
  const secondEntry = second.library.value.find(
    (entry) => entry.id === created.id,
  )!;
  await second.open(created.id);
  expect(second.editAccess(created.id)).toBe("locked");
  // Attempts in the second window do not modify the document or save.
  second.edit(
    { ...secondEntry.document, layout: { p101: [9, 9] } },
    "另一窗口编辑",
  );
  expect(second.active.value?.document.layout.p101).not.toEqual([9, 9]);
  expect(await second.saveCurrent(secondEntry)).toBe(false);

  // The owning window edits offline and durably stages the draft.
  server.state.dropBeforeSave = true;
  first.edit(
    { ...first.active.value!.document, layout: { p101: [4, 4] } },
    "离线编辑",
  );
  await vi.waitFor(() => expect(first.active.value?.sync).toBe("offline"), {
    timeout: 4000,
  });
  expect(await readIndexedPending("student")).toHaveLength(1);
  // Closing the first window releases the lease but keeps its staged edit.
  first.close(created.id);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const editable = await second.retryEdit(
    second.library.value.find((entry) => entry.id === created.id),
  );
  expect(editable).toBe(true);
  await vi.waitFor(
    () =>
      expect(server.docs.get(created.id)?.document.layout.p101).toEqual([4, 4]),
    { timeout: 5000 },
  );
  await vi.waitFor(
    () =>
      expect(
        second.library.value.find((entry) => entry.id === created.id)?.document
          .layout.p101,
      ).toEqual([4, 4]),
    { timeout: 3000 },
  );
  expect(second.editAccess(created.id)).toBe("owned");
  second.edit(
    { ...second.active.value!.document, layout: { p101: [5, 5] } },
    "接管编辑",
  );
  await vi.waitFor(
    () =>
      expect(server.docs.get(created.id)?.document.layout.p101).toEqual([5, 5]),
    { timeout: 5000 },
  );
  await vi.waitFor(
    async () => expect(await readIndexedPending("student")).toEqual([]),
    { timeout: 4000 },
  );
}, 20000);

it("keeps editing available when refresh replaces the entry while acquiring the lock", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const grants: Array<() => void> = [];
  vi.stubGlobal("document", {});
  vi.stubGlobal("navigator", {
    locks: {
      request(
        name: string,
        options: { ifAvailable?: boolean; mode?: string } | undefined,
        callback: (lock: { name: string; mode: string } | null) => unknown,
      ) {
        let release!: () => void;
        const done = new Promise<void>((resolve) => {
          release = resolve;
        });
        grants.push(() => {
          Promise.resolve(
            callback({ name, mode: options?.mode ?? "exclusive" }),
          )
            .then(
              () => undefined,
              () => undefined,
            )
            .finally(() => release());
        });
        return done;
      },
    },
  });
  const server = fakeWorkspace();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("刷新竞态文书", laborDoc);
  const opening = workbench.open(created.id);
  expect(workbench.editAccess(created.id)).toBe("checking");
  await workbench.refresh();
  grants.shift()!();
  await expect(opening).resolves.toBe(true);
  expect(workbench.editAccess(created.id)).toBe("owned");
}, 10000);

it("stores pending writes per operation, migrates v1 IndexedDB records and scopes cleanup by window", async () => {
  const factory = new IDBFactory();
  vi.stubGlobal("indexedDB", factory);
  await new Promise<void>((resolve, reject) => {
    const request = factory.open("arg-workbench-temporary", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("pending", {
        keyPath: ["owner", "documentId"],
      });
    };
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("pending", "readwrite");
      transaction.objectStore("pending").put({
        owner: "student",
        documentId: "doc-1",
        record: {
          owner: "student",
          documentId: "doc-1",
          baseVersion: "v1",
          operationId: "legacy-op",
          document: laborDoc,
          title: "旧文书",
          queuedAt: 1,
        },
      });
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  });
  const migrated = await loadPending("student");
  expect(migrated).toHaveLength(1);
  expect(migrated[0]).toMatchObject({
    operationId: "legacy-op",
    windowId: "",
  });
  const base: PendingWrite = {
    owner: "student",
    documentId: "doc-1",
    baseVersion: "v1",
    operationId: "op-a",
    document: laborDoc,
    title: "共享文书",
    queuedAt: 2,
    windowId: "win-a",
  };
  await savePending({
    ...base,
    operationId: "op-a",
    windowId: "win-a",
    document: { ...laborDoc, layout: { p101: [1, 1] } },
  });
  await savePending({
    ...base,
    operationId: "op-b",
    windowId: "win-b",
    document: { ...laborDoc, layout: { p101: [2, 2] } },
  });
  expect(
    (await loadPending("student")).map((record) => record.operationId).sort(),
  ).toEqual(["legacy-op", "op-a", "op-b"]);
  // Updating one operation buffer never replaces the other window's buffer.
  await savePending({
    ...base,
    operationId: "op-a",
    windowId: "win-a",
    document: { ...laborDoc, layout: { p101: [3, 3] } },
    latestDocument: { ...laborDoc, layout: { p101: [4, 4] } },
  });
  const stored = await loadPending("student");
  expect(
    stored.find((record) => record.operationId === "op-a")?.latestDocument,
  ).toMatchObject({ layout: { p101: [4, 4] } });
  expect(stored.find((record) => record.operationId === "op-b")).toMatchObject({
    document: { layout: { p101: [2, 2] } },
  });
  // A window-scoped discard only removes that window's records.
  await clearPending("student", "win-a");
  expect(
    (await loadPending("student")).map((record) => record.operationId).sort(),
  ).toEqual(["legacy-op", "op-b"]);
  await clearPending("student", "win-b");
  expect((await loadPending("student")).map((r) => r.operationId)).toEqual([
    "legacy-op",
  ]);
  // Exact operation cleanup and scope validation.
  expect(() => deletePending("student", "doc-1")).toThrow();
  await deletePending("student", "doc-1", "legacy-op");
  expect(await loadPending("student")).toEqual([]);
  const raw = await readIndexedPending("student");
  expect(raw).toEqual([]);
});

it("uses concurrency-safe desktop record operations when the host provides them", async () => {
  const records = new Map<string, PendingWrite[]>();
  const calls: string[] = [];
  const key = (owner: string) => owner;
  const host = {
    argDesktop: {
      readLibrary: async () => "[]",
      writeLibrary: async () => undefined,
      listPendingRecords: async (owner: string) => {
        calls.push("list:" + owner);
        return JSON.stringify(records.get(owner) ?? []);
      },
      savePendingRecord: async (owner: string, raw: string) => {
        calls.push("save:" + owner);
        const record = JSON.parse(raw) as PendingWrite;
        const list = (records.get(key(owner)) ?? []).filter(
          (item) =>
            !(
              item.documentId === record.documentId &&
              item.operationId === record.operationId
            ),
        );
        records.set(key(owner), [record, ...list]);
      },
      deletePendingRecords: async (owner: string, raw: string) => {
        calls.push("delete:" + owner + ":" + raw);
        const scope = JSON.parse(raw) as {
          documentId: string;
          operationId?: string;
          windowId?: string;
        };
        records.set(
          key(owner),
          (records.get(key(owner)) ?? []).filter((item) => {
            if (item.documentId !== scope.documentId) return true;
            if (scope.operationId !== undefined)
              return item.operationId !== scope.operationId;
            return item.windowId !== scope.windowId;
          }),
        );
      },
      clearPendingRecords: async (owner: string, windowId: string) => {
        calls.push("clear:" + owner + ":" + windowId);
        records.set(
          key(owner),
          (records.get(key(owner)) ?? []).filter(
            (item) => item.windowId !== windowId,
          ),
        );
      },
    },
  };
  vi.stubGlobal("window", host);
  const record: PendingWrite = {
    owner: "student",
    documentId: "doc-1",
    baseVersion: "v1",
    operationId: "op-1",
    document: laborDoc,
    title: "桌面暂存",
    queuedAt: 1,
    windowId: "win-1",
  };
  await savePending(record);
  await savePending({
    ...record,
    operationId: "op-2",
    windowId: "win-2",
  });
  expect(
    (await loadPending("student")).map((r) => r.operationId).sort(),
  ).toEqual(["op-1", "op-2"]);
  await deletePending("student", "doc-1", "op-1");
  expect((await loadPending("student")).map((r) => r.operationId)).toEqual([
    "op-2",
  ]);
  await clearPending("student", "win-2");
  expect(await loadPending("student")).toEqual([]);
  expect(calls.some((call) => call.startsWith("save:student"))).toBe(true);
  expect(calls.some((call) => call.startsWith("delete:student"))).toBe(true);
  expect(calls.some((call) => call.startsWith("clear:student:win-2"))).toBe(
    true,
  );
});

it("keeps the reliable staged latest edit when replacing it after a committed save fails to write", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件替换", laborDoc);
  workbench.open(created.id);
  const hold = deferred();
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = () => resolve();
  });
  server.state.holdBeforeSave = { promise: hold.promise, entered };
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [1, 1] } },
    "编辑 A",
  );
  await enteredPromise;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [2, 2] } },
    "编辑 B",
  );
  server.state.dropBeforeSave = true;
  hold.resolve();
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 4000,
  });
  const before = pendingRecords(host, "student");
  expect(before).toHaveLength(1);
  const opA = before[0]!.operationId as string;
  expect((before[0]!.document as ArgumentDocument).layout.p101).toEqual([1, 1]);
  expect((before[0]!.latestDocument as ArgumentDocument).layout.p101).toEqual([
    2, 2,
  ]);

  // Retrying A succeeds on the server, but the replacement record for B
  // cannot be written: the previous record must stay intact.
  host.failWrite = true;
  await workbench.saveCurrent();
  expect(workbench.active.value?.sync).toBe("error");
  expect(workbench.active.value?.syncError).toBe("修改未保存");
  expect(workbench.saveStatus.value).toBe("修改未保存");
  expect(server.operations.size).toBe(1);
  expect(server.docs.get(created.id)?.document.layout.p101).toEqual([1, 1]);
  const after = pendingRecords(host, "student");
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({ operationId: opA });
  expect((after[0]!.document as ArgumentDocument).layout.p101).toEqual([1, 1]);
  expect((after[0]!.latestDocument as ArgumentDocument).layout.p101).toEqual([
    2, 2,
  ]);

  host.failWrite = false;
  const reopened = createWorkbenchStore();
  await reopened.signInDevice({ id: "student", token: "s2" });
  await vi.waitFor(() => expect(reopened.library.value[0]?.dirty).toBe(false), {
    timeout: 5000,
  });
  expect(reopened.library.value[0]?.document.layout.p101).toEqual([2, 2]);
  expect(server.docs.get(created.id)?.document.layout.p101).toEqual([2, 2]);
  expect(server.operations.size).toBe(2);
  expect(server.docs.get(created.id)?.history).toHaveLength(3);
  expect(pendingRecords(host, "student")).toEqual([]);
}, 25000);

it("keeps the superseded staged record when receipt confirms A but writing the new edit fails", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件回执", laborDoc);
  workbench.open(created.id);
  const hold = deferred();
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = () => resolve();
  });
  server.state.holdSave = { promise: hold.promise, entered };
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [3, 3] } },
    "编辑 A",
  );
  await enteredPromise;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [4, 4] } },
    "编辑 B",
  );
  server.state.dropSave = true;
  hold.resolve();
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 4000,
  });
  const staged = pendingRecords(host, "student");
  expect(staged).toHaveLength(1);
  const opA = staged[0]!.operationId as string;
  expect((staged[0]!.latestDocument as ArgumentDocument).layout.p101).toEqual([
    4, 4,
  ]);
  expect(server.operations.size).toBe(1);

  // Reopening finds A's receipt; writing the replacement B record fails, so
  // A's buffer (which still protects B as latestDocument) must remain.
  host.failWrite = true;
  const reopened = createWorkbenchStore();
  await reopened.signInDevice({ id: "student", token: "s2" });
  await vi.waitFor(
    () => expect(reopened.library.value[0]?.sync).toBe("error"),
    {
      timeout: 5000,
    },
  );
  expect(reopened.library.value[0]?.syncError).toBe("修改未保存");
  expect(server.operations.size).toBe(1);
  const kept = pendingRecords(host, "student");
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ operationId: opA });
  expect((kept[0]!.latestDocument as ArgumentDocument).layout.p101).toEqual([
    4, 4,
  ]);

  host.failWrite = false;
  const again = createWorkbenchStore();
  await again.signInDevice({ id: "student", token: "s1" });
  await vi.waitFor(
    () =>
      expect(server.docs.get(created.id)?.document.layout.p101).toEqual([4, 4]),
    { timeout: 5000 },
  );
  await vi.waitFor(() => expect(again.library.value[0]?.dirty).toBe(false), {
    timeout: 4000,
  });
  expect(again.library.value[0]?.document.layout.p101).toEqual([4, 4]);
  expect(server.operations.size).toBe(2);
  expect(server.docs.get(created.id)?.history).toHaveLength(3);
  expect(pendingRecords(host, "student")).toEqual([]);
}, 25000);

it("recovers without duplicate versions or false conflicts when the replaced record was not cleaned up", async () => {
  const server = fakeWorkspace();
  const host = desktopHost();
  vi.stubGlobal("fetch", server.fetchMock);
  const workbench = createWorkbenchStore();
  await workbench.signInDevice({ id: "student", token: "s1" });
  const created = await workbench.createDocument("案件回收", laborDoc);
  workbench.open(created.id);
  const hold = deferred();
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = () => resolve();
  });
  server.state.holdSave = { promise: hold.promise, entered };
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [5, 5] } },
    "编辑 A",
  );
  await enteredPromise;
  workbench.edit(
    { ...workbench.active.value!.document, layout: { p101: [6, 6] } },
    "编辑 B",
  );
  server.state.dropSave = true;
  hold.resolve();
  await vi.waitFor(() => expect(workbench.active.value?.sync).toBe("offline"), {
    timeout: 4000,
  });
  const recordA = pendingRecords(host, "student")[0] as unknown as PendingWrite;
  const headA = server.docs.get(created.id)!.document.versionId;
  const latest = recordA.latestDocument as ArgumentDocument;
  const recordB: PendingWrite = {
    ...recordA,
    baseVersion: headA,
    operationId: "replacement-b",
    document: { ...latest, versionId: headA },
    latestDocument: { ...latest, versionId: headA },
    queuedAt: recordA.queuedAt + 100,
  };
  // Both the old and the replacement buffer survived the cleanup failure.
  host.pending.set("student", JSON.stringify([recordA, recordB]));

  const reopened = createWorkbenchStore();
  await reopened.signInDevice({ id: "student", token: "s2" });
  await vi.waitFor(() => expect(reopened.library.value[0]?.dirty).toBe(false), {
    timeout: 6000,
  });
  expect(reopened.library.value[0]?.conflict).toBeUndefined();
  expect(reopened.library.value[0]?.document.layout.p101).toEqual([6, 6]);
  expect(server.docs.get(created.id)?.document.layout.p101).toEqual([6, 6]);
  expect(server.operations.size).toBe(2);
  expect(server.docs.get(created.id)?.history).toHaveLength(3);
  expect(pendingRecords(host, "student")).toEqual([]);
}, 25000);

it("replaces staged records atomically in IndexedDB and keeps the old record when the write fails", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const base: PendingWrite = {
    owner: "student",
    documentId: "doc-1",
    baseVersion: "v1",
    operationId: "op-old",
    document: { ...laborDoc, layout: { p101: [1, 1] } },
    title: "文书",
    queuedAt: 1,
    latestDocument: { ...laborDoc, layout: { p101: [2, 2] } },
    windowId: "win-a",
  };
  await savePending(base);
  await savePending({
    ...base,
    operationId: "op-other-window",
    windowId: "win-b",
    document: { ...laborDoc, layout: { p101: [3, 3] } },
  });
  await savePending({
    ...base,
    documentId: "doc-2",
    operationId: "op-other-doc",
  });
  const replacement: PendingWrite = {
    ...base,
    operationId: "op-new",
    document: { ...laborDoc, layout: { p101: [7, 7] } },
    latestDocument: { ...laborDoc, layout: { p101: [8, 8] } },
  };
  const put = vi
    .spyOn(IDBObjectStore.prototype, "put")
    .mockImplementationOnce(() => {
      throw new Error("quota");
    });
  await expect(
    replacePending("student", "doc-1", "op-old", replacement),
  ).rejects.toThrow("quota");
  put.mockRestore();
  const kept = await loadPending("student");
  expect(kept.some((item) => item.operationId === "op-old")).toBe(true);
  expect(kept.some((item) => item.operationId === "op-new")).toBe(false);

  await replacePending("student", "doc-1", "op-old", replacement);
  const stored = await loadPending("student");
  expect(stored.some((item) => item.operationId === "op-old")).toBe(false);
  expect(stored.some((item) => item.operationId === "op-new")).toBe(true);
  expect(stored.some((item) => item.operationId === "op-other-window")).toBe(
    true,
  );
  expect(stored.some((item) => item.operationId === "op-other-doc")).toBe(true);
  expect(
    (
      stored.find((item) => item.operationId === "op-new")
        ?.latestDocument as ArgumentDocument
    ).layout.p101,
  ).toEqual([8, 8]);
});
