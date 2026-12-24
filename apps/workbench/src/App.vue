<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  onMounted,
  onUnmounted,
  ref,
  watch,
} from "vue";
import {
  defaultNotation,
  diagnose,
  notationVersionLabel,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import AppIcon from "./AppIcon.vue";
import { demoEnabled, workbenchApi, type ApiResult } from "./api";
import {
  download,
  exportArchive,
  labor,
  readFile,
  textDocument,
  type ArchiveFormat,
} from "./files";
import { localCopy, uniqueTitle, type LocalEntry } from "./library";
import { versionTagLabels, type VersionTag } from "./versionHistory";
import {
  hashForRoute,
  parseRoute,
  type TaskView,
  type WorkbenchPage,
  type WorkbenchRoute,
} from "./routing";
import { useWorkbench } from "./useWorkbench";
import { exercisePolicy, recordExerciseEdit } from "./teachingReplay";
import WorkflowLab from "./WorkflowLab.vue";
import { groupParticipatingTasks } from "./taskParticipation";

const DocumentEditor = defineAsyncComponent(
  () => import("./DocumentEditor.vue"),
);
const CloudExports = defineAsyncComponent(() => import("./CloudExports.vue"));
const CloudReview = defineAsyncComponent(() => import("./CloudReview.vue"));
const CloudTeaching = defineAsyncComponent(() => import("./CloudTeaching.vue"));
const CloudResearchTask = defineAsyncComponent(
  () => import("./CloudResearchTask.vue"),
);
const CloudTaskManagement = defineAsyncComponent(
  () => import("./CloudTaskManagement.vue"),
);
const VersionHistory = defineAsyncComponent(
  () => import("./VersionHistory.vue"),
);
const CloudPersonalLibrary = defineAsyncComponent(
  () => import("./CloudPersonalLibrary.vue"),
);
const DeviceLogin = defineAsyncComponent(() => import("./DeviceLogin.vue"));

const workbench = useWorkbench();
const {
  active,
  activeId,
  assignments,
  cloudTasks,
  error,
  history,
  initialized,
  library,
  localStatus,
  recordingFailure,
  notice,
  requestBusy,
  tabs,
  token,
  owner,
} = workbench;
const page = ref<WorkbenchPage>("welcome");
const taskView = ref<TaskView>("assigned");
const fileInput = ref<HTMLInputElement>();
const dialog = ref<"paste" | "login" | "submit" | "device" | "archive" | null>(
  null,
);
const device = ref("");
const demoIdentity = ref("demo-student");
const cloudExportsOpen = ref(false);
const cloudReviewOpen = ref(false);
const versionHistoryOpen = ref(false);
const cloudNotifications = ref<ApiResult<"listNotifications">>([]);
type PreviewState = {
  document: ArgumentDocument;
  versionId: string;
  time: number;
  timeText?: string;
  tags: VersionTag[];
};
const preview = ref<PreviewState | null>(null);
const editingDocs = ref<Record<string, boolean>>({});
const noticeAction = ref<{
  text: string;
  label: string;
  run: () => void;
} | null>(null);
let noticeTimer: number | undefined;
const createNotationKey = ref("");
const importing = ref(false);
const archiveName = ref("ARG-文书成果");
const archiveFormats = ref<ArchiveFormat[]>(["json"]);
const archiveBusy = ref(false);
const archiveProgress = ref(0);
const title = ref("");
const paste = ref("");
const query = ref("");
const desktop = Boolean(window.argDesktop);
const readyForRouting = ref(false);
const storedSidebar = localStorage.getItem("arg.sidebar.collapsed");
const sidebarCollapsed = ref(
  storedSidebar === null ? window.innerWidth < 1080 : storedSidebar === "true",
);
const rowMenu = ref<{ id: string; x: number; y: number } | null>(null);
const detailId = ref<string | null>(null);
const deleteDocId = ref<string | null>(null);
const archiveIds = ref<string[]>([]);
const taskDraftDocument = ref("");
const assignedTasks = computed(() => {
  const participating = cloudTasks.value.filter((task) => task.participating);
  const ids = new Set(participating.map(({ id }) => id));
  return groupParticipatingTasks(
    assignments.value.filter(({ taskId }) => ids.has(taskId)),
    participating,
  );
});
const taskTitleCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const { title } of assignedTasks.value)
    counts.set(title, (counts.get(title) ?? 0) + 1);
  return counts;
});
const personalDocuments = computed(() =>
  library.value.filter((entry) => !entry.assignment),
);
const localDocs = computed(() =>
  personalDocuments.value.filter(
    (entry) =>
      !query.value ||
      entry.title.toLocaleLowerCase().includes(query.value.toLocaleLowerCase()),
  ),
);
const recent = computed(() =>
  [...library.value].sort((a, b) => b.updated - a.updated).slice(0, 5),
);
const pageTitle = computed(
  () =>
    ({
      welcome: "概览",
      library: "我的文书",
      tasks: "我的任务",
      notifications: "通知",
    })[page.value] ?? "工作台",
);
const rowMenuEntry = computed(() =>
  library.value.find(({ id }) => id === rowMenu.value?.id),
);
const detailEntry = computed(() =>
  library.value.find(({ id }) => id === detailId.value),
);
const deleteEntry = computed(() =>
  library.value.find(({ id }) => id === deleteDocId.value),
);
const archiveDocs = computed(() =>
  localDocs.value.filter(({ id }) => archiveIds.value.includes(id)),
);
const rowMenuStyle = computed(() => {
  const menu = rowMenu.value;
  if (!menu) return {};
  const width = 168;
  return {
    left: `${Math.min(Math.max(8, menu.x), Math.max(8, window.innerWidth - width - 8))}px`,
    top: `${Math.min(Math.max(8, menu.y), Math.max(8, window.innerHeight - 220))}px`,
    width: `${width}px`,
  };
});
const notationChoices = computed(() => {
  const list = [
    {
      id: "builtin:default",
      name: `内置规范 ${notationVersionLabel(defaultNotation.version)}`,
      notation: defaultNotation,
    },
  ];
  const seen = new Set([JSON.stringify(defaultNotation)]);
  for (const entry of library.value) {
    const notation = entry.document.notation;
    if (notation.version === defaultNotation.version) continue;
    const key = JSON.stringify(notation);
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({
      id: key,
      name: `规范 ${notationVersionLabel(notation.version)}`,
      notation,
    });
  }
  return list;
});
const practice = computed(() =>
  active.value
    ? exercisePolicy(owner.value, active.value.document.documentId)
    : undefined,
);
const navSection = computed<WorkbenchPage | null>(() => {
  if (active.value) return active.value.assignment ? "tasks" : "library";
  return page.value;
});
const notificationLabels: Record<string, string> = {
  invited: "任务邀请",
  assigned: "文书已分派",
  submitted: "有新提交",
  "review-ready": "待裁定",
  due: "临近截止",
  closed: "提交已关闭",
  aligned: "统一切割已确认",
  finalized: "已定稿",
  released: "反馈已发布",
  close: "提交已关闭",
  reopen: "提交已重新开放",
  reschedule: "截止时间已调整",
};

function notificationLabel(kind: string) {
  return notificationLabels[kind] ?? "任务通知";
}

function formatStamp(value: number | string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const now = new Date();
  const options: Intl.DateTimeFormatOptions = {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  };
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return date.toLocaleString("zh-CN", options);
}

function entryCreatedAt(entry: LocalEntry) {
  const times = (entry.checkpoints ?? []).map(({ time }) => time);
  return times.length ? Math.min(...times) : entry.updated;
}

