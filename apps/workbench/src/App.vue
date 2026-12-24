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
  documentFromSource,
  exportArchive,
  readFile,
  textDocument,
  type ArchiveFormat,
} from "./files";
import {
  localCopy,
  uniqueTitle,
  type LocalEntry,
  type TaskOrigin,
} from "./library";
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
import { builtinSamples, findSample, type BuiltinSample } from "./samples";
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
const DocumentExportDialog = defineAsyncComponent(
  () => import("./DocumentExportDialog.vue"),
);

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
const createButton = ref<HTMLElement>();
const dialog = ref<
  | "new-document"
  | "paste"
  | "derive"
  | "reuse"
  | "login"
  | "submit"
  | "device"
  | "archive"
  | null
>(null);
const createMenuOpen = ref(false);
const createMenuStyle = ref<Record<string, string>>({});
const pendingTask = ref<
  { mode: "create" } | { mode: "document"; id: string } | null
>(null);
const taskCreateRequested = ref(false);
const selectMode = ref(false);
const selectedDocs = ref<string[]>([]);
const exportDocId = ref<string | null>(null);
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
const docDeriveSourceId = ref("");
const docDeriveTitle = ref("");
const docDeriveTitleTouched = ref(false);
const docDeriveChoice = ref("");
const docDeriveVersion = ref("");
const reuseSelection = ref("");
const reuseTitle = ref("");
const reuseTitleTouched = ref(false);
const reuseBusy = ref(false);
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
  library.value.filter((entry) => !entry.assignment && !entry.sample),
);
const localDocs = computed(() =>
  personalDocuments.value.filter(
    (entry) =>
      !query.value ||
      entry.title.toLocaleLowerCase().includes(query.value.toLocaleLowerCase()),
  ),
);
const recent = computed(() =>
  library.value
    .filter((entry) => !entry.sample)
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 5),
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
const exportDocEntry = computed(() =>
  library.value.find(({ id }) => id === exportDocId.value),
);
const archiveDocs = computed(() =>
  personalDocuments.value.filter(({ id }) => archiveIds.value.includes(id)),
);
const archiveHasErrors = computed(() =>
  archiveDocs.value.some(({ document }) =>
    diagnose(document).some(({ level }) => level === "error"),
  ),
);
const allVisibleSelected = computed(
  () =>
    localDocs.value.length > 0 &&
    localDocs.value.every(({ id }) => selectedDocs.value.includes(id)),
);
const docDeriveSource = computed(() =>
  personalDocuments.value.find(({ id }) => id === docDeriveSourceId.value),
);
const docDeriveSpec = computed<ArgumentDocument["notation"] | null>(() => {
  if (docDeriveChoice.value === "__custom__") {
    const base = notationChoices.value[0]?.notation;
    const version = docDeriveVersion.value.trim();
    if (!base || !version) return null;
    return {
      ...(JSON.parse(JSON.stringify(base)) as ArgumentDocument["notation"]),
      version,
    };
  }
  return (
    notationChoices.value.find(({ id }) => id === docDeriveChoice.value)
      ?.notation ?? null
  );
});
const docDeriveSameNotation = computed(
  () =>
    !!docDeriveSpec.value &&
    !!docDeriveSource.value &&
    JSON.stringify(docDeriveSpec.value) ===
      JSON.stringify(docDeriveSource.value.document.notation),
);
const docDeriveNotationLabel = computed(() => {
  const notation = docDeriveSpec.value;
  if (!notation) return "";
  const version = notationVersionLabel(notation.version);
  const choice = notationChoices.value.find(
    ({ notation: candidate }) =>
      JSON.stringify(candidate) === JSON.stringify(notation),
  );
  return choice && choice.id !== "builtin:default"
    ? choice.name
    : `规范 ${version}`;
});
const docDeriveSuggestedTitle = computed(() => {
  const source = docDeriveSource.value;
  if (!source) return "新文书";
  if (!docDeriveSpec.value || docDeriveSameNotation.value) return source.title;
  return `${source.title} · ${docDeriveNotationLabel.value}`;
});
type ReuseCandidate = {
  key: string;
  title: string;
  subtitle: string;
  document?: ArgumentDocument;
  origin?: TaskOrigin;
  assignment?: (typeof assignments.value)[number];
};
const reuseCandidates = computed<ReuseCandidate[]>(() => {
  const list: ReuseCandidate[] = [];
  const localAssignments = new Set<string>();
  for (const entry of library.value) {
    if (!entry.origin && !entry.assignment) continue;
    const assignment = entry.assignment;
    if (assignment) localAssignments.add(assignment.id);
    const origin: TaskOrigin | undefined =
      entry.origin ??
      (assignment
        ? {
            taskId: assignment.taskId,
            taskTitle: assignment.title,
            assignmentId: assignment.id,
            ...(assignment.inviter ? { inviter: assignment.inviter } : {}),
          }
        : undefined);
    const taskTitle = origin?.taskTitle ?? "任务";
    const assignmentId = origin?.assignmentId;
    list.push({
      key: "local:" + entry.id,
      title: entry.title,
      subtitle: `来源任务 ${taskTitle}${
        assignmentId ? ` · 分派 ${assignmentId}` : ""
      }`,
      document: entry.document,
      origin,
    });
  }
  for (const assignment of assignments.value) {
    if (localAssignments.has(assignment.id)) continue;
    list.push({
      key: "assignment:" + assignment.id,
      title: assignment.title,
      subtitle: `任务分派 ${assignment.id} · 需读取云端当前版本`,
      assignment,
      origin: {
        taskId: assignment.taskId,
        taskTitle: assignment.title,
        assignmentId: assignment.id,
        ...(assignment.inviter ? { inviter: assignment.inviter } : {}),
      },
    });
  }
  return list;
});
const reuseSelected = computed(() =>
  reuseCandidates.value.find(({ key }) => key === reuseSelection.value),
);
const dialogLabel = computed(
  () =>
    ({
      "new-document": "新建文书",
      paste: "新建文书 · 粘贴原文",
      derive: "新建文书 · 从已有文书派生",
      reuse: "新建文书 · 从任务成果复用",
      login: "微信登录",
      submit: "确认提交",
      device: "设备用途",
      archive: "批量导出",
    })[dialog.value ?? "new-document"] ?? "对话框",
);
const rowMenuStyle = computed(() => {
  const menu = rowMenu.value;
  if (!menu) return {};
  const width = 168;
  return {
    left: `${Math.min(Math.max(8, menu.x), Math.max(8, window.innerWidth - width - 8))}px`,
    top: `${Math.min(Math.max(8, menu.y), Math.max(8, window.innerHeight - 280))}px`,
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
  accepted: "有成员接受任务",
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

function shortDocRef(id: string) {
  return id.replace(/-/g, "").slice(-6).toUpperCase();
}

function entryCreatedAt(entry: LocalEntry) {
  const times = (entry.checkpoints ?? []).map(({ time }) => time);
  return times.length ? Math.min(...times) : entry.updated;
}

function tabTooltip(id: string) {
  const entry = library.value.find((item) => item.id === id);
  if (!entry) return "";
  if (entry.sample) return `${entry.title} · 示例文书（只读）`;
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
  if (!entry || preview.value || entry.sample) return false;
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
    const sample = findSample(route.id);
    if (sample) {
      workbench.openSample(sample);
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
  if (route.name !== "library") exitSelectMode();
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
  closeCreateMenu();
  if (next !== "library") exitSelectMode();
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
  if (next !== "created") taskCreateRequested.value = false;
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

function toggleCreateMenu() {
  if (createMenuOpen.value) {
    closeCreateMenu();
    return;
  }
  const rect = createButton.value?.getBoundingClientRect();
  const width = 300;
  const left = Math.min(
    Math.max(8, rect?.left ?? 8),
    Math.max(8, window.innerWidth - width - 8),
  );
  const top = Math.max(
    8,
    Math.min(rect?.bottom ?? 44, window.innerHeight - 240),
  );
  createMenuStyle.value = {
    left: `${left}px`,
    top: `${top + 6}px`,
    width: `${width}px`,
  };
  createMenuOpen.value = true;
  closeRowMenu();
}

function closeCreateMenu() {
  createMenuOpen.value = false;
}

function startCreateDocument() {
  closeCreateMenu();
  dialog.value = "new-document";
  if (token.value) void workbench.refresh();
}

function chooseImportFiles() {
  closeCreateMenu();
  dialog.value = null;
  fileInput.value?.click();
}

function startDeriveDialog() {
  closeCreateMenu();
  docDeriveSourceId.value = personalDocuments.value[0]?.id ?? "";
  docDeriveTitleTouched.value = false;
  initDeriveNotation();
  docDeriveTitle.value = docDeriveSuggestedTitle.value;
  dialog.value = "derive";
}

function initDeriveNotation() {
  const source = docDeriveSource.value;
  const current = source ? JSON.stringify(source.document.notation) : "";
  const alternative = notationChoices.value.find(
    ({ notation }) => JSON.stringify(notation) !== current,
  );
  const choice = alternative ?? notationChoices.value[0];
  docDeriveChoice.value = choice?.id ?? "__custom__";
  docDeriveVersion.value =
    choice?.id === "__custom__" || !choice
      ? `local-${crypto.randomUUID().slice(0, 8)}`
      : "";
}

function onDeriveSourceChange() {
  docDeriveTitleTouched.value = false;
  initDeriveNotation();
  docDeriveTitle.value = docDeriveSuggestedTitle.value;
}

function confirmDocDerive() {
  const source = docDeriveSource.value;
  const notation = docDeriveSpec.value;
  if (!source || !notation) return;
  const created = workbench.add(
    docDeriveTitle.value.trim() || docDeriveSuggestedTitle.value,
    documentFromSource(source.document, notation),
  );
  dialog.value = null;
  showNotice(`已基于《${source.title}》新建《${created}》`);
}

function startReuseDialog() {
  closeCreateMenu();
  if (token.value) void workbench.refresh();
  const first = reuseCandidates.value[0];
  reuseSelection.value = first?.key ?? "";
  reuseTitleTouched.value = false;
  reuseTitle.value = first?.title ?? "";
  dialog.value = "reuse";
}

function onReuseSelectionChange() {
  if (reuseTitleTouched.value) return;
  reuseTitle.value = reuseSelected.value?.title ?? "";
}

async function confirmReuse() {
  const candidate = reuseSelected.value;
  if (!candidate || reuseBusy.value) return;
  reuseBusy.value = true;
  try {
    let document = candidate.document;
    if (!document && candidate.assignment) {
      if (!token.value) throw new Error("登录后才能读取任务分派的当前文书");
      const workspace = await workbenchApi(token.value).open(
        candidate.assignment.id,
      );
      document = workspace.document;
    }
    if (!document) throw new Error("所选来源的文书内容暂不可读取");
    const created = workbench.add(
      reuseTitle.value.trim() || candidate.title,
      localCopy(document),
      candidate.origin,
    );
    dialog.value = null;
    showNotice(`已复用《${candidate.title}》为《${created}》`);
  } catch (failure) {
    error(failure);
  } finally {
    reuseBusy.value = false;
  }
}

function requestCreateTask() {
  closeCreateMenu();
  if (!token.value) {
    pendingTask.value = { mode: "create" };
    dialog.value = "login";
    return;
  }
  openTaskCreation();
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
    if (exportDocId.value === id) exportDocId.value = null;
    selectedDocs.value = selectedDocs.value.filter((item) => item !== id);
    showNotice(`已删除《${title}》`);
  }
}

function openSingleExport(entry: LocalEntry) {
  closeRowMenu();
  exportDocId.value = entry.id;
}

function openDoc(entry: LocalEntry) {
  closeRowMenu();
  detailId.value = null;
  workbench.open(entry.id);
}

function openSample(sample: BuiltinSample) {
  closeRowMenu();
  detailId.value = null;
  workbench.openSample(sample);
}

function copySample(sample: BuiltinSample) {
  const created = workbench.copySample(sample);
  showNotice(`已复制为《${created}》，可在副本中编辑`);
}

function copyActiveSample() {
  const entry = active.value;
  if (!entry?.sample) return;
  const created = workbench.duplicate(entry);
  showNotice(`已复制为《${created}》，可在副本中编辑`);
}

function useForTask(entry: LocalEntry) {
  closeRowMenu();
  detailId.value = null;
  if (!token.value) {
    pendingTask.value = { mode: "document", id: entry.id };
    dialog.value = "login";
    return;
  }
  openTaskCreation(entry.id);
}

function openTaskCreation(documentId?: string) {
  activeId.value = null;
  taskView.value = "created";
  page.value = "tasks";
  exitSelectMode();
  if (documentId) taskDraftDocument.value = documentId;
  writeRoute({ name: "tasks", view: "created" });
  taskCreateRequested.value = true;
  void workbench.refresh();
}

function openArchiveDialog() {
  if (!selectedDocs.value.length) return;
  archiveIds.value = [...selectedDocs.value];
  dialog.value = "archive";
}

function startSelectMode() {
  closeRowMenu();
  selectMode.value = true;
  selectedDocs.value = [];
}

function exitSelectMode() {
  selectMode.value = false;
  selectedDocs.value = [];
  closeRowMenu();
}

function toggleDocSelection(id: string) {
  const index = selectedDocs.value.indexOf(id);
  if (index >= 0) selectedDocs.value.splice(index, 1);
  else selectedDocs.value.push(id);
}

function clearSelectedDocs() {
  selectedDocs.value = [];
}

function toggleAllVisible() {
  const visible = localDocs.value.map(({ id }) => id);
  if (!visible.length) return;
  if (allVisibleSelected.value) {
    selectedDocs.value = selectedDocs.value.filter(
      (id) => !visible.includes(id),
    );
    return;
  }
  selectedDocs.value = [...new Set([...selectedDocs.value, ...visible])];
}

function onAppPointerDown(event: PointerEvent) {
  const target = event.target as HTMLElement | null;
  if (
    createMenuOpen.value &&
    !target?.closest(".create-menu") &&
    !target?.closest(".global-create")
  )
    closeCreateMenu();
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
  const intent = pendingTask.value;
  pendingTask.value = null;
  dialog.value = desktop && !device.value ? "device" : null;
  if (intent) {
    openTaskCreation(intent.mode === "document" ? intent.id : undefined);
    return;
  }
  go("tasks");
}

function cancelLogin() {
  pendingTask.value = null;
  dialog.value = null;
}

function closeDialog() {
  if (archiveBusy.value) return;
  if (dialog.value === "reuse" && reuseBusy.value) return;
  if (dialog.value === "login") {
    if (requestBusy.value) return;
    cancelLogin();
    return;
  }
  dialog.value = null;
}

function addTaskDocuments(
  entries: { title: string; document: ArgumentDocument }[],
) {
  for (const entry of entries)
    workbench.add(entry.title, entry.document, undefined, false);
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
    showNotice(`已导出 ${docs.length} 份文书`);
    exitSelectMode();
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
  if (preview.value || active.value?.sample) return;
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
  if (entry.sample) {
    showNotice("示例文书为只读样例，请先复制到我的文书");
    return;
  }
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
  if (entry.sample) {
    showNotice("示例文书为只读样例，没有本机版本历史");
    return;
  }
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
    if (createMenuOpen.value) {
      createMenuOpen.value = false;
      return;
    }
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
watch([docDeriveSpec, docDeriveSource], () => {
  if (dialog.value === "derive" && !docDeriveTitleTouched.value)
    docDeriveTitle.value = docDeriveSuggestedTitle.value;
});
watch(reuseSelection, () => {
  if (dialog.value === "reuse" && !reuseTitleTouched.value)
    reuseTitle.value = reuseSelected.value?.title ?? "";
});
watch(reuseCandidates, (candidates) => {
  if (dialog.value !== "reuse") return;
  if (candidates.some(({ key }) => key === reuseSelection.value)) return;
  reuseSelection.value = candidates[0]?.key ?? "";
  if (!reuseTitleTouched.value) reuseTitle.value = candidates[0]?.title ?? "";
});
watch(personalDocuments, (documents) => {
  const ids = new Set(documents.map(({ id }) => id));
  selectedDocs.value = selectedDocs.value.filter((id) => ids.has(id));
});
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
    .restore()
    .then(() => {
      readyForRouting.value = true;
      if (token.value) {
        device.value = localStorage.getItem(`arg.device.${owner.value}`) ?? "";
        if (desktop && !device.value && !dialog.value) dialog.value = "device";
      }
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
        <button
          ref="createButton"
          class="global-create"
          :class="{ active: createMenuOpen }"
          aria-label="新建"
          aria-haspopup="menu"
          :aria-expanded="createMenuOpen"
          title="新建文书或任务"
          :disabled="!initialized || importing"
          @click="toggleCreateMenu"
        >
          <AppIcon name="plus" :size="16" />
          <span class="create-label">新建</span>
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
        </div>
        <div v-else class="workspace-title">{{ pageTitle }}</div>
      </header>
      <div
        v-if="createMenuOpen"
        class="context-menu create-menu"
        role="menu"
        aria-label="新建"
        :style="createMenuStyle"
        @pointerdown.stop
      >
        <button
          class="create-menu-item"
          type="button"
          role="menuitem"
          @click="startCreateDocument"
        >
          <span class="create-menu-icon">
            <AppIcon name="file-text" :size="17" />
          </span>
          <span class="create-menu-copy">
            <strong>新建文书</strong>
            <small>导入文件、粘贴原文、派生或复用任务文书</small>
          </span>
          <AppIcon name="chevron-right" :size="14" class="menu-chevron" />
        </button>
        <button
          class="create-menu-item"
          type="button"
          role="menuitem"
          @click="requestCreateTask"
        >
          <span class="create-menu-icon">
            <AppIcon name="layers" :size="17" />
          </span>
          <span class="create-menu-copy">
            <strong>新建任务</strong>
            <small>基于已有或新增文书创建协作任务</small>
          </span>
          <AppIcon name="chevron-right" :size="14" class="menu-chevron" />
        </button>
      </div>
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
              <small v-if="active.sample" class="crumb-meta">示例文书</small>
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
              v-if="!active.sample"
              aria-label="保存当前版本"
              title="保存当前版本 (⌘S / Ctrl+S)"
              :disabled="!canSaveVersion || !!editingDocs[active.id]"
              @click="saveVersion"
            >
              <AppIcon name="bookmark" :size="15" />
              <span class="btn-text">保存当前版本</span>
            </button>
            <button
              v-if="!active.sample"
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
        <div v-if="active.sample" class="sample-banner" role="status">
          <AppIcon name="lock" :size="15" />
          <div class="sample-banner-copy">
            <strong>示例文书</strong>
            <span
              >只读原始样例，可直接阅读、查看论证图与导出；复制到我的文书后可自由编辑。</span
            >
          </div>
          <button class="primary btn-sm" @click="copyActiveSample">
            <AppIcon name="copy" :size="14" />复制到我的文书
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
            :readonly="!!preview || !!active.sample"
            :readonly-hint="
              active.sample
                ? '示例文书为只读样例，复制到我的文书后可编辑'
                : undefined
            "
            :allow-readonly-export="!!active.sample"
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
              点击左上角“新建”导入、粘贴或派生文书后，可从这里继续工作。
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
            <div class="list-heading-main">
              <h2 class="list-title">本机文书</h2>
              <span class="list-count">{{ localDocs.length }} 份</span>
            </div>
            <button
              v-if="localDocs.length && !selectMode"
              class="quiet btn-sm"
              @click="startSelectMode"
            >
              <AppIcon name="list-checks" :size="14" />选择
            </button>
            <button
              v-else-if="selectMode"
              class="quiet btn-sm"
              @click="exitSelectMode"
            >
              完成
            </button>
          </div>
          <div
            v-if="selectMode"
            class="library-select-bar"
            role="toolbar"
            aria-label="文书选择操作"
          >
            <span class="library-select-count"
              >已选 {{ selectedDocs.length }} 份</span
            >
            <button
              class="quiet btn-sm"
              :disabled="!localDocs.length"
              @click="toggleAllVisible"
            >
              {{ allVisibleSelected ? "取消全选" : "全选" }}
            </button>
            <button
              class="quiet btn-sm"
              :disabled="!selectedDocs.length"
              @click="clearSelectedDocs"
            >
              清除
            </button>
            <span class="library-select-spacer"></span>
            <button
              class="primary btn-sm"
              :disabled="!selectedDocs.length"
              @click="openArchiveDialog"
            >
              <AppIcon name="download" :size="14" />导出所选…
            </button>
          </div>
          <p v-if="!localDocs.length" class="empty-message">
            当前列表没有文书。点击左上角“新建”，从本地文件导入、粘贴原文、派生或复用任务文书；也可从下方示例文书开始体验。
          </p>
          <div v-else class="list-rows">
            <div
              v-for="entry in localDocs"
              :key="entry.id"
              class="resource-row doc-row"
              :class="{ selected: selectedDocs.includes(entry.id) }"
            >
              <label v-if="selectMode" class="row-check" @click.stop>
                <input
                  type="checkbox"
                  :checked="selectedDocs.includes(entry.id)"
                  :aria-label="`选择 ${entry.title}`"
                  @change="toggleDocSelection(entry.id)"
                />
              </label>
              <span class="resource-icon">
                <AppIcon name="file-text" :size="16" />
              </span>
              <button
                class="resource-title"
                @click="
                  selectMode ? toggleDocSelection(entry.id) : openDoc(entry)
                "
              >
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
              <div v-if="!selectMode" class="row-actions">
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
          <section class="sample-section" aria-labelledby="sample-heading">
            <div class="list-heading-row">
              <div class="list-heading-main">
                <h2 id="sample-heading" class="list-title">示例文书</h2>
                <span class="list-count">{{ builtinSamples.length }} 份</span>
              </div>
            </div>
            <p class="sample-intro">
              内置只读样例，可直接打开体验完整标注与论证图；复制到我的文书后可自由编辑。
            </p>
            <div class="list-rows">
              <div
                v-for="sample in builtinSamples"
                :key="sample.id"
                class="resource-row doc-row sample-row"
              >
                <span class="resource-icon sample-icon">
                  <AppIcon name="bookmark" :size="16" />
                </span>
                <button
                  class="resource-title"
                  :aria-label="`打开示例 ${sample.title}`"
                  @click="openSample(sample)"
                >
                  <span class="sample-title-line">
                    <strong>{{ sample.title }}</strong>
                    <span class="sample-badge">示例</span>
                  </span>
                  <small class="sample-desc">{{ sample.description }}</small>
                  <small class="doc-meta">
                    <span>{{ sample.document.annotations.length }} 命题</span>
                    <span>{{ sample.document.relations.length }} 关系</span>
                    <span
                      >规范
                      {{
                        notationVersionLabel(sample.document.notation.version)
                      }}</span
                    >
                  </small>
                </button>
                <div class="row-actions">
                  <button
                    class="sample-copy-btn"
                    :aria-label="`复制 ${sample.title} 到我的文书`"
                    :title="`复制 ${sample.title} 到我的文书`"
                    @click="copySample(sample)"
                  >
                    <AppIcon name="copy" :size="14" />
                    <span class="btn-text">复制到我的文书</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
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
              @click="openSingleExport(rowMenuEntry)"
            >
              <AppIcon name="download" :size="15" class="menu-icon" />
              <span class="menu-text">导出…</span>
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
              :start-open="taskCreateRequested"
              @created="workbench.refresh"
              @unauthorized="workbench.reportCloudError"
              @consumed-preset="taskDraftDocument = ''"
              @opened="taskCreateRequested = false"
              @add-documents="addTaskDocuments"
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
          active?.sample
            ? "示例文书 · 只读原始样例"
            : localStatus || (initialized ? "工作区就绪" : "正在读取本机文书")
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
        <a
          class="statusbar-beian"
          href="https://beian.miit.gov.cn/"
          target="_blank"
          rel="noopener noreferrer"
          >苏ICP备2026015844号</a
        >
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
    <div v-if="dialog" class="dialog-backdrop" @click.self="closeDialog">
      <section
        class="dialog stack"
        :class="{
          'dialog-mid': ['new-document', 'derive', 'reuse'].includes(dialog),
        }"
        role="dialog"
        aria-modal="true"
        :aria-label="dialogLabel"
      >
        <template v-if="dialog === 'new-document'">
          <header class="dialog-head">
            <div>
              <h2>新建文书</h2>
              <p class="muted small">选择素材来源，创建一份独立的个人文书。</p>
            </div>
            <button
              class="icon-btn"
              aria-label="关闭"
              title="关闭"
              @click="closeDialog"
            >
              <AppIcon name="x" :size="16" />
            </button>
          </header>
          <div class="source-grid">
            <button
              type="button"
              class="source-option"
              :disabled="!initialized || importing"
              @click="chooseImportFiles"
            >
              <span class="source-option-icon">
                <AppIcon name="upload" :size="18" />
              </span>
              <span class="source-option-copy">
                <strong>从本地文件导入</strong>
                <small>PDF、Word、纯文本、JSON、ZIP</small>
              </span>
            </button>
            <button
              type="button"
              class="source-option"
              :disabled="!initialized"
              @click="openPasteDialog"
            >
              <span class="source-option-icon">
                <AppIcon name="file-text" :size="18" />
              </span>
              <span class="source-option-copy">
                <strong>从剪贴板粘贴原文</strong>
                <small>粘贴裁判文书原文并选择适用规范</small>
              </span>
            </button>
            <button
              type="button"
              class="source-option"
              :disabled="!personalDocuments.length"
              @click="startDeriveDialog"
            >
              <span class="source-option-icon">
                <AppIcon name="copy" :size="18" />
              </span>
              <span class="source-option-copy">
                <strong>从已有文书派生</strong>
                <small>复制原文与案例信息，选择规范版本</small>
              </span>
            </button>
            <button
              type="button"
              class="source-option"
              :disabled="!reuseCandidates.length"
              @click="startReuseDialog"
            >
              <span class="source-option-icon">
                <AppIcon name="layers" :size="18" />
              </span>
              <span class="source-option-copy">
                <strong>从任务成果复用</strong>
                <small>从已有任务分派或已另存的成果创建独立文书</small>
              </span>
            </button>
          </div>
          <p
            v-if="!personalDocuments.length && !reuseCandidates.length"
            class="muted small"
          >
            还没有可派生的文书或任务成果，可以先从本地文件导入或粘贴原文。
          </p>
          <div class="dialog-actions">
            <button type="button" @click="closeDialog">取消</button>
          </div>
        </template>
        <template v-else-if="dialog === 'paste'">
          <header class="dialog-head">
            <div>
              <h2>新建文书 · 粘贴原文</h2>
              <p class="muted small">
                适用规范在创建时绑定，之后如需其他规范请派生新文书。
              </p>
            </div>
            <button
              class="icon-btn"
              aria-label="关闭"
              title="关闭"
              @click="closeDialog"
            >
              <AppIcon name="x" :size="16" />
            </button>
          </header>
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
              <button
                type="button"
                class="quiet"
                @click="dialog = 'new-document'"
              >
                返回来源选择
              </button>
              <span class="detail-actions-spacer"></span>
              <button type="button" @click="closeDialog">取消</button>
              <button class="primary">创建文书</button>
            </div>
          </form>
        </template>
        <template v-else-if="dialog === 'derive'">
          <header class="dialog-head">
            <div>
              <h2>新建文书 · 从已有文书派生</h2>
              <p class="muted small">
                新文书复制原文与案例信息，不继承命题、关系和版本历史。
              </p>
            </div>
            <button
              class="icon-btn"
              aria-label="关闭"
              title="关闭"
              @click="closeDialog"
            >
              <AppIcon name="x" :size="16" />
            </button>
          </header>
          <form class="stack" @submit.prevent="confirmDocDerive">
            <label class="field"
              >源文书
              <select
                v-model="docDeriveSourceId"
                @change="onDeriveSourceChange"
              >
                <option value="" disabled>选择已有文书</option>
                <option
                  v-for="entry in personalDocuments"
                  :key="entry.id"
                  :value="entry.id"
                >
                  {{ entry.title }} · 规范
                  {{ notationVersionLabel(entry.document.notation.version) }}
                </option>
              </select>
            </label>
            <label class="field"
              >文书名称
              <input
                v-model="docDeriveTitle"
                @input="docDeriveTitleTouched = true"
                placeholder="新文书名称"
              />
            </label>
            <label class="field"
              >适用规范
              <select v-model="docDeriveChoice">
                <option
                  v-for="choice in notationChoices"
                  :key="choice.id"
                  :value="choice.id"
                >
                  {{ choice.name }}
                </option>
                <option value="__custom__">新建自定义规范版本…</option>
              </select>
            </label>
            <label v-if="docDeriveChoice === '__custom__'" class="field"
              >新规范版本标识
              <input v-model="docDeriveVersion" placeholder="例如 local-2026" />
            </label>
            <p v-if="docDeriveChoice === '__custom__'" class="muted small">
              将沿用内置规范的定义，以新的版本标识绑定到新文书。
            </p>
            <p v-if="!docDeriveSpec" class="form-error" role="alert">
              请填写规范版本标识
            </p>
            <p v-else-if="docDeriveSameNotation" class="muted small">
              新文书将使用与源文书相同的规范版本，但仍是一份独立的空白标注文书。
            </p>
            <div class="dialog-actions">
              <button
                type="button"
                class="quiet"
                @click="dialog = 'new-document'"
              >
                返回来源选择
              </button>
              <span class="detail-actions-spacer"></span>
              <button type="button" @click="closeDialog">取消</button>
              <button
                class="primary"
                :disabled="!docDeriveSource || !docDeriveSpec"
              >
                创建文书
              </button>
            </div>
          </form>
        </template>
        <template v-else-if="dialog === 'reuse'">
          <header class="dialog-head">
            <div>
              <h2>新建文书 · 从任务成果复用</h2>
              <p class="muted small">
                复用会创建独立的个人文书，不携带他人提交、教学答案或回放。
              </p>
            </div>
            <button
              class="icon-btn"
              aria-label="关闭"
              title="关闭"
              :disabled="reuseBusy"
              @click="closeDialog"
            >
              <AppIcon name="x" :size="16" />
            </button>
          </header>
          <form class="stack" @submit.prevent="confirmReuse">
            <p v-if="!reuseCandidates.length" class="muted small">
              还没有可复用的任务文书。可先在“我的任务”中打开分派，或把分派成果另存到“我的文书”。
            </p>
            <template v-else>
              <label class="field"
                >来源
                <select
                  v-model="reuseSelection"
                  :disabled="reuseBusy"
                  @change="onReuseSelectionChange"
                >
                  <option
                    v-for="candidate in reuseCandidates"
                    :key="candidate.key"
                    :value="candidate.key"
                  >
                    {{ candidate.title }} · {{ candidate.subtitle }}
                  </option>
                </select>
              </label>
              <p v-if="reuseSelected" class="muted small">
                {{ reuseSelected.subtitle }}
              </p>
              <label class="field"
                >文书名称
                <input
                  v-model="reuseTitle"
                  :disabled="reuseBusy"
                  @input="reuseTitleTouched = true"
                  placeholder="新文书名称"
                />
              </label>
            </template>
            <div class="dialog-actions">
              <button
                type="button"
                class="quiet"
                :disabled="reuseBusy"
                @click="dialog = 'new-document'"
              >
                返回来源选择
              </button>
              <span class="detail-actions-spacer"></span>
              <button type="button" :disabled="reuseBusy" @click="closeDialog">
                取消
              </button>
              <button class="primary" :disabled="reuseBusy || !reuseSelected">
                {{ reuseBusy ? "正在复用…" : "复用为独立文书" }}
              </button>
            </div>
          </form>
        </template>
        <template v-else-if="dialog === 'login'">
          <h2>微信登录</h2>
          <p v-if="pendingTask" class="muted small">
            {{
              pendingTask.mode === "document"
                ? "登录后将使用所选文书进入任务创建。"
                : "登录后将进入任务创建流程。"
            }}
          </p>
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
            <button :disabled="requestBusy" @click="cancelLogin">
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
            <button @click="closeDialog">返回编辑</button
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
          <header class="dialog-head">
            <div>
              <h2>导出所选 {{ archiveDocs.length }} 份文书</h2>
              <p class="muted small">
                导出范围来自文书列表中的选择，可关闭后返回列表调整。
              </p>
            </div>
            <button
              class="icon-btn"
              aria-label="关闭"
              title="关闭"
              :disabled="archiveBusy"
              @click="closeDialog"
            >
              <AppIcon name="x" :size="16" />
            </button>
          </header>
          <form class="stack" @submit.prevent="archive">
            <div class="archive-pick">
              <div class="archive-pick-head">
                <strong>已选文书</strong>
                <button
                  type="button"
                  class="quiet btn-sm"
                  :disabled="archiveBusy"
                  @click="closeDialog"
                >
                  返回列表调整
                </button>
              </div>
              <div class="archive-list">
                <div
                  v-for="entry in archiveDocs"
                  :key="entry.id"
                  class="archive-item archive-item-fixed"
                >
                  <span>{{ entry.title }}</span>
                  <small
                    >{{ entry.document.annotations.length }} 命题 ·
                    {{ entry.document.relations.length }} 关系</small
                  >
                </div>
              </div>
            </div>
            <p v-if="archiveHasErrors" class="form-error" role="alert">
              所选文书中存在结构错误，请先打开对应文书修复后再批量导出。
            </p>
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
                @click="closeDialog"
              >
                关闭
              </button>
              <button
                class="primary"
                :disabled="
                  archiveBusy ||
                  !archiveFormats.length ||
                  !archiveDocs.length ||
                  archiveHasErrors
                "
              >
                下载 ZIP
              </button>
            </div>
          </form>
        </template>
        <template v-else-if="dialog === 'device'">
          <h2>这台电脑的用途</h2>
          <p>
            当前身份
            {{
              owner
            }}。个人设备可自动同步已分派文书的更改。个人文书需在“我的文书”中选中并确认上传。
          </p>
          <div class="dialog-actions">
            <button @click="closeDialog">稍后选择</button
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
            <code :title="`独立个人文书编号 ${shortDocRef(detailEntry.id)}`"
              >独立个人文书 · {{ shortDocRef(detailEntry.id) }}</code
            >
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
        <button @click="openSingleExport(detailEntry)">
          <AppIcon name="download" :size="14" />导出…
        </button>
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
  <DocumentExportDialog
    v-if="exportDocEntry"
    :key="exportDocEntry.id"
    :entry="exportDocEntry"
    @close="exportDocId = null"
  />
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
