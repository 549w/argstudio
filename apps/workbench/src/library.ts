import type { ArgumentDocument } from "@arg/annotation-engine";
import type { components } from "@arg/contracts";
import { readAssignment, type Assignment } from "./taskParticipation";

export type TaskOrigin = {
  taskId: string;
  taskTitle: string;
  assignmentId: string;
};

export type LocalEntry = {
  id: string;
  title: string;
  document: ArgumentDocument;
  updated: number;
  assignment?: Assignment;
  origin?: TaskOrigin;
  savedVersion?: string;
  dirty?: boolean;
  submission?: components["schemas"]["Submission"];
  pendingSave?: { operationId: string; document: ArgumentDocument };
  pendingSubmission?: { operationId: string; versionId: string };
  conflict?: ArgumentDocument;
  checkpoints?: { time: number; document: ArgumentDocument }[];
  storageRevision?: string;
};

export type DesktopHost = {
  readLibrary(owner: string): Promise<string | null>;
  writeLibrary(owner: string, content: string): Promise<void>;
};

declare global {
  interface Window {
    argDesktop?: DesktopHost;
  }
}

function decodeLibrary(stored: string | null): LocalEntry[] {
  if (!stored) return [];
  return (JSON.parse(stored) as LocalEntry[]).map((entry) =>
    entry.assignment
      ? { ...entry, assignment: readAssignment(entry.assignment) }
      : entry,
  );
}

type StoredEntry = { owner: string; entry: LocalEntry };

function requested<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let database: Promise<IDBDatabase> | undefined;
function browserLibrary() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("arg-workbench-library", 1);
    request.onupgradeneeded = () => {
      request.result
        .createObjectStore("documents", { keyPath: ["owner", "entry.id"] })
        .createIndex("owner", "owner");
      request.result.createObjectStore("migrations");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

function completed(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("本机文书保存已中止"));
  });
}

async function migrateLibrary(db: IDBDatabase, owner: string) {
  const transaction = db.transaction(["documents", "migrations"], "readwrite");
  const done = completed(transaction);
  try {
    const migrations = transaction.objectStore("migrations");
    if (!(await requested(migrations.get(owner)))) {
      const entries = decodeLibrary(
        localStorage.getItem(`arg.library.${owner}`),
      );
      for (const entry of entries)
        transaction.objectStore("documents").put({ owner, entry });
      migrations.put(true, owner);
    }
    await done;
  } catch (error) {
    try {
      transaction.abort();
    } catch {
      /* Already finished. */
    }
    await done.catch(() => undefined);
    throw error;
  }
}

export async function loadLibrary(owner: string): Promise<LocalEntry[]> {
  if (window.argDesktop)
    return decodeLibrary(await window.argDesktop.readLibrary(owner));
  const db = await browserLibrary();
  await migrateLibrary(db, owner);
  const records: StoredEntry[] = await requested(
    db
      .transaction("documents")
      .objectStore("documents")
      .index("owner")
      .getAll(owner),
  );
  return records
    .map(({ entry }) => entry)
    .sort((a, b) => b.updated - a.updated);
}

export function prepareLibraryWrite(incoming: LocalEntry, stored?: LocalEntry) {
  let archived: LocalEntry | undefined;
  if (
    stored &&
    stored.storageRevision !== incoming.storageRevision &&
    JSON.stringify(stored.document) !== JSON.stringify(incoming.document)
  ) {
    const document = localCopy(stored.document);
    archived = {
      id: document.documentId,
      document,
      title: stored.title + "（本机冲突副本）",
      updated: Date.now(),
      checkpoints: stored.checkpoints,
      origin: stored.assignment
        ? {
            taskId: stored.assignment.taskId,
            taskTitle: stored.assignment.title,
            assignmentId: stored.assignment.id,
          }
        : stored.origin,
    };
  }
  return {
    archived,
    entry: { ...incoming, storageRevision: crypto.randomUUID() },
  };
}

export async function persistEntry(owner: string, incoming: LocalEntry) {
  if (window.argDesktop) {
    const entries = decodeLibrary(await window.argDesktop.readLibrary(owner));
    const result = prepareLibraryWrite(
      incoming,
      entries.find(({ id }) => id === incoming.id),
    );
    const next = [
      result.entry,
      ...entries.filter(({ id }) => id !== incoming.id),
    ];
    if (result.archived) next.unshift(result.archived);
    await window.argDesktop.writeLibrary(owner, JSON.stringify(next));
    return result;
  }
  const db = await browserLibrary();
  const transaction = db.transaction("documents", "readwrite");
  const done = completed(transaction);
  const documents = transaction.objectStore("documents");
  try {
    const stored: StoredEntry | undefined = await requested(
      documents.get([owner, incoming.id]),
    );
    const result = prepareLibraryWrite(incoming, stored?.entry);
    documents.put({ owner, entry: result.entry });
    if (result.archived) documents.put({ owner, entry: result.archived });
    await done;
    return result;
  } catch (error) {
    await done.catch(() => undefined);
    throw error;
  }
}

export function localCopy(document: ArgumentDocument): ArgumentDocument {
  return {
    ...(JSON.parse(JSON.stringify(document)) as ArgumentDocument),
    documentId: crypto.randomUUID(),
    versionId: crypto.randomUUID(),
  };
}
