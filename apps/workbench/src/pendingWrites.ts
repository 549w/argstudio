import type { ArgumentDocument } from "@arg/annotation-engine";
import type { PendingWrite } from "./library";

export type { PendingWrite };

const DATABASE = "arg-workbench-temporary";
const STORE = "pendingRecords";
const LEGACY_STORE = "pending";

function desktop() {
  return typeof window === "undefined" ? undefined : window.argDesktop;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const request = indexedDB.open(DATABASE, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      const transaction = request.transaction!;
      if (!db.objectStoreNames.contains(STORE))
        db.createObjectStore(STORE, {
          keyPath: ["owner", "documentId", "operationId"],
        });
      if (!db.objectStoreNames.contains(LEGACY_STORE)) return;
      const old = transaction.objectStore(LEGACY_STORE);
      const next = transaction.objectStore(STORE);
      const cursor = old.openCursor();
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (current) {
          const row = current.value as {
            owner?: string;
            documentId?: string;
            operationId?: string;
            record?: PendingWrite;
          };
          const record = row.record ?? (row as unknown as PendingWrite);
          const owner = row.owner ?? record.owner;
          const documentId = row.documentId ?? record.documentId;
          const operationId = row.operationId ?? record.operationId;
          if (
            typeof owner === "string" &&
            typeof documentId === "string" &&
            typeof operationId === "string"
          )
            next.put({
              owner,
              documentId,
              operationId,
              windowId: record.windowId ?? "",
              record: {
                ...record,
                owner,
                documentId,
                operationId,
                windowId: record.windowId ?? "",
              },
            });
          current.continue();
          return;
        }
        try {
          db.deleteObjectStore(LEGACY_STORE);
        } catch {
          /* Older store can remain in unusual upgrade states. */
        }
      };
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("存储不可用"));
  });
}

function requested<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("存储不可用"));
  });
}

function completed(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("写入失败"));
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("写入失败"));
  });
}

function decode(raw: string | null): PendingWrite[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is PendingWrite => {
      if (!item || typeof item !== "object") return false;
      const record = item as PendingWrite;
      if (
        typeof record.owner !== "string" ||
        typeof record.documentId !== "string" ||
        typeof record.operationId !== "string" ||
        typeof record.baseVersion !== "string" ||
        typeof record.document !== "object" ||
        record.document === null
      )
        return false;
      if (
        record.latestDocument !== undefined &&
        (typeof record.latestDocument !== "object" ||
          record.latestDocument === null)
      )
        return false;
      if (
        record.latestTitle !== undefined &&
        typeof record.latestTitle !== "string"
      )
        return false;
      if (record.windowId !== undefined && typeof record.windowId !== "string")
        return false;
      return true;
    });
  } catch {
    return [];
  }
}

// Serialize every local buffer operation in this JavaScript context. Cross-tab
// coordination comes from IndexedDB transactions or the Electron main process.
let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function matches(
  item: PendingWrite,
  documentId: string,
  operationId: string | undefined,
  windowId: string | undefined,
) {
  if (item.documentId !== documentId) return false;
  if (operationId !== undefined) return item.operationId === operationId;
  return windowId !== undefined && item.windowId === windowId;
}

function findPending(
  owner: string,
  documentId: string,
  operationId?: string,
  windowId?: string,
) {
  if (operationId === undefined && windowId === undefined)
    throw new Error("需要精确的暂存清理范围");
  return { owner, documentId, operationId, windowId };
}

export function loadPending(owner: string): Promise<PendingWrite[]> {
  return serialized(async () => {
    const host = desktop();
    if (host) {
      if (host.listPendingRecords)
        return decode(await host.listPendingRecords(owner)).sort(
          (a, b) => b.queuedAt - a.queuedAt,
        );
      if (!host.readPending) throw new Error("存储不可用");
      return decode(await host.readPending(owner)).sort(
        (a, b) => b.queuedAt - a.queuedAt,
      );
    }
    const db = await openDatabase();
    try {
      const rows = (await requested(
        db.transaction(STORE).objectStore(STORE).getAll(),
      )) as Array<{
        owner: string;
        documentId: string;
        operationId: string;
        record: PendingWrite;
      }>;
      return rows
        .filter((row) => row.owner === owner)
        .map((row) => row.record)
        .sort((a, b) => b.queuedAt - a.queuedAt);
    } finally {
      db.close();
    }
  });
}

export function savePending(record: PendingWrite) {
  return serialized(async () => {
    const host = desktop();
    if (host) {
      if (host.savePendingRecord) {
        await host.savePendingRecord(record.owner, JSON.stringify(record));
        return;
      }
      if (!host.readPending || !host.writePending)
        throw new Error("存储不可用");
      const existing = decode(await host.readPending(record.owner)).filter(
        (item) =>
          !(
            item.documentId === record.documentId &&
            item.operationId === record.operationId
          ),
      );
      await host.writePending(
        record.owner,
        JSON.stringify([record, ...existing]),
      );
      return;
    }
    const db = await openDatabase();
    try {
      const transaction = db.transaction(STORE, "readwrite");
      const done = completed(transaction);
      transaction.objectStore(STORE).put({
        owner: record.owner,
        documentId: record.documentId,
        operationId: record.operationId,
        windowId: record.windowId ?? "",
        record,
      });
      await done;
    } finally {
      db.close();
    }
  });
}

