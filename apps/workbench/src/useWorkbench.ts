import { computed, reactive, ref } from "vue";
import type { ArgumentDocument } from "@arg/annotation-engine";
import {
  ApiError,
  type ApiResult,
  assignmentApi,
  demoEnabled,
  isDefiniteSubmissionRejection,
} from "./api";
import {
  cloneDocument,
  documentTitle,
  isNetworkFailure,
  makeCloudEntry,
  sameDocumentContent,
  withDocumentTitle,
} from "./cloudDocuments";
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
} from "./library";
import type { Assignment } from "./taskParticipation";
import { recordCheckpoint } from "./cloudRecording";
import {
  cloneSampleDocument,
  sampleEntry,
  type BuiltinSample,
} from "./samples";
import {
  clearSessionToken,
  loadSessionToken,
  saveSessionToken,
} from "./sessionStore";
import {
  clearTrialDocument,
  isLegacyMigrated,
  markLegacyMigrated,
  readTrialDocument,
  writeTrialDocument,
} from "./trial";

type HistoryEntry = {
  document: ArgumentDocument;
  label: string;
  token: string;
};
type History = { undo: HistoryEntry[]; redo: HistoryEntry[] };

class SubmissionBlocked extends Error {}

const CLOUD_SAVE_DELAY = 1200;