function tabTooltip(id: string) {
  const entry = library.value.find((item) => item.id === id);
  if (!entry) return "";
  if (entry.assignment)
    return `${entry.title} · ${entry.assignment.title} · 分派 ${entry.assignment.id}`;
  if (entry.origin)
    return `${entry.title} · 来源任务 ${entry.origin.taskTitle}`;
  return entry.title;
}

function toggleSidebar() {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  localStorage.setItem("arg.sidebar.collapsed", String(sidebarCollapsed.value));
}

const previewTimeLabel = computed(() => {
  const current = preview.value;
  if (!current) return "";
  const date = current.timeText
    ? new Date(current.timeText)
    : new Date(current.time);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
});
const canSaveVersion = computed(() => {
  const entry = active.value;
  if (!entry || preview.value) return false;
  if (!entry.assignment) return true;
  return Boolean(
    token.value && entry.assignment.actions?.save && !entry.conflict,
  );
});

function currentRoute(): WorkbenchRoute {
  if (activeId.value) return { name: "document", id: activeId.value };
  if (page.value === "tasks") return { name: "tasks", view: taskView.value };
  return { name: page.value };
}

function writeRoute(route: WorkbenchRoute, replace = false) {
  const hash = hashForRoute(route);
  if (location.hash === hash || (location.hash === "" && hash === "#/")) return;
  if (replace) window.history.replaceState(null, "", hash);
  else location.hash = hash;
}

function hashIsCurrent(hash: string) {
  const route = currentRoute();
  if (route.name === "welcome") return hash === "" || hash === "#/";
  return hash === hashForRoute(route);
}

function applyRoute(hash: string) {
  const route = parseRoute(hash);
  if (route.name === "document") {
    const entry = library.value.find(({ id }) => id === route.id);
    if (entry) {
      if (activeId.value !== entry.id) workbench.open(entry.id);
      return;
    }
    notice.value = "未找到该文书，可能已被移除或尚未在本机打开。";
    activeId.value = null;
    page.value = "welcome";
    window.history.replaceState(null, "", hashForRoute({ name: "welcome" }));
    return;
  }
  activeId.value = null;
  page.value = route.name;
  if (route.name === "tasks") {
    if (route.view === "local" && !demoEnabled) {
      taskView.value = "assigned";
      writeRoute({ name: "tasks", view: "assigned" }, true);
    } else {
      taskView.value = route.view;
    }
    if (token.value) void workbench.refresh();
  } else if (route.name === "notifications") {
    if (token.value) void refreshNotifications();
  } else if (route.name === "library" || route.name === "welcome") {
    void workbench.refreshLocalLibrary().catch(error);
  }
}

function onHashChange() {
  if (!readyForRouting.value || hashIsCurrent(location.hash)) return;
  applyRoute(location.hash);
}

function go(next: WorkbenchPage) {
  activeId.value = null;
  page.value = next;
  writeRoute(
    next === "tasks" ? { name: "tasks", view: taskView.value } : { name: next },
  );
  if (next === "tasks" && token.value) void workbench.refresh();
  if (next === "notifications" && token.value) void refreshNotifications();
  if (next === "library" || next === "welcome")
    void workbench.refreshLocalLibrary().catch(error);
}

function goTasks() {
  taskView.value = "assigned";
  go("tasks");
}

function selectTaskView(next: TaskView) {
  taskView.value = next;
  if (!activeId.value && page.value === "tasks")
    writeRoute({ name: "tasks", view: next }, true);
}

watch(owner, () => {
  cloudExportsOpen.value = cloudReviewOpen.value = false;
  versionHistoryOpen.value = false;
  preview.value = null;
  editingDocs.value = {};
  cloudNotifications.value = [];
  taskView.value = "assigned";
});

watch(activeId, (id) => {
  cloudReviewOpen.value = versionHistoryOpen.value = false;
  preview.value = null;
  if (!readyForRouting.value) return;
  if (id) writeRoute({ name: "document", id });
  else writeRoute(currentRoute(), true);
});

async function refreshNotifications() {
  const session = token.value;
  try {
    const rows = await workbenchApi(session).notifications();
    if (session === token.value) cloudNotifications.value = rows;
  } catch (failure) {
    if (session === token.value) void workbench.reportCloudError(failure);
  }
}

async function openNotification(id: string) {
  const session = token.value;
  try {
    const notice = await workbenchApi(session).notification(id);
    if (session !== token.value) return;
    if (!notice.read) {
      cloudNotifications.value = cloudNotifications.value.map((item) =>
        item.id === id ? { ...item, read: true } : item,
      );
      void workbenchApi(session)
        .markNotificationRead(id)
        .catch(() => undefined);
    }
    await workbench.refresh();
    if (session !== token.value) return;
    const assignment = assignments.value.find(
      ({ id }) => id === notice.assignmentId,
    );
    if (assignment) await workbench.openAssignment(assignment);
    else if (notice.invitationId) go("tasks");
    else go("tasks");
  } catch (failure) {
    if (session !== token.value) return;
    cloudNotifications.value = cloudNotifications.value.filter(
      (item) => item.id !== id,
    );
    void workbench.reportCloudError(failure);
  }
}

function openRecent(entry: LocalEntry) {
  if (entry.assignment && token.value && navigator.onLine) {
    void workbench.openAssignment(entry.assignment);
    return;
  }
  workbench.open(entry.id);
}

function sample() {
  workbench.add("劳务合同纠纷案", localCopy(labor));
}

async function imports(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  if (!files.length) return;
  input.value = "";
  importing.value = true;
  let count = 0;
  const failures = [];
  for (const file of files) {
    try {
      const documents = await readFile(file);
      for (const entry of documents) workbench.add(entry.title, entry.document);
      count += documents.length;
    } catch (failure) {
      failures.push(
        `${file.name}：${failure instanceof Error ? failure.message : "导入失败"}`,
      );
    }
  }
  notice.value = [count ? `已导入 ${count} 份文书` : "", ...failures]
    .filter(Boolean)
    .join(" · ");
  importing.value = false;
}

function create() {
  try {
    const choice = notationChoices.value.find(
      ({ id }) => id === createNotationKey.value,
    );
    const created = workbench.add(
      title.value.trim() || "未命名文书",
      textDocument(paste.value, choice?.notation),
    );
    title.value = paste.value = "";
    createNotationKey.value = notationChoices.value[0]?.id ?? "";
    dialog.value = null;
    showNotice(`已创建《${created}》`);
  } catch (failure) {
    error(failure);
  }
}

function openPasteDialog() {
  if (!createNotationKey.value)
    createNotationKey.value = notationChoices.value[0]?.id ?? "";
  dialog.value = "paste";
}

function deriveFromEditor(payload: {
  title: string;
  document: ArgumentDocument;
}) {
  const created = workbench.add(payload.title, payload.document);
  showNotice(`已基于原文新建《${created}》`);
}

function openRowMenu(event: Event, entry: LocalEntry) {
  event.preventDefault();
  event.stopPropagation();
  const mouse = event as MouseEvent;
  const element = event.currentTarget as HTMLElement;
  const rect = element.getBoundingClientRect();
  rowMenu.value = {
    id: entry.id,
    x: mouse.clientX || rect.right - 8,
    y: mouse.clientY || rect.bottom,
  };
}

function closeRowMenu() {
  rowMenu.value = null;
}

function openDetail(entry: LocalEntry) {
  closeRowMenu();
  detailId.value = entry.id;
}

function duplicateEntry(entry: LocalEntry) {
  closeRowMenu();
  detailId.value = null;
  const created = workbench.duplicate(entry, undefined, false);
  showNotice(`已复制为《${created}》`);
}

function askDelete(entry: LocalEntry) {
  if (entry.assignment) {
    showNotice("分派工作副本由任务管理，不能在个人文书中删除");
    return;
  }
  closeRowMenu();
  detailId.value = null;
  deleteDocId.value = entry.id;
}

