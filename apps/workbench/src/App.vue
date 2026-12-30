<script setup lang="ts">
import { clearSearch } from "./searchKeys";
import { vModalFocus } from "./modalFocus";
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
import { ApiError, demoEnabled, workbenchApi, type ApiResult } from "./api";
import { cloneDocument, originSummary } from "./cloudDocuments";
import {
  download,
  exportArchive,
  metadataFields,
  readFile,
  textDocument,
  type ArchiveFormat,
} from "./files";
import type { LocalEntry } from "./library";
import { versionTagLabels, type VersionTag } from "./versionHistory";
import {
  hashForRoute,
  parseRoute,
  type TaskView,
  type WorkbenchPage,
  type WorkbenchRoute,
} from "./routing";
import { useWorkbench } from "./useWorkbench";
import { builtinSamples, findSample, type BuiltinSample } from "./samples";
import { roleLabel } from "./taskDisplay";
import type { Assignment } from "./taskParticipation";
import TaskCenter from "./TaskCenter.vue";

const DocumentEditor = defineAsyncComponent(
  () => import("./DocumentEditor.vue"),
);
const CloudExports = defineAsyncComponent(() => import("./CloudExports.vue"));
const CloudReview = defineAsyncComponent(() => import("./CloudReview.vue"));
const ReviewWorkspace = defineAsyncComponent(
  () => import("./ReviewWorkspace.vue"),
);
const DocumentPhaseBar = defineAsyncComponent(
  () => import("./DocumentPhaseBar.vue"),
);
const VersionHistory = defineAsyncComponent(
  () => import("./VersionHistory.vue"),
);
const DeviceLogin = defineAsyncComponent(() => import("./DeviceLogin.vue"));
const DocumentExportDialog = defineAsyncComponent(
  () => import("./DocumentExportDialog.vue"),
);
const TaskCreateDialog = defineAsyncComponent(
  () => import("./TaskCreateDialog.vue"),
);
const TaskPage = defineAsyncComponent(() => import("./TaskPage.vue"));
const ActionInbox = defineAsyncComponent(() => import("./ActionInbox.vue"));
const ProfilePage = defineAsyncComponent(() => import("./ProfilePage.vue"));

type TaskCreatePreset = {
  type?: "research" | "teaching";
  title?: string;
  learners?: string[];
  material?: string;
};
type PendingTask =
  { mode: "task"; preset?: TaskCreatePreset } | { mode: "document" } | null;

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
  saveStatus,
  recordingFailure,
  notice,
  requestBusy,
  tabs,
  token,
  owner,
  identity,
  sessionExpired,
  restoreFailed,
} = workbench;

const page = ref<WorkbenchPage>("welcome");
const taskFilter = ref<"all" | "annotator" | "reviewer">("all");
const taskView = ref<TaskView>("assigned");
const fileInput = ref<HTMLInputElement>();
const dialog = ref<
  | "new-document"
  | "paste"
  | "copy"
  | "login"
  | "submit"
  | "archive"
  | "metadata"
  | "logout-confirm"
  | null
>(null);
const createMenuOpen = ref(false);
const pendingTask = ref<PendingTask>(null);
const taskCreateOpen = ref(false);
const createTaskForm = ref<{ selectCreated: (id: string) => void }>();
function returnToTask(id: string) {
  if (!taskCreateOpen.value) return false;
  createTaskForm.value?.selectCreated(id);
  return true;
}
const taskCreatePreset = ref<TaskCreatePreset | null>(null);
const taskDetailId = ref<string | null>(null);
const selectMode = ref(false);
const selectedDocs = ref<string[]>([]);
const exportDocId = ref<string | null>(null);
const demoIdentity = ref("demo-student");
const cloudExportsOpen = ref(false);
const exportItemIds = ref<string[]>([]);
const cloudReviewOpen = ref(false);
const reviewEditing = ref(false);
const reviewWorkspace = ref<{
  startConfirm: () => void;
  selectFinal: () => void;
}>();
const reviewReady = ref(false);
const reviewStageReady = ref(false);
const reviewReason = ref("");
const workflowBanner = ref<{
  text: string;
  actionLabel: string;
  action: () => void;
} | null>(null);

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
const createMetadata = ref<Record<string, string>>({ kind: "原始判决书" });
const batchMetadata = ref({ kind: "", category: "", cause: "" });
const query = ref("");
const desktop = Boolean(window.argDesktop);
let menuCommandCleanup: (() => void) | undefined;
const readyForRouting = ref(false);
const storedSidebar = localStorage.getItem("arg.sidebar.collapsed");
const sidebarCollapsed = ref(
  storedSidebar === null ? window.innerWidth < 1080 : storedSidebar === "true",
);
const rowMenu = ref<{ id: string; x: number; y: number } | null>(null);
const detailId = ref<string | null>(null);
const deleteDocId = ref<string | null>(null);
const archiveIds = ref<string[]>([]);
const copySourceId = ref("");
const copyTitle = ref("");
const copyTitleTouched = ref(false);
const copyIncludeAnnotations = ref(true);
const copyNotationKey = ref("");
const copyNotationVersion = ref("");

const loggedIn = computed(() => Boolean(token.value));
const workspaceLocked = computed(
  () => sessionExpired.value && library.value.length > 0,
);
const activeEditLock = computed(() => {
  const entry = active.value;
  if (!entry || !entry.cloud || entry.assignment || entry.sample)
    return "owned";
  return workbench.editAccess(entry.id);
});
const showWorkspace = computed(() => loggedIn.value || workspaceLocked.value);
const cloudDocuments = computed(() =>
  library.value.filter((entry) => entry.cloud && !entry.sample),
);
const personalDocuments = computed(() =>
  library.value.filter(
    (entry) => entry.cloud && !entry.assignment && !entry.sample,
  ),
);
const filteredDocuments = computed(() =>
  personalDocuments.value.filter(
    (entry) =>
      !query.value ||
      entry.title
        .toLocaleLowerCase()
        .includes(query.value.trim().toLocaleLowerCase()),
  ),
);
const recent = computed(() =>
  [...cloudDocuments.value].sort((a, b) => b.updated - a.updated).slice(0, 5),
);
const pageTitle = computed(
  () =>
    ({
      welcome: "概览",
      library: "我的文书",
      tasks: "我的任务",
      notifications: "通知",
      me: "我的",
    })[page.value] ?? "工作台",
);
const activeTeaching = computed(
  () =>
    cloudTasks.value.find(({ id }) => id === active.value?.assignment?.taskId)
      ?.teaching ?? false,
);
const isResearchReview = computed(
  () =>
    Boolean(token.value) &&
    Boolean(active.value?.assignment?.actions?.compare) &&
    !activeTeaching.value,
);
const workflowDirty = computed(() => {
  const entry = active.value;
  return Boolean(
    entry &&
    (entry.dirty ||
      entry.pendingSave ||
      entry.pendingSubmission ||
      entry.conflict),
  );
});
const stagePrimary = computed(() => {
  const assignment = active.value?.assignment;
  if (!assignment) return null;
  if (assignment.actions?.compare && !isResearchReview.value)
    return {
      kind: "open-review" as const,
      label: activeTeaching.value ? "作业批阅" : "标注比对",
    };
  if (assignment.role === "reviewer") {
    if (reviewEditing.value)
      return { kind: "back-review" as const, label: "返回比对" };
    if (assignment.finalized)
      return { kind: "final" as const, label: "查看最终版本" };
    if (!(assignment.reviewReady || reviewStageReady.value))
      return {
        kind: "observe" as const,
        label: assignment.stage === "cut" ? "查看切割进度" : "查看标注进度",
      };
    return {
      kind: "confirm" as const,
      label: assignment.stage === "cut" ? "确认统一切割" : "确认定稿",
    };
  }
  if (assignment.finalized)
    return {
      kind: "final" as const,
      label: activeTeaching.value ? "查看反馈" : "查看最终版本",
    };
  if (assignment.closed)
    return {
      kind: "waiting" as const,
      label:
        assignment.stage === "cut"
          ? "等待统一切割"
          : activeTeaching.value
            ? "等待批阅"
            : "等待裁定",
    };
  return {
    kind: "submit" as const,
    label: active.value?.pendingSubmission
      ? "重试原提交"
      : activeTeaching.value
        ? "提交练习"
        : assignment.stage === "cut"
          ? "提交切割"
          : "提交标注",
  };
});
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
const createMetadataFields = computed(
  () => metadataFields[createMetadata.value.kind ?? "原始判决书"] ?? {},
);
const hiddenSelected = computed(() => {
  if (!query.value.trim()) return 0;
  const visible = new Set(filteredDocuments.value.map((entry) => entry.id));
  return selectedDocs.value.filter((id) => !visible.has(id)).length;
});
const allVisibleSelected = computed(
  () =>
    filteredDocuments.value.length > 0 &&
    filteredDocuments.value.every(({ id }) => selectedDocs.value.includes(id)),
);
const copySource = computed(() =>
  personalDocuments.value.find(({ id }) => id === copySourceId.value),
);
const taskDetailTask = computed(() =>
  cloudTasks.value.find(({ id }) => id === taskDetailId.value),
);
const librarySections = computed<
  {
    key: string;
    title?: string;
    docs: LocalEntry[];
  }[]
