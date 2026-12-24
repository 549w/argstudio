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
  deleteLibraryEntry,
  loadLibrary,
  persistEntry,
  preserveAssignmentDraft,
  readLibraryEntry,
  sameDocument,
  updateAssignmentEntry,
  localCopy,
  uniqueTitle,
  type LocalEntry,
  type TaskOrigin,
} from "./library";
import type { Assignment } from "./taskParticipation";
import { recordCheckpoint } from "./cloudRecording";
import { sampleEntry, type BuiltinSample } from "./samples";
import {
  clearSessionToken,
  loadSessionToken,
  saveSessionToken,
} from "./sessionStore";

type HistoryEntry = {
  document: ArgumentDocument;
  label: string;
  token: string;
};
type History = { undo: HistoryEntry[]; redo: HistoryEntry[] };

class SubmissionBlocked extends Error {}

export function useWorkbench() {
  const library = ref<LocalEntry[]>([]);
  const owner = ref("local");
  const token = ref("");
  const tabs = ref<string[]>([]);
  const activeId = ref<string | null>(null);
  const assignments = ref<Assignment[]>([]);
  const cloudTasks = ref<ApiResult<"myTasks">>([]);
  const histories = reactive(new Map<string, History>());
  const notice = ref("");
  const localStatus = ref("");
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
  let pendingWrite = Promise.resolve();
  const edits = new WeakMap<LocalEntry, number>();

  function error(error: unknown) {
    notice.value =
      error instanceof TypeError ||
      (error instanceof Error && error.name === "TimeoutError")
        ? "无法连接服务，请检查网络并重试"
        : error instanceof Error
          ? error.message
          : "操作失败，请稍后重试";
  }

  function queueWrite<T>(account: string, writeEntry: () => Promise<T>) {
    const write = pendingWrite.then(writeEntry);
    pendingWrite = write.then(
      () => undefined,
      () => undefined,
    );
    localStatus.value = "正在本机保存";
    void write.then(
      () => {
        if (owner.value === account) localStatus.value = "已保存到本机";
      },
      (failure) => {
        if (owner.value !== account) return;
        localStatus.value =
          failure instanceof SubmissionBlocked
            ? "请核对分派状态"
            : "本机保存失败";
        error(failure);
      },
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
    const account = owner.value;
    const snapshot = JSON.parse(JSON.stringify(entry)) as LocalEntry;
    return queueWrite(account, async () => {
      // Previous saves in this window may have advanced the persisted revision.
      snapshot.storageRevision = entry.storageRevision;
      const result = await persistEntry(account, snapshot);
      entry.storageRevision = result.entry.storageRevision;
      if (account !== owner.value) return;
      if (entry.assignment) applyAssignment(entry, result.entry, true);
      if (result.archived) {
        library.value.unshift(result.archived);
        notice.value = "同一文书在另一窗口有修改，已保留本机冲突副本";
      }
      if (result.savedFork)
        notice.value = "已保留另一窗口的分派草稿，可在本机草稿中找回";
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

  function setWorkspace(nextOwner: string, entries: LocalEntry[]) {
    library.value = entries;
    owner.value = nextOwner;
    tabs.value = [];
    activeId.value = null;
    histories.clear();
    recordingFailures.clear();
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
    const allowed = new Set(assignments.value.map(({ id }) => id));
    library.value.push(
      ...stored.filter(
        ({ id, assignment }) =>
          !known.has(id) && (!assignment || allowed.has(assignment.id)),
      ),
    );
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

  function add(
    title: string,
    doc: ArgumentDocument,
    origin?: TaskOrigin,
    openEntry = true,
  ) {
    const id = doc.documentId;
    const now = Date.now();
    const actualTitle = uniqueTitle(
      title,
      library.value.map((entry) => entry.title),
    );
    library.value.unshift({
      id,
      title: actualTitle,
      document: doc,
      origin,
      updated: now,
      checkpoints: [{ time: now, document: doc, tags: ["initial"] }],
    });
    if (openEntry) open(id);
    void persist(library.value[0]!).catch(() => undefined);
    return actualTitle;
  }

  function duplicate(
    entry: LocalEntry,
    title = entry.title + "（副本）",
    openEntry = true,
  ) {
    const assignment = entry.assignment;
    const origin = assignment
      ? {
          taskId: assignment.taskId,
          taskTitle: assignment.title,
          assignmentId: assignment.id,
          ...(assignment.inviter ? { inviter: assignment.inviter } : {}),
        }
      : entry.origin;
    return add(title, localCopy(entry.document), origin, openEntry);
  }

  function openSample(sample: BuiltinSample) {
    let entry = library.value.find(({ id }) => id === sample.id);
    if (!entry) {
      entry = sampleEntry(sample);
      library.value.unshift(entry);
    }
    open(entry.id);
    return entry;
  }

  function copySample(sample: BuiltinSample, openEntry = true) {
    const entry =
      library.value.find(({ id }) => id === sample.id) ?? sampleEntry(sample);
    return duplicate(entry, `${sample.title}（副本）`, openEntry);
  }

  function remove(entry: LocalEntry) {
    if (entry.sample) {
      notice.value = "示例文书为只读样例，不能删除";
      return Promise.resolve();
    }
    if (entry.assignment) {
      notice.value = "分派工作副本由任务管理，不能在个人文书中删除";
      return Promise.resolve();
    }
    const account = owner.value;
    const id = entry.id;
    return queueWrite(account, async () => {
      await deleteLibraryEntry(account, id);
      if (account !== owner.value) return;
      library.value = library.value.filter((item) => item.id !== id);
      histories.delete(id);
      close(id);
    }).catch(() => undefined);
  }

  const AUTO_VERSION_WINDOW = 60_000;

  function preserveForRevision(entry: LocalEntry) {
    if (entry.assignment) return false;
    entry.checkpoints ??= [];
    if (
      entry.checkpoints.some(
        ({ document }) => document.versionId === entry.document.versionId,
      )
    )
      return false;
    entry.checkpoints.unshift({
      time: Date.now(),
      document: entry.document,
      tags: ["auto"],
    });
    return true;
  }

  function rememberAutoVersion(entry: LocalEntry, allowCoalesce = true) {
    if (entry.assignment) return;
    entry.checkpoints ??= [];
    const now = Date.now();
    const head = entry.checkpoints[0];
    if (
      allowCoalesce &&
      head?.tags?.includes("auto") &&
      !head.tags.includes("manual") &&
      now - head.time < AUTO_VERSION_WINDOW
    ) {
      head.time = now;
      head.document = entry.document;
      return;
    }
    entry.checkpoints.unshift({
      time: now,
      document: entry.document,
      tags: ["auto"],
    });
  }

  function checkpoint(entry: LocalEntry) {
    if (entry.assignment || entry.sample) return;
    entry.checkpoints ??= [];
    const now = Date.now();
    const current = entry.checkpoints.find(
      ({ document }) => document.versionId === entry.document.versionId,
    );
    if (current) {
      current.time = now;
      current.tags = [...new Set([...(current.tags ?? []), "manual" as const])];
    } else {
      entry.checkpoints.unshift({
        time: now,
        document: entry.document,
        tags: ["manual"],
      });
    }
    void persist(entry).catch(() => undefined);
  }

  function change(entry: LocalEntry, doc: ArgumentDocument) {
    let preserved = false;
    if (
      doc.source.revisionId !== entry.document.source.revisionId ||
      doc.notation.version !== entry.document.notation.version
    )
      preserved = preserveForRevision(entry);
    entry.document = {
      ...doc,
      versionId: entry.assignment
        ? entry.document.versionId
        : crypto.randomUUID(),
    };
    if (entry.assignment) {
      entry.dirty = true;
      edits.set(entry, (edits.get(entry) ?? 0) + 1);
    } else {
      rememberAutoVersion(entry, !preserved);
    }
    entry.updated = Date.now();
    void persist(entry).catch(() => undefined);
  }

  function edit(doc: ArgumentDocument, label = "编辑文书") {
    const entry = active.value;
    if (!entry || entry.sample) return;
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
        if (failure.cause instanceof ApiError) {
          notice.value = failure.cause.message + "。" + failure.message;
          return;
        }
      }
      error(failure);
    } finally {
      requestBusy.value = false;
    }
  }

  async function readCloudTasks(credential: string) {
    const api = assignmentApi(credential);
    const [tasks, current] = await Promise.all([api.tasks(), api.list()]);
    return { tasks, current };
  }

  function applyCloudTasks({
    tasks,
    current,
  }: Awaited<ReturnType<typeof readCloudTasks>>) {
    assignments.value = current;
    cloudTasks.value = tasks;
    const byId = new Map(
      current.map((assignment) => [assignment.id, assignment]),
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

  let deviceSession = false;
  function connect(credential: string, expectedId?: string, remember = false) {
    return run(async () => {
      try {
        const api = assignmentApi(credential);
        const [identity, remote] = await Promise.all([
          api.myIdentity(),
          readCloudTasks(credential),
        ]);
        if (expectedId !== undefined && identity.id !== expectedId)
          throw new Error("设备会话身份不一致，请重新发起微信确认");
        await load(identity.id);
        applyCloudTasks(remote);
        deviceSession = expectedId !== undefined || remember;
        token.value = credential;
        if (remember) await saveSessionToken(credential);
      } catch (failure) {
        if (remember && failure instanceof ApiError && failure.status === 401)
          await clearSessionToken();
        throw failure;
      }
    });
  }

  function signInDemo(credential = "demo-student") {
    if (demoEnabled) return connect(credential);
  }

  function signInDevice(session: ApiResult<"wechatLogin">) {
    return connect(session.token, session.id, true);
  }

  async function restore() {
    const saved = await loadSessionToken();
    if (saved) {
      await connect(saved, undefined, true);
      if (token.value === saved) return;
      if (owner.value !== "local" || !initialized.value) await load("local");
      return;
    }
    await load("local");
  }

  async function leaveSession() {
    deviceSession = false;
    token.value = "";
    await clearSessionToken();
    assignments.value = [];
    cloudTasks.value = [];
    try {
      await load("local");
    } catch (failure) {
      setWorkspace("local", []);
      throw failure;
    }
  }

  function signOut() {
    return run(async () => {
      const remote = deviceSession ? assignmentApi(token.value) : undefined;
      try {
        await leaveSession();
      } finally {
        if (remote) {
          try {
            await remote.logout();
          } catch (failure) {
            if (!(failure instanceof ApiError && failure.status === 401))
              notice.value = "已退出本机，服务端会话注销未确认。";
          }
        }
      }
    });
  }

  function refresh() {
    if (!token.value) return;
    return run(async () => {
      applyCloudTasks(await readCloudTasks(token.value));
    });
  }

  function openAssignment(assignment: Assignment) {
    return run(async () => {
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
        }
        throw failure;
      }
      await writeAssignment(id, (stored) => {
        // A delayed GET must not replace a version confirmed while it was in flight.
        if (
          stored &&
          stored.savedVersion !== before?.savedVersion &&
          stored.savedVersion !== workspace.document.versionId
        )
          return stored;
        const next = {
          id,
          title: workspace.assignment.title,
          updated: Date.now(),
          ...stored,
          assignment: workspace.assignment,
        };
        if (!stored?.dirty && !stored?.pendingSave && !stored?.conflict)
          return {
            ...next,
            document: workspace.document,
            savedVersion: workspace.document.versionId,
            conflict: undefined,
          };
        return {
          ...stored,
          assignment: workspace.assignment,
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

  async function storeRemote(
    entry: LocalEntry,
    target?: ArgumentDocument,
  ): Promise<string> {
    if (!entry.assignment || !token.value || entry.conflict)
      throw new Error("请登录并处理版本冲突，再同步");
    const { id, assignment } = entry;
    const api = assignmentApi(token.value);
    for (;;) {
      const current = await changeAssignment(id, (stored) => {
        if (stored.conflict) throw new Error("请先处理版本冲突，再同步");
        if (target) {
          if (stored.pendingSubmission)
            throw new SubmissionBlocked(
              "另一窗口有待确认的提交，请重新打开分派并核对回执",
            );
          if (!sameDocument(stored.document, target))
            throw new SubmissionBlocked(
              "另一窗口已修改分派，本次未提交。请重新打开分派并核对本机草稿",
            );
          if (
            stored.pendingSave &&
            !sameDocument(stored.pendingSave.document, target)
          )
            throw new SubmissionBlocked(
              "上次保存结果未确认，请先云端保存，再提交当前版本",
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
          };
        });
        if (savedHere)
          void recordSave(remote.assignment, remote.document.versionId);
        // A submission is bound to this save. Later edits stay dirty for the next save.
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
                ? { ...stored, pendingSave: undefined, conflict }
                : stored,
            );
        }
        throw failure;
      }
    }
  }

  function sync(entry: LocalEntry) {
    return run(async () => {
      const saved = await storeRemote(entry);
      notice.value = `云端已保存 ${saved}`;
    });
  }

  function submit(entry: LocalEntry) {
    return run(async () => {
      if (!entry.assignment || !token.value)
        throw new Error("请登录后提交云端分派");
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
      notice.value = `已提交 ${receipt.versionId}`;
    });
  }

  function resolveConflict(entry: LocalEntry) {
    return run(async () => {
      let draft: LocalEntry | undefined;
      await changeAssignment(entry.id, (stored) => {
        if (!stored.conflict || stored.pendingSave) return stored;
        draft = stored;
        return {
          ...stored,
          document: stored.conflict,
          savedVersion: stored.conflict.versionId,
          dirty: false,
          conflict: undefined,
          checkpoints: preserveAssignmentDraft(stored),
        };
      });
      if (draft) {
        duplicate(draft, draft.title + "（离线草稿）");
        histories.delete(entry.id);
        notice.value = "已保留离线副本，原分派已切换到云端版本";
      }
    });
  }

  function restoreAssignmentDraft(
    entry: LocalEntry,
    document: ArgumentDocument,
  ) {
    return run(async () => {
      const draft = JSON.parse(JSON.stringify(document)) as ArgumentDocument;
      await changeAssignment(entry.id, (stored) => ({
        ...stored,
        document: draft,
        dirty: true,
        updated: Date.now(),
        checkpoints: sameDocument(stored.document, draft)
          ? stored.checkpoints
          : preserveAssignmentDraft(stored),
      }));
      histories.delete(entry.id);
      notice.value = "已恢复为当前分派的本机草稿";
    });
  }

  return {
    library,
    token,
    owner,
    tabs,
    activeId,
    assignments,
    cloudTasks,
    active,
    history,
    localStatus,
    recordingFailure,
    recordSave,
    notice,
    requestBusy,
    initialized,
    load,
    refreshLocalLibrary,
    error,
    reportCloudError: (failure: unknown) =>
      run(async () => {
        throw failure;
      }),
    open,
    close,
    add,
    duplicate,
    openSample,
    copySample,
    remove,
    checkpoint,
    edit,
    travel,
    signInDemo,
    signInDevice,
    restore,
    signOut,
    refresh,
    openAssignment,
    sync,
    submit,
    resolveConflict,
    restoreAssignmentDraft,
  };
}