async function confirmDelete() {
  const entry = deleteEntry.value;
  if (!entry) return;
  const id = entry.id;
  const title = entry.title;
  deleteDocId.value = null;
  await workbench.remove(entry);
  if (!library.value.some((item) => item.id === id)) {
    if (detailId.value === id) detailId.value = null;
    showNotice(`已删除《${title}》`);
  }
}

function openDoc(entry: LocalEntry) {
  closeRowMenu();
  detailId.value = null;
  workbench.open(entry.id);
}

function useForTask(entry: LocalEntry) {
  closeRowMenu();
  detailId.value = null;
  if (!token.value) {
    dialog.value = "login";
    return;
  }
  taskDraftDocument.value = entry.id;
  activeId.value = null;
  taskView.value = "created";
  page.value = "tasks";
  writeRoute({ name: "tasks", view: "created" });
  void workbench.refresh();
}

function openArchiveDialog() {
  archiveIds.value = localDocs.value.map(({ id }) => id);
  dialog.value = "archive";
}

function onAppPointerDown(event: PointerEvent) {
  const target = event.target as HTMLElement | null;
  if (target?.closest(".row-menu") || target?.closest(".row-menu-btn")) return;
  if (rowMenu.value) closeRowMenu();
}

async function startDemo() {
  await workbench.signInDemo(demoIdentity.value);
  if (!token.value) return;
  finishSignIn();
}

async function startDeviceSession(session: ApiResult<"wechatLogin">) {
  await workbench.signInDevice(session);
  if (!token.value || token.value !== session.token) return false;
  finishSignIn();
  return true;
}

function finishSignIn() {
  device.value = localStorage.getItem(`arg.device.${owner.value}`) ?? "";
  dialog.value = desktop && !device.value ? "device" : null;
  go("tasks");
}

function adoptCut(source: ArgumentDocument) {
  const target = active.value?.document;
  if (
    !target ||
    source.source.revisionId !== target.source.revisionId ||
    source.source.text !== target.source.text
  ) {
    notice.value = "证据与当前题面不同，请刷新分派后核对。";
    return;
  }
  workbench.edit(
    {
      ...target,
      annotations: source.annotations.map(({ id, span }) => ({
        id,
        span,
        label: null,
      })),
      relations: [],
      layout: {},
    },
    "复制统一切割结果",
  );
  cloudReviewOpen.value = false;
  notice.value = "切割已复制到本机草稿，请保存后确认。";
}

function reloadReviewDraft() {
  const entry = active.value;
  if (
    !entry?.assignment ||
    requestBusy.value ||
    entry.dirty ||
    entry.pendingSave ||
    entry.pendingSubmission ||
    entry.conflict
  )
    return;
  cloudReviewOpen.value = false;
  void workbench.openAssignment(entry.assignment);
}

function syncReviewDraft(assignmentId: string) {
  const assignment = active.value?.assignment;
  if (assignment?.id === assignmentId)
    void workbench.openAssignment(assignment);
}

function chooseDevice(choice: "private" | "shared") {
  device.value = choice;
  localStorage.setItem(`arg.device.${owner.value}`, choice);
  dialog.value = null;
}

function requestSubmit() {
  if (!active.value || preview.value) return;
  if (active.value.pendingSubmission) {
    void workbench.submit(active.value);
    return;
  }
  if (diagnose(active.value.document).some(({ level }) => level === "error"))
    dialog.value = "submit";
  else void workbench.submit(active.value);
}

async function archive() {
  const docs = archiveDocs.value;
  const name = archiveName.value.trim();
  const formats = [...archiveFormats.value];
  if (archiveBusy.value || !docs.length || !name || !formats.length) return;
  if (
    docs.some(({ document }) =>
      diagnose(document).some(({ level }) => level === "error"),
    )
  ) {
    notice.value = "批量导出前，请修复所选文书中的结构错误";
    return;
  }
  archiveBusy.value = true;
  archiveProgress.value = 0;
  try {
    const blob = await exportArchive(docs, formats, (done) => {
      archiveProgress.value = done;
    });
    download(blob, `${name.replace(/\.zip$/i, "")}.zip`);
    dialog.value = null;
  } catch (failure) {
    error(failure);
  } finally {
    archiveBusy.value = false;
  }
}

function record(before: ArgumentDocument | undefined, command?: string) {
  const after = active.value?.document;
  if (!before || !after || before === after || active.value?.assignment) return;
  try {
    recordExerciseEdit(owner.value, before, after, command);
  } catch {
    notice.value = "文书已更新，本次教学回放事件保存失败";
  }
}

function showNotice(text: string) {
  notice.value = text;
  noticeAction.value = null;
}

function notifyAction(text: string, label: string, run: () => void) {
  notice.value = text;
  noticeAction.value = { text, label, run };
}

function notifyUndoable(text: string) {
  notifyAction(text, "撤销", () => {
    noticeAction.value = null;
    travel("undo");
  });
}

function onEditorEditing(key: string, value: boolean) {
  if (value) editingDocs.value = { ...editingDocs.value, [key]: true };
  else {
    const next = { ...editingDocs.value };
    delete next[key];
    editingDocs.value = next;
  }
}

function closeTab(id: string) {
  if (editingDocs.value[id]) {
    showNotice("当前文书正在修订原文，请先应用或取消修订后再关闭标签");
    return;
  }
  if (activeId.value === id) preview.value = null;
  workbench.close(id);
}

function edit(doc: ArgumentDocument, command = "编辑文书") {
  if (preview.value) return;
  const before = active.value?.document;
  if (noticeAction.value) {
    noticeAction.value = null;
    notice.value = "";
  } else if (
    notice.value.startsWith("已撤销：") ||
    notice.value.startsWith("已重做：")
  )
    notice.value = "";
  workbench.edit(doc, command);
  record(before, command);
}

function travel(direction: "undo" | "redo", expectedToken?: string) {
  if (preview.value) return;
  if (active.value && editingDocs.value[active.value.id]) return;
  const before = active.value?.document;
  const result = workbench.travel(direction, expectedToken);
  if (!result) return;
  record(before, direction === "undo" ? "撤销" : "重做");
  if (direction === "undo") {
    notifyAction(`已撤销：${result.label}`, "恢复", () => {
      noticeAction.value = null;
      travel("redo", result.token);
    });
  } else {
    showNotice(`已重做：${result.label}`);
  }
}

async function saveVersion() {
  const entry = active.value;
  if (!entry || preview.value) return;
  if (editingDocs.value[entry.id]) {
    showNotice("请先应用或取消原文修订，再保存当前版本");
    return;
  }
  if (entry.assignment) {
    if (!token.value || entry.conflict || !entry.assignment.actions?.save) {
      showNotice(
        entry.conflict
          ? "请先处理版本冲突，再保存当前版本"
          : "当前暂不可保存版本，请核对登录或权限",
      );
      return;
    }
    if (entry.pendingSave || entry.dirty) await workbench.sync(entry);
    else showNotice("当前内容已是已保存版本");
    return;
  }
  workbench.checkpoint(entry);
  showNotice("已保存当前版本");
}

function openVersionHistory() {
  const entry = active.value;
  if (!entry) return;
  if (editingDocs.value[entry.id]) {
    showNotice("请先应用或取消原文修订，再查看版本历史");
    return;
  }
  versionHistoryOpen.value = true;
}

function previewVersion(payload: PreviewState) {
  versionHistoryOpen.value = false;
  preview.value = payload;
}

function exitPreview() {
  if (!preview.value) return;
  preview.value = null;
  showNotice("已返回当前版本");
}

