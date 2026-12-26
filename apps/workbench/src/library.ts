import type { ArgumentDocument } from "@arg/annotation-engine";
import type { components } from "@arg/contracts";
import { readAssignment, type Assignment } from "./taskParticipation";

export type TaskOrigin = {
  taskId: string;
  taskTitle: string;
  assignmentId?: string;
  inviter?: string;
};

export type CloudRevision = {
  id: string;
  parent: string | null;
  author: string;
  created: string;
};

export type CloudMeta = {
  id: string;
  head: string;
  origin: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
  history: CloudRevision[];
  created?: string;
  updated?: string;
};

export type SyncState = "idle" | "saving" | "saved" | "error" | "offline";

export type CheckpointTag =
  "initial" | "auto" | "manual" | "conflict" | "draft";

export type LocalCheckpoint = {
  time: number;
  document: ArgumentDocument;
  tags?: CheckpointTag[];
};

export type LocalEntry = {
  id: string;
  title: string;
  document: ArgumentDocument;
  updated: number;
  assignment?: Assignment;
  origin?: TaskOrigin;
  cloud?: CloudMeta;
  savedVersion?: string;
  dirty?: boolean;
  sync?: SyncState;
  syncError?: string;
  submission?: components["schemas"]["Submission"];
  pendingSave?: {
    operationId: string;
    document: ArgumentDocument;
    expectedHead?: string;
  };
  pendingSubmission?: { operationId: string; versionId: string };
  conflict?: ArgumentDocument;
  checkpoints?: LocalCheckpoint[];
  storageRevision?: string;
  sample?: boolean;
  trial?: boolean;
  legacy?: boolean;
};

export type DesktopHost = {
  readLibrary(owner: string): Promise<string | null>;
  writeLibrary(owner: string, content: string): Promise<void>;
  readSession?: () => Promise<string | null>;
  writeSession?: (token: string) => Promise<boolean>;
  clearSession?: () => Promise<void>;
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
      reject(transaction.error ?? new Error("文书保存已中止"));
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

export async function readLibraryEntry(owner: string, id: string) {
  if (window.argDesktop)
    return decodeLibrary(await window.argDesktop.readLibrary(owner)).find(
      (entry) => entry.id === id,
    );
  const db = await browserLibrary();
  const stored: StoredEntry | undefined = await requested(
    db.transaction("documents").objectStore("documents").get([owner, id]),
  );
  return stored?.entry;
}

export function prepareLibraryWrite(incoming: LocalEntry, stored?: LocalEntry) {
  const stale = stored && stored.storageRevision !== incoming.storageRevision;
  if (stored?.assignment && incoming.assignment) {
    const checkpoints =
      stale && !sameDocument(stored.document, incoming.document)
        ? preserveAssignmentDraft(stored)
        : stored.checkpoints;
    return {
      entry: {
        ...stored,
        document: incoming.document,
        dirty: incoming.dirty,
        updated: incoming.updated,
        checkpoints,
        storageRevision: crypto.randomUUID(),
      },
      savedFork: checkpoints !== stored.checkpoints,
    };
  }
  let archived: LocalEntry | undefined;
  if (stale && !sameDocument(stored.document, incoming.document)) {
    const document = localCopy(stored.document);
    archived = {
      id: document.documentId,
      document,
      title: stored.title + "（本机冲突副本）",
      updated: Date.now(),
      checkpoints: stored.checkpoints,
      origin: stored.origin,
    };
  }
  return {
    archived,
    entry: { ...incoming, storageRevision: crypto.randomUUID() },
  };
}

export function sameDocument(left: ArgumentDocument, right: ArgumentDocument) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function preserveAssignmentDraft(entry: LocalEntry) {
  if (
    !entry.dirty ||
    entry.checkpoints?.some(({ document }) =>
      sameDocument(document, entry.document),
    )
  )
    return entry.checkpoints;
  return [
    { time: entry.updated, document: entry.document },
    ...(entry.checkpoints ?? []),
  ];
}

type LibraryWrite = {
  entry: LocalEntry;
  archived?: LocalEntry;
  savedFork?: boolean;
};

async function writeEntry(
  owner: string,
  id: string,
  prepare: (stored?: LocalEntry) => LibraryWrite,
) {
  if (window.argDesktop) {
    const entries = decodeLibrary(await window.argDesktop.readLibrary(owner));
    const result = prepare(entries.find((entry) => entry.id === id));
    const next = [result.entry, ...entries.filter((entry) => entry.id !== id)];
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
      documents.get([owner, id]),
    );
    const result = prepare(stored?.entry);
    documents.put({ owner, entry: result.entry });
    if (result.archived) documents.put({ owner, entry: result.archived });
    await done;
    return result;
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

export function persistEntry(owner: string, incoming: LocalEntry) {
  return writeEntry(owner, incoming.id, (stored) =>
    prepareLibraryWrite(incoming, stored),
  );
}

export async function updateAssignmentEntry(
  owner: string,
  id: string,
  update: (stored?: LocalEntry) => LocalEntry,
) {
  const { entry } = await writeEntry(owner, id, (stored) => {
    const next = update(stored);
    return {
      entry: {
        ...next,
        storageRevision:
          stored && sameDocument(stored.document, next.document)
            ? stored.storageRevision
            : crypto.randomUUID(),
      },
    };
  });
  return entry;
}

export async function deleteLibraryEntry(owner: string, id: string) {
  if (window.argDesktop) {
    const entries = decodeLibrary(await window.argDesktop.readLibrary(owner));
    await window.argDesktop.writeLibrary(
      owner,
      JSON.stringify(entries.filter((entry) => entry.id !== id)),
    );
    return;
  }
  const db = await browserLibrary();
  const transaction = db.transaction("documents", "readwrite");
  const done = completed(transaction);
  try {
    transaction.objectStore("documents").delete([owner, id]);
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

export function localCopy(document: ArgumentDocument): ArgumentDocument {
  return {
    ...(JSON.parse(JSON.stringify(document)) as ArgumentDocument),
    documentId: crypto.randomUUID(),
    versionId: crypto.randomUUID(),
  };
}

export function uniqueTitle(title: string, existing: Iterable<string>) {
  const used = new Set(
    [...existing].map((name) => name.trim()).filter(Boolean),
  );
  const base = title.trim() || "未命名文书";
  if (!used.has(base)) return base;
  const numbered = /^(.*)（(\d+)）$/.exec(base);
  const stem = numbered ? numbered[1]! : base;
  let next = numbered ? Number(numbered[2]) + 1 : 2;
  while (used.has(`${stem}（${next}）`)) next++;
  return `${stem}（${next}）`;
}
