import { createReactiveScope } from "./reactive";
import type { ArgumentDocument } from "@arg/annotation-engine";
import {
  ApiError,
  type ApiResult,
  assignmentApi,
  demoEnabled,
  isDefiniteSubmissionRejection,
} from "../api";
import {
  cloneDocument,
  documentTitle,
  isNetworkFailure,
  makeCloudEntry,
  sameDocumentContent,
  withDocumentTitle,
} from "../cloudDocuments";
import {
  deleteLibraryEntry,
  loadLibrary,
  persistEntry,
  readLibraryEntry,
  sameDocument,
  updateAssignmentEntry,
  uniqueTitle,
  type CloudRevision,
  type LocalEntry,
  type PendingWrite,
} from "../library";
import {
  clearPending,
  deletePending,
  loadPending,
  replacePending,
  savePending,
} from "../pendingWrites";
import type { Assignment } from "../taskParticipation";
import { recordCheckpoint } from "../cloudRecording";
import {
  cloneSampleDocument,
  sampleEntry,
  type BuiltinSample,
} from "../samples";
import {
  clearSessionToken,
  loadSessionToken,
  saveSessionToken,
} from "../sessionStore";
import {
  clearTrialDocument,
  readTrialDocument,
  writeTrialDocument,
} from "../trial";

type HistoryEntry = {
  document: ArgumentDocument;
  label: string;
  token: string;
};
type History = { undo: HistoryEntry[]; redo: HistoryEntry[] };
export type Identity = ApiResult<"currentUser">;

class SubmissionBlocked extends Error {}

const CLOUD_SAVE_DELAY = 1200;
const STAGED_OFFLINE = "网络已断开，修改已暂存，联网后自动同步";
const UNSAVED_LOCAL = "修改未保存";