export function useWorkbench() {
  const library = ref<LocalEntry[]>([]);
  const owner = ref("");
  const token = ref("");
  const sessionExpired = ref(false);
  const restoreFailed = ref(false);
  const tabs = ref<string[]>([]);
  const activeId = ref<string | null>(null);
  const assignments = ref<Assignment[]>([]);
  const cloudTasks = ref<ApiResult<"myTasks">>([]);
  const pendingInvites = ref<ApiResult<"pendingInvitations">>([]);
  const legacyEntries = ref<LocalEntry[]>([]);
  const histories = reactive(new Map<string, History>());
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
    if (entry.sample) return "体验模式 · 修改仅保留在当前会话";
    if (entry.sync === "saving") return "正在保存…";
    if (entry.sync === "offline") return "网络不可用 · 重试保存";
    if (entry.sync === "error") return "保存失败 · 重试";
    if (entry.dirty) return entry.cloud ? "正在保存…" : "有未保存的修改";
    if (entry.cloud || entry.savedVersion) return "已保存";
    return "";
  });
  let pendingWrite = Promise.resolve();
  const edits = new WeakMap<LocalEntry, number>();
  const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const inflight = new Map<string, Promise<void>>();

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

  function open(id: string) {
    if (!tabs.value.includes(id)) tabs.value.push(id);
    activeId.value = id;
  }

  function close(id: string) {
    const index = tabs.value.indexOf(id);
    if (index < 0) return;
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
      if (!token.value) {
        entry.sync = "error";
        entry.syncError = "请先微信登录";
        return;
      }
      void flushCloudEntry(entry).catch(() => undefined);
    }, CLOUD_SAVE_DELAY);
    saveTimers.set(entry.id, timer);
  }

  function performCloudSave(entry: LocalEntry) {
    return (async () => {
      const cloud = entry.cloud;
      if (!cloud) return;
      if (!token.value) {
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
          return;
        }
        request = {
          operationId: crypto.randomUUID(),
          expectedHead: cloud.head,
          document: {
            ...entry.document,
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
      const api = assignmentApi(token.value);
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
        entry.pendingSave = undefined;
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
        if (sameDocumentContent(entry.document, request.document)) {
          entry.document = saved;
          entry.title = documentTitle(saved, cloud.metadata);
          entry.dirty = false;
          entry.sync = "saved";
          entry.syncError = undefined;
          entry.updated = now;
        } else {
          entry.document = {
            ...entry.document,
            documentId: saved.documentId,
            versionId: head,
          };
          entry.sync = "saving";
          entry.dirty = true;
          entry.updated = now;
          scheduleCloudSave(entry);
        }
      } catch (failure) {
        if (failure instanceof ApiError) {
          if (failure.status === 401) {
            entry.sync = "error";
            entry.syncError = "登录已失效";
            expireSession();
            throw failure;
          }
          if (failure.code === "VERSION_CONFLICT") {
            entry.pendingSave = undefined;
            entry.sync = "error";
            entry.syncError = "云端已有较新版本，请刷新后重试";
            throw failure;
          }
          if (failure.status >= 400 && failure.status < 500) {
            entry.pendingSave = undefined;
            entry.sync = "error";
            entry.syncError = failure.message;
            throw failure;
          }
          entry.sync = "error";
          entry.syncError = failure.message;
          throw failure;
        }
        if (isNetworkFailure(failure)) {
          entry.sync = "offline";
          entry.syncError = "网络不可用，修改尚未保存";
          throw failure;
        }
        entry.sync = "error";
        entry.syncError = "保存失败，请重试";
        throw failure;
      }
    })();
  }

  function flushCloudEntry(entry: LocalEntry): Promise<void> {
    if (!entry.cloud) return Promise.resolve();
    clearSaveTimer(entry.id);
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
      entry.sync = "saving";
      entry.syncError = undefined;
      entry.pendingSave = undefined;
      entry.updated = Date.now();
      scheduleCloudSave(entry);
    }
  }

  function edit(doc: ArgumentDocument, label = "编辑文书") {
    const entry = active.value;
    if (!entry) return;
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

  async function scanLegacy(account: string) {
    if (!canUseLocalStore()) return [];
    const found: LocalEntry[] = [];
    const seen = new Set<string>();
    for (const candidate of ["local", account]) {
      try {
        const entries = await loadLibrary(candidate);
        for (const entry of entries) {
          if (entry.assignment || entry.sample) continue;
          const key = candidate + ":" + entry.id;
          if (seen.has(key)) continue;
          seen.add(key);
          found.push({ ...entry, legacy: true });
        }
      } catch {
        // Legacy storage may be unavailable; nothing to preserve here.
      }
    }
    return found.filter((entry) => !isLegacyMigrated(account, entry.id));
  }

  function clearTrial() {
    const trial = library.value.find((entry) => entry.sample);
    if (trial) {
      close(trial.id);
      library.value = library.value.filter((entry) => entry.id !== trial.id);
      histories.delete(trial.id);
    }
    clearTrialDocument();
  }

  async function establish(
    credential: string,
    expectedId?: string,
    remember = false,
  ) {
    const api = assignmentApi(credential);
    const [identity, remote] = await Promise.all([
      api.myIdentity(),
      readCloudTasks(credential),
    ]);
    if (expectedId !== undefined && identity.id !== expectedId)
      throw new Error("设备会话身份不一致，请重新发起微信确认");
    const resuming =
      owner.value === identity.id &&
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
      : await loadAssignmentBuffer(identity.id);
    const legacy = await scanLegacy(identity.id);
    clearTimers();
    clearTrialDocument();
    owner.value = identity.id;
    token.value = credential;
    sessionExpired.value = false;
    restoreFailed.value = false;
    library.value = [...cloudEntries, ...assignmentEntries];
    tabs.value = [];
    activeId.value = null;
    histories.clear();
    recordingFailures.clear();
    applyCloudTasks(remote);
    legacyEntries.value = legacy;
    for (const entry of library.value) {
      if (entry.cloud && entry.dirty) scheduleCloudSave(entry);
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

  function signInDemo(credential = "demo-student") {
    if (demoEnabled) return connect(credential);
    return Promise.resolve();
  }

  function signInDevice(session: ApiResult<"wechatLogin">) {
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
    inflight.clear();
    token.value = "";
    owner.value = "";
    sessionExpired.value = false;
    restoreFailed.value = false;
    assignments.value = [];
    cloudTasks.value = [];
    pendingInvites.value = [];
    library.value = [];
    tabs.value = [];
    activeId.value = null;
    histories.clear();
    recordingFailures.clear();
    legacyEntries.value = [];
    clearTrialDocument();
    await clearSessionToken();
  }

  function signOut() {
    return run(async () => {
      const pending = library.value.filter(
        (entry) => entry.cloud && entry.dirty,
      );
      for (const entry of pending) {
        try {
          await flushCloudEntry(entry);
        } catch {
          throw new Error("仍有未保存的修改，请成功保存后再退出");
        }
      }
      const credential = token.value;
      const remote = credential ? assignmentApi(credential) : undefined;
      await leaveSession();
      if (remote) {
        try {
          await remote.logout();
        } catch (failure) {
          if (!(failure instanceof ApiError && failure.status === 401))
            notice.value = "已退出登录，服务端会话注销未确认。";
        }
      }
    });
  }

  function discardWorkspace() {
    return leaveSession();
  }

  function refresh() {
    if (!token.value) return Promise.resolve();
    return run(async () => {
      const credential = token.value;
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
      const assignmentEntries = library.value.filter(
        (entry) => entry.assignment,
      );
      const trialEntries = library.value.filter((entry) => entry.sample);
      library.value = [...cloudEntries, ...assignmentEntries, ...trialEntries];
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
    if (!token.value) throw new Error("请先微信登录后再创建云端文书");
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

  function copySample(sample: BuiltinSample, openEntry = true) {
    return run(async () => {
      const entry = library.value.find(({ id }) => id === sample.id);
      const created = await createDocument(
        sample.title,
        cloneDocument(entry?.document ?? sample.document),
      );
      clearTrial();
      if (openEntry) open(created.id);
      notice.value = `已创建正式文书《${created.title}》`;
      return created.title;
    });
  }

  function copyEntry(
    entry: LocalEntry,
    title?: string,
    versionId?: string,
    openEntry = true,
  ) {
    return run(async () => {
      if (!token.value) throw new Error("请先微信登录");
      const api = assignmentApi(token.value);
      if (entry.cloud) {
        const sourceVersion = versionId ?? entry.cloud.head;
        let copied = await api.copyDocument(entry.cloud.id, {
          version: sourceVersion,
        });
        const desired = uniqueTitle(
          title ?? entry.title,
          library.value.filter((item) => item.cloud).map((item) => item.title),
        );
        if (documentTitle(copied, copied.metadata) !== desired) {
          copied = await api.saveDocument(copied.documentId, {
            operationId: crypto.randomUUID(),
            expectedHead: copied.versionId,
            document: withDocumentTitle(copied, desired),
          });
        }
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

  function duplicate(entry: LocalEntry, title?: string, openEntry = true) {
    return copyEntry(entry, title, undefined, openEntry);
  }

  function copyVersion(entry: LocalEntry, versionId: string) {
    return copyEntry(entry, undefined, versionId, true);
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
      notice.value = "当前没有可删除的云端文书";
      return Promise.resolve();
    }
    return run(async () => {
      await assignmentApi(token.value).deleteDocument(entry.cloud!.id);
      library.value = library.value.filter((item) => item.id !== entry.id);
      histories.delete(entry.id);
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
    if (entry.assignment) {
      if (entry.pendingSave || entry.dirty) {
        return sync(entry).then(() => Boolean(token.value));
      }
      notice.value = "当前内容已是已保存版本";
      return Promise.resolve(true);
    }
    if (entry.cloud) {
      if (entry.conflict) {
        notice.value = "请先载入云端最新版本";
        return Promise.resolve(false);
      }
      return run(async () => {
        if (!entry.dirty && !entry.pendingSave && entry.sync === "saved") {
          notice.value = "当前内容已是已保存版本";
          return false;
        }
        try {
          await flushCloudEntry(entry);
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
    if (entry.conflict) throw new Error("请先载入云端最新版本，再保存当前版本");
    const { id, assignment } = entry;
    const api = assignmentApi(token.value);
    for (;;) {
      const current = await changeAssignment(id, (stored) => {
        if (stored.conflict)
          throw new Error("请先载入云端最新版本，再保存当前版本");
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

  function reloadAssignment(entry: LocalEntry) {
    return run(async () => {
      if (!entry.assignment || !token.value) return;
      const workspace = await assignmentApi(token.value).open(
        entry.assignment.id,
      );
      await writeAssignment(entry.id, (stored) => ({
        ...(stored ?? {
          id: entry.id,
          title: workspace.assignment.title,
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
      notice.value = "已载入云端最新版本";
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
          title: workspace.assignment.title,
          updated: Date.now(),
          ...stored,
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
    if (assignment.role !== "student" || !token.value) return;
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
      const target = {
        ...cloneDocument(document),
        documentId: entry.cloud.id,
        versionId: entry.cloud.head,
        metadata: { ...document.metadata, title: entry.title },
      };
      entry.pendingSave = undefined;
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
        notice.value = "已恢复为当前版本";
      } catch (failure) {
        entry.sync = "error";
        entry.syncError = messageFor(failure);
        throw failure;
      }
    });
  }

  function migrateLegacy(entry: LocalEntry) {
    return run(async () => {
      const created = await createDocument(entry.title, entry.document);
      markLegacyMigrated(owner.value, entry.id);
      legacyEntries.value = legacyEntries.value.filter(
        (item) => item.id !== entry.id,
      );
      notice.value = `已将《${entry.title}》导入云端，旧版本地数据仍保留在本机`;
      return created;
    });
  }

  function reportCloudError(failure: unknown) {
    if (failure instanceof ApiError && failure.status === 401) {
      expireSession();
      return;
    }
    error(failure);
  }

  return {
    library,
    token,
    owner,
    sessionExpired,
    restoreFailed,
    tabs,
    activeId,
    assignments,
    cloudTasks,
    pendingInvites,
    legacyEntries,
    active,
    history,
    saveStatus,
    recordingFailure,
    recordSave,
    notice,
    requestBusy,
    initialized,
    refresh,
    refreshTasks,
    error,
    reportCloudError,
    open,
    close,
    createDocument,
    duplicate,
    copyVersion,
    copySample,
    openSample,
    resetTrial,
    migrateLegacy,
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
    sync,
    submit,
    restoreCloudVersion,
  };
}