function newerThanPrevious(
  item: PendingWrite,
  record: PendingWrite,
  previousOperationId: string,
) {
  if (item.documentId !== record.documentId) return false;
  if (
    item.operationId === record.operationId ||
    item.operationId === previousOperationId
  )
    return true;
  return Boolean(record.windowId) && item.windowId === record.windowId;
}

// Atomically write the replacement record and drop the record it supersedes,
// together with older snapshots from the same window. If the write fails the
// previous record stays intact.
export function replacePending(
  owner: string,
  documentId: string,
  previousOperationId: string,
  record: PendingWrite,
) {
  if (!previousOperationId) throw new Error("需要精确的暂存替换范围");
  if (record.owner !== owner || record.documentId !== documentId)
    throw new Error("暂存替换范围不一致");
  return serialized(async () => {
    const host = desktop();
    if (host) {
      if (host.replacePendingRecord) {
        await host.replacePendingRecord(
          owner,
          JSON.stringify(record),
          previousOperationId,
        );
        return;
      }
      if (host.readPending && host.writePending) {
        const existing = decode(await host.readPending(owner));
        const next = [
          record,
          ...existing.filter(
            (item) => !newerThanPrevious(item, record, previousOperationId),
          ),
        ];
        await host.writePending(owner, JSON.stringify(next));
        return;
      }
      throw new Error("存储不可用");
    }
    const db = await openDatabase();
    try {
      const transaction = db.transaction(STORE, "readwrite");
      const done = completed(transaction);
      const store = transaction.objectStore(STORE);
      const rows = (await requested(store.getAll())) as Array<{
        owner: string;
        documentId: string;
        operationId: string;
        record: PendingWrite;
      }>;
      store.put({
        owner,
        documentId,
        operationId: record.operationId,
        windowId: record.windowId ?? "",
        record,
      });
      store.delete([owner, documentId, previousOperationId]);
      for (const row of rows) {
        if (
          row.owner === owner &&
          row.documentId === documentId &&
          row.operationId !== record.operationId &&
          (row.operationId === previousOperationId ||
            (Boolean(record.windowId) &&
              row.record.windowId === record.windowId))
        )
          store.delete([row.owner, row.documentId, row.operationId]);
      }
      await done;
    } finally {
      db.close();
    }
  });
}

// Clear only the confirmed save, operation or window scope. Other windows'
// unconfirmed edits stay untouched.
export function deletePending(
  owner: string,
  documentId: string,
  operationId?: string,
  windowId?: string,
) {
  const scope = findPending(owner, documentId, operationId, windowId);
  return serialized(async () => {
    const host = desktop();
    if (host) {
      if (host.deletePendingRecords) {
        await host.deletePendingRecords(
          owner,
          JSON.stringify({
            documentId,
            ...(operationId !== undefined ? { operationId } : {}),
            ...(windowId !== undefined ? { windowId } : {}),
          }),
        );
        return;
      }
      if (!host.readPending || !host.writePending) return;
      const existing = decode(await host.readPending(owner));
      const next = existing.filter(
        (item) => !matches(item, documentId, operationId, windowId),
      );
      if (next.length !== existing.length)
        await host.writePending(owner, JSON.stringify(next));
      return;
    }
    const db = await openDatabase();
    try {
      const transaction = db.transaction(STORE, "readwrite");
      const done = completed(transaction);
      const store = transaction.objectStore(STORE);
      if (scope.operationId !== undefined) {
        const stored = (await requested(
          store.get([owner, documentId, scope.operationId]),
        )) as { record: PendingWrite } | undefined;
        if (
          stored &&
          (scope.windowId === undefined ||
            stored.record.windowId === scope.windowId)
        )
          store.delete([owner, documentId, scope.operationId]);
      } else {
        const rows = (await requested(store.getAll())) as Array<{
          owner: string;
          documentId: string;
          operationId: string;
          record: PendingWrite;
        }>;
        for (const row of rows)
          if (
            row.owner === owner &&
            matches(row.record, documentId, undefined, scope.windowId)
          )
            store.delete([row.owner, row.documentId, row.operationId]);
      }
      await done;
    } finally {
      db.close();
    }
  });
}

export function clearPending(owner: string, windowId?: string) {
  return serialized(async () => {
    if (!windowId) return;
    const host = desktop();
    if (host) {
      if (host.clearPendingRecords) {
        await host.clearPendingRecords(owner, windowId);
        return;
      }
      if (!host.readPending || !host.writePending) return;
      const existing = decode(await host.readPending(owner));
      const next = existing.filter((item) => item.windowId !== windowId);
      if (next.length !== existing.length)
        await host.writePending(owner, JSON.stringify(next));
      return;
    }
    const db = await openDatabase();
    try {
      const transaction = db.transaction(STORE, "readwrite");
      const done = completed(transaction);
      const store = transaction.objectStore(STORE);
      const rows = (await requested(store.getAll())) as Array<{
        owner: string;
        documentId: string;
        operationId: string;
        record: PendingWrite;
      }>;
      for (const row of rows)
        if (row.owner === owner && row.record.windowId === windowId)
          store.delete([row.owner, row.documentId, row.operationId]);
      await done;
    } finally {
      db.close();
    }
  });
}

export type { ArgumentDocument };