export function createWorkbenchStore() {
  const scope = createReactiveScope();
  const { ref, reactive, computed } = scope;
  const library = ref<LocalEntry[]>([]);
  const owner = ref("");
  const token = ref("");
  const identity = ref<Identity | null>(null);
  const sessionExpired = ref(false);
  const restoreFailed = ref(false);
  const tabs = ref<string[]>([]);
  const activeId = ref<string | null>(null);
  const assignments = ref<Assignment[]>([]);
  const cloudTasks = ref<ApiResult<"myTasks">>([]);
  const pendingInvites = ref<ApiResult<"pendingInvitations">>([]);
  const recentOpened = ref<string[]>([]);
  const histories = reactive(new Map<string, History>());
  const localRenames = new Map<string, { title: string; version: number }>();
  let libraryMutationVersion = 0;
  const notice = ref("");
  const recordingFailures = reactive(new Map<string, string>());
  const requestBusy = ref(false);
  const initialized = ref(false);
  const active = computed(() =>
    library.value.find(({ id }) => id === activeId.value),
  );
  const history = computed(() =>
    activeId.value === null ? undefined : histories.get(activeId.value),
  );
  const recordingFailure = computed(
    () =>
      active.value?.assignment &&
      recordingFailures.get(active.value.assignment.id),
  );
  const saveStatus = computed(() => {
    const entry = active.value;
    if (!entry) return "";
    if (entry.sample) return "";
    if (entry.sync === "saving") return "正在保存…";
    if (entry.sync === "offline") return entry.syncError ?? STAGED_OFFLINE;
    if (entry.sync === "error") return entry.syncError ?? "保存失败 · 重试";
    if (entry.dirty) return entry.cloud ? "正在保存…" : "有未保存的修改";
    return "";
  });
  const hasUnsavedChanges = computed(() =>
    library.value.some(
      (entry) =>
        Boolean(entry.cloud) &&
        Boolean(
          entry.dirty ||
          entry.pendingSave ||
          entry.sync === "offline" ||
          entry.sync === "error" ||
          entry.conflict,
        ),
    ),
  );
  let pendingWrite = Promise.resolve();
  const supersededPending = new Map<string, Set<string>>();
  const edits = new WeakMap<LocalEntry, number>();
  const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const inflight = new Map<string, Promise<void>>();
  const reconciling = new Set<string>();
  const windowId = crypto.randomUUID();
  const editLocks = reactive(
    new Map<string, "owned" | "locked" | "checking">(),
  );
  const heldEditLocks = new Map<string, () => void>();
  const acquiringLocks = new Map<string, Promise<boolean>>();

  function lockManager() {
    // Web Locks exists in real browser windows (Chrome, Electron, Safari) and
    // releases automatically when a tab closes or crashes. Non-DOM test
    // environments keep the single-context fallback.
    return typeof document !== "undefined" &&
      typeof navigator !== "undefined" &&
      navigator.locks
      ? navigator.locks
      : undefined;
  }
  function editLockName(account: string, documentId: string) {
    return `arg.cloud-edit:${JSON.stringify([account, documentId])}`;
  }
  function isCloudEntry(entry: LocalEntry) {
    return Boolean(entry.cloud) && !entry.assignment && !entry.sample;
  }
  function editAccess(id: string) {
    return editLocks.get(id) ?? "owned";
  }
  function releaseEditLock(documentId: string) {
    const release = heldEditLocks.get(documentId);
    if (release) {
      heldEditLocks.delete(documentId);
      release();
    }
  }
  function releaseAllEditLocks() {
    for (const release of heldEditLocks.values()) release();
    heldEditLocks.clear();
  }
  function releaseEntryEdit(entry: LocalEntry) {
    if (!isCloudEntry(entry)) return;
    releaseEditLock(entry.cloud!.id);
    editLocks.delete(entry.id);
  }

  function messageFor(failure: unknown) {
    if (isNetworkFailure(failure)) return "无法连接服务，请检查网络并重试";
    if (failure instanceof ApiError) return failure.message;
    return failure instanceof Error ? failure.message : "操作失败，请稍后重试";
  }

  function error(failure: unknown) {
    notice.value = messageFor(failure);
  }

  function expireSession() {
    token.value = "";
    sessionExpired.value = true;
    void clearSessionToken();
    notice.value = "登录已失效，请重新微信登录以继续保存。";
  }

  function handleFailure(failure: unknown) {
    if (failure instanceof ApiError && failure.status === 401) {
      expireSession();
      return;
    }
    error(failure);
  }

  function queueWrite<T>(account: string, writeEntry: () => Promise<T>) {
    const write = pendingWrite.then(writeEntry);
    pendingWrite = write.then(
      () => undefined,
      () => undefined,
    );
    return write;
  }

  function applyAssignment(
    entry: LocalEntry,
    stored: LocalEntry,
    keepDraft: boolean,
  ) {
    const draft = keepDraft
      ? { document: entry.document, dirty: entry.dirty, updated: entry.updated }
      : sameDocument(entry.document, stored.document)
        ? { document: entry.document }
        : {};
    Object.assign(
      entry,
      {
        pendingSave: undefined,
        pendingSubmission: undefined,
        submission: undefined,
        conflict: undefined,
      },
      stored,
      draft,
    );
  }

  function persist(entry: LocalEntry) {
    if (!entry.assignment) return Promise.resolve();
    const account = owner.value;
    const snapshot = JSON.parse(JSON.stringify(entry)) as LocalEntry;
    return queueWrite(account, async () => {
      snapshot.storageRevision = entry.storageRevision;
      const result = await persistEntry(account, snapshot);
      entry.storageRevision = result.entry.storageRevision;
      if (account !== owner.value) return;
      if (entry.assignment) applyAssignment(entry, result.entry, true);
      if (result.savedFork)
        notice.value = "另一窗口的分派草稿已保留，可重新打开分派核对";
    });
  }

  function writeAssignment(
    id: string,
    update: (stored?: LocalEntry) => LocalEntry,
  ) {
    const account = owner.value;
    const original = library.value.find((entry) => entry.id === id);
    const edition = original && edits.get(original);
    return queueWrite(account, async () => {
      const result = await updateAssignmentEntry(account, id, update);
      if (account === owner.value) {
        if (original)
          applyAssignment(original, result, edits.get(original) !== edition);
        else library.value.unshift(result);
      }
      return result;
    });
  }

  function changeAssignment(
    id: string,
    update: (stored: LocalEntry) => LocalEntry,
  ) {
    return writeAssignment(id, (stored) => {
      if (!stored?.assignment) throw new Error("请重新打开分派");
      return update(stored);
    });
  }

  function recentStorageKey(account: string) {
    return "arg.recent-opened." + account;
  }

  function readRecentOpened(account: string) {
    try {
      const parsed = JSON.parse(
        localStorage.getItem(recentStorageKey(account)) ?? "[]",
      );
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === "string")
        : [];
    } catch {
      return [];
    }
  }

  function recordRecentOpened(id: string) {
    const account = owner.value;
    if (!account) return;
    const entry = library.value.find((item) => item.id === id);
    if (!entry?.cloud || entry.assignment || entry.sample) return;
    const next = [
      id,
      ...recentOpened.value.filter((item) => item !== id),
    ].slice(0, 12);
    recentOpened.value = next;
    try {
      localStorage.setItem(recentStorageKey(account), JSON.stringify(next));
    } catch {
      /* Recent history is a convenience; ignore storage failures. */
    }
  }

  function open(id: string) {
    if (!tabs.value.includes(id)) tabs.value.push(id);
    activeId.value = id;
    recordRecentOpened(id);
    const entry = library.value.find((item) => item.id === id);
    if (entry && isCloudEntry(entry)) return ensureEditLock(entry);
    return Promise.resolve(true);
  }

  function close(id: string) {
    const index = tabs.value.indexOf(id);
    if (index < 0) return;
    const entry = library.value.find((item) => item.id === id);
    if (entry) releaseEntryEdit(entry);
    tabs.value.splice(index, 1);
    if (activeId.value === id)
      activeId.value =
        tabs.value[Math.min(index, tabs.value.length - 1)] ?? null;
  }

  function clearSaveTimer(id: string) {
    const timer = saveTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      saveTimers.delete(id);
    }
  }

  function clearTimers() {
    for (const timer of saveTimers.values()) clearTimeout(timer);
    saveTimers.clear();
  }

  function scheduleCloudSave(entry: LocalEntry) {
    if (!entry.cloud || entry.assignment || entry.sample) return;
    clearSaveTimer(entry.id);
    const timer = setTimeout(() => {
      saveTimers.delete(entry.id);
      if (entry.conflict) return;
      if (!token.value) {
        entry.sync = "error";
        entry.syncError = "请先微信登录";
        return;
      }
      void flushCloudEntry(entry).catch(() => undefined);
    }, CLOUD_SAVE_DELAY);
    saveTimers.set(entry.id, timer);
  }

  function markSuperseded(documentId: string, operationId: string) {
    const set = supersededPending.get(documentId) ?? new Set<string>();
    set.add(operationId);
    supersededPending.set(documentId, set);
  }

  async function clearSuperseded(account: string, documentId: string) {
    const set = supersededPending.get(documentId);
    if (!set) return;
    supersededPending.delete(documentId);
    for (const operationId of set)
      await deletePending(account, documentId, operationId).catch(
        () => undefined,
      );
  }

  async function stagePending(
    account: string,
    entry: LocalEntry,
    request: NonNullable<LocalEntry["pendingSave"]>,
    replaceOperationId?: string,
  ) {
    const cloud = entry.cloud;
    if (!cloud) return false;
    const latest = cloneDocument(entry.document);
    latest.documentId = cloud.id;
    const record: PendingWrite = {
      owner: account,
      documentId: cloud.id,
      baseVersion: request.expectedHead ?? cloud.head,
      operationId: request.operationId,
      document: cloneDocument(request.document),
      title: documentTitle(request.document, cloud.metadata),
      queuedAt: Date.now(),
      latestDocument: latest,
      latestTitle: documentTitle(entry.document, cloud.metadata),
      windowId,
    };
    try {
      if (replaceOperationId)
        await replacePending(account, cloud.id, replaceOperationId, record);
      else await savePending(record);
      return true;
    } catch {
      return false;
    }
  }

  async function settlePending(
    account: string,
    entry: LocalEntry,
    operationId: string,
  ) {
    const cloud = entry.cloud;
    if (!cloud) return;
    await deletePending(account, cloud.id, operationId).catch(() => undefined);
    await deletePending(account, cloud.id, undefined, windowId).catch(
      () => undefined,
    );
    await clearSuperseded(account, cloud.id);
  }

  function performCloudSave(entry: LocalEntry) {
    return (async () => {
      const cloud = entry.cloud;
      if (!cloud) return;
      const account = owner.value;
      const credential = token.value;
      if (!credential) {
        entry.sync = "error";
        entry.syncError = "请先微信登录";
        throw new Error("请先微信登录后再保存");
      }
      let request =
        entry.pendingSave && entry.pendingSave.expectedHead === cloud.head
          ? entry.pendingSave
          : undefined;
      if (!request) {
        if (!entry.dirty) {
          entry.sync = "saved";
          entry.syncError = undefined;
          return;
        }
        request = {
          operationId: crypto.randomUUID(),
          expectedHead: cloud.head,
          document: {
            ...cloneDocument(entry.document),
            documentId: cloud.id,
            versionId: cloud.head,
            metadata: { ...entry.document.metadata, title: entry.title },
          },
        };
      }
      entry.pendingSave = request;
      entry.sync = "saving";
      entry.syncError = undefined;
      const expectedHead = request.expectedHead ?? cloud.head;
      const api = assignmentApi(credential);
      try {
        const saved = await api.saveDocument(cloud.id, {
          operationId: request.operationId,
          expectedHead,
          document: {
            ...request.document,
            documentId: cloud.id,
            versionId: expectedHead,
          },
        });
        if (owner.value !== account || token.value !== credential) {
          return;
        }
        const now = Date.now();
        const nowText = new Date(now).toISOString();
        const head = saved.versionId;
        cloud.head = head;
        cloud.updated = nowText;
        cloud.history = [
          ...cloud.history.filter((item) => item.id !== head),
          {
            id: head,
            parent: expectedHead,
            author: owner.value,
            created: nowText,
          },
        ];
        entry.savedVersion = head;
        entry.conflict = undefined;
        if (sameDocumentContent(entry.document, request.document)) {
          entry.pendingSave = undefined;
          entry.document = saved;
          entry.title = documentTitle(saved, cloud.metadata);
          entry.dirty = false;
          entry.sync = "saved";
          entry.syncError = undefined;
          entry.updated = now;
          await settlePending(account, entry, request.operationId);
        } else {
          // The saved snapshot is now the server head; the edits made while
          // the request was in flight become a new operation against it.
          entry.document = {
            ...entry.document,
            documentId: saved.documentId,
            versionId: head,
          };
          entry.title = documentTitle(entry.document, cloud.metadata);
          entry.dirty = true;
          entry.sync = "saving";
          entry.updated = now;
          const nextRequest = {
            operationId: crypto.randomUUID(),
            expectedHead: head,
            document: {
              ...cloneDocument(entry.document),
              documentId: cloud.id,
              versionId: head,
            },
          };
          entry.pendingSave = nextRequest;
          const staged = await stagePending(
            account,
            entry,
            nextRequest,
            request.operationId,
          );
          if (owner.value !== account || token.value !== credential) return;
          if (!staged) {
            markSuperseded(cloud.id, request.operationId);
            entry.sync = "error";
            entry.syncError = UNSAVED_LOCAL;
            return;
          }
          await clearSuperseded(account, cloud.id);
          scheduleCloudSave(entry);
        }
      } catch (failure) {
        if (owner.value !== account || token.value !== credential) {
          if (failure instanceof ApiError && failure.status === 401)
            expireSession();
          throw failure;
        }
        if (failure instanceof ApiError) {
          if (failure.status === 401) {
            const staged = await stagePending(account, entry, request);
            entry.sync = "error";
            entry.syncError = staged ? "登录已失效" : UNSAVED_LOCAL;
            expireSession();
            throw failure;
          }
          if (failure.code === "VERSION_CONFLICT") {
            const staged = await stagePending(account, entry, request);
            entry.sync = "error";
            entry.syncError = staged
              ? "云端已有较新版本，请刷新后重试"
              : UNSAVED_LOCAL;
            entry.conflict = cloneDocument(entry.document);
            throw failure;
          }
          if (failure.status >= 400 && failure.status < 500) {
            if (failure.status === 403) {
              // Keep the unconfirmed edit isolated until the account regains access.
              const staged = await stagePending(account, entry, request);
              entry.pendingSave = request;
              entry.sync = "error";
              entry.syncError = staged ? failure.message : UNSAVED_LOCAL;
            } else {
              entry.pendingSave = undefined;
              entry.sync = "error";
              entry.syncError = failure.message;
              await deletePending(account, cloud.id, request.operationId).catch(
                () => undefined,
              );
            }
            throw failure;
          }
          const staged = await stagePending(account, entry, request);
          entry.sync = "error";
          entry.syncError = staged ? failure.message : UNSAVED_LOCAL;
          throw failure;
        }
        if (isNetworkFailure(failure)) {
          const staged = await stagePending(account, entry, request);
          if (owner.value !== account || token.value !== credential) {
            throw failure;
          }
          if (staged) {
            entry.sync = "offline";
            entry.syncError = STAGED_OFFLINE;
          } else {
            entry.sync = "error";
            entry.syncError = UNSAVED_LOCAL;
          }
          throw failure;
        }
        const staged = await stagePending(account, entry, request);
        entry.sync = "error";
        entry.syncError = staged ? "保存失败，请重试" : UNSAVED_LOCAL;
        throw failure;
      }
    })();
  }

  function flushCloudEntry(entry: LocalEntry): Promise<void> {
    if (!entry.cloud) return Promise.resolve();
    clearSaveTimer(entry.id);
    if (entry.conflict) return Promise.resolve();
    const current = inflight.get(entry.id);
    if (current)
      return current.then(() => {
        if (entry.dirty && entry.sync !== "error" && entry.sync !== "offline")
          scheduleCloudSave(entry);
        return undefined;
      });
    const task = performCloudSave(entry).finally(() => {
      inflight.delete(entry.id);
    });
    inflight.set(entry.id, task);
    return task;
  }

  function change(entry: LocalEntry, doc: ArgumentDocument) {
    if (entry.sample) {
      entry.document = { ...doc };
      entry.updated = Date.now();
      writeTrialDocument(entry.document);
      return;
    }
    if (isCloudEntry(entry) && editLocks.get(entry.id) !== "owned") return;
    if (entry.assignment) {
      entry.document = {
        ...doc,
        documentId: entry.document.documentId,
        versionId: entry.document.versionId,
      };
      entry.dirty = true;
      entry.sync = "idle";
      entry.syncError = undefined;
      edits.set(entry, (edits.get(entry) ?? 0) + 1);
      entry.updated = Date.now();
      void persist(entry).catch(() => {
        notice.value = "临时编辑状态保存失败，请尽快保存当前版本";
      });
      return;
    }
    if (entry.cloud) {
      entry.document = {
        ...doc,
        documentId: entry.cloud.id,
        versionId: entry.cloud.head,
      };
      entry.dirty = true;
      entry.syncError = undefined;
      entry.updated = Date.now();
      edits.set(entry, (edits.get(entry) ?? 0) + 1);
      const request = entry.pendingSave;
      const account = owner.value;
      if (reconciling.has(entry.id)) {
        if (request)
          void stagePending(account, entry, request).catch(() => undefined);
        return;
      }
      if (entry.conflict) {
        if (request)
          void stagePending(account, entry, request).catch(() => undefined);
        return;
      }
      if (inflight.has(entry.id)) {
        entry.sync = "saving";
        return;
      }
      if (request) {
        if (entry.sync === "offline") {
          void stagePending(account, entry, request)
            .then((staged) => {
              if (
                owner.value !== account ||
                entry.pendingSave?.operationId !== request.operationId
              )
                return;
              if (!staged) {
                entry.sync = "error";
                entry.syncError = UNSAVED_LOCAL;
              }
            })
            .catch(() => undefined);
          return;
        }
        entry.sync = "saving";
        void stagePending(account, entry, request)
          .then((staged) => {
            if (
              owner.value !== account ||
              entry.pendingSave?.operationId !== request.operationId
            )
              return;
            if (!staged) {
              entry.sync = "error";
              entry.syncError = UNSAVED_LOCAL;
            }
          })
          .catch(() => undefined);
        if (!saveTimers.has(entry.id) && !inflight.has(entry.id))
          scheduleCloudSave(entry);
        return;
      }
      entry.sync = "saving";
      scheduleCloudSave(entry);
    }
  }

  function edit(doc: ArgumentDocument, label = "编辑文书") {
    const entry = active.value;
    if (!entry) return;
    if (isCloudEntry(entry) && editLocks.get(entry.id) !== "owned") return;
    if (!histories.has(entry.id))
      histories.set(entry.id, { undo: [], redo: [] });
    const stack = histories.get(entry.id)!;
    stack.undo.push({
      document: entry.document,
      label,
      token: crypto.randomUUID(),
    });
    if (stack.undo.length > 60) stack.undo.shift();
    stack.redo = [];
    change(entry, doc);
  }

  function travel(direction: "undo" | "redo", expectedToken?: string) {
    const entry = active.value;
    const stack = history.value;
    if (!entry || !stack) return null;
    if (isCloudEntry(entry) && editLocks.get(entry.id) !== "owned") return null;
    const pending = stack[direction].at(-1);
    if (!pending) return null;
    if (expectedToken !== undefined && pending.token !== expectedToken)
      return null;
    stack[direction].pop();
    stack[direction === "undo" ? "redo" : "undo"].push({
      document: entry.document,
      label: pending.label,
      token: pending.token,
    });
    change(entry, pending.document);
    return { label: pending.label, token: pending.token };
  }

  async function run<T>(action: () => Promise<T>): Promise<T | undefined> {
    if (requestBusy.value) return undefined;
    requestBusy.value = true;
    notice.value = "";
    try {
      return await action();
    } catch (failure) {
      handleFailure(failure);
      return undefined;
    } finally {
      requestBusy.value = false;
    }
  }

  async function readCloudTasks(credential: string) {
    const api = assignmentApi(credential);
    const [tasks, current, invites] = await Promise.all([
      api.tasks(),
      api.list(),
      api.pendingInvitations(),
    ]);
    return { tasks, current, invites };
  }

  function applyCloudTasks(remote: Awaited<ReturnType<typeof readCloudTasks>>) {
    assignments.value = remote.current;
    cloudTasks.value = remote.tasks;
    pendingInvites.value = remote.invites;
    const byId = new Map(
      remote.current.map((assignment) => [assignment.id, assignment]),
    );
    for (const entry of library.value) {
      if (!entry.assignment) continue;
      const latest = byId.get(entry.assignment.id);
      if (latest) entry.assignment = latest;
      else close(entry.id);
    }
    library.value = library.value.filter(
      ({ assignment }) => !assignment || byId.has(assignment.id),
    );
  }

  async function loadCloudEntries(
    credential: string,
    preserve: LocalEntry[] = [],
  ) {
    const api = assignmentApi(credential);
    const rows = await api.documents();
    const kept = new Map(
      preserve.filter((entry) => entry.cloud).map((entry) => [entry.id, entry]),
    );
    const results = await Promise.all(
      rows.map(async (row) => {
        const previous = kept.get(row.id);
        try {
          if (
            previous &&
            (previous.dirty ||
              previous.pendingSave ||
              previous.sync === "saving" ||
              previous.sync === "error" ||
              previous.sync === "offline")
          ) {
            const { history } = await api.document(row.id);
            previous.cloud = {
              ...previous.cloud!,
              history: history.map((item) => ({ ...item })),
              created: history[0]?.created,
              updated: history.at(-1)?.created,
            };
            return previous;
          }
          const { document, history } = await api.document(row.id);
          return makeCloudEntry(row, document, history);
        } catch (failure) {
          if (failure instanceof ApiError && failure.status === 401)
            throw failure;
          return previous;
        }
      }),
    );
    return results
      .filter((entry): entry is LocalEntry => Boolean(entry))
      .sort((left, right) => right.updated - left.updated);
  }

  function canUseLocalStore() {
    if (typeof window === "undefined") return false;
    if (window.argDesktop) return true;
    return typeof indexedDB !== "undefined";
  }

  async function loadAssignmentBuffer(account: string) {
    if (!canUseLocalStore()) return [];
    try {
      return (await loadLibrary(account)).filter(
        (entry) => entry.assignment && !entry.sample,
      );
    } catch {
      return [];
    }
  }

  function applyCloudMeta(
    entry: LocalEntry,
    fresh: { document: ArgumentDocument; history: CloudRevision[] },
  ) {
    if (!entry.cloud) return;
    entry.cloud.head = fresh.document.versionId;
    entry.cloud.history = fresh.history.map((item) => ({ ...item }));
    entry.cloud.created = fresh.history[0]?.created;
    entry.cloud.updated = fresh.history.at(-1)?.created;
  }

  // Reconnect or same-account reopen: check the receipt, current permission and
  // base version before retrying a staged save with its original operation id.
  function runWithTransientLock(
    account: string,
    documentId: string,
    run: () => Promise<void>,
  ) {
    return (async () => {
      const locks = lockManager();
      if (!locks || heldEditLocks.has(documentId)) {
        await run();
        return;
      }
      let mark!: (value: boolean) => void;
      const acquired = new Promise<boolean>((resolve) => {
        mark = resolve;
      });
      const request = locks
        .request(
          editLockName(account, documentId),
          { mode: "exclusive", ifAvailable: true },
          async (lock) => {
            if (!lock) {
              mark(false);
              return;
            }
            mark(true);
            await run();
          },
        )
        .catch(() => {
          mark(false);
        });
      const ok = await acquired;
      if (!ok) return;
      await request;
    })();
  }

  async function reconcileRecord(
    entry: LocalEntry,
    account: string,
    credential: string,
    api: ReturnType<typeof assignmentApi>,
    record: PendingWrite,
  ) {
    const cloud = entry.cloud;
    if (!cloud) return;
    const baselineLatest = record.latestDocument ?? record.document;
    entry.pendingSave = {
      operationId: record.operationId,
      expectedHead: record.baseVersion,
      document: cloneDocument(record.document),
    };
    entry.title = record.latestTitle ?? record.title ?? entry.title;
    entry.document = {
      ...cloneDocument(baselineLatest),
      documentId: cloud.id,
      versionId: record.baseVersion,
    };
    entry.dirty = true;
    entry.sync = "saving";
    entry.syncError = undefined;
    const pickLatest = () =>
      cloneDocument(
        entry.dirty && entry.document ? entry.document : baselineLatest,
      );
    const pickTitle = () =>
      entry.dirty && entry.title
        ? entry.title
        : (record.latestTitle ?? record.title ?? entry.title);
    let receipt: Awaited<ReturnType<typeof api.documentReceipt>> | null = null;
    let receiptFailure: unknown = null;
    try {
      receipt = await api.documentReceipt(
        record.documentId,
        record.operationId,
      );
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        expireSession();
        return;
      }
      if (!(failure instanceof ApiError && failure.status === 404))
        receiptFailure = failure;
    }
    if (owner.value !== account || token.value !== credential) return;
    if (receipt) {
      let fresh: { document: ArgumentDocument; history: CloudRevision[] };
      try {
        fresh = await api.document(record.documentId);
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 401) {
          expireSession();
          return;
        }
        entry.document = {
          ...pickLatest(),
          documentId: cloud.id,
          versionId: cloud.head,
        };
        entry.title = pickTitle();
        if (failure instanceof ApiError && failure.status === 403) {
          entry.sync = "error";
          entry.syncError = "当前账号无权继续保存，修改尚未写入云端";
        } else {
          entry.sync = "offline";
          entry.syncError = STAGED_OFFLINE;
        }
        await stagePending(account, entry, entry.pendingSave).catch(
          () => false,
        );
        return;
      }
      if (owner.value !== account || token.value !== credential) return;
      const latest = pickLatest();
      const latestTitle = pickTitle();
      applyCloudMeta(entry, fresh);
      const savedA = receipt.document;
      const head = fresh.document.versionId;
      if (sameDocumentContent(latest, savedA)) {
        entry.pendingSave = undefined;
        entry.document = fresh.document;
        entry.title = documentTitle(fresh.document, fresh.document.metadata);
        entry.dirty = false;
        entry.sync = "saved";
        entry.syncError = undefined;
        entry.conflict = undefined;
        entry.updated = Date.now();
        await settlePending(account, entry, record.operationId);
      } else if (sameDocumentContent(latest, fresh.document)) {
        // The latest edits are already at the cloud head, saved by a later
        // operation. The old request was confirmed too; its buffer is stale.
        entry.pendingSave = undefined;
        entry.document = fresh.document;
        entry.title = documentTitle(fresh.document, fresh.document.metadata);
        entry.dirty = false;
        entry.sync = "saved";
        entry.syncError = undefined;
        entry.conflict = undefined;
        entry.updated = Date.now();
        await settlePending(account, entry, record.operationId);
      } else if (
        head === savedA.versionId ||
        sameDocumentContent(fresh.document, savedA)
      ) {
        entry.document = {
          ...latest,
          documentId: fresh.document.documentId,
          versionId: head,
        };
        entry.title =
          latestTitle || documentTitle(latest, fresh.document.metadata);
        entry.dirty = true;
        entry.conflict = undefined;
        entry.sync = "saving";
        entry.syncError = undefined;
        entry.updated = Date.now();
        const nextRequest = {
          operationId: crypto.randomUUID(),
          expectedHead: head,
          document: {
            ...cloneDocument(entry.document),
            documentId: cloud.id,
            versionId: head,
          },
        };
        entry.pendingSave = nextRequest;
        const staged = await stagePending(
          account,
          entry,
          nextRequest,
          record.operationId,
        ).catch(() => false);
        if (!staged) {
          markSuperseded(cloud.id, record.operationId);
          entry.sync = "error";
          entry.syncError = UNSAVED_LOCAL;
        } else {
          await clearSuperseded(account, cloud.id);
          try {
            await performCloudSave(entry);
          } catch {
            /* The failure state and staging record already reflect the outcome. */
          }
        }
      } else {
        entry.document = {
          ...latest,
          documentId: fresh.document.documentId,
          versionId: head,
        };
        entry.title =
          latestTitle || documentTitle(latest, fresh.document.metadata);
        entry.dirty = true;
        entry.conflict = fresh.document;
        entry.pendingSave = undefined;
        entry.sync = "error";
        entry.syncError = "云端已有较新版本，请刷新后重试";
        await savePending({
          ...record,
          latestDocument: cloneDocument(latest),
          latestTitle: entry.title,
          queuedAt: Date.now(),
          windowId,
        }).catch(() => undefined);
      }
      return;
    }
    if (receiptFailure) {
      entry.document = {
        ...pickLatest(),
        documentId: cloud.id,
        versionId: record.baseVersion,
      };
      entry.title = pickTitle();
      entry.dirty = true;
      entry.pendingSave = {
        operationId: record.operationId,
        expectedHead: record.baseVersion,
        document: record.document,
      };
      if (receiptFailure instanceof ApiError && receiptFailure.status === 403) {
        entry.sync = "error";
        entry.syncError = "当前账号无权继续保存，修改尚未写入云端";
      } else {
        entry.sync = "offline";
        entry.syncError = STAGED_OFFLINE;
      }
      await stagePending(account, entry, entry.pendingSave).catch(() => false);
      return;
    }
    let fresh: { document: ArgumentDocument; history: CloudRevision[] };
    try {
      fresh = await api.document(record.documentId);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        expireSession();
        return;
      }
      entry.document = {
        ...pickLatest(),
        documentId: cloud.id,
        versionId: record.baseVersion,
      };
      entry.title = pickTitle();
      entry.dirty = true;
      entry.pendingSave = {
        operationId: record.operationId,
        expectedHead: record.baseVersion,
        document: record.document,
      };
      if (failure instanceof ApiError && failure.status === 403) {
        entry.sync = "error";
        entry.syncError = "当前账号无权继续保存，修改尚未写入云端";
      } else {
        entry.sync = "offline";
        entry.syncError = STAGED_OFFLINE;
      }
      await stagePending(account, entry, entry.pendingSave).catch(() => false);
      return;
    }
    if (owner.value !== account || token.value !== credential) return;
    applyCloudMeta(entry, fresh);
    const latest = pickLatest();
    const latestTitle = pickTitle();
    if (fresh.document.versionId !== record.baseVersion) {
      entry.document = {
        ...latest,
        documentId: fresh.document.documentId,
        versionId: fresh.document.versionId,
      };
      entry.title =
        latestTitle || documentTitle(latest, fresh.document.metadata);
      entry.dirty = true;
      entry.conflict = fresh.document;
      entry.pendingSave = undefined;
      entry.sync = "error";
      entry.syncError = "云端已有较新版本，请刷新后重试";
      await savePending({
        ...record,
        latestDocument: cloneDocument(latest),
        latestTitle: entry.title,
        queuedAt: Date.now(),
        windowId,
      }).catch(() => undefined);
      return;
    }
    entry.document = {
      ...latest,
      documentId: fresh.document.documentId,
      versionId: fresh.document.versionId,
    };
    entry.title = latestTitle || documentTitle(latest, fresh.document.metadata);
    entry.dirty = true;
    entry.conflict = undefined;
    entry.pendingSave = {
      operationId: record.operationId,
      expectedHead: record.baseVersion,
      document: record.document,
    };
    entry.sync = "saving";
    entry.syncError = undefined;
    await stagePending(account, entry, entry.pendingSave).catch(() => false);
    try {
      await performCloudSave(entry);
    } catch {
      /* The failure state and staging record already reflect the outcome. */
    }
  }

  async function reconcilePending(
    account: string,
    credential: string,
    onlyDocumentId?: string,
  ) {
    const api = assignmentApi(credential);
    const grouped = new Map<string, PendingWrite[]>();
    const add = (record: PendingWrite) => {
      if (onlyDocumentId && record.documentId !== onlyDocumentId) return;
      const list = grouped.get(record.documentId) ?? [];
      list.push(record);
      grouped.set(record.documentId, list);
    };
    try {
      for (const record of await loadPending(account)) add(record);
    } catch {
      /* Local staging may be unavailable; in-memory pending requests still try. */
    }
    for (const entry of library.value) {
      if (!entry.cloud || entry.assignment) continue;
      if (onlyDocumentId && entry.cloud.id !== onlyDocumentId) continue;
      const pending = entry.pendingSave;
      if (!pending) continue;
      const list = grouped.get(entry.cloud.id) ?? [];
      if (list.length) continue;
      add({
        owner: account,
        documentId: entry.cloud.id,
        baseVersion: pending.expectedHead ?? entry.cloud.head,
        operationId: pending.operationId,
        document: cloneDocument(pending.document),
        title: entry.title,
        queuedAt: Date.now(),
        latestDocument: cloneDocument(entry.document),
        latestTitle: entry.title,
        windowId,
      });
    }
    for (const [documentId, records] of grouped) {
      if (owner.value !== account || token.value !== credential) return;
      const sorted = [...records].sort(
        (left, right) =>
          right.queuedAt - left.queuedAt ||
          right.operationId.localeCompare(left.operationId),
      );
      await runWithTransientLock(account, documentId, async () => {
        if (owner.value !== account || token.value !== credential) return;
        const entry = library.value.find(
          (item) => item.cloud?.id === documentId,
        );
        reconciling.add(documentId);
        try {
          for (const record of sorted) {
            if (owner.value !== account || token.value !== credential) return;
            if (!entry || !entry.cloud) {
              try {
                await api.documentReceipt(documentId, record.operationId);
                await deletePending(
                  account,
                  documentId,
                  record.operationId,
                ).catch(() => undefined);
              } catch (failure) {
                if (failure instanceof ApiError && failure.status === 401) {
                  expireSession();
                  return;
                }
                /* Keep the isolated buffer; the document may be removed or revoked. */
              }
              continue;
            }
            await reconcileRecord(entry, account, credential, api, record);
          }
        } finally {
          reconciling.delete(documentId);
        }
      });
    }
  }

  async function refreshEntryFromCloud(
    entry: LocalEntry,
    account: string,
    credential: string,
  ) {
    const cloud = entry.cloud;
    if (!cloud) return;
    try {
      const fresh = await assignmentApi(credential).document(cloud.id);
      if (owner.value !== account || token.value !== credential) return;
      if (entry.dirty || entry.pendingSave || entry.conflict) return;
      applyCloudMeta(entry, fresh);
      entry.document = fresh.document;
      entry.title = documentTitle(fresh.document, fresh.document.metadata);
      entry.savedVersion = fresh.document.versionId;
      entry.dirty = false;
      entry.sync = "saved";
      entry.syncError = undefined;
      entry.updated = Date.now();
      histories.delete(entry.id);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        expireSession();
      /* Keep the loaded view; the server still checks the base version on save. */
    }
  }

  async function prepareOwnedEntry(
    entry: LocalEntry,
    account: string,
    refreshLatest: boolean,
  ) {
    const cloud = entry.cloud;
    const credential = token.value;
    if (!cloud || !credential) return;
    let records: PendingWrite[] = [];
    try {
      records = (await loadPending(account))
        .filter((record) => record.documentId === cloud.id)
        .sort(
          (left, right) =>
            right.queuedAt - left.queuedAt ||
            right.operationId.localeCompare(left.operationId),
        );
    } catch {
      /* Local storage unavailable; continue with the current entry. */
    }
    if (owner.value !== account || token.value !== credential) return;
    if (records.length) {
      reconciling.add(cloud.id);
      try {
        const api = assignmentApi(credential);
        for (const record of records) {
          if (owner.value !== account || token.value !== credential) return;
          await reconcileRecord(entry, account, credential, api, record);
        }
      } finally {
        reconciling.delete(cloud.id);
      }
    }
    if (owner.value !== account || token.value !== credential) return;
    if (entry.dirty || entry.pendingSave || entry.conflict) return;
    if (refreshLatest) await refreshEntryFromCloud(entry, account, credential);
    else void refreshEntryFromCloud(entry, account, credential);
  }

  function ensureEditLock(entry: LocalEntry): Promise<boolean> {
    if (!isCloudEntry(entry)) {
      editLocks.set(entry.id, "owned");
      return Promise.resolve(true);
    }
    const cloud = entry.cloud!;
    const documentId = cloud.id;
    if (heldEditLocks.has(documentId)) {
      editLocks.set(entry.id, "owned");
      return Promise.resolve(true);
    }
    const pending = acquiringLocks.get(documentId);
    if (pending) return pending;
    const locks = lockManager();
    const account = owner.value;
    if (!locks || !account) {
      editLocks.set(entry.id, "owned");
      return Promise.resolve(true);
    }
    const refreshLatest = editLocks.get(entry.id) === "locked";
    editLocks.set(entry.id, "checking");
    const task = (async () => {
      let mark!: (value: boolean) => void;
      const acquired = new Promise<boolean>((resolve) => {
        mark = resolve;
      });
      const request = locks
        .request(
          editLockName(account, documentId),
          { mode: "exclusive", ifAvailable: true },
          (lock) => {
            if (!lock) {
              mark(false);
              return Promise.resolve();
            }
            return new Promise<void>((resolve) => {
              heldEditLocks.set(documentId, resolve);
              mark(true);
            });
          },
        )
        .catch(() => {
          mark(false);
        });
      void request;
      const ok = await acquired;
      if (!ok) {
        if (owner.value === account && editLocks.get(entry.id) === "checking")
          editLocks.set(entry.id, "locked");
        return false;
      }
      if (owner.value !== account) {
        releaseEditLock(documentId);
        if (editLocks.get(entry.id) === "checking") editLocks.delete(entry.id);
        return false;
      }
      try {
        const current =
          library.value.find((item) => item.id === entry.id) ?? entry;
        await prepareOwnedEntry(current, account, refreshLatest);
      } catch {
        /* Keep editing available; save still rechecks server authorization. */
      }
      const current =
        owner.value === account
          ? library.value.find((item) => item.id === entry.id)
          : undefined;
      if (!current || !tabs.value.includes(entry.id)) {
        releaseEditLock(documentId);
        if (editLocks.get(entry.id) === "checking") editLocks.delete(entry.id);
        return false;
      }
      editLocks.set(entry.id, "owned");
      return true;
    })();
    acquiringLocks.set(documentId, task);
    const done = () => {
      if (acquiringLocks.get(documentId) === task)
        acquiringLocks.delete(documentId);
    };
    void task.then(done, done);
    return task;
  }

  function retryEdit(entry: LocalEntry | undefined) {
    if (!entry || !isCloudEntry(entry)) return Promise.resolve(true);
    if (heldEditLocks.has(entry.cloud!.id)) {
      editLocks.set(entry.id, "owned");
      return Promise.resolve(true);
    }
    return ensureEditLock(entry);
  }

  async function establish(
    credential: string,
    expectedId?: string,
    remember = false,
  ) {
    const api = assignmentApi(credential);
    const [me, remote] = await Promise.all([
      api.myIdentity(),
      readCloudTasks(credential),
    ]);
    if (expectedId !== undefined && me.id !== expectedId)
      throw new Error("设备会话身份不一致，请重新微信登录");
    const resuming =
      owner.value === me.id &&
      (sessionExpired.value || token.value === credential);
    const preserve = resuming
      ? library.value.filter(
          (entry) =>
            entry.cloud &&
            (entry.dirty ||
              entry.pendingSave ||
              entry.sync === "saving" ||
              entry.sync === "error" ||
              entry.sync === "offline"),
        )
      : [];
    const previousActive = resuming ? activeId.value : null;
    const cloudEntries = await loadCloudEntries(credential, preserve);
    const assignmentEntries = resuming
      ? library.value.filter((entry) => entry.assignment)
      : await loadAssignmentBuffer(me.id);
    clearTimers();
    clearTrialDocument();
    releaseAllEditLocks();
    editLocks.clear();
    owner.value = me.id;
    recentOpened.value = readRecentOpened(me.id);
    identity.value = me;
    token.value = credential;
    sessionExpired.value = false;
    restoreFailed.value = false;
    library.value = [...cloudEntries, ...assignmentEntries];
    tabs.value = [];
    activeId.value = null;
    histories.clear();
    recordingFailures.clear();
    applyCloudTasks(remote);
    await reconcilePending(me.id, credential);
    for (const entry of library.value) {
      if (
        entry.cloud &&
        entry.dirty &&
        !entry.pendingSave &&
        !entry.conflict &&
        entry.sync !== "error" &&
        entry.sync !== "offline"
      )
        scheduleCloudSave(entry);
    }
    if (
      previousActive &&
      library.value.some((entry) => entry.id === previousActive)
    )
      open(previousActive);
    if (remember) await saveSessionToken(credential);
  }

  function connect(credential: string, expectedId?: string, remember = false) {
    return run(async () => {
      try {
        await establish(credential, expectedId, remember);
      } catch (failure) {
        if (remember && failure instanceof ApiError && failure.status === 401)
          await clearSessionToken();
        throw failure;
      }
    });
  }

  function signInDemo(credential?: string) {
    if (!demoEnabled) return Promise.resolve();
    return connect(credential ?? "demo-student");
  }

  function signInDevice(
    session: Pick<ApiResult<"wechatLogin">, "id" | "token">,
  ) {
    return connect(session.token, session.id, true);
  }

  async function restore() {
    const saved = await loadSessionToken();
    if (!saved) {
      initialized.value = true;
      return;
    }
    try {
      await establish(saved, undefined, true);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        await clearSessionToken();
        token.value = "";
        owner.value = "";
        identity.value = null;
      } else restoreFailed.value = true;
      error(failure);
    } finally {
      initialized.value = true;
    }
  }

  function retryRestore() {
    restoreFailed.value = false;
    return restore();
  }

  async function leaveSession() {
    clearTimers();
    supersededPending.clear();
    inflight.clear();
    releaseAllEditLocks();
    editLocks.clear();
    token.value = "";
    owner.value = "";
    identity.value = null;
    sessionExpired.value = false;
    restoreFailed.value = false;
    assignments.value = [];
    cloudTasks.value = [];
    pendingInvites.value = [];
    recentOpened.value = [];
    library.value = [];
    tabs.value = [];
    activeId.value = null;
    histories.clear();
    recordingFailures.clear();
    clearTrialDocument();
    await clearSessionToken();
  }

  function signOut(discard = false) {
    return run(async () => {
      if (!discard && hasUnsavedChanges.value) return false;
      const account = owner.value;
      const credential = token.value;
      const remote = credential ? assignmentApi(credential) : undefined;
      if (discard && account)
        await clearPending(account, windowId).catch(() => undefined);
      await leaveSession();
      if (remote) {
        try {
          await remote.logout();
        } catch (failure) {
          if (!(failure instanceof ApiError && failure.status === 401))
            notice.value = "已退出登录，服务端会话注销未确认。";
        }
      }
      return true;
    });
  }

  function discardWorkspace() {
    return (async () => {
      const account = owner.value;
      if (account) await clearPending(account, windowId).catch(() => undefined);
      await leaveSession();
    })();
  }

  function refresh() {
    if (!token.value) return Promise.resolve();
    return run(async () => {
      const credential = token.value;
      const startVersion = libraryMutationVersion;
      const remote = await readCloudTasks(credential);
      if (token.value !== credential) return;
      const preserve = library.value.filter(
        (entry) =>
          entry.cloud &&
          (entry.dirty ||
            entry.pendingSave ||
            entry.sync === "saving" ||
            entry.sync === "error" ||
            entry.sync === "offline"),
      );
      const cloudEntries = await loadCloudEntries(credential, preserve);
      if (token.value !== credential) return;
      const renamedEntries = cloudEntries.map((entry) => {
        const rename = localRenames.get(entry.cloud?.id ?? entry.id);
        if (!rename || rename.version <= startVersion) return entry;
        return {
          ...entry,
          title: rename.title,
          document: {
            ...entry.document,
            metadata: { ...entry.document.metadata, title: rename.title },
          },
          ...(entry.cloud
            ? {
                cloud: {
                  ...entry.cloud,
                  metadata: { ...entry.cloud.metadata, title: rename.title },
                },
              }
            : {}),
        };
      });
      for (const [id, rename] of localRenames)
        if (rename.version <= startVersion) localRenames.delete(id);
      const assignmentEntries = library.value.filter(
        (entry) => entry.assignment,
      );
      const trialEntries = library.value.filter((entry) => entry.sample);
      library.value = [
        ...renamedEntries,
        ...assignmentEntries,
        ...trialEntries,
      ];
      for (const id of [...tabs.value]) {
        if (!library.value.some((entry) => entry.id === id)) close(id);
      }
      applyCloudTasks(remote);
    });
  }

  function refreshTasks() {
    if (!token.value) return Promise.resolve();
    return run(async () => {
      const credential = token.value;
      const remote = await readCloudTasks(credential);
      if (token.value !== credential) return;
      applyCloudTasks(remote);
    });
  }

  async function createDocument(title: string, doc: ArgumentDocument) {
    if (!token.value) throw new Error("请先微信登录后再创建文书");
    const api = assignmentApi(token.value);
    const unique = uniqueTitle(
      title,
      library.value.filter((entry) => entry.cloud).map((entry) => entry.title),
    );
    const payload = withDocumentTitle(cloneDocument(doc), unique);
    let saved: ArgumentDocument;
    try {
      saved = await api.createDocument({
        operationId: crypto.randomUUID(),
        document: payload,
      });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        expireSession();
      throw failure;
    }
    let document = saved;
    let history: CloudRevision[] = [
      {
        id: saved.versionId,
        parent: null,
        author: owner.value,
        created: new Date().toISOString(),
      },
    ];
    try {
      const read = await api.document(saved.documentId);
      document = read.document;
      history = read.history.map((item) => ({ ...item }));
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        expireSession();
    }
    const entry = makeCloudEntry(
      {
        id: saved.documentId,
        head: saved.versionId,
        origin: null,
        metadata: saved.metadata,
      },
      document,
      history,
    );
    library.value.unshift(entry);
    return entry;
  }

  function openSample(sample: BuiltinSample) {
    let entry = library.value.find(({ id }) => id === sample.id);
    if (!entry) {
      const stored = readTrialDocument();
      entry = {
        ...sampleEntry(sample),
        document: stored ?? cloneSampleDocument(sample.document),
        trial: true,
        updated: Date.now(),
      };
      library.value.unshift(entry);
    }
    open(entry.id);
    return entry;
  }

  function resetTrial(sample: BuiltinSample) {
    clearTrialDocument();
    const entry = library.value.find(({ id }) => id === sample.id);
    if (entry) {
      entry.document = cloneSampleDocument(sample.document);
      entry.updated = Date.now();
      histories.delete(entry.id);
    }
    notice.value = "已重置体验案例";
  }

  type CopyOptions = {
    title?: string;
    includeAnnotations?: boolean;
    notation?: ArgumentDocument["notation"];
  };

  function copyEntry(
    entry: LocalEntry,
    options: CopyOptions = {},
    versionId?: string,
    openEntry = true,
  ) {
    return run(async () => {
      if (!token.value) throw new Error("请先微信登录");
      const api = assignmentApi(token.value);
      if (entry.cloud) {
        const sourceVersion = versionId ?? entry.cloud.head;
        const includeAnnotations = options.includeAnnotations !== false;
        const desired = uniqueTitle(
          options.title ?? entry.title,
          library.value.filter((item) => item.cloud).map((item) => item.title),
        );
        const copied = await api.copyDocument(entry.cloud.id, {
          version: sourceVersion,
          title: desired,
          includeAnnotations,
          ...(!includeAnnotations && options.notation
            ? { notation: options.notation }
            : {}),
        });
        const read = await api.document(copied.documentId);
        const newEntry = makeCloudEntry(
          {
            id: copied.documentId,
            head: copied.versionId,
            origin: { copy: entry.cloud.id, version: sourceVersion },
            metadata: copied.metadata,
          },
          read.document,
          read.history,
        );
        library.value.unshift(newEntry);
        if (openEntry) open(newEntry.id);
        notice.value = `已复制为《${newEntry.title}》`;
        return newEntry.title;
      }
      if (entry.assignment) {
        const version =
          versionId ?? entry.savedVersion ?? entry.document.versionId;
        const copied = await api.retainCopy(entry.assignment.id, { version });
        const read = await api.document(copied.documentId);
        const origin = {
          task: entry.assignment.taskId,
          assignment: entry.assignment.id,
          ...(entry.assignment.inviter
            ? { inviter: entry.assignment.inviter }
            : {}),
        };
        const newEntry = makeCloudEntry(
          {
            id: copied.documentId,
            head: copied.versionId,
            origin,
            metadata: copied.metadata,
          },
          read.document,
          read.history,
        );
        library.value.unshift(newEntry);
        if (openEntry) open(newEntry.id);
        notice.value = `已放入我的文书库：《${newEntry.title}》`;
        return newEntry.title;
      }
      throw new Error("该文书暂不支持复制");
    });
  }

  async function rename(entry: LocalEntry, title: string) {
    const nextTitle = title.trim();
    if (!entry.cloud || entry.assignment || entry.sample)
      throw new Error("该文书暂不支持重命名");
    if (!token.value) throw new Error("请先微信登录");
    try {
      const result = await assignmentApi(token.value).renameDocument(
        entry.cloud.id,
        { title: nextTitle },
      );
      const current =
        library.value.find(
          (item) => item.id === entry.id && item.cloud?.id === entry.cloud!.id,
        ) ?? entry;
      const updated: LocalEntry = {
        ...current,
        title: result.title,
        document: {
          ...current.document,
          metadata: { ...current.document.metadata, title: result.title },
        },
        cloud: {
          ...current.cloud!,
          metadata: { ...current.cloud!.metadata, title: result.title },
        },
        ...(current.pendingSave
          ? {
              pendingSave: {
                ...current.pendingSave,
                document: {
                  ...current.pendingSave.document,
                  metadata: {
                    ...current.pendingSave.document.metadata,
                    title: result.title,
                  },
                },
              },
            }
          : {}),
      };
      const nextLibrary = library.value.map((item) =>
        item.id === entry.id && item.cloud?.id === entry.cloud!.id
          ? updated
          : item,
      );
      if (!nextLibrary.some((item) => item === updated))
        nextLibrary.push(updated);
      libraryMutationVersion += 1;
      localRenames.set(entry.cloud.id, {
        title: result.title,
        version: libraryMutationVersion,
      });
      library.value = nextLibrary;
      notice.value = `已重命名为《${result.title}》`;
      return result.title;
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        expireSession();
      throw failure;
    }
  }

  function duplicate(
    entry: LocalEntry,
    options: CopyOptions = {},
    openEntry = true,
  ) {
    return copyEntry(entry, options, undefined, openEntry);
  }

  function copyVersion(entry: LocalEntry, versionId: string) {
    return copyEntry(entry, {}, versionId, true);
  }

  function remove(entry: LocalEntry) {
    if (entry.sample) {
      notice.value = "体验案例无法删除";
      return Promise.resolve();
    }
    if (entry.assignment) {
      notice.value = "任务文书由任务管理，不能在个人文书中删除";
      return Promise.resolve();
    }
    if (!entry.cloud) {
      notice.value = "当前没有可删除的文书";
      return Promise.resolve();
    }
    return run(async () => {
      const account = owner.value;
      const pendingOperation = entry.pendingSave?.operationId;
      await assignmentApi(token.value).deleteDocument(entry.cloud!.id);
      releaseEntryEdit(entry);
      if (pendingOperation)
        await deletePending(account, entry.cloud!.id, pendingOperation).catch(
          () => undefined,
        );
      await deletePending(account, entry.cloud!.id, undefined, windowId).catch(
        () => undefined,
      );
      await clearSuperseded(account, entry.cloud!.id);
      library.value = library.value.filter((item) => item.id !== entry.id);
      histories.delete(entry.id);
      editLocks.delete(entry.id);
      close(entry.id);
      notice.value = `已删除《${entry.title}》`;
    });
  }

  function saveCurrent(entry: LocalEntry | undefined = active.value) {
    if (!entry) return Promise.resolve(false);
    if (entry.sample) {
      notice.value = "请先微信登录并创建正式文书，再保存版本";
      return Promise.resolve(false);
    }
    if (isCloudEntry(entry) && editLocks.get(entry.id) !== "owned")
      return Promise.resolve(false);
    if (entry.assignment) {
      if (entry.pendingSave || entry.dirty) {
        return sync(entry).then(() => Boolean(token.value));
      }
      notice.value = "当前内容已是已保存版本";
      return Promise.resolve(true);
    }
    if (entry.cloud) {
      if (entry.conflict) {
        notice.value = "请先载入最新版本";
        return Promise.resolve(false);
      }
      return run(async () => {
        if (!entry.dirty && !entry.pendingSave && entry.sync === "saved") {
          notice.value = "当前内容已是已保存版本";
          return false;
        }
        try {
          await flushCloudEntry(entry);
          if (entry.sync === "error") {
            notice.value = entry.syncError ?? "保存失败 · 重试";
            return false;
          }
          notice.value = "已保存当前版本";
          return true;
        } catch (failure) {
          if (failure instanceof ApiError && failure.status === 401)
            expireSession();
          error(failure);
          return false;
        }
      });
    }
    notice.value = "当前没有可保存的正式文书";
    return Promise.resolve(false);
  }

  async function storeRemote(
    entry: LocalEntry,
    target?: ArgumentDocument,
  ): Promise<string> {
    if (!entry.assignment || !token.value)
      throw new Error("请登录后保存任务文书");
    if (entry.conflict) throw new Error("请先载入最新版本，再保存当前版本");
    const { id, assignment } = entry;
    const api = assignmentApi(token.value);
    for (;;) {
      const current = await changeAssignment(id, (stored) => {
        if (stored.conflict)
          throw new Error("请先载入最新版本，再保存当前版本");
        if (target) {
          if (stored.pendingSubmission)
            throw new SubmissionBlocked(
              "另一窗口有待确认的提交，请重新打开分派并核对回执",
            );
          if (!sameDocument(stored.document, target))
            throw new SubmissionBlocked(
              "另一窗口已修改分派，本次未提交。请重新打开分派核对",
            );
          if (
            stored.pendingSave &&
            !sameDocument(stored.pendingSave.document, target)
          )
            throw new SubmissionBlocked(
              "上次保存结果未确认，请先保存当前版本，再提交当前版本",
            );
        }
        if (!stored.dirty || stored.pendingSave) return stored;
        return {
          ...stored,
          pendingSave: {
            operationId: crypto.randomUUID(),
            document: stored.document,
          },
        };
      });
      const pending = current.pendingSave;
      if (!pending) return current.savedVersion ?? current.document.versionId;
      try {
        const remote = await api.save(assignment.id, pending);
        let savedHere = false;
        await changeAssignment(id, (stored) => {
          if (stored.pendingSave?.operationId !== pending.operationId)
            return stored;
          const dirty = !sameDocument(stored.document, pending.document);
          savedHere = true;
          return {
            ...stored,
            dirty,
            document: dirty
              ? { ...stored.document, versionId: remote.document.versionId }
              : remote.document,
            assignment: remote.assignment,
            savedVersion: remote.document.versionId,
            pendingSave: undefined,
            sync: dirty ? "saving" : "saved",
            syncError: undefined,
          };
        });
        if (savedHere)
          void recordSave(remote.assignment, remote.document.versionId);
        if (target) return remote.document.versionId;
      } catch (failure) {
        if (failure instanceof ApiError) {
          const conflict =
            failure.code === "VERSION_CONFLICT"
              ? (await api.open(assignment.id)).document
              : undefined;
          if (conflict || failure.code === "INVALID_REQUEST")
            await changeAssignment(id, (stored) =>
              stored.pendingSave?.operationId === pending.operationId
                ? {
                    ...stored,
                    pendingSave: undefined,
                    sync: "error",
                    syncError: conflict ? "云端已有较新版本" : failure.message,
                    conflict,
                  }
                : stored,
            );
        }
        throw failure;
      }
    }
  }

  function sync(entry: LocalEntry) {
    return run(async () => {
      if (!token.value) throw new Error("请登录后保存任务文书");
      entry.sync = "saving";
      entry.syncError = undefined;
      try {
        const saved = await storeRemote(entry);
        entry.sync = "saved";
        notice.value = "已保存当前版本";
        return saved;
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 401) {
          entry.sync = "error";
          entry.syncError = "登录已失效";
        } else if (isNetworkFailure(failure)) {
          entry.sync = "offline";
          entry.syncError = "网络不可用，修改尚未保存";
        } else {
          entry.sync = "error";
          entry.syncError = messageFor(failure);
        }
        throw failure;
      }
    });
  }

  function assignmentTitle(doc: LocalEntry["document"]) {
    const title = documentTitle(doc);
    return title === "未命名文书"
      ? String(
          doc.metadata.cause ||
            doc.metadata.kind ||
            doc.metadata.caseNumber ||
            "任务文书",
        )
      : title;
  }
  function reloadAssignment(entry: LocalEntry) {
    return run(async () => {
      if (!entry.assignment || !token.value) return;
      const workspace = await assignmentApi(token.value).open(
        entry.assignment.id,
      );
      await writeAssignment(entry.id, (stored) => ({
        ...(stored ?? {
          id: entry.id,
          title: assignmentTitle(workspace.document),
          updated: Date.now(),
          document: workspace.document,
        }),
        document: workspace.document,
        assignment: workspace.assignment,
        savedVersion: workspace.document.versionId,
        dirty: false,
        pendingSave: undefined,
        pendingSubmission: undefined,
        conflict: undefined,
        sync: "saved",
        syncError: undefined,
        updated: Date.now(),
      }));
      const current =
        library.value.find((item) => item.id === entry.id) ?? entry;
      current.document = workspace.document;
      current.assignment = workspace.assignment;
      current.savedVersion = workspace.document.versionId;
      current.dirty = false;
      current.pendingSave = undefined;
      current.pendingSubmission = undefined;
      current.conflict = undefined;
      current.sync = "saved";
      current.syncError = undefined;
      current.updated = Date.now();
      histories.delete(entry.id);
      notice.value = "已载入最新版本";
    });
  }

  function reloadCloud(entry: LocalEntry) {
    return run(async () => {
      if (!entry.cloud || !token.value) return;
      const account = owner.value;
      const api = assignmentApi(token.value);
      const pendingOperation = entry.pendingSave?.operationId;
      const fresh = await api.document(entry.cloud.id);
      applyCloudMeta(entry, fresh);
      entry.document = fresh.document;
      entry.title = documentTitle(fresh.document, fresh.document.metadata);
      entry.savedVersion = fresh.document.versionId;
      entry.dirty = false;
      entry.pendingSave = undefined;
      entry.conflict = undefined;
      entry.sync = "saved";
      entry.syncError = undefined;
      entry.updated = Date.now();
      histories.delete(entry.id);
      if (pendingOperation)
        await deletePending(account, entry.cloud.id, pendingOperation).catch(
          () => undefined,
        );
      await deletePending(account, entry.cloud.id, undefined, windowId).catch(
        () => undefined,
      );
      await clearSuperseded(account, entry.cloud.id);
      notice.value = "已载入最新版本";
    });
  }

  function openAssignment(assignment: Assignment) {
    return run(async () => {
      if (!token.value) {
        sessionExpired.value = true;
        notice.value = "请先微信登录后再打开任务文书";
        return;
      }
      const id = `assignment-${assignment.id}`;
      const before = await readLibraryEntry(owner.value, id);
      let workspace;
      try {
        workspace = await assignmentApi(token.value).open(assignment.id);
      } catch (failure) {
        if (
          failure instanceof ApiError &&
          [403, 404].includes(failure.status)
        ) {
          close(id);
          library.value = library.value.filter((entry) => entry.id !== id);
          assignments.value = assignments.value.filter(
            (entry) => entry.id !== assignment.id,
          );
          void deleteLibraryEntry(owner.value, id).catch(() => undefined);
        }
        throw failure;
      }
      await writeAssignment(id, (stored) => {
        if (
          stored &&
          stored.savedVersion !== before?.savedVersion &&
          stored.savedVersion !== workspace.document.versionId
        )
          return stored;
        const base = {
          id,
          updated: Date.now(),
          ...stored,
          title: assignmentTitle(workspace.document),
          assignment: workspace.assignment,
        };
        if (!stored?.dirty && !stored?.pendingSave) {
          return {
            ...base,
            document: workspace.document,
            savedVersion: workspace.document.versionId,
            conflict: undefined,
            sync: "saved" as const,
            syncError: undefined,
          };
        }
        return {
          ...base,
          document: stored.document,
          conflict:
            !stored.pendingSave &&
            stored.document.versionId !== workspace.document.versionId
              ? workspace.document
              : stored.conflict,
        };
      });
      open(id);
    });
  }

  function recordSave(assignment: Assignment, version?: string) {
    if (
      assignment.role !== "annotator" ||
      !cloudTasks.value.some((t) => t.id === assignment.taskId && t.teaching) ||
      !token.value
    )
      return;
    const account = owner.value;
    const credential = token.value;
    const isCurrent = () =>
      owner.value === account && token.value === credential;
    return recordCheckpoint(
      assignmentApi(credential),
      account,
      assignment.id,
      isCurrent,
      version,
    )
      .then(() => {
        if (isCurrent()) recordingFailures.delete(assignment.id);
      })
      .catch((failure: unknown) => {
        if (!isCurrent()) return;
        recordingFailures.set(
          assignment.id,
          failure instanceof ApiError && failure.status === 409
            ? "录制序号与已有记录冲突，文书保存结果不受影响"
            : "录制未确认，文书保存结果不受影响",
        );
      });
  }

  function submit(entry: LocalEntry) {
    return run(async () => {
      if (!entry.assignment || !token.value)
        throw new Error("请登录后提交任务文书");
      const { id, assignment } = entry;
      const retry = entry.pendingSubmission?.operationId;
      let pending: LocalEntry["pendingSubmission"];
      if (retry) {
        const current = await changeAssignment(id, (stored) => stored);
        pending = current.pendingSubmission;
        if (!pending || pending.operationId !== retry) {
          notice.value = "原提交已在另一窗口处理，请查看当前状态";
          return;
        }
      } else {
        const target = JSON.parse(
          JSON.stringify(entry.document),
        ) as ArgumentDocument;
        const versionId = await storeRemote(entry, target);
        const request = { operationId: crypto.randomUUID(), versionId };
        await changeAssignment(id, (stored) => {
          if (
            stored.pendingSubmission ||
            stored.conflict ||
            stored.savedVersion !== versionId
          )
            throw new SubmissionBlocked(
              "分派状态已变化，本次未提交。请重新打开分派核对",
            );
          return { ...stored, pendingSubmission: request };
        });
        pending = request;
      }
      const { operationId } = pending;
      const api = assignmentApi(token.value);
      let receipt;
      try {
        receipt = await api.submit(assignment.id, pending);
      } catch (failure) {
        if (
          failure instanceof ApiError &&
          isDefiniteSubmissionRejection(failure)
        ) {
          await changeAssignment(id, (stored) =>
            stored.pendingSubmission?.operationId === operationId
              ? {
                  ...stored,
                  pendingSubmission: undefined,
                  assignment:
                    failure.code === "CLOSED"
                      ? { ...assignment, ...stored.assignment, closed: true }
                      : stored.assignment,
                }
              : stored,
          );
          try {
            const latest = await api.open(assignment.id);
            await changeAssignment(id, (stored) => ({
              ...stored,
              assignment: latest.assignment,
            }));
          } catch (refreshFailure) {
            if (
              refreshFailure instanceof ApiError &&
              refreshFailure.status === 401
            )
              throw new ApiError(refreshFailure.code, 401, { cause: failure });
          }
        }
        throw failure;
      }
      await changeAssignment(id, (stored) =>
        stored.pendingSubmission?.operationId === operationId
          ? { ...stored, pendingSubmission: undefined, submission: receipt }
          : stored,
      );
      entry.submission = receipt;
      notice.value = "已提交当前版本";
    });
  }

  function restoreCloudVersion(entry: LocalEntry, document: ArgumentDocument) {
    return run(async () => {
      if (!entry.cloud || !token.value) return;
      if (isCloudEntry(entry) && editLocks.get(entry.id) !== "owned") return;
      clearSaveTimer(entry.id);
      const pending = inflight.get(entry.id);
      if (pending) {
        try {
          await pending;
        } catch {
          // The previous save failed; continue with the current cloud head.
        }
      }
      if (!entry.cloud || !token.value) return;
      const api = assignmentApi(token.value);
      const pendingOperation = entry.pendingSave?.operationId;
      const target = {
        ...cloneDocument(document),
        documentId: entry.cloud.id,
        versionId: entry.cloud.head,
        metadata: { ...document.metadata, title: entry.title },
      };
      entry.pendingSave = undefined;
      entry.conflict = undefined;
      entry.sync = "saving";
      entry.syncError = undefined;
      try {
        const saved = await api.saveDocument(entry.cloud.id, {
          operationId: crypto.randomUUID(),
          expectedHead: entry.cloud.head,
          document: target,
        });
        const now = Date.now();
        const nowText = new Date(now).toISOString();
        entry.cloud.history = [
          ...entry.cloud.history,
          {
            id: saved.versionId,
            parent: target.versionId,
            author: owner.value,
            created: nowText,
          },
        ];
        entry.cloud.head = saved.versionId;
        entry.cloud.updated = nowText;
        entry.document = saved;
        entry.savedVersion = saved.versionId;
        entry.dirty = false;
        entry.sync = "saved";
        entry.syncError = undefined;
        entry.updated = now;
        histories.delete(entry.id);
        const account = owner.value;
        if (pendingOperation)
          await deletePending(account, entry.cloud.id, pendingOperation).catch(
            () => undefined,
          );
        await deletePending(account, entry.cloud.id, undefined, windowId).catch(
          () => undefined,
        );
        await clearSuperseded(account, entry.cloud.id);
        notice.value = "已恢复为当前版本";
      } catch (failure) {
        entry.sync = "error";
        entry.syncError = messageFor(failure);
        throw failure;
      }
    });
  }

  function updateProfile(body: {
    displayName?: string;
    avatar?: string | null;
  }) {
    return run(async () => {
      if (!token.value) throw new Error("请先微信登录");
      const updated = await assignmentApi(token.value).updateProfile(body);
      identity.value = updated;
      notice.value = "已保存个人资料";
      return updated;
    });
  }

  function reportCloudError(failure: unknown) {
    if (failure instanceof ApiError && failure.status === 401) {
      expireSession();
      return;
    }
    error(failure);
  }

  let restoreTask: Promise<void> | null = null;
  function ensureRestored() {
    if (!restoreTask) {
      restoreTask = restore().finally(() => {
        restoreTask = null;
      });
    }
    return restoreTask;
  }

  if (
    typeof window !== "undefined" &&
    typeof window.addEventListener === "function"
  ) {
    window.addEventListener("online", () => {
      if (!token.value || !owner.value) return;
      const account = owner.value;
      const credential = token.value;
      void reconcilePending(account, credential)
        .then(() => {
          if (owner.value !== account || token.value !== credential) return;
          for (const entry of library.value) {
            if (
              entry.cloud &&
              entry.dirty &&
              !entry.pendingSave &&
              !entry.conflict &&
              entry.sync !== "error" &&
              entry.sync !== "offline"
            )
              scheduleCloudSave(entry);
          }
        })
        .catch(() => undefined);
    });
  }

  return {
    subscribe: scope.subscribe,
    getVersion: scope.getVersion,
    ensureRestored,
    library,
    token,
    owner,
    identity,
    sessionExpired,
    restoreFailed,
    tabs,
    activeId,
    assignments,
    cloudTasks,
    pendingInvites,
    recentOpened,
    active,
    history,
    saveStatus,
    recordingFailure,
    recordSave,
    notice,
    requestBusy,
    initialized,
    hasUnsavedChanges,
    refresh,
    refreshTasks,
    error,
    reportCloudError,
    open,
    close,
    editAccess,
    retryEdit,
    createDocument,
    duplicate,
    rename,
    copyVersion,
    openSample,
    resetTrial,
    remove,
    saveCurrent,
    edit,
    travel,
    signInDemo,
    signInDevice,
    restore,
    retryRestore,
    signOut,
    discardWorkspace,
    openAssignment,
    reloadAssignment,
    reloadCloud,
    sync,
    submit,
    restoreCloudVersion,
    updateProfile,
  };
}