async function restoreDraftVersion(document: ArgumentDocument) {
  const entry = active.value;
  if (!entry?.assignment) return;
  versionHistoryOpen.value = false;
  preview.value = null;
  await workbench.restoreAssignmentDraft(entry, document);
}

function openHistoryCopy({
  document,
  label,
}: {
  document: ArgumentDocument;
  versionId: string;
  label: string;
}) {
  const entry = active.value;
  if (!entry) return;
  versionHistoryOpen.value = false;
  preview.value = null;
  workbench.add(
    `${entry.title}（历史副本）`,
    localCopy(document),
    entry.origin,
  );
  showNotice(`已从“${label}”打开独立副本`);
}

function keys(event: KeyboardEvent) {
  if (event.key === "Escape") {
    if (rowMenu.value) {
      rowMenu.value = null;
      return;
    }
    if (deleteDocId.value) {
      deleteDocId.value = null;
      return;
    }
    if (detailId.value) {
      detailId.value = null;
      return;
    }
  }
  if (preview.value) {
    if (event.key === "Escape") {
      event.preventDefault();
      exitPreview();
    }
    return;
  }
  if (!(event.ctrlKey || event.metaKey) || !active.value) return;
  const target = event.target as HTMLElement;
  const key = event.key.toLowerCase();
  if (key === "s") {
    event.preventDefault();
    if (target.closest("[contenteditable]")) return;
    void saveVersion();
  } else if (
    !target.matches("input, textarea, select, [contenteditable]") &&
    (key === "z" || key === "y")
  ) {
    if (editingDocs.value[active.value.id]) return;
    event.preventDefault();
    travel(key === "y" || event.shiftKey ? "redo" : "undo");
  }
}

const deviceSync = () => {
  if (
    !desktop ||
    device.value !== "private" ||
    !token.value ||
    !navigator.onLine ||
    requestBusy.value
  )
    return;
  const entry = library.value.find(
    (item) => item.assignment?.actions?.save && item.dirty && !item.conflict,
  );
  if (entry) void workbench.sync(entry);
};
let syncTimer: number | undefined;
watch([() => active.value?.document, device], () => {
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(deviceSync, 3_000);
});
watch([notice, noticeAction], ([text, action]) => {
  window.clearTimeout(noticeTimer);
  if (!text) return;
  noticeTimer = window.setTimeout(
    () => {
      notice.value = "";
      noticeAction.value = null;
    },
    action ? 7000 : 4500,
  );
});
onMounted(() => {
  void workbench
    .load("local")
    .then(() => {
      readyForRouting.value = true;
      applyRoute(location.hash);
    })
    .catch(error);
  window.addEventListener("keydown", keys);
  window.addEventListener("pointerdown", onAppPointerDown, true);
  window.addEventListener("online", deviceSync);
  window.addEventListener("hashchange", onHashChange);
});
onUnmounted(() => {
  window.clearTimeout(syncTimer);
  window.clearTimeout(noticeTimer);
  window.removeEventListener("keydown", keys);
  window.removeEventListener("pointerdown", onAppPointerDown, true);
  window.removeEventListener("online", deviceSync);
  window.removeEventListener("hashchange", onHashChange);
});
</script>

