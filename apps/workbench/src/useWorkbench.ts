import { computed, reactive, ref } from "vue";
import type { ArgumentDocument } from "@arg/annotation-engine";
import {
  ApiError,
  assignmentApi,
  demoEnabled,
  isDefiniteSubmissionRejection,
} from "./api";
import {
  loadLibrary,
  persistEntry,
  localCopy,
  type LocalEntry,
  type TaskOrigin,
} from "./library";
import type { Assignment } from "./taskParticipation";

type History = { undo: ArgumentDocument[]; redo: ArgumentDocument[] };

export function useWorkbench() {
  const library = ref<LocalEntry[]>([]);
  const owner = ref("local");
  const token = ref("");
  const tabs = ref<string[]>([]);
  const activeId = ref<string | null>(null);
  const assignments = ref<Assignment[]>([]);
  const histories = reactive(new Map<string, History>());
  const notice = ref("");
  const localStatus = ref("");
  const requestBusy = ref(false);
  const initialized = ref(false);
  const active = computed(() =>
    library.value.find(({ id }) => id === activeId.value),
  );
  const history = computed(() =>
    activeId.value === null ? undefined : histories.get(activeId.value),
  );
  let pendingWrite = Promise.resolve();

  function error(error: unknown) {
    notice.value =
      error instanceof TypeError ||
      (error instanceof Error && error.name === "TimeoutError")
        ? "无法连接服务，请检查网络并重试"
        : error instanceof Error
          ? error.message
          : "操作失败，请稍后重试";
  }

  function persist(entry: LocalEntry) {
    const account = owner.value;
    const snapshot = JSON.parse(JSON.stringify(entry)) as LocalEntry;
    const write = pendingWrite.then(async () => {
      // Previous saves in this window may have advanced the persisted revision.
      snapshot.storageRevision = entry.storageRevision;
      const result = await persistEntry(account, snapshot);
      entry.storageRevision = result.entry.storageRevision;
      if (result.archived && account === owner.value) {
        library.value.unshift(result.archived);
        notice.value = "同一文书在另一窗口有修改，已保留本机冲突副本";
      }
    });
    pendingWrite = write.catch(() => undefined);
    localStatus.value = "正在本机保存";
    void write.then(
      () => {
        if (owner.value === account) localStatus.value = "已保存到本机";
      },
      (failure) => {
        if (owner.value !== account) return;
        localStatus.value = "本机保存失败";
        error(failure);
      },
    );
    return write;
  }

  function setWorkspace(nextOwner: string, entries: LocalEntry[]) {
    library.value = entries;
    owner.value = nextOwner;
    tabs.value = [];
    activeId.value = null;
    histories.clear();
    localStatus.value = "";
    initialized.value = true;
  }

  async function load(nextOwner: string) {
    await pendingWrite;
    setWorkspace(nextOwner, await loadLibrary(nextOwner));
  }

  async function refreshLocalLibrary() {
    const account = owner.value;
    await pendingWrite;
    const stored = await loadLibrary(account);
    if (account !== owner.value) return;
    const known = new Set(library.value.map(({ id }) => id));
    library.value.push(...stored.filter(({ id }) => !known.has(id)));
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

  function add(title: string, doc: ArgumentDocument, origin?: TaskOrigin) {
    const id = doc.documentId;
    library.value.unshift({
      id,
      title,
      document: doc,
      origin,
      updated: Date.now(),
    });
    open(id);
    void persist(library.value[0]!).catch(() => undefined);
  }

  function duplicate(entry: LocalEntry, title = entry.title + "（副本）") {
    const assignment = entry.assignment;
    const origin = assignment
      ? {
          taskId: assignment.taskId,
          taskTitle: assignment.title,
          assignmentId: assignment.id,
        }
      : entry.origin;
    add(title, localCopy(entry.document), origin);
  }

  function rememberCheckpoint(entry: LocalEntry) {
    if (entry.assignment) return false;
    entry.checkpoints ??= [];
    if (
      !entry.checkpoints.some(
        ({ document }) => document.versionId === entry.document.versionId,
      )
    ) {
      entry.checkpoints.unshift({ time: Date.now(), document: entry.document });
      return true;
    }
    return false;
  }

  function checkpoint(entry: LocalEntry) {
    if (rememberCheckpoint(entry)) void persist(entry).catch(() => undefined);
  }

  function change(entry: LocalEntry, doc: ArgumentDocument) {
    if (
      doc.source.revisionId !== entry.document.source.revisionId ||
      doc.notation.version !== entry.document.notation.version
    )
      rememberCheckpoint(entry);
    entry.document = {
      ...doc,
      versionId: entry.assignment
        ? entry.document.versionId
        : crypto.randomUUID(),
    };
    if (entry.assignment) entry.dirty = true;
    entry.updated = Date.now();
    void persist(entry).catch(() => undefined);
  }

  function edit(doc: ArgumentDocument) {
    const entry = active.value;
    if (!entry) return;
    if (!histories.has(entry.id))
      histories.set(entry.id, { undo: [], redo: [] });
    const stack = histories.get(entry.id)!;
    stack.undo.push(entry.document);
    if (stack.undo.length > 60) stack.undo.shift();
    stack.redo = [];
    change(entry, doc);
  }

  function travel(direction: "undo" | "redo") {
    const entry = active.value;
    const stack = history.value;
    if (!entry || !stack) return;
    const content = stack[direction].pop();
    if (!content) return;
    stack[direction === "undo" ? "redo" : "undo"].push(entry.document);
    change(entry, content);
  }

  async function run(action: () => Promise<void>) {
    if (requestBusy.value) return;
    requestBusy.value = true;
    notice.value = "";
    try {
      await action();
    } catch (failure) {
      if (
        token.value &&
        failure instanceof ApiError &&
        failure.status === 401
      ) {
        try {
          await leaveSession();
        } catch {
          notice.value = "会话已失效，本机工作区暂时无法读取";
          return;
        }
      }
      error(failure);
    } finally {
      requestBusy.value = false;
    }
  }

  function signInDemo() {
    if (!demoEnabled) return;
    return run(async () => {
      const credential = "demo-student";
      const remote = await assignmentApi(credential).list();
      await load(credential);
      assignments.value = remote;
      token.value = credential;
    });
  }

  async function leaveSession() {
    token.value = "";
    assignments.value = [];
    try {
      await load("local");
    } catch (failure) {
      setWorkspace("local", []);
      throw failure;
    }
  }

  function signOut() {
    return run(leaveSession);
  }

  function refresh() {
    if (!token.value) return;
    return run(async () => {
      assignments.value = await assignmentApi(token.value).list();
      for (const entry of library.value) {
        const latest = assignments.value.find(
          ({ id }) => id === entry.assignment?.id,
        );
        if (latest) entry.assignment = latest;
      }
    });
  }

  function openAssignment(assignment: Assignment) {
    return run(async () => {
      const workspace = await assignmentApi(token.value).open(assignment.id);
      const id = `assignment-${assignment.id}`;
      let entry = library.value.find((item) => item.id === id);
      if (!entry) {
        library.value.unshift({
          id,
          title: workspace.assignment.title,
          assignment: workspace.assignment,
          document: workspace.document,
          updated: Date.now(),
          savedVersion: workspace.document.versionId,
        });
        entry = library.value[0]!;
      } else {
        entry.assignment = workspace.assignment;
        if (!entry.dirty && !entry.pendingSave) {
          entry.document = workspace.document;
          entry.savedVersion = workspace.document.versionId;
          entry.conflict = undefined;
        } else if (
          entry.document.versionId !== workspace.document.versionId &&
          !entry.pendingSave
        ) {
          entry.conflict = workspace.document;
        }
      }
      open(id);
      await persist(entry);
    });
  }

  async function storeRemote(entry: LocalEntry) {
    if (!entry.assignment || !token.value || entry.conflict)
      throw new Error("请登录并处理版本冲突，再同步");
    while (entry.dirty || entry.pendingSave) {
      entry.pendingSave ??= {
        operationId: crypto.randomUUID(),
        document: JSON.parse(
          JSON.stringify(entry.document),
        ) as ArgumentDocument,
      };
      const pending = entry.pendingSave;
      await persist(entry);
      try {
        const remote = await assignmentApi(token.value).save(
          entry.assignment.id,
          pending,
        );
        entry.dirty =
          JSON.stringify(entry.document) !== JSON.stringify(pending.document);
        entry.document = entry.dirty
          ? { ...entry.document, versionId: remote.document.versionId }
          : remote.document;
        entry.assignment = remote.assignment;
        entry.savedVersion = remote.document.versionId;
        entry.pendingSave = undefined;
        await persist(entry);
      } catch (failure) {
        if (
          failure instanceof ApiError &&
          failure.code === "VERSION_CONFLICT"
        ) {
          const remote = await assignmentApi(token.value).open(
            entry.assignment.id,
          );
          entry.conflict = remote.document;
          entry.pendingSave = undefined;
          await persist(entry);
        }
        if (failure instanceof ApiError && failure.code === "INVALID_REQUEST") {
          entry.pendingSave = undefined;
          await persist(entry);
        }
        throw failure;
      }
    }
  }

  function sync(entry: LocalEntry) {
    return run(async () => {
      await storeRemote(entry);
      notice.value = `云端已保存 ${entry.savedVersion ?? ""}`;
    });
  }

  function submit(entry: LocalEntry) {
    return run(async () => {
      if (!entry.assignment || !token.value)
        throw new Error("请登录后提交云端分派");
      if (!entry.pendingSubmission) {
        await storeRemote(entry);
        entry.pendingSubmission = {
          operationId: crypto.randomUUID(),
          versionId: entry.savedVersion ?? entry.document.versionId,
        };
        await persist(entry);
      }
      const api = assignmentApi(token.value);
      const assignmentId = entry.assignment.id;
      try {
        entry.submission = await api.submit(
          assignmentId,
          entry.pendingSubmission,
        );
      } catch (failure) {
        if (isDefiniteSubmissionRejection(failure)) {
          entry.pendingSubmission = undefined;
          if (failure instanceof ApiError && failure.code === "CLOSED")
            entry.assignment = { ...entry.assignment, closed: true };
          await persist(entry);
          // Keep the local draft and the original rejection even if the refresh fails.
          const latest = await api.open(assignmentId).catch(() => undefined);
          if (latest) {
            entry.assignment = latest.assignment;
            await persist(entry);
          }
        }
        throw failure;
      }
      entry.pendingSubmission = undefined;
      await persist(entry);
      notice.value = `已提交 ${entry.submission.versionId}`;
    });
  }

  function resolveConflict(entry: LocalEntry) {
    if (!entry.conflict) return;
    const cloud = entry.conflict;
    duplicate(entry, entry.title + "（离线草稿）");
    entry.document = cloud;
    entry.savedVersion = cloud.versionId;
    entry.dirty = false;
    entry.conflict = undefined;
    entry.pendingSave = undefined;
    histories.delete(entry.id);
    void persist(entry).catch(() => undefined);
    notice.value = "已保留离线副本，原分派已切换到云端版本";
  }

  return {
    library,
    token,
    owner,
    tabs,
    activeId,
    assignments,
    active,
    history,
    localStatus,
    notice,
    requestBusy,
    initialized,
    load,
    refreshLocalLibrary,
    error,
    open,
    close,
    add,
    duplicate,
    checkpoint,
    edit,
    travel,
    signInDemo,
    signOut,
    refresh,
    openAssignment,
    sync,
    submit,
    resolveConflict,
  };
}