>(() => {
  const docs = filteredDocuments.value;
  const independent: LocalEntry[] = [];
  const groups = new Map<string, { title: string; docs: LocalEntry[] }>();
  for (const entry of docs) {
    const summary = originSummary(entry.cloud?.origin, cloudTasks.value);
    const taskId =
      entry.cloud?.origin &&
      typeof entry.cloud.origin === "object" &&
      typeof (entry.cloud.origin as Record<string, unknown>).task === "string"
        ? ((entry.cloud.origin as Record<string, unknown>).task as string)
        : undefined;
    if (taskId && summary) {
      const group = groups.get(taskId) ?? {
        title: summary.taskTitle ?? "来自任务的文书",
        docs: [],
      };
      group.docs.push(entry);
      groups.set(taskId, group);
    } else {
      independent.push(entry);
    }
  }
  const sections: { key: string; title?: string; docs: LocalEntry[] }[] = [];
  if (independent.length)
    sections.push({
      key: "independent",
      ...(groups.size || sections.length ? { title: "独立文书" } : {}),
      docs: independent,
    });
  for (const [taskId, group] of groups)
    sections.push({
      key: "task:" + taskId,
      title: group.title,
      docs: group.docs,
    });
  return sections;
});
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
  for (const entry of personalDocuments.value) {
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
const copyNotationSpec = computed<ArgumentDocument["notation"] | null>(() => {
  if (copyNotationKey.value === "__custom__") {
    const base = notationChoices.value[0]?.notation;
    const version = copyNotationVersion.value.trim();
    if (!base || !version) return null;
    return {
      ...(JSON.parse(JSON.stringify(base)) as ArgumentDocument["notation"]),
      version,
    };
  }
  return (
    notationChoices.value.find(({ id }) => id === copyNotationKey.value)
      ?.notation ?? null
  );
});
const copySameNotation = computed(
  () =>
    !!copyNotationSpec.value &&
    !!copySource.value &&
    JSON.stringify(copyNotationSpec.value) ===
      JSON.stringify(copySource.value.document.notation),
);
const copyNotationLabel = computed(() => {
  const notation = copyNotationSpec.value;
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
const copySuggestedTitle = computed(() => {
  const source = copySource.value;
  if (!source) return "新文书";
  const base =
    !copyIncludeAnnotations.value &&
    copyNotationSpec.value &&
    !copySameNotation.value
      ? `${source.title} · ${copyNotationLabel.value}`
      : source.title;
  return uniqueCopyTitle(
    base,
    personalDocuments.value
      .filter(({ id }) => id !== source.id)
      .map(({ title }) => title),
  );
});
function uniqueCopyTitle(base: string, existing: string[]) {
  const used = new Set(existing.map((name) => name.trim()).filter(Boolean));
  const stem = base.trim() || "未命名文书";
  if (!used.has(stem)) return stem;
  const numbered = /^(.*)（(\d+)）$/.exec(stem);
  const root = numbered ? numbered[1]! : stem;
  let next = numbered ? Number(numbered[2]) + 1 : 2;
  while (used.has(`${root}（${next}）`)) next++;
  return `${root}（${next}）`;
}
const dialogLabel = computed(
  () =>
    ({
      "new-document": "新建文书",
      paste: "粘贴原文",
      metadata: "批量设置属性",
      copy: "复制文书",
      login: "微信登录",
      submit: "确认提交",
      archive: "批量导出",
      "logout-confirm": "退出登录",
    })[dialog.value ?? "new-document"] ?? "对话框",
);
const activeTaskTeaching = computed(() => {
  const taskId = active.value?.assignment?.taskId;
  return taskId
    ? Boolean(cloudTasks.value.find((task) => task.id === taskId)?.teaching)
    : false;
});
const teachingRecordingNotice = ref<{ id: string; record: boolean } | null>(
  null,
);
watch(
  () =>
    [
      active.value?.assignment?.id,
      active.value?.assignment?.role,
      activeTaskTeaching.value,
      token.value,
    ] as const,
  async ([assignmentId, role, teaching, credential]) => {
    if (!assignmentId || role !== "annotator" || !teaching || !credential) {
      teachingRecordingNotice.value = null;
      return;
    }
    try {
      const value = await workbenchApi(credential).lessonPolicy(assignmentId);
      if (
        token.value === credential &&
        active.value?.assignment?.id === assignmentId
      )
        teachingRecordingNotice.value = {
          id: assignmentId,
          record: value.policy.record,
        };
    } catch {
      if (
        token.value === credential &&
        active.value?.assignment?.id === assignmentId
      )
        teachingRecordingNotice.value = null;
    }
  },
  { immediate: true },
);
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
  if (!entry.cloud && !entry.assignment) return false;
  if (!token.value) return false;
  if (entry.cloud) return !entry.conflict;
  return Boolean(entry.assignment?.actions?.save && !entry.conflict);
});
const notificationLabels: Record<string, string> = {
  accepted: "有成员接受任务",
  invited: "任务邀请",
  assigned: "文书已分派",
  submitted: "有新提交",
  "review-ready": "待裁定",
  due: "临近截止",
  closed: "提交已关闭",
  aligned: "统一切分已确认",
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

function originText(entry: LocalEntry) {
  if (entry.assignment) {
    const parts = [`来源任务 ${entry.assignment.title}`];
    if (entry.assignment.inviter)
      parts.push(`分派者 ${entry.assignment.inviter}`);
    return parts.join(" · ");
  }
  if (!entry.cloud) return "";
  const summary = originSummary(entry.cloud.origin, cloudTasks.value);
  if (!summary) return "";
  const parts = [
    summary.taskTitle ? `${summary.label} ${summary.taskTitle}` : summary.label,
  ];
  if (summary.inviter) parts.push(`分派者 ${summary.inviter}`);
  return parts.join(" · ");
}

function cloudCreatedAt(entry: LocalEntry) {
  const value = entry.cloud?.created ?? entry.cloud?.history[0]?.created;
  return value ? Date.parse(value) || entry.updated : entry.updated;
}

function cloudUpdatedAt(entry: LocalEntry) {
  const value =
    entry.cloud?.updated ??
    entry.cloud?.history.at(-1)?.created ??
    new Date(entry.updated).toISOString();
  return value;
}

function initialOf(name: string | null | undefined) {
  const text = (name ?? "").trim();
  return text ? Array.from(text)[0]!.toUpperCase() : "·";
}

function tabTooltip(id: string) {
  const entry = library.value.find((item) => item.id === id);
  if (!entry) return "";
  if (entry.sample) return `${entry.title} · 体验案例`;
  if (entry.assignment)
    return `${entry.title} · ${entry.assignment.title} · ${roleLabel(entry.assignment.role)}`;
  return entry.title;
}

function toggleSidebar() {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  localStorage.setItem("arg.sidebar.collapsed", String(sidebarCollapsed.value));
}

function currentRoute(): WorkbenchRoute {
  if (active.value?.sample) return { name: "experience" };
  if (activeId.value) return { name: "document", id: activeId.value };
  if (page.value === "tasks")
    return {
      name: "tasks",
      view: taskView.value,
      id: taskDetailId.value ?? undefined,
    };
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

function openTrialCase() {
  const sample = findSample("sample-labor");
  if (sample) workbench.openSample(sample);
  return sample;
}

function leaveTrial() {
  const trial = active.value;
  if (trial?.sample) {
    page.value = "welcome";
    activeId.value = null;
    workbench.close(trial.id);
  }
  writeRoute({ name: "welcome" }, true);
  if (!loggedIn.value) window.history.replaceState(null, "", "#/");
}

function applyRoute(hash: string) {
  const route = parseRoute(hash);
  taskDetailId.value = route.name === "tasks" ? (route.id ?? null) : null;
  if (route.name === "experience") {
    openTrialCase();
    return;
  }
  if (route.name === "document") {
    const entry = library.value.find(({ id }) => id === route.id);
    if (entry?.sample) {
      activeId.value = entry.id;
      return;
    }
    if (entry) {
      if (activeId.value !== entry.id) workbench.open(entry.id);
      return;
    }
    if (route.id === "sample-labor") {
      openTrialCase();
      return;
    }
    if (!showWorkspace.value) {
      notice.value = "请先微信登录后访问正式文书。";
      window.history.replaceState(null, "", "#/");
      return;
    }
    notice.value = "未找到该文书，可能已被移除或尚未同步。";
    activeId.value = null;
    page.value = "welcome";
    window.history.replaceState(null, "", hashForRoute({ name: "welcome" }));
    return;
  }
  activeId.value = null;
  if (!showWorkspace.value) {
    page.value = "welcome";
    window.history.replaceState(null, "", "#/");
    return;
  }
  page.value = route.name;
  if (route.name !== "library") exitSelectMode();
  if (route.name === "tasks") {
    taskView.value = route.view;
    if (token.value) void workbench.refreshTasks();
  } else if (route.name === "notifications") {
    if (token.value) void refreshNotifications();
  }
}

function onHashChange() {
  if (!readyForRouting.value || hashIsCurrent(location.hash)) return;
  applyRoute(location.hash);
}

async function refreshWechatIdentity() {
  const session = token.value;
  if (!session || !identity.value) return;
  try {
    const me = await workbenchApi(session).myIdentity();
    if (token.value === session && identity.value?.id === me.id)
      identity.value = me;
  } catch (e) {
    if (token.value === session && e instanceof ApiError && e.status === 401)
      workbench.reportCloudError(e);
  }
}
function go(next: WorkbenchPage) {
  if (next === "me") void refreshWechatIdentity();
  taskDetailId.value = null;
  activeId.value = null;
  page.value = next;
  closeCreateMenu();
  if (next !== "library") exitSelectMode();
  writeRoute(
    next === "tasks" ? { name: "tasks", view: taskView.value } : { name: next },
  );
  if (next === "tasks" && token.value) void workbench.refreshTasks();
  if (next === "notifications" && token.value) void refreshNotifications();
}

function goTasks() {
  taskFilter.value = "all";
  taskView.value = "assigned";
  go("tasks");
}

function selectTaskView(
  next: TaskView,
  filter: typeof taskFilter.value = "all",
) {
  taskFilter.value = filter;
  taskView.value = next;
  if (!activeId.value && page.value === "tasks")
    writeRoute({ name: "tasks", view: next }, true);
  if (next === "created" && token.value) void workbench.refreshTasks();
}

watch(owner, () => {
  cloudExportsOpen.value = cloudReviewOpen.value = false;
  reviewEditing.value = false;
  reviewStageReady.value = false;
  workflowBanner.value = null;
  versionHistoryOpen.value = false;
  preview.value = null;
  editingDocs.value = {};
  cloudNotifications.value = [];
  taskView.value = "assigned";
  taskDetailId.value = null;
  taskCreateOpen.value = false;
});

watch(
  () => token.value,
  (next, previous) => {
    if (previous && !next && !sessionExpired.value) {
      page.value = "welcome";
      activeId.value = null;
      if (readyForRouting.value) writeRoute({ name: "welcome" }, true);
    }
  },
);

watch(activeId, (id) => {
  reviewEditing.value = false;
  workflowBanner.value = null;
  reviewReady.value = false;
  reviewStageReady.value = false;
  reviewReason.value = "";
  cloudReviewOpen.value = Boolean(
    active.value?.assignment?.actions?.compare && activeTeaching.value,
  );
  versionHistoryOpen.value = false;
  preview.value = null;
  if (!readyForRouting.value) return;
  if (id) {
    const entry = library.value.find((item) => item.id === id);
    if (entry?.sample) writeRoute({ name: "experience" });
    else writeRoute({ name: "document", id });
  } else writeRoute(currentRoute(), true);
});

const inbox = ref<{
  refresh: () => Promise<void>;
  confirmations: unknown[];
  loading: boolean;
  message: string;
}>();
async function refreshNotifications() {
  const session = token.value;
  if (!session) return;
  try {
    void inbox.value?.refresh();
    const rows = await workbenchApi(session).notifications();
    if (session === token.value) cloudNotifications.value = rows;
  } catch (failure) {
    if (session === token.value) workbench.reportCloudError(failure);
  }
}

const openingNotice = ref("");
let noticeRequest = 0;
watch(
  [page, token, activeId],
  () => {
    openingNotice.value = "";
  },
  { flush: "sync" },
);
async function openNotification(id: string) {
  if (openingNotice.value) return;
  const session = token.value;
  openingNotice.value = id;
  const request = ++noticeRequest;
  const current = () =>
    session === token.value &&
    request === noticeRequest &&
    openingNotice.value === id &&
    page.value === "notifications";
  let loaded = false;
  try {
    const api = workbenchApi(session);
    const noticeItem = await api.notification(id);
    if (!current()) return;
    loaded = true;
    if (!noticeItem.read) {
      void api
        .markNotificationRead(id)
        .then(() => {
          if (session === token.value)
            cloudNotifications.value = cloudNotifications.value.map((item) =>
              item.id === id ? { ...item, read: true } : item,
            );
        })
        .catch(() => {
          /* Keep the unread marker until the server confirms. */
        });
    }
    await workbench.refreshTasks();
    if (!current()) return;
    const assignment = assignments.value.find(
      (item) => item.id === noticeItem.assignmentId,
    );
    if (assignment) {
      await workbench.openAssignment(assignment);
      return;
    }
    const task = cloudTasks.value.find((item) => item.id === noticeItem.taskId);
    if (task?.canManage) {
      taskView.value = "created";
      page.value = "tasks";
      openTaskDetail(task);
    } else goTasks();
  } catch (failure) {
    if (!current()) return;
    if (
      !loaded &&
      failure instanceof ApiError &&
      [403, 404, 410].includes(failure.status)
    )
      cloudNotifications.value = cloudNotifications.value.filter(
        (item) => item.id !== id,
      );
    workbench.reportCloudError(failure);
  } finally {
    if (current()) openingNotice.value = "";
  }
}

function openRecent(entry: LocalEntry) {
  workbench.open(entry.id);
}

function leaveCreateMenu(event: FocusEvent) {
  if (
    event.relatedTarget instanceof Node &&
    !(event.currentTarget as HTMLElement).contains(event.relatedTarget)
  )
    closeCreateMenu();
}

function toggleCreateMenu() {
  if (createMenuOpen.value) {
    closeCreateMenu();
    return;
  }
  createMenuOpen.value = true;
  closeRowMenu();
}

function closeCreateMenu() {
  createMenuOpen.value = false;
}

function openLogin(intent: PendingTask = null) {
  pendingTask.value = intent;
  dialog.value = "login";
}

function requireLogin(intent: PendingTask = null) {
  if (token.value) return true;
  openLogin(intent);
  return false;
}

function startCreateDocument() {
  closeCreateMenu();
  if (!requireLogin({ mode: "document" })) return;
  if (!createNotationKey.value)
    createNotationKey.value = notationChoices.value[0]?.id ?? "";
  dialog.value = "new-document";
}

function chooseImportFiles() {
  closeCreateMenu();
  dialog.value = null;
  fileInput.value?.click();
}

function openPasteDialog() {
  if (!createNotationKey.value)
    createNotationKey.value = notationChoices.value[0]?.id ?? "";
  createMetadata.value = { kind: "原始判决书" };
  dialog.value = "paste";
}

function startCopyDialog(entry: LocalEntry) {
  closeRowMenu();
  detailId.value = null;
  copySourceId.value = entry.id;
  copyIncludeAnnotations.value = true;
  copyTitleTouched.value = false;
  initCopyNotation();
  copyTitle.value = copySuggestedTitle.value;
  dialog.value = "copy";
}

function initCopyNotation() {
  const source = copySource.value;
  const current = source ? JSON.stringify(source.document.notation) : "";
  const alternative = notationChoices.value.find(
    ({ notation }) => JSON.stringify(notation) !== current,
  );
  const choice = alternative ?? notationChoices.value[0];
  copyNotationKey.value = choice?.id ?? "__custom__";
  copyNotationVersion.value =
    choice?.id === "__custom__" || !choice
      ? `local-${crypto.randomUUID().slice(0, 8)}`
      : "";
}

async function confirmCopy() {
  const source = copySource.value;
  if (!source) return;
  const includeAnnotations = copyIncludeAnnotations.value;
  const spec = copyNotationSpec.value;
  if (!includeAnnotations && !spec) return;
  const notation = includeAnnotations ? undefined : spec!;
  const title = copyTitle.value.trim() || copySuggestedTitle.value;
  dialog.value = null;
  await workbench.duplicate(
    source,
    { title, includeAnnotations, notation },
    true,
  );
}

function requestLogout() {
  if (workbench.hasUnsavedChanges.value) dialog.value = "logout-confirm";
  else void completeLogout(false);
}

async function completeLogout(discard: boolean) {
  const done = await workbench.signOut(discard);
  if (!done) return;
  dialog.value = null;
  page.value = "welcome";
  activeId.value = null;
}

function requestCreateTask(preset: TaskCreatePreset | null = null) {
  closeCreateMenu();
  if (!requireLogin({ mode: "task", preset: preset ?? undefined })) return;
  openTaskCreate(preset ?? null);
}

function openTaskCreate(preset: TaskCreatePreset | null) {
  closeCreateMenu();
  taskCreatePreset.value = preset;
  taskCreateOpen.value = true;
  if (token.value) void workbench.refreshTasks();
}

async function imports(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  if (!files.length) return;
  input.value = "";
  importing.value = true;
  let count = 0;
  const failures: string[] = [];
  let first: LocalEntry | undefined;
  for (const file of files) {
    try {
      const documents = await readFile(file);
      for (const entry of documents) {
        const created = await workbench.createDocument(
          entry.title,
          entry.document,
        );
        returnToTask(created.id);
        first ??= created;
        count += 1;
      }
    } catch (failure) {
      if (failure instanceof Error && failure.message.includes("登录"))
        openLogin({ mode: "document" });
      failures.push(
        `${file.name}：${failure instanceof Error ? failure.message : "导入失败"}`,
      );
    }
  }
  notice.value = [count ? `已创建 ${count} 份文书` : "", ...failures]
    .filter(Boolean)
    .join(" · ");
  importing.value = false;
  if (first) {
    dialog.value = null;
    if (!taskCreateOpen.value) workbench.open(first.id);
  }
}

async function create() {
  try {
    const choice = notationChoices.value.find(
      ({ id }) => id === createNotationKey.value,
    );
    const document = textDocument(paste.value, choice?.notation);
    const clean = Object.fromEntries(
      Object.entries(createMetadata.value).filter(
        ([key, value]) => key === "kind" || value.trim(),
      ),
    );
    document.metadata = { ...document.metadata, ...clean };
    const created = await workbench.createDocument(
      title.value.trim() || "未命名文书",
      document,
    );
    title.value = paste.value = "";
    createMetadata.value = { kind: "原始判决书" };
    createNotationKey.value = notationChoices.value[0]?.id ?? "";
    dialog.value = null;
    if (!returnToTask(created.id)) workbench.open(created.id);
    showNotice(`已创建《${created.title}》`);
  } catch (failure) {
    error(failure);
  }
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

function askDelete(entry: LocalEntry) {
  closeRowMenu();
  detailId.value = null;
  deleteDocId.value = entry.id;
}

async function confirmDelete() {
  const entry = deleteEntry.value;
  if (!entry) return;
  const id = entry.id;
  deleteDocId.value = null;
  await workbench.remove(entry);
  if (!library.value.some((item) => item.id === id)) {
    if (detailId.value === id) detailId.value = null;
    if (exportDocId.value === id) exportDocId.value = null;
    selectedDocs.value = selectedDocs.value.filter((item) => item !== id);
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

function resetTrial() {
  const sample = findSample("sample-labor");
  if (sample) workbench.resetTrial(sample);
}

function useForTask(entry: LocalEntry) {
  closeRowMenu();
  detailId.value = null;
  requestCreateTask({ type: "research", material: entry.id });
}

function openBatchMetadata() {
  if (!selectedDocs.value.length) return;
  batchMetadata.value = { kind: "", category: "", cause: "" };
  dialog.value = "metadata";
}
async function saveBatchMetadata() {
  const fields = Object.fromEntries(
    Object.entries(batchMetadata.value).filter(([, value]) => value.trim()),
  );
  if (!Object.keys(fields).length) {
    showNotice("请选择或填写至少一项要统一设置的属性");
    return;
  }
  const entries = personalDocuments.value.filter(
    (entry) =>
      selectedDocs.value.includes(entry.id) && entry.cloud && !entry.sample,
  );
  if (!entries.length || !token.value) return;
  const api = workbenchApi(token.value);
  let updated = 0;
  const failures: string[] = [];
  for (const entry of entries) {
    try {
      const next = {
        ...cloneDocument(entry.document),
        metadata: { ...entry.document.metadata, ...fields },
      };
      await api.saveDocument(entry.cloud!.id, {
        operationId: crypto.randomUUID(),
        expectedHead: entry.cloud!.head,
        document: next,
      });
      updated += 1;
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        workbench.reportCloudError(failure);
        return;
      }
      failures.push(entry.title);
    }
  }
  dialog.value = null;
  showNotice(
    `已更新 ${updated} 份文书的案例属性${
      failures.length ? `；${failures.length} 份未更新，请重试` : ""
    }`,
  );
  await workbench.refresh();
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
  const visible = filteredDocuments.value.map(({ id }) => id);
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
    !target?.closest(".fab-menu") &&
    !target?.closest(".fab")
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

async function startDeviceSession(
  session: Pick<ApiResult<"wechatLogin">, "id" | "token">,
) {
  await workbench.signInDevice(session);
  if (!token.value || token.value !== session.token) return false;
  finishSignIn();
  return true;
}

function finishSignIn() {
  const intent = pendingTask.value;
  pendingTask.value = null;
  dialog.value = null;
  if (intent?.mode === "task") {
    openTaskCreate(intent.preset ?? null);
    return;
  }
  if (intent?.mode === "document") {
    startCreateDocument();
    return;
  }
  if (active.value?.sample) {
    activeId.value = null;
    page.value = "welcome";
  }
  if (!active.value) {
    const route = parseRoute(location.hash);
    if (
      route.name === "tasks" ||
      route.name === "library" ||
      route.name === "notifications" ||
      route.name === "me"
    ) {
      page.value = route.name;
      if (route.name === "tasks") taskView.value = route.view;
    } else {
      page.value = "welcome";
      writeRoute({ name: "welcome" }, true);
    }
  }
  if (token.value) void workbench.refreshTasks();
}

function cancelLogin() {
  pendingTask.value = null;
  dialog.value = null;
}

function closeDialog() {
  if (archiveBusy.value) return;
  if (dialog.value === "login") {
    if (requestBusy.value) return;
    cancelLogin();
    return;
  }
  dialog.value = null;
}

watch(
  () =>
    [
      active.value?.document,
      active.value?.dirty,
      requestBusy.value,
      activeEditLock.value,
    ] as const,
  (_, __, onCleanup) => {
    const e = active.value;
    if (
      !e?.assignment?.actions?.save ||
      !e.dirty ||
      requestBusy.value ||
      e.pendingSave ||
      e.pendingSubmission ||
      e.conflict ||
      activeEditLock.value !== "owned" ||
      e.sync === "error" ||
      e.sync === "offline"
    )
      return;
    const timer = setTimeout(() => {
      if (active.value === e && e.dirty && !requestBusy.value && !preview.value)
        void workbench.saveCurrent(e);
    }, 1600);
    onCleanup(() => clearTimeout(timer));
  },
);
function syncOnFocus() {
  if (
    !token.value ||
    requestBusy.value ||
    active.value?.dirty ||
    active.value?.pendingSave ||
    active.value?.pendingSubmission ||
    cloudReviewOpen.value
  )
    return;
  if (page.value === "tasks" || active.value?.assignment)
    void workbench.refreshTasks();
}
function closeActions() {
  document.getElementById("doc-actions")?.hidePopover?.();
}
function adoptCut(source: ArgumentDocument) {
  const target = active.value?.document;
  if (
    !target ||
    source.source.revisionId !== target.source.revisionId ||
    source.source.text !== target.source.text
  ) {
    notice.value = "提交内容与当前题面不同，请刷新分派后核对。";
    return;
  }
  if (activeEditLock.value !== "owned" || preview.value) return;
  source = cloneDocument(source);
  const cut = active.value?.assignment?.stage === "cut";
  workbench.edit(
    {
      ...target,
      annotations: !cut
        ? source.annotations
        : source.annotations.map(({ id, span }) => ({
            id,
            span,
            label: null,
          })),
      relations: cut ? [] : source.relations,
      layout: cut ? {} : source.layout,
    },
    "采用标注结果",
  );
  cloudReviewOpen.value = false;
  notice.value = "已载入裁定草稿，核对后可返回标注比对确认。";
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
  if (!isResearchReview.value) cloudReviewOpen.value = false;
  void workbench.openAssignment(entry.assignment);
}

function syncReviewDraft(assignmentId: string) {
  const assignment = active.value?.assignment;
  if (assignment?.id === assignmentId)
    void workbench.openAssignment(assignment);
}
function openReview() {
  if (!active.value?.assignment) return;
  cloudReviewOpen.value = true;
}
function syncActiveReview() {
  const assignment = active.value?.assignment;
  if (assignment) syncReviewDraft(assignment.id);
}
function onReviewReadiness(ready: boolean, reason: string) {
  reviewReady.value = ready;
  reviewReason.value = reason;
}
function handleReviewConfirmed(assignmentId: string) {
  const taskId = active.value?.assignment?.taskId;
  const current = active.value?.assignment;
  void (async () => {
    await workbench.refreshTasks();
    if (token.value && taskId) {
      try {
        const list = await workbenchApi(token.value).list();
        const next = list.find(
          (entry) =>
            entry.taskId === taskId &&
            entry.id !== assignmentId &&
            entry.role === "reviewer" &&
            !entry.finalized &&
            entry.reviewReady,
        );
        workflowBanner.value = next
          ? {
              text: "已记录裁定。",
              actionLabel: "继续下一份",
              action: () => {
                const target = next;
                workflowBanner.value = null;
                void workbench.openAssignment(target);
              },
            }
          : {
              text: "已记录裁定，本任务当前没有更多可处理的待裁定文书。",
              actionLabel: "返回任务",
              action: () => goTasks(),
            };
      } catch {
        workflowBanner.value = {
          text: "已记录裁定。",
          actionLabel: "返回任务",
          action: () => goTasks(),
        };
      }
    }
    if (
      current &&
      current.id === assignmentId &&
      active.value?.assignment?.id === assignmentId
    ) {
      const latest =
        assignments.value.find((entry) => entry.id === assignmentId) ?? current;
      await workbench.openAssignment(latest);
    }
  })();
}

function requestSubmit() {
  if (!active.value || preview.value) return;
  if (!token.value) {
    openLogin();
    return;
  }
  if (active.value.pendingSubmission) {
    void submitAndAdvance(active.value);
    return;
  }
  if (diagnose(active.value.document).some(({ level }) => level === "error"))
    dialog.value = "submit";
  else void submitAndAdvance(active.value);
}
async function submitAndAdvance(entry: NonNullable<typeof active.value>) {
  const before = entry.submission;
  await workbench.submit(entry);
  if (
    active.value !== entry ||
    !entry.submission ||
    entry.submission === before
  )
    return;
  const taskId = entry.assignment?.taskId;
  await workbench.refreshTasks();
  if (!token.value || !taskId) return;
  try {
    const list = await workbenchApi(token.value).list();
    const next = list.find(
      (item) =>
        item.taskId === taskId &&
        item.id !== entry.assignment!.id &&
        item.role === "annotator" &&
        item.actions?.submit !== false &&
        !item.closed &&
        !item.submittedVersionId,
    );
    workflowBanner.value = next
      ? {
          text: "已提交当前版本。",
          actionLabel: "下一份",
          action: () => {
            const target = next;
            workflowBanner.value = null;
            void workbench.openAssignment(target);
          },
        }
      : {
          text: "已提交当前版本，本任务当前没有待你继续处理的文书。",
          actionLabel: "返回任务",
          action: () => goTasks(),
        };
  } catch {
    workflowBanner.value = {
      text: "已提交当前版本。",
      actionLabel: "返回任务",
      action: () => goTasks(),
    };
  }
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
  if (active.value && activeEditLock.value !== "owned") return;
  if (noticeAction.value) {
    noticeAction.value = null;
    notice.value = "";
  } else if (
    notice.value.startsWith("已撤销：") ||
    notice.value.startsWith("已重做：")
  )
    notice.value = "";
  workbench.edit(doc, command);
}

function travel(direction: "undo" | "redo", expectedToken?: string) {
  if (preview.value) return;
  if (active.value && activeEditLock.value !== "owned") return;
  if (active.value && editingDocs.value[active.value.id]) return;
  const result = workbench.travel(direction, expectedToken);
  if (!result) return;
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
  if (activeEditLock.value !== "owned") return;
  if (entry.sample) {
    showNotice("请先微信登录并创建正式文书，再保存版本");
    return;
  }
  if (editingDocs.value[entry.id]) {
    showNotice("请先应用或取消原文修订，再保存当前版本");
    return;
  }
  if (!entry.cloud && !entry.assignment) return;
  if (!token.value) {
    openLogin();
    return;
  }
  if (entry.assignment) {
    if (entry.conflict || !entry.assignment.actions?.save) {
      showNotice(
        entry.conflict
          ? "请先载入最新版本，再保存当前版本"
          : "当前阶段暂不可保存版本，请核对权限或阶段状态",
      );
      return;
    }
  }
  await workbench.saveCurrent(entry);
}

function openVersionHistory() {
  const entry = active.value;
  if (!entry) return;
  if (entry.sample) {
    showNotice("体验案例不会保存版本；创建正式文书后可查看版本历史");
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

async function restoreVersion(document: ArgumentDocument) {
  const entry = active.value;
  if (!entry) return;
  if (activeEditLock.value !== "owned") {
    showNotice("这份文书正在另一个窗口编辑，当前窗口暂时只读");
    return;
  }
  versionHistoryOpen.value = false;
  preview.value = null;
  if (entry.cloud) {
    await workbench.restoreCloudVersion(entry, document);
    return;
  }
  if (entry.assignment) {
    workbench.edit(document, "载入历史版本");
    showNotice("已载入历史版本，保存当前版本后生效");
  }
}

async function copyVersion(versionId: string) {
  const entry = active.value;
  if (!entry) return;
  versionHistoryOpen.value = false;
  await workbench.copyVersion(entry, versionId);
}

async function onBatchUndone() {
  const entry = active.value;
  if (!entry) return;
  if (entry.cloud) await workbench.reloadCloud(entry);
  else if (entry.assignment) await workbench.reloadAssignment(entry);
}

function openTaskDetail(task: { id: string }) {
  taskView.value = "created";
  taskDetailId.value = task.id;
  writeRoute(currentRoute());
}

async function onTaskCreated(task: ApiResult<"publishTask">) {
  void task;
  taskDetailId.value = null;
  await workbench.refreshTasks();
  page.value = "tasks";
  taskView.value = "created";
  activeId.value = null;
  writeRoute({ name: "tasks", view: "created" });
}

function openNewTaskFromTeaching(preset: {
  learner?: string;
  learners?: string[];
  material?: string;
}) {
  openTaskCreate({
    type: "teaching",
    title: "再练习",
    ...preset,
    learners: preset.learners ?? (preset.learner ? [preset.learner] : []),
  });
}

function openTaskExport(ids: string[] = []) {
  exportItemIds.value = ids;
  cloudExportsOpen.value = true;
}

function openTaskDocument(id: string) {
  taskCreateOpen.value = false;
  taskCreatePreset.value = null;
  if (library.value.some((entry) => entry.id === id)) workbench.open(id);
}

function openTaskAssignment(assignment: (typeof assignments.value)[number]) {
  void workbench.openAssignment(assignment);
}

function keys(event: KeyboardEvent) {
  if (
    event.isComposing ||
    event.defaultPrevented ||
    document.querySelector('[aria-modal="true"]')
  )
    return;
  if (event.key === "Escape") {
    if (createMenuOpen.value) {
      createMenuOpen.value = false;
      document.querySelector<HTMLButtonElement>(".fab")?.focus();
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
    if (taskCreateOpen.value && !dialog.value) {
      taskCreateOpen.value = false;
      return;
    }
    if (dialog.value) {
      closeDialog();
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

watch([copyNotationSpec, copySource, copyIncludeAnnotations], () => {
  if (dialog.value === "copy" && !copyTitleTouched.value)
    copyTitle.value = copySuggestedTitle.value;
});
watch(personalDocuments, (documents) => {
  const ids = new Set(documents.map(({ id }) => id));
  selectedDocs.value = selectedDocs.value.filter((id) => ids.has(id));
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
      if (active.value?.sample) {
        writeRoute({ name: "experience" }, true);
      } else if (token.value) {
        applyRoute(location.hash);
      } else if (parseRoute(location.hash).name === "experience") {
        applyRoute(location.hash);
      } else if (library.value.length) {
        applyRoute(location.hash);
      } else {
        window.history.replaceState(null, "", "#/");
      }
    })
    .catch(error);
  window.addEventListener("keydown", keys);
  window.addEventListener("pointerdown", onAppPointerDown, true);
  window.addEventListener("focus", syncOnFocus);
  window.addEventListener("focus", refreshWechatIdentity);
  window.addEventListener("hashchange", onHashChange);
  menuCommandCleanup = window.argDesktop?.onMenuCommand?.((command) => {
    if (command === "save-version") void saveVersion();
    else if (command === "version-history") openVersionHistory();
    else if (command === "back") window.history.back();
    else if (command === "forward") window.history.forward();
  });
});
onUnmounted(() => {
  window.clearTimeout(noticeTimer);
  window.removeEventListener("keydown", keys);
  window.removeEventListener("pointerdown", onAppPointerDown, true);
  window.removeEventListener("focus", syncOnFocus);
  window.removeEventListener("focus", refreshWechatIdentity);
  window.removeEventListener("hashchange", onHashChange);
  menuCommandCleanup?.();
  menuCommandCleanup = undefined;
});
</script>

<template>
  <div v-if="active?.sample" class="trial-shell">
    <header class="trial-bar">
      <button class="brand trial-brand" @click="leaveTrial">
        <span class="brand-word">ARG</span>
        <span class="brand-sub">体验案例</span>
      </button>
      <nav class="breadcrumbs" aria-label="体验路径">
        <button class="crumb-link" @click="leaveTrial">
          {{ loggedIn ? "返回工作台" : "返回首页" }}
        </button>
        <AppIcon name="chevron-right" :size="13" class="crumb-sep" />
        <span class="crumb-current">{{ active.title }}</span>
      </nav>
      <div class="trial-actions">
        <button class="quiet btn-sm" @click="resetTrial">重置体验</button>
        <button v-if="!loggedIn" class="primary btn-sm" @click="openLogin()">
          微信登录
        </button>
      </div>
    </header>
    <div class="sample-banner trial-banner" role="status">
      <AppIcon name="lock" :size="15" />
      <div class="sample-banner-copy">
        <strong>体验模式 · {{ active.title }}</strong>
        <span>体验模式 · 修改仅保留在当前会话，不会写入任何账号。</span>
      </div>
    </div>
    <div class="trial-editor">
      <KeepAlive :max="2">
        <DocumentEditor
          :key="active.id"
          :doc-key="active.id"
          :doc="active.document"
          :title="active.title"
          :locked="true"
          :disable-export="true"
          :notations="notationChoices"
          @edit="edit"
          @notice="showNotice"
          @undo-notice="notifyUndoable"
          @editing="onEditorEditing"
        />
      </KeepAlive>
    </div>
    <footer class="statusbar">
      <span>{{ saveStatus }}</span>
      <a
        class="statusbar-beian"
        href="https://beian.miit.gov.cn/"
        target="_blank"
        rel="noopener noreferrer"
        >苏ICP备2026015844号</a
      >
    </footer>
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
  </div>
  <div v-else-if="!showWorkspace" class="landing-shell">
    <header class="landing-top">
      <div class="brand landing-brand">
        <svg
          class="brand-mark"
          width="28"
          height="28"
          viewBox="0 0 28 28"
          fill="none"
          aria-hidden="true"
        >
          <rect width="28" height="28" rx="7.5" fill="#101010" />
          <path
            d="M8.2 20.4 14 8l5.8 12.4"
            stroke="#f5f5f5"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <path
            d="M10.9 16.1h6.2"
            stroke="#f5f5f5"
            stroke-width="2"
            stroke-linecap="round"
          />
          <circle cx="14" cy="8" r="1.8" fill="#cccccc" />
        </svg>
        <span class="brand-copy">
          <span class="brand-word">ARG</span>
          <span class="brand-sub">Argument Studio</span>
        </span>
      </div>
      <button class="primary" @click="openLogin()">微信登录</button>
    </header>
    <main class="landing-main">
      <section class="hero landing-hero">
        <div class="hero-copy">
          <span class="hero-label">ARGUMENT STUDIO</span>
          <h1>法律论证工作台</h1>
          <p>
            从裁判原文标出命题、构造关系，并以论证图检视说理结构。正式工作台需要微信扫码登录。
          </p>
        </div>
        <div class="hero-graph" aria-hidden="true">
          <span class="hg-one">P4</span><span class="hg-two">P5</span
          ><span class="hg-three">J</span><span class="hg-four">M</span
          ><span class="hg-five">P6</span><i></i><i></i><i></i><i></i>
        </div>
      </section>
      <section class="landing-actions">
        <button class="primary landing-login" @click="openLogin()">
          <AppIcon name="log-in" :size="17" />微信扫码登录
        </button>
        <button class="landing-try" @click="openTrialCase()">
          <AppIcon name="bookmark" :size="17" />体验内置劳务合同纠纷案例
        </button>
      </section>

      <section class="landing-case">
        <h2>内置体验案例</h2>
        <p>
          劳务合同纠纷案 ·
          裁判理由含命题标注与嵌套论证关系。可在体验模式中编辑命题、建立与修改关系、操作论证图。
        </p>
        <button class="quiet" @click="openTrialCase()">
          打开体验案例
          <AppIcon name="arrow-right" :size="14" />
        </button>
      </section>
      <p v-if="restoreFailed" class="muted landing-retry">
        无法连接服务，请检查网络后重试。
        <button class="quiet btn-sm" @click="workbench.retryRestore()">
          重试连接
        </button>
      </p>
    </main>
    <footer class="statusbar landing-footer">
      <span>ARG · Argument Studio</span>
      <a
        class="statusbar-beian"
        href="https://beian.miit.gov.cn/"
        target="_blank"
        rel="noopener noreferrer"
        >苏ICP备2026015844号</a
      >
    </footer>
    <div v-if="notice" class="toast" role="status">
      <AppIcon name="info" :size="15" class="toast-icon" />
      <span>{{ notice }}</span>
      <button class="quiet" aria-label="关闭提示" @click="notice = ''">
        <AppIcon name="x" :size="14" />
      </button>
    </div>
  </div>
  <div v-else class="shell" :class="{ 'sidebar-collapsed': sidebarCollapsed }">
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
            <rect width="28" height="28" rx="7.5" fill="#101010" />
            <path
              d="M8.2 20.4 14 8l5.8 12.4"
              stroke="#f5f5f5"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <path
              d="M10.9 16.1h6.2"
              stroke="#f5f5f5"
              stroke-width="2"
              stroke-linecap="round"
            />
            <circle cx="14" cy="8" r="1.8" fill="#cccccc" />
          </svg>
          <span class="brand-copy">
            <span class="brand-word">ARG</span>
            <span class="brand-sub">Argument Studio</span>
          </span>
        </button>
      </div>
      <div
        class="fab-wrap"
        :class="{ open: createMenuOpen }"
        @focusout="leaveCreateMenu"
      >
        <button
          class="fab"
          :class="{ active: createMenuOpen }"
          aria-label="新建"
          aria-haspopup="menu"
          :aria-expanded="createMenuOpen"
          title="新建文书或任务"
          :disabled="!initialized || importing"
          @click="toggleCreateMenu"
        >
          <AppIcon name="plus" :size="18" /><span class="side-label">新建</span>
        </button>
        <div
          v-if="createMenuOpen"
          class="context-menu create-menu fab-menu"
          role="menu"
          aria-label="新建"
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
            </span>
            <AppIcon name="chevron-right" :size="14" class="menu-chevron" />
          </button>
          <button
            class="create-menu-item"
            type="button"
            role="menuitem"
            @click="requestCreateTask()"
          >
            <span class="create-menu-icon">
              <AppIcon name="layers" :size="17" />
            </span>
            <span class="create-menu-copy">
              <strong>新建任务</strong>
            </span>
            <AppIcon name="chevron-right" :size="14" class="menu-chevron" />
          </button>
        </div>
      </div>
      <nav class="side-nav" aria-label="主导航">
        <button
          class="side-nav-item"
          :class="{ active: (active ? null : page) === 'welcome' }"
          :aria-current="
            (active ? null : page) === 'welcome' ? 'page' : undefined
          "
          aria-label="概览"
          title="概览"
          @click="go('welcome')"
        >
          <AppIcon name="home" :size="16" />
          <span class="side-label">概览</span>
        </button>
        <button
          class="side-nav-item"
          :class="{ active: (active ? null : page) === 'library' }"
          :aria-current="
            (active ? null : page) === 'library' ? 'page' : undefined
          "
          aria-label="我的文书"
          title="我的文书"
          @click="go('library')"
        >
          <AppIcon name="folder" :size="16" />
          <span class="side-label">我的文书</span>
        </button>
        <button
          class="side-nav-item"
          :class="{
            active:
              active?.assignment !== undefined ||
              (active ? null : page) === 'tasks',
          }"
          :aria-current="
            active?.assignment !== undefined ||
            (active ? null : page) === 'tasks'
              ? 'page'
              : undefined
          "
          aria-label="我的任务"
          title="我的任务"
          @click="go('tasks')"
        >
          <AppIcon name="layers" :size="16" />
          <span class="side-label">我的任务</span>
        </button>
        <button
          class="side-nav-item"
          :class="{ active: (active ? null : page) === 'notifications' }"
          :aria-current="
            (active ? null : page) === 'notifications' ? 'page' : undefined
          "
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
        <button
          v-if="token && identity"
          class="side-profile"
          :aria-label="`我的 · ${identity.displayName || '微信用户'}`"
          :title="identity.displayName || '微信用户'"
          @click="go('me')"
        >
          <img
            v-if="identity.avatar"
            :src="identity.avatar"
            alt=""
            class="side-avatar"
          />
          <span v-else class="side-avatar side-avatar-initial">{{
            initialOf(identity.displayName)
          }}</span>
          <span class="side-label side-profile-name">{{
            identity.displayName || "微信用户"
          }}</span>
        </button>
        <button
          v-else
          class="primary side-login"
          aria-label="微信登录"
          title="微信登录"
          :disabled="requestBusy"
          @click="openLogin()"
        >
          <AppIcon name="log-in" :size="15" />
          <span class="side-label">微信登录</span>
        </button>
      </div>
    </aside>
    <div class="main">
      <div v-if="sessionExpired" class="session-banner" role="alert">
        <AppIcon name="alert-triangle" :size="15" />
        <div class="session-banner-copy">
          <strong>登录已失效</strong>
          <span
            >当前界面保留尚未保存的修改。重新微信登录后可继续保存；也可以退出并放弃这些修改。</span
          >
        </div>
        <button
          class="primary btn-sm"
          :disabled="requestBusy"
          @click="openLogin()"
        >
          重新登录
        </button>
        <button
          class="quiet btn-sm"
          :disabled="requestBusy"
          @click="workbench.discardWorkspace()"
        >
          退出并放弃修改
        </button>
      </div>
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
        </div>
        <div v-else class="workspace-title">{{ pageTitle }}</div>
      </header>
      <template v-if="active">
        <div class="editor-toolbar">
          <nav class="breadcrumbs" aria-label="文书路径">
            <template v-if="active.assignment">
              <button class="crumb-link" @click="goTasks()">我的任务</button>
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
              <small class="crumb-meta">{{
                roleLabel(active.assignment.role)
              }}</small>
            </template>
            <template v-else>
              <button class="crumb-link" @click="go('library')">
                我的文书
              </button>
              <AppIcon name="chevron-right" :size="13" class="crumb-sep" />
              <span class="crumb-current">{{ active.title }}</span>
            </template>
          </nav>
          <div class="toolbar-actions" v-if="!cloudReviewOpen">
            <template v-if="!isResearchReview || reviewEditing">
              <button
                class="icon-btn"
                aria-label="撤销"
                title="撤销 (⌘Z / Ctrl+Z)"
                :disabled="
                  !!preview ||
                  !!editingDocs[active.id] ||
                  activeEditLock !== 'owned' ||
                  !history?.undo.length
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
                  !!preview ||
                  !!editingDocs[active.id] ||
                  activeEditLock !== 'owned' ||
                  !history?.redo.length
                "
                @click="travel('redo')"
              >
                <AppIcon name="redo" :size="16" />
              </button>
              <span class="v-divider"></span>
            </template>
            <span
              v-if="saveStatus || (!active.sample && !active.conflict)"
              class="save-state"
              :class="`state-${active.sync ?? 'idle'}`"
              role="status"
              >{{ saveStatus || "已保存" }}</span
            >
            <button
              v-if="
                (active.sync === 'error' || active.sync === 'offline') &&
                !active.assignment &&
                !active.conflict
              "
              class="quiet btn-sm"
              :disabled="requestBusy || !!preview"
              @click="saveVersion"
            >
              重试保存
            </button>
            <button
              v-if="!isResearchReview || reviewEditing"
              class="quiet"
              aria-label="版本历史"
              title="版本历史"
              :disabled="!!preview"
              @click="openVersionHistory"
            >
              <AppIcon name="history" :size="15" />
            </button>
            <button
              class="quiet"
              popovertarget="doc-actions"
              title="更多操作"
              aria-label="更多操作"
            >
              <AppIcon name="more-horizontal" :size="16" />
            </button>
            <div
              id="doc-actions"
              popover
              class="doc-actions"
              @click="closeActions"
            >
              <button
                v-if="active.assignment"
                class="quiet"
                aria-label="放入我的文书库"
                title="将当前任务文书版本放入我的文书库"
                :disabled="requestBusy || !!preview || !token"
                @click="workbench.duplicate(active, undefined, false)"
              >
                <AppIcon name="copy" :size="15" />
                <span class="btn-text">放入我的文书库</span>
              </button>
              <button
                aria-label="保存当前版本"
                title="保存当前版本 (⌘S / Ctrl+S)"
                :disabled="
                  !canSaveVersion ||
                  !!editingDocs[active.id] ||
                  activeEditLock !== 'owned' ||
                  !!preview
                "
                @click="saveVersion"
              >
                <AppIcon name="bookmark" :size="15" />
                <span class="btn-text">保存当前版本</span>
              </button>
              <button
                v-if="active.assignment"
                class="quiet"
                aria-label="刷新分派"
                title="刷新分派"
                :disabled="!token || requestBusy || !!preview"
                @click="
                  active.assignment &&
                  workbench.openAssignment(active.assignment)
                "
              >
                <AppIcon name="rotate-ccw" :size="15" />
                <span class="btn-text">刷新分派</span>
              </button>
              <button
                v-if="active.assignment && !active.assignment.actions?.compare"
                @click="openReview"
              >
                {{ activeTeaching ? "查看反馈" : "阶段反馈与定稿" }}
              </button>
            </div>
            <template v-if="stagePrimary">
              <button
                v-if="stagePrimary.kind === 'submit'"
                class="primary"
                :title="stagePrimary.label"
                :disabled="
                  !!preview ||
                  !token ||
                  requestBusy ||
                  ((!!active.conflict ||
                    active.assignment?.closed ||
                    !active.assignment?.actions?.submit) &&
                    !active.pendingSubmission)
                "
                @click="requestSubmit"
              >
                {{ stagePrimary.label }}
              </button>
              <span
                v-else-if="stagePrimary.kind === 'waiting'"
                class="stage-wait"
                role="status"
                >{{ stagePrimary.label }}</span
              >
              <button
                v-else-if="
                  stagePrimary.kind === 'final' &&
                  active.assignment?.role !== 'reviewer'
                "
                class="primary"
                :disabled="!!preview"
                @click="openReview"
              >
                {{ stagePrimary.label }}
              </button>
              <button
                v-else-if="stagePrimary.kind === 'final'"
                class="primary"
                :disabled="!!preview"
                @click="reviewWorkspace?.selectFinal()"
              >
                {{ stagePrimary.label }}
              </button>
              <span
                v-else-if="stagePrimary.kind === 'observe'"
                class="stage-wait"
                role="status"
                >{{ stagePrimary.label }}</span
              >
              <template v-else-if="stagePrimary.kind === 'confirm'">
                <span
                  v-if="reviewReason"
                  class="stage-reason"
                  role="status"
                  :title="reviewReason"
                  >{{ reviewReason }}</span
                >
                <button
                  class="primary"
                  :disabled="!!preview || !reviewReady"
                  :title="reviewReason || stagePrimary.label"
                  @click="reviewWorkspace?.startConfirm()"
                >
                  {{ stagePrimary.label }}
                </button>
              </template>
              <button
                v-else-if="stagePrimary.kind === 'back-review'"
                class="primary"
                :disabled="!!preview"
                @click="reviewEditing = false"
              >
                返回比对
              </button>
              <button
                v-else
                class="primary"
                :disabled="!!preview"
                @click="cloudReviewOpen = true"
              >
                {{ stagePrimary.label }}
              </button>
            </template>
            <button
              v-if="active.cloud && !active.assignment && !active.sample"
              class="primary"
              :disabled="!!preview"
              @click="openSingleExport(active)"
            >
              导出
            </button>
          </div>
        </div>
        <div v-if="workflowBanner" class="continue-banner" role="status">
          <span>{{ workflowBanner.text }}</span>
          <button class="primary btn-sm" @click="workflowBanner.action()">
            {{ workflowBanner.actionLabel }}
            <AppIcon name="arrow-right" :size="13" />
          </button>
          <button
            class="quiet btn-sm"
            aria-label="关闭提示"
            title="关闭提示"
            @click="workflowBanner = null"
          >
            <AppIcon name="x" :size="13" />
          </button>
        </div>
        <DocumentPhaseBar
          v-if="active.assignment && !activeTeaching && !preview"
          :key="active.assignment.id"
          :assignment="active.assignment"
        />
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
        <div
          v-if="!active.assignment && originText(active)"
          class="origin-note"
        >
          {{ originText(active) }}
        </div>
        <div
          v-if="
            teachingRecordingNotice &&
            active.assignment?.id === teachingRecordingNotice.id
          "
          class="origin-note teaching-recording-note"
          role="note"
        >
          {{
            teachingRecordingNotice.record
              ? "本练习已开启过程记录：会记录保存的时间和版本，供本任务管理者回放查看；不记录按键或屏幕。"
              : "本练习未开启过程记录：不会采集或向管理者披露你的编辑过程。"
          }}
        </div>
        <div v-if="active.conflict" class="banner">
          云端已有较新版本，当前界面保留尚未保存的修改。
          <button
            :disabled="requestBusy"
            @click="
              active.assignment
                ? workbench.reloadAssignment(active)
                : workbench.reloadCloud(active)
            "
          >
            载入云端最新版本
          </button>
        </div>
        <div
          v-if="activeEditLock !== 'owned'"
          class="banner edit-lock-banner"
          role="status"
        >
          <template v-if="activeEditLock === 'checking'">
            正在准备编辑…
          </template>
          <template v-else>
            这份文书正在另一个窗口编辑，当前窗口暂时只读。
            <button
              :disabled="requestBusy"
              @click="workbench.retryEdit(active)"
            >
              重新尝试编辑
            </button>
          </template>
        </div>
        <ReviewWorkspace
          v-if="token && isResearchReview && active?.assignment"
          ref="reviewWorkspace"
          :key="
            active.assignment.id +
            ':' +
            (active.assignment.epoch ?? '') +
            ':' +
            (active.assignment.stage ?? '')
          "
          :token="token"
          :assignment="active.assignment"
          :draft="active.document"
          :dirty="workflowDirty"
          :displayed-version="
            active.savedVersion === active.document.versionId
              ? active.savedVersion
              : undefined
          "
          :editor-busy="requestBusy"
          :save-status="saveStatus"
          @confirmed="handleReviewConfirmed"
          @edit-draft="(document, command) => edit(document, command)"
          @save-draft="saveVersion"
          @edit-mode="reviewEditing = true"
          @reload-draft="reloadReviewDraft"
          @sync="syncActiveReview"
          @readiness="onReviewReadiness"
          @stage-ready="reviewStageReady = $event"
          @unauthorized="
            (failure) => {
              workbench.reportCloudError(failure);
            }
          "
        />
        <CloudReview
          v-if="token && cloudReviewOpen && active?.assignment"
          :key="active.assignment.id"
          :token="token"
          :assignment="active.assignment"
          :teaching="activeTeaching"
          @close="cloudReviewOpen = false"
          @unauthorized="
            (failure) => {
              cloudReviewOpen = false;
              workbench.reportCloudError(failure);
            }
          "
        />
        <KeepAlive :max="4">
          <DocumentEditor
            v-if="!cloudReviewOpen && (!isResearchReview || reviewEditing)"
            :cutting="active.assignment?.stage === 'cut'"
            :key="active.id"
            :doc-key="active.id"
            :doc="preview?.document ?? active.document"
            :title="active.title"
            :locked="!!active.assignment || !!active.sample"
            :readonly="!!preview || activeEditLock !== 'owned'"
            :readonly-hint="
              preview
                ? '历史版本为只读预览'
                : activeEditLock === 'checking'
                  ? '正在准备编辑'
                  : '这份文书正在另一个窗口编辑，当前窗口暂时只读'
            "
            :disable-export="!!preview"
            :notations="notationChoices"
            @edit="edit"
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
            <p v-if="!recent.length" class="empty-message">还没有文书</p>
            <div v-else class="list-rows">
              <button
                v-for="entry in recent"
                :key="entry.id"
                class="resource-row"
                @click="openRecent(entry)"
              >
                <span class="resource-icon">
                  <AppIcon name="file-text" :size="16" />
                </span>
                <span class="resource-main">
                  <strong>{{ entry.title }}</strong>
                  <small
                    >我的文书 · 更新于 {{ formatStamp(entry.updated) }}</small
                  >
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
            <div><h1>我的文书</h1></div>
            <button
              v-if="token"
              class="icon-btn has-tip"
              data-tip="刷新文书"
              aria-label="刷新文书"
              title="刷新文书"
              :disabled="requestBusy"
              @click="workbench.refresh()"
            >
              <AppIcon name="rotate-ccw" :size="16" />
            </button>
          </div>
          <div class="filter-strip">
            <div class="search-box">
              <AppIcon name="search" :size="15" />
              <input
                v-model="query"
                type="search"
                @keydown.esc="clearSearch"
                aria-label="搜索文书"
                placeholder="按文书名称搜索"
              />
            </div>
          </div>
          <div class="list-heading-row">
            <div class="list-heading-main">
              <h2 class="list-title">文书</h2>
              <span class="list-count">{{ filteredDocuments.length }} 份</span>
            </div>
            <button
              v-if="filteredDocuments.length && !selectMode"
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
              >已选 {{ selectedDocs.length }} 份<small v-if="hiddenSelected"
                >（其中 {{ hiddenSelected }} 份不在搜索结果中）</small
              ></span
            >
            <button
              class="quiet btn-sm"
              :disabled="!filteredDocuments.length"
              @click="toggleAllVisible"
            >
              {{
                query.trim()
                  ? allVisibleSelected
                    ? "取消选择搜索结果"
                    : "全选搜索结果"
                  : allVisibleSelected
                    ? "取消全选"
                    : "全选"
              }}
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
              class="quiet btn-sm"
              :disabled="!selectedDocs.length"
              @click="openBatchMetadata"
            >
              设置属性
            </button>
            <button
              class="primary btn-sm"
              :disabled="!selectedDocs.length"
              @click="openArchiveDialog"
            >
              <AppIcon name="download" :size="14" />导出所选…
            </button>
          </div>
          <p v-if="!filteredDocuments.length" class="empty-message">
            {{ query ? "没有匹配名称的文书" : "还没有文书" }}
          </p>
          <template v-else>
            <section
              v-for="section in librarySections"
              :key="section.key"
              class="library-group"
            >
              <details v-if="section.title" open class="library-group-details">
                <summary class="library-group-summary">
                  <span>{{ section.title }}</span>
                  <span class="list-count">{{ section.docs.length }} 份</span>
                </summary>
                <div class="list-rows">
                  <div
                    v-for="entry in section.docs"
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
                        selectMode
                          ? toggleDocSelection(entry.id)
                          : openDoc(entry)
                      "
                    >
                      <strong>{{ entry.title }}</strong>
                      <small class="doc-meta">
                        <span>更新于 {{ formatStamp(entry.updated) }}</span>
                        <span
                          >{{ entry.document.annotations.length }} 命题</span
                        >
                        <span>{{ entry.document.relations.length }} 关系</span>
                        <span
                          >规范
                          {{
                            notationVersionLabel(
                              entry.document.notation.version,
                            )
                          }}</span
                        >
                      </small>
                      <small v-if="originText(entry)" class="doc-origin">
                        {{ originText(entry) }}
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
              </details>
              <div v-else class="list-rows">
                <div
                  v-for="entry in section.docs"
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
                    <small v-if="originText(entry)" class="doc-origin">
                      {{ originText(entry) }}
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
            </section>
          </template>
          <section class="sample-section" aria-labelledby="sample-heading">
            <div class="list-heading-row">
              <div class="list-heading-main">
                <h2 id="sample-heading" class="list-title">内置体验案例</h2>
                <span class="list-count">{{ builtinSamples.length }} 份</span>
              </div>
            </div>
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
                  :aria-label="`打开体验案例 ${sample.title}`"
                  @click="openSample(sample)"
                >
                  <span class="sample-title-line">
                    <strong>{{ sample.title }}</strong>
                    <span class="sample-badge">体验</span>
                  </span>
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
                    :aria-label="`打开体验案例 ${sample.title}`"
                    :title="`打开体验案例 ${sample.title}`"
                    @click="openSample(sample)"
                  >
                    <AppIcon name="arrow-right" :size="14" />
                    <span class="btn-text">打开体验</span>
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
              @click="startCopyDialog(rowMenuEntry)"
            >
              <AppIcon name="copy" :size="15" class="menu-icon" />
              <span class="menu-text">复制文书</span>
            </button>
            <button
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
        </template>
        <TaskPage
          v-if="page === 'tasks' && taskDetailTask && token"
          :key="taskDetailTask.id"
          :token="token"
          :task="taskDetailTask"
          :documents="cloudDocuments"
          :tasks="cloudTasks"
          @close="go('tasks')"
          @changed="workbench.refreshTasks()"
          @export="openTaskExport"
          @new-task="openNewTaskFromTeaching"
          @unauthorized="
            (failure) => {
              taskDetailId = null;
              workbench.reportCloudError(failure);
            }
          "
        />
        <template v-else-if="page === 'tasks'">
          <div class="section-heading page-head">
            <div><h1>我的任务</h1></div>
            <button
              v-if="token"
              class="icon-btn has-tip"
              data-tip="刷新任务"
              aria-label="刷新任务"
              title="刷新任务"
              :disabled="requestBusy"
              @click="workbench.refreshTasks()"
            >
              <AppIcon name="rotate-ccw" :size="16" />
            </button>
          </div>
          <nav class="editor-tabs page-tabs" aria-label="任务视图">
            <button
              :class="{
                chosen: taskView === 'assigned' && taskFilter === 'all',
              }"
              @click="selectTaskView('assigned')"
            >
              全部
            </button>
            <button
              :class="{ chosen: taskView === 'created' }"
              @click="selectTaskView('created')"
            >
              我管理的
            </button>
            <button
              :class="{
                chosen: taskView === 'assigned' && taskFilter === 'annotator',
              }"
              @click="selectTaskView('assigned', 'annotator')"
            >
              待标注</button
            ><button
              :class="{
                chosen: taskView === 'assigned' && taskFilter === 'reviewer',
              }"
              @click="selectTaskView('assigned', 'reviewer')"
            >
              待裁定
            </button>
          </nav>
          <div
            v-if="!token && !cloudTasks.length"
            class="empty-panel task-login-panel"
          >
            <p>查看任务与创建任务需要微信登录。</p>
            <p class="muted">
              登录后可在小程序和电脑端使用同一微信身份访问同一任务与分派。
            </p>
            <button class="primary" @click="openLogin()">微信登录</button>
          </div>
          <TaskCenter
            v-else
            :token="token"
            :tasks="cloudTasks"
            :assignments="assignments"
            :view="taskView"
            :filter="taskFilter"
            @open-assignment="openTaskAssignment"
            @open-task="openTaskDetail"
            @unauthorized="workbench.reportCloudError"
          />
        </template>
        <template v-if="page === 'notifications'">
          <div class="section-heading page-head">
            <div><h1>通知中心</h1></div>
            <button
              v-if="token"
              class="icon-btn has-tip"
              data-tip="刷新通知"
              aria-label="刷新通知"
              title="刷新通知"
              :disabled="requestBusy"
              @click="refreshNotifications"
            >
              <AppIcon name="rotate-ccw" :size="16" />
            </button>
          </div>
          <ActionInbox
            ref="inbox"
            v-if="token"
            :key="token"
            :token="token"
            @unauthorized="workbench.reportCloudError"
          />
          <p v-if="!token" class="empty-message">微信登录后查看通知。</p>
          <p
            v-else-if="
              !cloudNotifications.length &&
              inbox &&
              !inbox.loading &&
              !inbox.confirmations.length &&
              !inbox.message
            "
            class="empty-message"
          >
            暂无消息
          </p>
          <div v-else class="list-rows">
            <button
              v-for="item in cloudNotifications"
              :key="item.id"
              class="resource-row notice-row"
              :class="{ unread: !item.read }"
              :aria-busy="openingNotice === item.id"
              :aria-disabled="!!openingNotice"
              @click="openNotification(item.id)"
            >
              <span class="resource-icon">
                <AppIcon name="bell" :size="16" />
                <i v-if="!item.read" class="notice-unread-dot"></i>
              </span>
              <span class="resource-main">
                <strong>{{
                  cloudTasks.find(({ id }) => id === item.taskId)?.title ??
                  "任务通知"
                }}</strong>
                <small
                  >{{ notificationLabel(item.kind) }} ·
                  {{ new Date(item.createdAt).toLocaleString() }}</small
                >
              </span>
              <span v-if="openingNotice === item.id" role="status"
                >正在打开…</span
              ><span v-else-if="!item.read" class="notice-unread">未读</span>
              <AppIcon name="chevron-right" :size="15" class="row-arrow" />
            </button>
          </div>
        </template>
        <template v-if="page === 'me'">
          <ProfilePage
            @rename="workbench.updateProfile({ displayName: $event })"
            :key="token"
            :token="token"
            @unauthorized="workbench.reportCloudError"
            v-if="token && identity"
            :identity="identity"
            :busy="requestBusy"
            @logout="requestLogout"
          />
          <div v-else class="empty-panel task-login-panel">
            <p>登录后查看个人资料。</p>
            <button class="primary" @click="openLogin()">微信登录</button>
          </div>
        </template>
      </div>
      <footer class="statusbar">
        <span v-if="saveStatus">{{ saveStatus }}</span><span v-else></span>
        <span v-if="active?.assignment && active.submission">已提交</span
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
  </div>
  <div
    v-if="dialog === 'login'"
    class="dialog-backdrop"
    @click.self="closeDialog"
  >
    <section
      class="dialog stack login-sheet"
      role="dialog"
      v-modal-focus="closeDialog"
      aria-modal="true"
      aria-label="微信登录"
    >
      <DeviceLogin
        :client="desktop ? 'electron' : 'web'"
        :busy="requestBusy"
        :connect="startDeviceSession"
      />
      <p v-if="demoEnabled" class="muted small">
        开发环境可使用隔离的测试身份进行本地联调，不代表真实微信登录。
      </p>
      <details v-if="demoEnabled" class="dev-login">
        <summary>本地联调测试身份（仅开发环境）</summary>
        <label
          >测试身份
          <select v-model="demoIdentity">
            <option value="demo-student">学生（联调身份）</option>
            <option value="other">另一参与者</option>
            <option value="reviewer">裁定者</option>
            <option value="teacher">教师</option>
          </select>
        </label>
        <button :disabled="requestBusy" @click="startDemo">使用测试身份</button>
      </details>
      <div class="dialog-actions">
        <button
          class="icon-btn login-close"
          aria-label="取消"
          @click="cancelLogin"
        >
          <AppIcon name="x" :size="18" />
        </button>
      </div>
    </section>
  </div>
  <input
    ref="fileInput"
    type="file"
    accept=".pdf,.docx,.txt,.json,.zip"
    multiple
    hidden
    @change="imports"
  />
  <div
    v-if="notice && !active?.sample && showWorkspace"
    class="toast"
    role="status"
  >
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
    v-if="dialog && dialog !== 'login' && showWorkspace"
    class="dialog-backdrop"
    @click.self="closeDialog"
  >
    <section
      class="dialog stack"
      :class="{
        'dialog-mid': ['new-document', 'copy'].includes(dialog),
        'dialog-wide': dialog === 'archive',
      }"
      role="dialog"
      v-modal-focus="closeDialog"
      aria-modal="true"
      :aria-label="dialogLabel"
    >
      <template v-if="dialog === 'new-document'">
        <header class="dialog-head">
          <h2>新建文书</h2>
          <button
            class="icon-btn"
            aria-label="关闭"
            title="关闭"
            @click="closeDialog"
          >
            <AppIcon name="x" :size="16" />
          </button>
        </header>
        <div class="source-grid source-grid-compact">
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
              <strong>导入文件</strong>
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
              <strong>粘贴原文</strong>
            </span>
          </button>
        </div>
      </template>
      <template v-else-if="dialog === 'paste'">
        <header class="dialog-head">
          <h2>粘贴原文</h2>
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
            >文书类型
            <select v-model="createMetadata.kind">
              <option v-for="(_, kind) in metadataFields" :key="kind">
                {{ kind }}
              </option>
            </select>
          </label>
          <div class="paste-case-fields">
            <label
              v-for="(name, key) in createMetadataFields"
              :key="key"
              class="field"
              >{{ name }}
              <input v-model="createMetadata[key]" :placeholder="name" />
            </label>
          </div>
          <label class="field"
            >裁判文书原文<textarea v-model="paste" rows="8" required />
          </label>
          <div class="dialog-actions">
            <button
              type="button"
              class="quiet"
              @click="dialog = 'new-document'"
            >
              返回
            </button>
            <span class="detail-actions-spacer"></span>
            <button class="primary">创建文书</button>
          </div>
        </form>
      </template>
      <template v-else-if="dialog === 'copy'">
        <header class="dialog-head">
          <h2>复制文书</h2>
          <button
            class="icon-btn"
            aria-label="关闭"
            title="关闭"
            @click="closeDialog"
          >
            <AppIcon name="x" :size="16" />
          </button>
        </header>
        <form class="stack" @submit.prevent="confirmCopy">
          <p class="copy-source">来源：{{ copySource?.title }}</p>
          <label class="field"
            >文书名称
            <input
              v-model="copyTitle"
              maxlength="200"
              @input="copyTitleTouched = true"
            />
          </label>
          <label class="check"
            ><input
              v-model="copyIncludeAnnotations"
              type="checkbox"
            />包含已有标注</label
          >
          <template v-if="!copyIncludeAnnotations">
            <label class="field"
              >适用规范
              <select v-model="copyNotationKey">
                <option
                  v-for="choice in notationChoices"
                  :key="choice.id"
                  :value="choice.id"
                >
                  {{ choice.name }}
                </option>
                <option value="__custom__">新建规范版本…</option>
              </select>
            </label>
            <label v-if="copyNotationKey === '__custom__'" class="field"
              >新规范版本号
              <input
                v-model="copyNotationVersion"
                placeholder="例如 local-2026"
              />
            </label>
            <p v-if="!copyNotationSpec" class="form-error" role="alert">
              请填写规范版本号
            </p>
          </template>
          <div class="dialog-actions">
            <button type="button" @click="closeDialog">取消</button>
            <button
              class="primary"
              :disabled="
                !copySource ||
                (copyIncludeAnnotations ? false : !copyNotationSpec)
              "
            >
              复制文书
            </button>
          </div>
        </form>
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
              active && submitAndAdvance(active);
            "
          >
            继续提交
          </button>
        </div>
      </template>
      <template v-else-if="dialog === 'metadata'">
        <header class="dialog-head">
          <h2>批量设置案例属性</h2>
          <button
            class="icon-btn"
            aria-label="关闭"
            title="关闭"
            @click="closeDialog"
          >
            <AppIcon name="x" :size="16" />
          </button>
        </header>
        <form class="stack" @submit.prevent="saveBatchMetadata">
          <p class="muted small">
            将为选中的 {{ selectedDocs.length }}
            份个人文书统一填写以下已填写的属性，其余案例信息保持不变。
          </p>
          <label class="field"
            >文书类型
            <select v-model="batchMetadata.kind">
              <option value="">不修改</option>
              <option v-for="(_, kind) in metadataFields" :key="kind">
                {{ kind }}
              </option>
            </select>
          </label>
          <label class="field"
            >案件性质 / 案件类型
            <input v-model="batchMetadata.category" placeholder="如 民事" />
          </label>
          <label class="field"
            >案由
            <input
              v-model="batchMetadata.cause"
              placeholder="如 劳务合同纠纷"
            />
          </label>
          <div class="dialog-actions">
            <button type="button" class="quiet" @click="closeDialog">
              取消
            </button>
            <button class="primary">应用属性</button>
          </div>
        </form>
      </template>
      <template v-else-if="dialog === 'archive'">
        <header class="dialog-head">
          <div>
            <h2>导出所选 {{ archiveDocs.length }} 份文书</h2>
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
          <div v-if="archiveBusy" role="status">
            已整理 {{ archiveProgress }} / {{ archiveDocs.length }} 份
          </div>
          <div class="dialog-actions">
            <button type="button" :disabled="archiveBusy" @click="closeDialog">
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
      <template v-else-if="dialog === 'logout-confirm'">
        <h2>还有尚未同步的修改</h2>
        <p>退出将放弃这些修改，之后可重新登录核对。</p>
        <div class="dialog-actions">
          <button :disabled="requestBusy" @click="dialog = null">取消</button>
          <button
            class="danger"
            :disabled="requestBusy"
            @click="completeLogout(true)"
          >
            放弃并退出
          </button>
        </div>
      </template>
    </section>
  </div>
  <div v-if="detailEntry" class="dialog-backdrop" @click.self="detailId = null">
    <section
      class="dialog stack detail-dialog"
      role="dialog"
      v-modal-focus="() => (detailId = null)"
      aria-modal="true"
      :aria-label="`文书详情 ${detailEntry.title}`"
    >
      <header class="dialog-head">
        <div>
          <h2>{{ detailEntry.title }}</h2>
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
          <dt>文书名称</dt>
          <dd>{{ detailEntry.title }}</dd>
        </div>
        <div>
          <dt>适用规范</dt>
          <dd>
            {{ notationVersionLabel(detailEntry.document.notation.version) }}
          </dd>
        </div>
        <div>
          <dt>创建时间</dt>
          <dd>{{ formatStamp(cloudCreatedAt(detailEntry)) }}</dd>
        </div>
        <div>
          <dt>最近修改</dt>
          <dd>{{ formatStamp(cloudUpdatedAt(detailEntry)) }}</dd>
        </div>
        <div>
          <dt>标注内容</dt>
          <dd>
            {{ detailEntry.document.annotations.length }} 个命题 ·
            {{ detailEntry.document.relations.length }} 个关系
          </dd>
        </div>
        <div>
          <dt>版本</dt>
          <dd>{{ detailEntry.cloud?.history.length ?? 0 }} 个版本</dd>
        </div>
        <div v-if="originText(detailEntry)" class="detail-span">
          <dt>来源</dt>
          <dd>{{ originText(detailEntry) }}</dd>
        </div>
      </dl>
      <footer class="dialog-actions">
        <button @click="detailId = null">关闭</button>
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
      v-modal-focus="() => (deleteDocId = null)"
      aria-modal="true"
      aria-label="确认删除文书"
    >
      <h2>删除《{{ deleteEntry.title }}》？</h2>
      <p>
        删除后将从你的文书库移除，无法恢复；不会影响任务中的提交或其他副本。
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
    :task-id="taskDetailId"
    :item-ids="exportItemIds"
    @close="cloudExportsOpen = false"
    @unauthorized="
      (failure) => {
        cloudExportsOpen = false;
        workbench.reportCloudError(failure);
      }
    "
  />
  <VersionHistory
    v-if="versionHistoryOpen && active && !active.sample"
    :key="active.id"
    :entry="active"
    :token="token"
    @close="versionHistoryOpen = false"
    @preview="previewVersion"
    @restore="restoreVersion"
    @copy-version="copyVersion"
    @undone="onBatchUndone"
    @unauthorized="
      (failure) => {
        versionHistoryOpen = false;
        workbench.reportCloudError(failure);
      }
    "
  />
  <TaskCreateDialog
    v-if="taskCreateOpen && token"
    :key="taskCreatePreset ? JSON.stringify(taskCreatePreset) : 'new'"
    :token="token"
    :documents="cloudDocuments"
    ref="createTaskForm"
    :suspended="!!dialog || importing"
    :preset="taskCreatePreset"
    @close="
      taskCreateOpen = false;
      taskCreatePreset = null;
    "
    @created="onTaskCreated"
    @open-document="openTaskDocument"
    @refreshed="workbench.refreshTasks()"
    @unauthorized="
      (failure) => {
        taskCreateOpen = false;
        workbench.reportCloudError(failure);
      }
    "
  />
</template>