<template>
  <div class="shell" :class="{ 'sidebar-collapsed': sidebarCollapsed }">
    <aside class="sidebar" aria-label="全局导航">
      <div class="sidebar-head">
        <button
          class="brand"
          aria-label="ARG 首页"
          title="ARG · 法律论证工作台"
          @click="go('welcome')"
        >
          <svg
            class="brand-mark"
            width="28"
            height="28"
            viewBox="0 0 28 28"
            fill="none"
            aria-hidden="true"
          >
            <rect width="28" height="28" rx="7.5" fill="#1E2A3B" />
            <path
              d="M8.2 20.4 14 8l5.8 12.4"
              stroke="#F7F5EF"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <path
              d="M10.9 16.1h6.2"
              stroke="#F7F5EF"
              stroke-width="2"
              stroke-linecap="round"
            />
            <circle cx="14" cy="8" r="1.8" fill="#D6C29A" />
          </svg>
          <span class="brand-copy">
            <span class="brand-word">ARG</span>
            <span class="brand-sub">Argument Studio</span>
          </span>
        </button>
      </div>
      <nav class="side-nav" aria-label="主导航">
        <button
          class="side-nav-item"
          :class="{ active: navSection === 'welcome' }"
          :aria-current="navSection === 'welcome' ? 'page' : undefined"
          aria-label="概览"
          title="概览"
          @click="go('welcome')"
        >
          <AppIcon name="home" :size="16" />
          <span class="side-label">概览</span>
        </button>
        <button
          class="side-nav-item"
          :class="{ active: navSection === 'library' }"
          :aria-current="navSection === 'library' ? 'page' : undefined"
          aria-label="我的文书"
          title="我的文书"
          @click="go('library')"
        >
          <AppIcon name="folder" :size="16" />
          <span class="side-label">我的文书</span>
        </button>
        <button
          class="side-nav-item"
          :class="{ active: navSection === 'tasks' }"
          :aria-current="navSection === 'tasks' ? 'page' : undefined"
          aria-label="我的任务"
          title="我的任务"
          @click="go('tasks')"
        >
          <AppIcon name="layers" :size="16" />
          <span class="side-label">我的任务</span>
        </button>
        <button
          class="side-nav-item"
          :class="{ active: navSection === 'notifications' }"
          :aria-current="navSection === 'notifications' ? 'page' : undefined"
          aria-label="通知"
          title="通知"
          @click="go('notifications')"
        >
          <AppIcon name="bell" :size="16" />
          <span class="side-label">通知</span>
        </button>
      </nav>
      <div class="sidebar-spacer"></div>
      <div class="sidebar-foot">
        <div class="side-status" :title="token ? '云端已连接' : '本机工作区'">
          <i></i
          ><span class="side-label">{{
            token ? "云端已连接" : "本机工作区"
          }}</span>
        </div>
        <button
          class="side-action quiet"
          aria-label="导入文书"
          :disabled="!initialized || importing"
          title="导入文书"
          @click="fileInput?.click()"
        >
          <AppIcon name="upload" :size="15" />
          <span class="side-label">{{
            importing ? "正在导入…" : "导入文书"
          }}</span>
        </button>
        <button
          v-if="token"
          class="side-action quiet"
          aria-label="云端成果"
          title="云端成果"
          @click="cloudExportsOpen = true"
        >
          <AppIcon name="cloud" :size="15" />
          <span class="side-label">云端成果</span>
        </button>
        <button
          v-if="token && desktop"
          class="side-action quiet"
          aria-label="设备用途"
          title="设备用途"
          @click="dialog = 'device'"
        >
          <AppIcon name="settings" :size="15" />
          <span class="side-label">设备用途</span>
        </button>
        <button
          v-if="token"
          class="side-action quiet"
          aria-label="退出登录"
          title="退出登录"
          :disabled="requestBusy"
          @click="workbench.signOut()"
        >
          <AppIcon name="log-out" :size="15" />
          <span class="side-label">退出登录</span>
        </button>
        <button
          v-else
          class="primary side-login"
          aria-label="微信登录"
          title="微信登录"
          :disabled="requestBusy"
          @click="dialog = 'login'"
        >
          <AppIcon name="log-in" :size="15" />
          <span class="side-label">微信登录</span>
        </button>
      </div>
    </aside>
    <div class="main">
      <header class="workspace-bar">
        <button
          class="icon-btn sidebar-toggle"
          :aria-label="sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'"
          :title="sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'"
          :aria-pressed="sidebarCollapsed"
          @click="toggleSidebar"
        >
          <AppIcon
            :name="sidebarCollapsed ? 'panel-left' : 'panel-left-close'"
            :size="16"
          />
        </button>
        <div v-if="tabs.length" class="document-tabs-wrap">
          <div role="tablist" aria-label="打开的文书" class="document-tabs">
            <div
              v-for="id in tabs"
              :key="id"
              class="document-tab"
              :class="{ selected: activeId === id }"
            >
              <button
                role="tab"
                :aria-selected="activeId === id"
                :title="tabTooltip(id)"
                @click="workbench.open(id)"
              >
                <AppIcon name="file-text" :size="14" class="tab-icon" />
                <span class="tab-label">{{
                  library.find((entry) => entry.id === id)?.title
                }}</span>
              </button>
              <button
                class="close-tab"
                :aria-label="`关闭 ${library.find((entry) => entry.id === id)?.title}`"
                title="关闭文书"
                @click="closeTab(id)"
              >
                <AppIcon name="x" :size="12" />
              </button>
            </div>
          </div>
          <button
            class="tab-add"
            aria-label="打开我的文书"
            title="打开我的文书"
            @click="go('library')"
          >
            <AppIcon name="plus" :size="15" />
          </button>
        </div>
        <div v-else class="workspace-title">{{ pageTitle }}</div>
      </header>
      <template v-if="active">
        <div class="editor-toolbar">
          <nav class="breadcrumbs" aria-label="文书路径">
            <template v-if="active.assignment">
              <button class="crumb-link" @click="goTasks()">
                我参与的任务
              </button>
              <AppIcon name="chevron-right" :size="13" class="crumb-sep" />
              <button
                class="crumb-link"
                :title="active.assignment.title"
                @click="goTasks()"
              >
                {{ active.assignment.title }}
              </button>
              <AppIcon name="chevron-right" :size="13" class="crumb-sep" />
              <span class="crumb-current">{{ active.title }}</span>
              <small class="crumb-meta">分派 {{ active.assignment.id }}</small>
            </template>
            <template v-else>
              <button class="crumb-link" @click="go('library')">
                我的文书
              </button>
              <AppIcon name="chevron-right" :size="13" class="crumb-sep" />
              <span class="crumb-current">{{ active.title }}</span>
            </template>
          </nav>
          <div class="toolbar-actions">
            <button
              class="icon-btn"
              aria-label="撤销"
              title="撤销 (⌘Z / Ctrl+Z)"
              :disabled="
                !!preview || !!editingDocs[active.id] || !history?.undo.length
              "
              @click="travel('undo')"
            >
              <AppIcon name="undo" :size="16" />
            </button>
            <button
              class="icon-btn"
              aria-label="重做"
              title="重做 (⇧⌘Z / Ctrl+Shift+Z)"
              :disabled="
                !!preview || !!editingDocs[active.id] || !history?.redo.length
              "
              @click="travel('redo')"
            >
              <AppIcon name="redo" :size="16" />
            </button>
            <span class="v-divider"></span>
            <button
              v-if="active.assignment"
              class="quiet"
              aria-label="另存到我的文书"
              title="另存到我的文书"
              :disabled="requestBusy || !!preview"
              @click="workbench.duplicate(active)"
            >
              <AppIcon name="copy" :size="15" />
              <span class="btn-text">另存到我的文书</span>
            </button>
            <button
              aria-label="保存当前版本"
              title="保存当前版本 (⌘S / Ctrl+S)"
              :disabled="!canSaveVersion || !!editingDocs[active.id]"
              @click="saveVersion"
            >
              <AppIcon name="bookmark" :size="15" />
              <span class="btn-text">保存当前版本</span>
            </button>
            <button
              class="quiet"
              aria-label="版本历史"
              title="版本历史"
              @click="openVersionHistory"
            >
              <AppIcon name="history" :size="15" />
              <span class="btn-text">版本历史</span>
            </button>
            <button
              v-if="active.assignment"
              class="primary"
              title="提交版本"
              :disabled="
                !!preview ||
                !token ||
                requestBusy ||
                ((!!active.conflict ||
                  active.assignment.closed ||
                  !active.assignment.actions?.submit) &&
                  !active.pendingSubmission)
              "
              @click="requestSubmit"
            >
              {{ active.pendingSubmission ? "重试原提交" : "提交版本" }}
            </button>
            <button
              v-if="token && active.assignment"
              class="quiet"
              :aria-label="
                active.assignment.actions?.compare
                  ? '裁定与证据'
                  : '阶段反馈与定稿'
              "
              :title="
                active.assignment.actions?.compare
                  ? '裁定与证据'
                  : '阶段反馈与定稿'
              "
              :disabled="!!preview"
              @click="cloudReviewOpen = true"
            >
              <AppIcon name="users" :size="15" />
              <span class="btn-text">{{
                active.assignment.actions?.compare
                  ? "裁定与证据"
                  : "阶段反馈与定稿"
              }}</span>
            </button>
            <button
              v-if="active.assignment?.closed"
              class="quiet"
              aria-label="刷新分派"
              title="刷新分派"
              :disabled="!token || requestBusy || !!preview"
              @click="workbench.openAssignment(active.assignment)"
            >
              <AppIcon name="rotate-ccw" :size="15" />
              <span class="btn-text">刷新分派</span>
            </button>
          </div>
        </div>
        <div v-if="preview" class="preview-banner" role="status">
          <AppIcon name="history" :size="15" />
          <div class="preview-copy">
            <strong>只读预览</strong>
            <span>{{ previewTimeLabel }}</span>
            <span class="preview-tags">
              <span
                v-for="tag in preview.tags"
                :key="tag"
                class="version-tag"
                :class="`tag-${tag}`"
                >{{ versionTagLabels[tag] }}</span
              >
            </span>
          </div>
          <button class="primary btn-sm" @click="exitPreview">
            <AppIcon name="arrow-left" :size="14" />返回当前版本
          </button>
        </div>
        <div v-if="active.origin" class="origin-note">
          来源任务 {{ active.origin.taskTitle }} · {{ active.origin.taskId }} ·
          分派 {{ active.origin.assignmentId }}
        </div>
        <div v-if="active.conflict" class="banner">
          云端版本与本机草稿不同。<button
            :disabled="requestBusy"
            @click="workbench.resolveConflict(active)"
          >
            另存草稿并打开云端版本
          </button>
        </div>
        <div v-if="practice" class="banner">
          {{
            practice.recording
              ? "本机练习记录命题、关系和撤销等编辑操作，供教师查看。"
              : "本机练习已关闭教学过程记录。"
          }}
        </div>
        <KeepAlive :max="4">
          <DocumentEditor
            :key="active.id"
            :doc-key="active.id"
            :doc="preview?.document ?? active.document"
            :title="active.title"
            :locked="!!active.assignment || !!practice"
            :readonly="!!preview"
            :notations="notationChoices"
            @edit="edit"
            @derive="deriveFromEditor"
            @notice="showNotice"
            @undo-notice="notifyUndoable"
            @editing="onEditorEditing"
          />
        </KeepAlive>
      </template>
      <div v-else class="page-content">
        <template v-if="page === 'welcome'">
          <section class="hero">
            <div class="hero-copy">
              <span class="hero-label">ARGUMENT STUDIO</span>
              <h1>法律论证工作台</h1>
              <p>从裁判原文标出命题、构造关系，并以论证图检视说理结构。</p>
              <div class="hero-actions">
                <button
                  class="primary"
                  :disabled="!initialized || importing"
                  @click="fileInput?.click()"
                >
                  <AppIcon name="upload" :size="15" />导入文书
                </button>
                <button :disabled="!initialized" @click="openPasteDialog">
                  <AppIcon name="file-text" :size="15" />粘贴原文
                </button>
                <button class="quiet" :disabled="!initialized" @click="sample">
                  打开劳务案样例
                  <AppIcon name="arrow-right" :size="14" />
                </button>
              </div>
            </div>
            <div class="hero-graph" aria-hidden="true">
              <span class="hg-one">P4</span><span class="hg-two">P5</span
              ><span class="hg-three">J</span><span class="hg-four">M</span
              ><span class="hg-five">P6</span><i></i><i></i><i></i><i></i>
            </div>
          </section>
          <section class="welcome-list">
            <div class="section-heading">
              <h2>最近打开</h2>
              <button class="quiet" @click="go('library')">
                查看我的文书
                <AppIcon name="arrow-right" :size="14" />
              </button>
            </div>
            <p v-if="!recent.length" class="empty-message">
              导入文书或打开样例后，可从这里继续工作。
            </p>
            <div v-else class="list-rows">
              <button
                v-for="entry in recent"
                :key="entry.id"
                class="resource-row"
                @click="openRecent(entry)"
              >
                <span class="resource-icon">
                  <AppIcon
                    :name="entry.assignment ? 'layers' : 'file-text'"
                    :size="16"
                  />
                </span>
                <span class="resource-main">
                  <strong>{{ entry.title }}</strong>
                  <small>{{
                    entry.assignment
                      ? `任务分派 · ${entry.assignment.id}`
                      : "我的文书"
                  }}</small>
                </span>
                <span class="row-arrow">
                  <AppIcon name="arrow-right" :size="15" />
                </span>
              </button>
            </div>
          </section>
        </template>
        <template v-if="page === 'library'">
          <div class="section-heading page-head">
            <div>
              <h1>我的文书</h1>
              <p class="page-subtitle">
                个人文书可离线编辑、整理与导出；登录后可管理云端副本。
              </p>
            </div>
            <div class="page-actions">
              <button
                class="quiet"
                :disabled="!localDocs.length"
                @click="openArchiveDialog"
              >
                <AppIcon name="download" :size="15" />批量导出…
              </button>
              <button
                class="primary"
                :disabled="!initialized"
                @click="openPasteDialog"
              >
                <AppIcon name="plus" :size="15" />粘贴原文
              </button>
            </div>
          </div>
          <div class="filter-strip">
            <div class="search-box">
              <AppIcon name="search" :size="15" />
              <input
                v-model="query"
                type="search"
                aria-label="搜索文书"
                placeholder="按文书名称搜索"
              />
            </div>
          </div>
          <div class="list-heading-row">
            <h2 class="list-title">本机文书</h2>
            <span class="list-count">{{ localDocs.length }} 份</span>
          </div>
          <p v-if="!localDocs.length" class="empty-message">
            当前列表没有文书。可以导入文书、粘贴原文，或打开首页样例。
          </p>
          <div v-else class="list-rows">
            <div
              v-for="entry in localDocs"
              :key="entry.id"
              class="resource-row doc-row"
            >
              <span class="resource-icon">
                <AppIcon name="file-text" :size="16" />
              </span>
              <button class="resource-title" @click="openDoc(entry)">
                <strong>{{ entry.title }}</strong>
                <small class="doc-meta">
                  <span>更新于 {{ formatStamp(entry.updated) }}</span>
                  <span>{{ entry.document.annotations.length }} 命题</span>
                  <span>{{ entry.document.relations.length }} 关系</span>
                  <span
                    >规范
                    {{
                      notationVersionLabel(entry.document.notation.version)
                    }}</span
                  >
                </small>
                <small v-if="entry.origin" class="doc-origin">
                  来源任务 {{ entry.origin.taskTitle }} · 分派
                  {{ entry.origin.assignmentId
                  }}<template v-if="entry.origin.inviter">
                    · 分派者 {{ entry.origin.inviter }}</template
                  >
                </small>
              </button>
              <div class="row-actions">
                <button
                  class="icon-btn row-menu-btn"
                  aria-label="更多操作"
                  title="更多操作"
                  @click="openRowMenu($event, entry)"
                >
                  <AppIcon name="more-horizontal" :size="16" />
                </button>
              </div>
            </div>
          </div>
          <div
            v-if="rowMenu && rowMenuEntry"
            class="context-menu row-menu"
            role="menu"
            :style="rowMenuStyle"
            @pointerdown.stop
          >
            <button
              class="menu-item"
              role="menuitem"
              @click="openDoc(rowMenuEntry)"
            >
              <AppIcon name="file-text" :size="15" class="menu-icon" />
              <span class="menu-text">打开</span>
            </button>
            <button
              class="menu-item"
              role="menuitem"
              @click="openDetail(rowMenuEntry)"
            >
              <AppIcon name="info" :size="15" class="menu-icon" />
              <span class="menu-text">查看详情</span>
            </button>
            <button
              class="menu-item"
              role="menuitem"
              @click="duplicateEntry(rowMenuEntry)"
            >
              <AppIcon name="copy" :size="15" class="menu-icon" />
              <span class="menu-text">复制文书</span>
            </button>
            <button
              v-if="token"
              class="menu-item"
              role="menuitem"
              @click="useForTask(rowMenuEntry)"
            >
              <AppIcon name="layers" :size="15" class="menu-icon" />
              <span class="menu-text">用该文书创建任务</span>
            </button>
            <div class="menu-sep" role="separator"></div>
            <button
              class="menu-item danger"
              role="menuitem"
              @click="askDelete(rowMenuEntry)"
            >
              <AppIcon name="trash" :size="15" class="menu-icon" />
              <span class="menu-text">删除文书</span>
            </button>
          </div>
          <CloudPersonalLibrary
            v-if="token"
            :key="owner"
            :token="token"
            :owner="owner"
            :documents="personalDocuments"
            @unauthorized="workbench.reportCloudError"
            @open-copy="workbench.add"
          />
        </template>
        <template v-if="page === 'tasks'">
          <div class="section-heading page-head">
            <div>
              <h1>我的任务</h1>
              <p class="page-subtitle">参与分派与创建科研或教学任务。</p>
            </div>
            <button
              v-if="token && taskView === 'assigned'"
              class="quiet"
              :disabled="requestBusy"
              @click="workbench.refresh()"
            >
              <AppIcon name="rotate-ccw" :size="15" />
              <span class="btn-text">刷新任务</span>
            </button>
          </div>
          <nav class="editor-tabs page-tabs" aria-label="任务视图">
            <button
              :class="{ chosen: taskView === 'assigned' }"
              @click="selectTaskView('assigned')"
            >
              我参与的任务
            </button>
            <button
              :class="{ chosen: taskView === 'created' }"
              @click="selectTaskView('created')"
            >
              我创建的任务
            </button>
          </nav>
          <div
            v-if="!token && taskView !== 'local'"
            class="empty-panel task-login-panel"
          >
            <p>
              {{
                taskView === "created"
                  ? "创建、管理和分派任务需要微信登录。"
                  : "查看分派、提交成果需要微信登录。"
              }}
            </p>
            <p class="muted">
              任务是协作单元。登录后可在小程序和电脑端使用同一微信身份访问同一任务与分派。
            </p>
            <button class="primary" @click="dialog = 'login'">微信登录</button>
          </div>
          <template v-else-if="taskView === 'assigned'">
            <p v-if="!assignedTasks.length" class="empty-message">
              暂无已接受的任务。接受邀请后可在这里刷新。
            </p>
            <section
              v-for="group in assignedTasks"
              :key="group.id"
              class="task-group"
            >
              <h2>
                {{ group.title }}
                <small v-if="(taskTitleCounts.get(group.title) ?? 0) > 1"
                  >任务 {{ group.id }}</small
                >
              </h2>
              <p v-if="!group.assignments.length" class="empty-message">
                已接受 · 待创建者分派文书
              </p>
              <div v-else class="list-rows">
                <button
                  v-for="assignment in group.assignments"
                  :key="assignment.id"
                  class="resource-row"
                  :disabled="requestBusy"
                  @click="workbench.openAssignment(assignment)"
                >
                  <span class="resource-icon">
                    <AppIcon name="layers" :size="16" />
                  </span>
                  <span class="resource-main">
                    <strong>{{ assignment.title }}</strong>
                    <small
                      >分派 {{ assignment.id }} · 已保存
                      <template v-if="assignment.submittedVersionId">
                        · 已提交</template
                      ></small
                    >
                  </span>
                  <span class="row-arrow">
                    打开
                    <AppIcon name="arrow-right" :size="14" />
                  </span>
                </button>
              </div>
            </section>
          </template>
          <div v-else-if="taskView === 'created'" class="task-tools">
            <CloudResearchTask
              :key="owner"
              :token="token"
              :documents="personalDocuments"
              :assignments="assignments"
              :initial-document="taskDraftDocument"
              @created="workbench.refresh"
              @unauthorized="workbench.reportCloudError"
              @consumed-preset="taskDraftDocument = ''"
            />
            <CloudTaskManagement
              :key="owner"
              :token="token"
              :tasks="cloudTasks"
              @unauthorized="workbench.reportCloudError"
              @changed="workbench.refresh"
            />
            <CloudTeaching
              :key="owner"
              :token="token"
              :tasks="cloudTasks"
              :documents="personalDocuments"
              @unauthorized="workbench.reportCloudError"
              @published="workbench.refresh"
              @graded="workbench.refresh"
            />
          </div>
          <WorkflowLab
            v-else-if="taskView === 'local' && demoEnabled"
            :key="owner"
            :owner="owner"
            :documents="personalDocuments"
            @open="workbench.open"
            @exercise="workbench.add"
          />
          <div v-else class="empty-panel">
            <p>未找到对应的任务视图。</p>
            <button @click="selectTaskView('assigned')">
              返回我参与的任务
            </button>
          </div>
        </template>
        <template v-if="page === 'notifications'">
          <div class="section-heading page-head">
            <div>
              <h1>通知中心</h1>
              <p class="page-subtitle">任务邀请、阶段与裁定相关通知。</p>
            </div>
            <button
              v-if="token"
              class="quiet"
              :disabled="requestBusy"
              @click="refreshNotifications"
            >
              <AppIcon name="rotate-ccw" :size="15" />
              <span class="btn-text">刷新通知</span>
            </button>
          </div>
          <p v-if="!token" class="empty-message">微信登录后查看通知。</p>
          <p v-else-if="!cloudNotifications.length" class="empty-message">
            暂无可查看的通知。
          </p>
          <div v-else class="list-rows">
            <button
              v-for="item in cloudNotifications"
              :key="item.id"
              class="resource-row notice-row"
              :class="{ unread: !item.read }"
              @click="openNotification(item.id)"
            >
              <span class="resource-icon">
                <AppIcon name="bell" :size="16" />
                <i v-if="!item.read" class="notice-unread-dot"></i>
              </span>
              <span class="resource-main">
                <strong>{{
                  cloudTasks.find(({ id }) => id === item.taskId)?.title ??
                  item.taskId
                }}</strong>
                <small
                  >{{ notificationLabel(item.kind) }} ·
                  {{ new Date(item.createdAt).toLocaleString() }}</small
                >
              </span>
              <span v-if="!item.read" class="notice-unread">未读</span>
              <AppIcon name="chevron-right" :size="15" class="row-arrow" />
            </button>
          </div>
        </template>
      </div>
      <footer class="statusbar">
        <span>{{
          localStatus || (initialized ? "工作区就绪" : "正在读取本机文书")
        }}</span><span v-if="active?.assignment"
          >{{ active.savedVersion ? "云端已保存" : "云端待同步"
          }}{{ active.dirty ? " · 有本机修改" : "" }}</span
        ><span v-if="active?.submission">已提交</span
        ><span v-if="active?.pendingSubmission">待确认提交</span>
        <span v-if="recordingFailure && active?.assignment" role="status">
          {{ recordingFailure }}
          <button @click="workbench.recordSave(active.assignment)">
            重试录制
          </button>
        </span>
      </footer>
    </div>
    <input
      ref="fileInput"
      type="file"
      accept=".pdf,.docx,.txt,.json,.zip"
      multiple
      hidden
      @change="imports"
    />
    <div v-if="notice" class="toast" role="status">
      <AppIcon name="info" :size="15" class="toast-icon" />
      <span>{{ notice }}</span>
      <button
        v-if="noticeAction && noticeAction.text === notice"
        class="toast-action"
        @click="noticeAction.run()"
      >
        {{ noticeAction.label }}
      </button>
      <button
        class="quiet"
        aria-label="关闭提示"
        @click="
          notice = '';
          noticeAction = null;
        "
      >
        <AppIcon name="x" :size="14" />
      </button>
    </div>
    <div
      v-if="dialog"
      class="dialog-backdrop"
      @click.self="
        !archiveBusy && (dialog !== 'login' || !requestBusy) && (dialog = null)
      "
    >
      <section
        class="dialog stack"
        role="dialog"
        aria-modal="true"
        :aria-label="
          {
            paste: '粘贴原文',
            login: '微信登录',
            submit: '确认提交',
            device: '设备用途',
            archive: '批量导出',
          }[dialog]
        "
      >
        <template v-if="dialog === 'paste'">
          <h2>粘贴原文</h2>
          <form class="stack" @submit.prevent="create">
            <label class="field"
              >文书名称<input v-model="title" placeholder="文书标题"
            /></label>
            <label class="field"
              >适用规范
              <select v-model="createNotationKey">
                <option
                  v-for="choice in notationChoices"
                  :key="choice.id"
                  :value="choice.id"
                >
                  {{ choice.name }}
                </option>
              </select>
            </label>
            <label class="field"
              >裁判文书原文<textarea v-model="paste" rows="8" required />
            </label>
            <div class="dialog-actions">
              <button type="button" @click="dialog = null">取消</button
              ><button class="primary">创建文书</button>
            </div>
          </form>
        </template>
        <template v-else-if="dialog === 'login'">
          <h2>微信登录</h2>
          <DeviceLogin
            :client="desktop ? 'electron' : 'web'"
            :busy="requestBusy"
            :connect="startDeviceSession"
          />
          <p v-if="demoEnabled" class="muted">
            本地联调可使用隔离服务的测试身份。
          </p>
          <label v-if="demoEnabled"
            >联调身份
            <select v-model="demoIdentity">
              <option value="demo-student">学生 demo-student</option>
              <option value="other">另一参与者 other</option>
              <option value="reviewer">裁定者 reviewer</option>
              <option value="teacher">教师 teacher</option>
            </select>
          </label>
          <div class="dialog-actions">
            <button :disabled="requestBusy" @click="dialog = null">
              继续本机使用</button
            ><button
              v-if="demoEnabled"
              class="primary"
              :disabled="requestBusy"
              @click="startDemo"
            >
              {{
                demoIdentity === "demo-student"
                  ? "使用演示学生身份"
                  : "进入联调"
              }}
            </button>
          </div>
        </template>
        <template v-else-if="dialog === 'submit'">
          <h2>草稿仍有结构错误</h2>
          <p>你可以继续提交，裁定和导出成果前需要修复这些问题。</p>
          <div class="dialog-actions">
            <button @click="dialog = null">返回编辑</button
            ><button
              class="primary"
              @click="
                dialog = null;
                active && workbench.submit(active);
              "
            >
              继续提交
            </button>
          </div>
        </template>
        <template v-else-if="dialog === 'archive'">
          <h2>批量导出 {{ archiveDocs.length }} 份文书</h2>
          <form class="stack" @submit.prevent="archive">
            <div class="archive-pick">
              <div class="archive-pick-head">
                <strong>选择导出文书</strong>
                <span class="compact-actions">
                  <button
                    type="button"
                    class="quiet btn-sm"
                    :disabled="archiveBusy"
                    @click="archiveIds = localDocs.map(({ id }) => id)"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    class="quiet btn-sm"
                    :disabled="archiveBusy || !archiveIds.length"
                    @click="archiveIds = []"
                  >
                    清空
                  </button>
                </span>
              </div>
              <div class="archive-list">
                <label
                  v-for="entry in localDocs"
                  :key="entry.id"
                  class="check archive-item"
                >
                  <input
                    v-model="archiveIds"
                    type="checkbox"
                    :value="entry.id"
                    :disabled="archiveBusy"
                  />
                  <span>{{ entry.title }}</span>
                  <small
                    >{{ entry.document.annotations.length }} 命题 ·
                    {{ entry.document.relations.length }} 关系</small
                  >
                </label>
              </div>
            </div>
            <label class="field"
              >压缩包名称<input
                v-model="archiveName"
                :disabled="archiveBusy"
                required
            /></label>
            <label class="check"
              ><input
                v-model="archiveFormats"
                value="json"
                type="checkbox"
                :disabled="archiveBusy"
              />
              JSON（可重新导入）</label
            >
            <label class="check"
              ><input
                v-model="archiveFormats"
                value="xlsx"
                type="checkbox"
                :disabled="archiveBusy"
              />
              Excel</label
            >
            <p class="muted small">
              ZIP
              每份文书单独建目录，并附成果清单与规范的版本信息。正式指南文件由项目负责人提供获准版本。
            </p>
            <div v-if="archiveBusy" role="status">
              已整理 {{ archiveProgress }} / {{ archiveDocs.length }} 份
            </div>
            <div class="dialog-actions">
              <button
                type="button"
                :disabled="archiveBusy"
                @click="dialog = null"
              >
                关闭
              </button>
              <button
                class="primary"
                :disabled="
                  archiveBusy || !archiveFormats.length || !archiveDocs.length
                "
              >
                下载 ZIP
              </button>
            </div>
          </form>
        </template>
        <template v-else>
          <h2>这台电脑的用途</h2>
          <p>
            当前身份
            {{
              owner
            }}。个人设备可自动同步已分派文书的更改。个人文书需在“我的文书”中选中并确认上传。
          </p>
          <div class="dialog-actions">
            <button @click="dialog = null">稍后选择</button
            ><button @click="chooseDevice('shared')">公用设备</button
            ><button class="primary" @click="chooseDevice('private')">
              个人设备
            </button>
          </div>
        </template>
      </section>
    </div>
  </div>
  <div v-if="detailEntry" class="dialog-backdrop" @click.self="detailId = null">
    <section
      class="dialog stack detail-dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="`文书详情 ${detailEntry.title}`"
    >
      <header class="dialog-head">
        <div>
          <h2>{{ detailEntry.title }}</h2>
          <p class="muted small">个人文书详情</p>
        </div>
        <button
          class="icon-btn"
          aria-label="关闭"
          title="关闭"
          @click="detailId = null"
        >
          <AppIcon name="x" :size="16" />
        </button>
      </header>
      <dl class="detail-grid">
        <div>
          <dt>文书标识</dt>
          <dd>
            <code>{{ detailEntry.id }}</code>
          </dd>
        </div>
        <div>
          <dt>适用规范</dt>
          <dd>
            {{ notationVersionLabel(detailEntry.document.notation.version) }}
          </dd>
        </div>
        <div>
          <dt>创建时间</dt>
          <dd>{{ formatStamp(entryCreatedAt(detailEntry)) }}</dd>
        </div>
        <div>
          <dt>最后修改</dt>
          <dd>{{ formatStamp(detailEntry.updated) }}</dd>
        </div>
        <div>
          <dt>标注内容</dt>
          <dd>
            {{ detailEntry.document.annotations.length }} 个命题 ·
            {{ detailEntry.document.relations.length }} 个关系
          </dd>
        </div>
        <div>
          <dt>本机版本</dt>
          <dd>{{ detailEntry.checkpoints?.length ?? 0 }} 个</dd>
        </div>
        <div v-if="detailEntry.origin" class="detail-span">
          <dt>来源任务</dt>
          <dd>
            {{ detailEntry.origin.taskTitle }} · 分派
            {{ detailEntry.origin.assignmentId
            }}<template v-if="detailEntry.origin.inviter">
              · 分派者 {{ detailEntry.origin.inviter }}</template
            >
          </dd>
        </div>
      </dl>
      <footer class="dialog-actions">
        <button class="quiet danger" @click="askDelete(detailEntry)">
          删除文书
        </button>
        <span class="detail-actions-spacer"></span>
        <button @click="duplicateEntry(detailEntry)">复制文书</button>
        <button v-if="token" @click="useForTask(detailEntry)">
          用该文书创建任务
        </button>
        <button class="primary" @click="openDoc(detailEntry)">打开文书</button>
      </footer>
    </section>
  </div>
  <div
    v-if="deleteEntry"
    class="dialog-backdrop"
    @click.self="deleteDocId = null"
  >
    <section
      class="dialog stack"
      role="dialog"
      aria-modal="true"
      aria-label="确认删除文书"
    >
      <h2>删除《{{ deleteEntry.title }}》？</h2>
      <p>
        删除后将从本机“我的文书”移除，无法恢复；不会影响已复制出去的文书或任务中的提交。
      </p>
      <div class="dialog-actions">
        <button @click="deleteDocId = null">取消</button>
        <button class="danger" @click="confirmDelete">删除文书</button>
      </div>
    </section>
  </div>
  <CloudExports
    v-if="token"
    :key="owner"
    :open="cloudExportsOpen"
    :token="token"
    :assignments="assignments"
    @close="cloudExportsOpen = false"
    @unauthorized="
      (failure) => {
        cloudExportsOpen = false;
        workbench.reportCloudError(failure);
      }
    "
  />
  <CloudReview
    v-if="token && cloudReviewOpen && active?.assignment"
    :key="active.assignment.id"
    :token="token"
    :assignment="active.assignment"
    :dirty="
      Boolean(
        active.dirty ||
        active.pendingSave ||
        active.pendingSubmission ||
        active.conflict,
      )
    "
    :displayed-version="
      active.savedVersion === active.document.versionId
        ? active.savedVersion
        : undefined
    "
    :editor-busy="requestBusy"
    :teaching="
      cloudTasks.find(({ id }) => id === active?.assignment?.taskId)?.teaching
    "
    @close="cloudReviewOpen = false"
    @confirmed="syncReviewDraft"
    @sync-view="syncReviewDraft"
    @reload-draft="reloadReviewDraft"
    @adopt-cut="adoptCut"
    @unauthorized="
      (failure) => {
        cloudReviewOpen = false;
        workbench.reportCloudError(failure);
      }
    "
  />
  <VersionHistory
    v-if="versionHistoryOpen && active"
    :key="active.id"
    :entry="active"
    :token="token"
    @close="versionHistoryOpen = false"
    @preview="previewVersion"
    @restore-draft="restoreDraftVersion"
    @open-copy="openHistoryCopy"
    @unauthorized="
      (failure) => {
        versionHistoryOpen = false;
        workbench.reportCloudError(failure);
      }
    "
  />
</template>
