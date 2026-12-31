import {
  useEffect,
  useRef,
  useState,
  useCallback,
  type ChangeEvent,
} from "react";
import { diagnose, type ArgumentDocument } from "@arg/annotation-engine";
import { Icon } from "@arg/ui";
import {
  Sidebar,
  type NewActionKey,
  type SidebarPage,
} from "@arg/workbench-ui";
import { ApiError, workbenchApi, type ApiResult } from "../api";
import { cloneDocument, originSummary } from "../cloudDocuments";
import {
  download,
  exportArchive,
  extractDocumentHints,
  readFile,
  textDocument,
  type ArchiveFormat,
} from "../files";
import { defaultCopyTitle } from "../library";
import type { LocalEntry } from "../library";
import {
  hashForRoute,
  parseRoute,
  type TaskView,
  type WorkbenchPage,
  type WorkbenchRoute,
} from "../routing";
import { useWorkbench } from "../state/WorkbenchContext";
import { findSample, type BuiltinSample } from "../samples";
import { roleLabel } from "../taskDisplay";
import type { Assignment } from "../taskParticipation";
import { versionTagLabels } from "../versionHistory";
import { DocumentEditor } from "../features/documents/DocumentEditor";
import { DocumentPhaseBar } from "../features/tasks/DocumentPhaseBar";
import { DocumentExportDialog } from "../features/documents/DocumentExportDialog";
import { VersionHistory } from "../features/documents/VersionHistory";
import { CloudReview } from "../features/review/CloudReview";
import { ReviewWorkspace } from "../features/review/ReviewWorkspace";
import { CloudExports } from "../features/tasks/CloudExports";
import { TasksPage } from "../features/tasks/TasksPage";
import { TaskCreateDialog } from "../features/tasks/TaskCreateDialog";
import { TaskPage, type TaskSection } from "../features/tasks/TaskPage";
import { TaskDocumentWorkspace } from "../features/tasks/TaskDocumentWorkspace";
import { TeachingReviewWorkspace } from "../features/teaching/TeachingReviewWorkspace";
import { StudentFeedbackWorkspace } from "../features/teaching/StudentFeedbackWorkspace";
import { NotificationsPage } from "../features/notifications/NotificationsPage";
import { ProfilePage } from "../features/settings/ProfilePage";
import { McpGuide } from "../features/settings/McpGuide";
import { LandingPage } from "./LandingPage";
import { TrialShell } from "./TrialShell";
import { LoginDialog } from "./LoginDialog";
import { Statusbar } from "./Statusbar";
import { Toast } from "./Toast";
import { SubmitSuccessToast } from "./SubmitSuccessToast";
import { describeSubmissionState } from "../submissionState";
import {
  ArchiveDialog,
  CopyDialog,
  DeleteDocumentDialog,
  DocumentDetailDialog,
  LogoutConfirmDialog,
  MetadataDialog,
  NewDocumentDialog,
  PasteDialog,
  SubmitErrorDialog,
} from "./LibraryDialogs";
import {
  buildCopyNotationSpec,
  buildNotationChoices,
  suggestedCopyTitle,
} from "./notationChoices";
import {
  tabTooltip,
  type NoticeAction,
  type PendingTask,
  type PreviewState,
  type TaskCreatePreset,
  type WorkbenchDialog,
  type WorkflowBanner,
} from "./display";
import { LibraryPage } from "../features/library/LibraryPage";
import { OriginText } from "../components/OriginText";
import { WelcomePage } from "../features/library/WelcomePage";

type ReviewWorkspaceHandle = {
  startConfirm: () => void;
  selectFinal: () => void;
};

type TaskCreateHandle = {
  selectCreated: (id: string) => void;
};

export function App() {
  const workbench = useWorkbench();
  const library = workbench.library.value;
  const token = workbench.token.value;
  const owner = workbench.owner.value;
  const identity = workbench.identity.value;
  const sessionExpired = workbench.sessionExpired.value;
  const restoreFailed = workbench.restoreFailed.value;
  const tabs = workbench.tabs.value;
  const activeId = workbench.activeId.value;
  const assignments = workbench.assignments.value;
  const cloudTasks = workbench.cloudTasks.value;
  const active = workbench.active.value;
  const history = workbench.history.value;
  const saveStatus = workbench.saveStatus.value;
  const recordingFailure = workbench.recordingFailure.value;
  const notice = workbench.notice.value;
  const requestBusy = workbench.requestBusy.value;
  const initialized = workbench.initialized.value;
  const hasUnsavedChanges = workbench.hasUnsavedChanges.value;

  const [page, setPage] = useState<WorkbenchPage>("welcome");
  const [taskView, setTaskView] = useState<TaskView>("assigned");
  const [dialog, setDialog] = useState<WorkbenchDialog>(null);
  const [pendingTask, setPendingTask] = useState<PendingTask>(null);
  const [taskCreateOpen, setTaskCreateOpen] = useState(false);
  const [taskCreatePreset, setTaskCreatePreset] =
    useState<TaskCreatePreset | null>(null);
  const [taskDetailId, setTaskDetailId] = useState<string | null>(null);
  const [taskDetailSection, setTaskDetailSection] =
    useState<TaskSection>("docs");
  const [teachingReview, setTeachingReview] = useState<{
    taskId: string;
    itemId: string;
    submission: string;
  } | null>(null);
  const [feedbackAssignmentId, setFeedbackAssignmentId] = useState<
    string | null
  >(null);
  const [taskDocument, setTaskDocument] = useState<{
    taskId: string;
    itemId: string;
  } | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedDocs, setSelectedDocs] = useState<string[]>([]);
  const [exportDocId, setExportDocId] = useState<string | null>(null);
  const [demoIdentity, setDemoIdentity] = useState("demo-student");
  const [cloudExportsOpen, setCloudExportsOpen] = useState(false);
  const [exportItemIds, setExportItemIds] = useState<string[]>([]);
  const [cloudReviewOpen, setCloudReviewOpen] = useState(false);
  const [reviewEditing, setReviewEditing] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState<{
    assignmentId: string;
    title: string;
    number?: number;
    created?: string;
    allDone: boolean;
    teaching: boolean;
    next?: Assignment;
  } | null>(null);
  const [assignmentMeta, setAssignmentMeta] = useState<
    Record<string, { number: number; created: string; versionId: string }>
  >({});
  const [reviewFocus, setReviewFocus] = useState<{
    id: string;
    token: number;
  } | null>(null);
  const reviewFocusSeq = useRef(0);
  const [reviewReady, setReviewReady] = useState(false);
  const [reviewStageReady, setReviewStageReady] = useState(false);
  const [reviewReason, setReviewReason] = useState("");
  const [workflowBanner, setWorkflowBanner] = useState<WorkflowBanner | null>(
    null,
  );
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [editingDocs, setEditingDocs] = useState<Record<string, boolean>>({});
  const [noticeAction, setNoticeAction] = useState<NoticeAction | null>(null);
  const [importing, setImporting] = useState(false);
  const [archiveName, setArchiveName] = useState("ARG-文书成果");
  const [archiveFormats, setArchiveFormats] = useState<ArchiveFormat[]>([
    "json",
  ]);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveProgress, setArchiveProgress] = useState(0);
  const [paste, setPaste] = useState("");
  const [batchMetadata, setBatchMetadata] = useState({
    kind: "",
    category: "",
    cause: "",
  });
  const [query, setQuery] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    const stored = localStorage.getItem("arg.sidebar.collapsed");
    return stored === null ? window.innerWidth < 1080 : stored === "true";
  });
  const [rowMenu, setRowMenu] = useState<{
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [deleteDocId, setDeleteDocId] = useState<string | null>(null);
  const [archiveIds, setArchiveIds] = useState<string[]>([]);
  const [copySourceId, setCopySourceId] = useState("");
  const [copyTitle, setCopyTitle] = useState("");
  const [copyTitleTouched, setCopyTitleTouched] = useState(false);
  const [copyIncludeAnnotations, setCopyIncludeAnnotations] = useState(true);
  const [copyNotationKey, setCopyNotationKey] = useState("");
  const [copyNotationVersion, setCopyNotationVersion] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [teachingRecordingNotice, setTeachingRecordingNotice] = useState<{
    id: string;
    record: boolean;
  } | null>(null);

  const fileInput = useRef<HTMLInputElement>(null);
  const reviewWorkspace = useRef<ReviewWorkspaceHandle>(null);
  const createTaskForm = useRef<TaskCreateHandle>(null);
  const readyForRouting = useRef(false);
  const desktop = Boolean(window.argDesktop);

  const loggedIn = Boolean(token);
  const workspaceLocked = sessionExpired && library.length > 0;
  const showWorkspace = loggedIn || workspaceLocked;
  const cloudDocuments = library.filter(
    (entry) => entry.cloud && !entry.sample,
  );
  const personalDocuments = library.filter(
    (entry) => entry.cloud && !entry.assignment && !entry.sample,
  );
  const filteredDocuments = personalDocuments.filter(
    (entry) =>
      !query ||
      entry.title
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  const recentOrder = workbench.recentOpened.value;
  const recent = [...cloudDocuments]
    .sort((a, b) => {
      const left = recentOrder.indexOf(a.id);
      const right = recentOrder.indexOf(b.id);
      if (left >= 0 || right >= 0) {
        if (left < 0) return 1;
        if (right < 0) return -1;
        return left - right;
      }
      return b.updated - a.updated;
    })
    .slice(0, 5);
  const activeTeaching = Boolean(
    cloudTasks.find(({ id }) => id === active?.assignment?.taskId)?.teaching,
  );
  const isResearchReview =
    Boolean(token) &&
    Boolean(active?.assignment?.actions?.compare) &&
    !activeTeaching;
  const workflowDirty = Boolean(
    active &&
    (active.dirty ||
      active.pendingSave ||
      active.pendingSubmission ||
      active.conflict),
  );
  const activeEditLock =
    !active || !active.cloud || active.assignment || active.sample
      ? "owned"
      : workbench.editAccess(active.id);
  const notationChoices = buildNotationChoices(personalDocuments);
  const copySource = personalDocuments.find(({ id }) => id === copySourceId);
  const copyNotationSpec = buildCopyNotationSpec(
    copyNotationKey,
    copyNotationVersion,
    notationChoices,
  );
  const copySuggestedTitle = suggestedCopyTitle(
    copySource,
    copyIncludeAnnotations,
    copyNotationSpec,
    notationChoices,
    personalDocuments,
  );
  const detailEntry = library.find(({ id }) => id === detailId);
  const deleteEntry = library.find(({ id }) => id === deleteDocId);
  const exportDocEntry = library.find(({ id }) => id === exportDocId);
  const archiveDocs = personalDocuments.filter(({ id }) =>
    archiveIds.includes(id),
  );
  const archiveHasErrors = archiveDocs.some(({ document }) =>
    diagnose(document).some(({ level }) => level === "error"),
  );
  const hiddenSelected = query.trim()
    ? selectedDocs.filter(
        (id) => !filteredDocuments.some((entry) => entry.id === id),
      ).length
    : 0;
  const allVisibleSelected =
    filteredDocuments.length > 0 &&
    filteredDocuments.every(({ id }) => selectedDocs.includes(id));
  const taskDetailTask = cloudTasks.find(({ id }) => id === taskDetailId);
  const previewTimeLabel = (() => {
    if (!preview) return "";
    const date = preview.timeText
      ? new Date(preview.timeText)
      : new Date(preview.time);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
  })();
  const canSaveVersion = (() => {
    const entry = active;
    if (!entry || preview || entry.sample) return false;
    if (!entry.cloud && !entry.assignment) return false;
    if (!token) return false;
    if (entry.cloud) return !entry.conflict;
    return Boolean(entry.assignment?.actions?.save && !entry.conflict);
  })();

  const stagePrimary = (() => {
    const assignment = active?.assignment;
    if (!assignment) return null;
    if (assignment.actions?.compare && !isResearchReview)
      return {
        kind: "open-review" as const,
        label: activeTeaching ? "作业批阅" : "标注比对",
      };
    if (assignment.role === "reviewer") {
      if (reviewEditing)
        return { kind: "back-review" as const, label: "返回比对" };
      if (assignment.finalized)
        return { kind: "final" as const, label: "查看最终版本" };
      if (!(assignment.reviewReady || reviewStageReady))
        return {
          kind: "observe" as const,
          label:
            assignment.stage === "cut" ? "查看命题划分进度" : "查看标注进度",
        };
      return {
        kind: "confirm" as const,
        label: assignment.stage === "cut" ? "确认命题划分" : "确认定稿",
      };
    }
    if (assignment.finalized)
      return {
        kind: "final" as const,
        label: activeTeaching ? "查看反馈" : "查看最终版本",
      };
    if (assignment.closed)
      return {
        kind: "waiting" as const,
        label:
          assignment.stage === "cut"
            ? "等待确认命题划分"
            : activeTeaching
              ? "等待批阅"
              : "等待裁定",
      };
    return {
      kind: "submit" as const,
      label: active?.pendingSubmission
        ? "重试原提交"
        : activeTeaching
          ? "提交练习"
          : assignment.stage === "cut"
            ? "提交命题划分"
            : "提交标注",
    };
  })();

  const annotatorAssignment =
    active?.assignment?.role === "annotator" ? active.assignment : null;
  const submissionReceipt = active?.submission;
  const meta = annotatorAssignment
    ? assignmentMeta[annotatorAssignment.id]
    : undefined;
  const latestSubmittedVersion =
    submissionReceipt?.versionId ??
    annotatorAssignment?.submittedVersionId ??
    null;
  const submissionNumber =
    submissionReceipt?.number ??
    (meta && meta.versionId === latestSubmittedVersion
      ? meta.number
      : undefined);
  const submissionCreated =
    submissionReceipt?.created ??
    (meta && meta.versionId === latestSubmittedVersion
      ? meta.created
      : undefined);
  const submissionState = describeSubmissionState({
    isAnnotator: Boolean(annotatorAssignment),
    pendingSubmission: Boolean(active?.pendingSubmission),
    latestSubmittedVersion,
    currentVersionId: active?.document.versionId ?? "",
    dirty: Boolean(active?.dirty),
    pendingSave: Boolean(active?.pendingSave),
    conflict: Boolean(active?.conflict),
    saveFailed: active?.sync === "error" || active?.sync === "offline",
    closed: Boolean(annotatorAssignment?.closed),
    submitAllowed: Boolean(annotatorAssignment?.actions?.submit),
    number: submissionNumber,
    created: submissionCreated,
    baseSubmitLabel:
      stagePrimary?.kind === "submit"
        ? stagePrimary.label
        : annotatorAssignment?.stage === "cut"
          ? "提交命题划分"
          : "提交标注",
  });
  const submissionStatus = submissionState.status;
  const submissionMatchesCurrent = submissionState.matchesCurrent;
  const submitButtonLabel = submissionState.submitLabel;

  const saveStateText = (() => {
    if (!active || active.sample) return "";
    if (active.conflict) return "保存失败";
    if (active.sync === "saving" || saveStatus === "正在保存…") return "保存中";
    if (active.sync === "error" || active.sync === "offline") return "保存失败";
    if (active.dirty || active.pendingSave) return "保存中";
    return "已保存";
  })();

  function writeRoute(route: WorkbenchRoute, replace = false) {
    const hash = hashForRoute(route);
    if (location.hash === hash || (location.hash === "" && hash === "#/"))
      return;
    if (replace) window.history.replaceState(null, "", hash);
    else location.hash = hash;
  }

  function currentRoute(): WorkbenchRoute {
    if (teachingReview) return { name: "teaching-review", ...teachingReview };
    if (feedbackAssignmentId)
      return { name: "feedback", id: feedbackAssignmentId };
    if (taskDocument) return { name: "task-document", ...taskDocument };
    if (active?.sample) return { name: "experience" };
    if (activeId) return { name: "document", id: activeId };
    if (page === "tasks")
      return {
        name: "tasks",
        view: taskView,
        ...(taskDetailId ? { id: taskDetailId } : {}),
      };
    return { name: page };
  }

  function hashIsCurrent(hash: string) {
    const route = currentRoute();
    if (route.name === "welcome") return hash === "" || hash === "#/";
    return hash === hashForRoute(route);
  }

  function showNotice(text: string) {
    workbench.notice.value = text;
    setNoticeAction(null);
  }

  function notifyAction(text: string, label: string, run: () => void) {
    workbench.notice.value = text;
    setNoticeAction({ text, label, run });
  }

  function closeNotice() {
    workbench.notice.value = "";
    setNoticeAction(null);
  }

  function exitSelectMode() {
    setSelectMode(false);
    setSelectedDocs([]);
    setRowMenu(null);
  }

  function openTrialCase() {
    const sample = findSample("sample-labor");
    if (sample) workbench.openSample(sample);
    return sample;
  }

  function leaveTrial() {
    const trial = active;
    if (trial?.sample) {
      setPage("welcome");
      workbench.activeId.value = null;
      workbench.close(trial.id);
    }
    writeRoute({ name: "welcome" }, true);
    if (!loggedIn) window.history.replaceState(null, "", "#/");
  }

  function applyRoute(hash: string) {
    const route = parseRoute(hash);
    setTaskDetailId(route.name === "tasks" ? (route.id ?? null) : null);
    if (route.name === "teaching-review" || route.name === "feedback") {
      if (!(loggedIn || workspaceLocked)) {
        setTeachingReview(null);
        setFeedbackAssignmentId(null);
        workbench.notice.value = "请先微信登录后访问正式文书。";
        setPage("welcome");
        window.history.replaceState(null, "", "#/");
        return;
      }
      workbench.activeId.value = null;
      setCloudReviewOpen(false);
      setTaskDocument(null);
      setPage("tasks");
      if (route.name === "teaching-review") {
        setFeedbackAssignmentId(null);
        setTeachingReview({
          taskId: route.taskId,
          itemId: route.itemId,
          submission: route.submission,
        });
        setTaskView("created");
        setTaskDetailId(route.taskId);
        setTaskDetailSection("teaching");
      } else {
        setTeachingReview(null);
        setFeedbackAssignmentId(route.id);
      }
      if (token) void workbench.refreshTasks();
      return;
    }
    if (route.name === "task-document") {
      if (!(loggedIn || workspaceLocked)) {
        setTaskDocument(null);
        workbench.notice.value = "请先微信登录后访问正式文书。";
        setPage("welcome");
        window.history.replaceState(null, "", "#/");
        return;
      }
      workbench.activeId.value = null;
      setCloudReviewOpen(false);
      setTeachingReview(null);
      setFeedbackAssignmentId(null);
      setTaskDocument({ taskId: route.taskId, itemId: route.itemId });
      setPage("tasks");
      setTaskView("created");
      setTaskDetailId(route.taskId);
      setTaskDetailSection("docs");
      if (token) void workbench.refreshTasks();
      return;
    }
    setTaskDocument(null);
    setTeachingReview(null);
    setFeedbackAssignmentId(null);
    if (route.name === "experience") {
      openTrialCase();
      return;
    }
    if (route.name === "document") {
      const entry = library.find(({ id }) => id === route.id);
      if (entry?.sample) {
        workbench.activeId.value = entry.id;
        return;
      }
      if (entry) {
        if (activeId !== entry.id) void workbench.open(entry.id);
        return;
      }
      if (route.id === "sample-labor") {
        openTrialCase();
        return;
      }
      if (!(loggedIn || workspaceLocked)) {
        workbench.notice.value = "请先微信登录后访问正式文书。";
        window.history.replaceState(null, "", "#/");
        return;
      }
      workbench.notice.value = "未找到该文书，可能已被移除或尚未同步。";
      workbench.activeId.value = null;
      setPage("welcome");
      window.history.replaceState(null, "", hashForRoute({ name: "welcome" }));
      return;
    }
    workbench.activeId.value = null;
    if (!(loggedIn || workspaceLocked)) {
      setPage("welcome");
      window.history.replaceState(null, "", "#/");
      return;
    }
    setPage(route.name);
    if (route.name !== "library") exitSelectMode();
    if (route.name === "tasks") {
      setTaskView(route.view);
      if (token) void workbench.refreshTasks();
    }
  }

  function go(next: WorkbenchPage) {
    if (next === "me") void refreshWechatIdentity();
    setTaskDetailId(null);
    setTaskDetailSection("docs");
    setTeachingReview(null);
    setFeedbackAssignmentId(null);
    setTaskDocument(null);
    workbench.activeId.value = null;
    setPage(next);
    if (next !== "library") exitSelectMode();
    writeRoute(
      next === "tasks" ? { name: "tasks", view: taskView } : { name: next },
    );
    if (next === "tasks" && token) void workbench.refreshTasks();
    if (next === "library" && token) void workbench.refresh();
  }

  function goTasks() {
    setTaskView("assigned");
    go("tasks");
  }

  async function refreshWechatIdentity() {
    const session = token;
    if (!session || !identity) return;
    try {
      const me = await workbenchApi(session).myIdentity();
      if (
        workbench.token.value === session &&
        workbench.identity.value?.id === me.id
      )
        workbench.identity.value = me;
    } catch (failure) {
      if (
        workbench.token.value === session &&
        failure instanceof ApiError &&
        failure.status === 401
      )
        workbench.reportCloudError(failure);
    }
  }

  function openLogin(intent: PendingTask = null) {
    setPendingTask(intent);
    setDialog("login");
  }

  function requireLogin(intent: PendingTask = null) {
    if (token) return true;
    openLogin(intent);
    return false;
  }

  function startCreateDocument() {
    if (!requireLogin({ mode: "document" })) return;
    setDialog("new-document");
  }

  function chooseImportFiles() {
    setDialog(null);
    fileInput.current?.click();
  }

  function importDocuments() {
    if (!requireLogin({ mode: "document" })) return;
    chooseImportFiles();
  }

  function openPasteDialog() {
    if (!requireLogin({ mode: "document" })) return;
    setDialog("paste");
  }

  function handleNewAction(key: NewActionKey) {
    if (key === "paste") openPasteDialog();
    else if (key === "import") importDocuments();
    else if (key === "research") requestCreateTask({ type: "research" });
    else requestCreateTask({ type: "teaching" });
  }

  function quickCopy(entry: LocalEntry) {
    setRowMenu(null);
    setDetailId(null);
    void workbench.duplicate(
      entry,
      {
        title: defaultCopyTitle(
          entry.title,
          personalDocuments.map((item) => item.title),
        ),
      },
      false,
    );
  }

  function startCopyDialog(entry: LocalEntry) {
    setRowMenu(null);
    setDetailId(null);
    setCopySourceId(entry.id);
    setCopyIncludeAnnotations(true);
    setCopyTitleTouched(false);
    const current = JSON.stringify(entry.document.notation);
    const alternative = notationChoices.find(
      ({ notation }) => JSON.stringify(notation) !== current,
    );
    const choice = alternative ?? notationChoices[0];
    const key = choice?.id ?? "__custom__";
    setCopyNotationKey(key);
    setCopyNotationVersion(
      key === "__custom__" || !choice
        ? `local-${crypto.randomUUID().slice(0, 8)}`
        : "",
    );
    setDialog("copy");
  }

  async function confirmCopy() {
    const source = copySource;
    if (!source) return;
    const includeAnnotations = copyIncludeAnnotations;
    const spec = copyNotationSpec;
    if (!includeAnnotations && !spec) return;
    const notation = includeAnnotations ? undefined : spec!;
    const nextTitle = copyTitle.trim() || copySuggestedTitle;
    setDialog(null);
    await workbench.duplicate(
      source,
      { title: nextTitle, includeAnnotations, notation },
      true,
    );
  }

  const [signingOut, setSigningOut] = useState(false);
  async function completeLogout(discard: boolean) {
    setSigningOut(true);
    const done = await workbench
      .signOut(discard)
      .finally(() => setSigningOut(false));
    if (!done) return;
    setDialog(null);
    setPage("welcome");
    workbench.activeId.value = null;
  }

  function requestLogout() {
    if (hasUnsavedChanges) setDialog("logout-confirm");
    else void completeLogout(false);
  }

  function openTaskCreate(preset: TaskCreatePreset | null) {
    setTaskCreatePreset(preset);
    setTaskCreateOpen(true);
    if (token) void workbench.refreshTasks();
  }

  function requestCreateTask(preset: TaskCreatePreset | null = null) {
    if (!requireLogin({ mode: "task", preset: preset ?? undefined })) return;
    openTaskCreate(preset);
  }

  function returnToTask(id: string) {
    if (!taskCreateOpen) return false;
    createTaskForm.current?.selectCreated(id);
    return true;
  }

  async function imports(event: ChangeEvent<HTMLInputElement>) {
    const input = event.target;
    const files = Array.from(input.files ?? []);
    if (!files.length) return;
    input.value = "";
    setImporting(true);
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
    workbench.notice.value = [
      count ? `已创建 ${count} 份文书` : "",
      ...failures,
    ]
      .filter(Boolean)
      .join(" · ");
    setImporting(false);
    if (first) {
      setDialog(null);
      if (!taskCreateOpen) void workbench.open(first.id);
    }
  }

  async function create() {
    try {
      const hints = extractDocumentHints(paste);
      const document = textDocument(paste);
      document.metadata = { ...document.metadata, ...hints.metadata };
      const created = await workbench.createDocument(hints.title, document);
      setPaste("");
      setDialog(null);
      if (!returnToTask(created.id)) void workbench.open(created.id);
      showNotice(`已创建《${created.title}》`);
    } catch (failure) {
      workbench.error(failure);
    }
  }

  function openRowMenu(event: React.MouseEvent, entry: LocalEntry) {
    event.preventDefault();
    event.stopPropagation();
    const element = event.currentTarget as HTMLElement;
    const rect = element.getBoundingClientRect();
    setRowMenu({
      id: entry.id,
      x: event.clientX || rect.right - 8,
      y: event.clientY || rect.bottom,
    });
  }

  async function confirmDelete() {
    const entry = deleteEntry;
    if (!entry) return;
    const id = entry.id;
    setDeleteDocId(null);
    await workbench.remove(entry);
    if (!workbench.library.value.some((item) => item.id === id)) {
      if (detailId === id) setDetailId(null);
      if (exportDocId === id) setExportDocId(null);
      setSelectedDocs((list) => list.filter((item) => item !== id));
    }
  }

  function openDoc(entry: LocalEntry) {
    setRowMenu(null);
    setDetailId(null);
    void workbench.open(entry.id);
  }

  function openSample(sample: BuiltinSample) {
    setRowMenu(null);
    setDetailId(null);
    workbench.openSample(sample);
  }

  function resetTrial() {
    const sample = findSample("sample-labor");
    if (sample) workbench.resetTrial(sample);
  }

  function useForTask(entry: LocalEntry) {
    setRowMenu(null);
    setDetailId(null);
    requestCreateTask({ type: "research", material: entry.id });
  }

  function openBatchMetadata() {
    if (!selectedDocs.length) return;
    setBatchMetadata({ kind: "", category: "", cause: "" });
    setDialog("metadata");
  }

  async function saveBatchMetadata() {
    const fields = Object.fromEntries(
      Object.entries(batchMetadata).filter(([, value]) => value.trim()),
    );
    if (!Object.keys(fields).length) {
      showNotice("请选择或填写至少一项要统一设置的属性");
      return;
    }
    const entries = personalDocuments.filter(
      (entry) =>
        selectedDocs.includes(entry.id) && entry.cloud && !entry.sample,
    );
    if (!entries.length || !token) return;
    const api = workbenchApi(token);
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
    setDialog(null);
    showNotice(
      `已更新 ${updated} 份文书的案例属性${
        failures.length ? `；${failures.length} 份未更新，请重试` : ""
      }`,
    );
    await workbench.refresh();
  }

  function openArchiveDialog() {
    if (!selectedDocs.length) return;
    setArchiveIds([...selectedDocs]);
    setDialog("archive");
  }

  function startSelectMode() {
    setRowMenu(null);
    setSelectMode(true);
    setSelectedDocs([]);
  }

  function toggleDocSelection(id: string) {
    setSelectedDocs((list) =>
      list.includes(id) ? list.filter((item) => item !== id) : [...list, id],
    );
  }

  function toggleAllVisible() {
    const visible = filteredDocuments.map(({ id }) => id);
    if (!visible.length) return;
    if (allVisibleSelected) {
      setSelectedDocs((list) => list.filter((id) => !visible.includes(id)));
      return;
    }
    setSelectedDocs((list) => [...new Set([...list, ...visible])]);
  }

  async function startDemo() {
    await workbench.signInDemo(demoIdentity);
    if (!workbench.token.value) return;
    finishSignIn();
  }

  async function startDeviceSession(
    session: Pick<ApiResult<"wechatLogin">, "id" | "token">,
  ) {
    await workbench.signInDevice(session);
    if (!workbench.token.value || workbench.token.value !== session.token)
      return false;
    finishSignIn();
    return true;
  }

  function finishSignIn() {
    const intent = pendingTask;
    setPendingTask(null);
    setDialog(null);
    if (intent?.mode === "task") {
      openTaskCreate(intent.preset ?? null);
      return;
    }
    if (intent?.mode === "document") {
      startCreateDocument();
      return;
    }
    const current = workbench.active.value;
    if (current?.sample) {
      workbench.activeId.value = null;
      setPage("welcome");
    }
    if (!current) {
      const route = parseRoute(location.hash);
      if (
        route.name === "tasks" ||
        route.name === "library" ||
        route.name === "notifications" ||
        route.name === "me"
      ) {
        setPage(route.name);
        if (route.name === "tasks") setTaskView(route.view);
      } else {
        setPage("welcome");
        writeRoute({ name: "welcome" }, true);
      }
    }
    if (workbench.token.value) void workbench.refreshTasks();
  }

  function cancelLogin() {
    setPendingTask(null);
    setDialog(null);
  }

  function closeDialog() {
    if (archiveBusy) return;
    if (dialog === "login") {
      if (requestBusy) return;
      cancelLogin();
      return;
    }
    setDialog(null);
  }

  function reloadReviewDraft() {
    const entry = workbench.active.value;
    if (
      !entry?.assignment ||
      requestBusy ||
      entry.dirty ||
      entry.pendingSave ||
      entry.pendingSubmission ||
      entry.conflict
    )
      return;
    if (!isResearchReview) setCloudReviewOpen(false);
    void workbench.openAssignment(entry.assignment);
  }

  function syncReviewDraft(assignmentId: string) {
    const assignment = workbench.active.value?.assignment;
    if (assignment?.id === assignmentId)
      void workbench.openAssignment(assignment);
  }

  function openReview() {
    if (!workbench.active.value?.assignment) return;
    setCloudReviewOpen(true);
  }

  function syncActiveReview() {
    const assignment = workbench.active.value?.assignment;
    if (assignment) syncReviewDraft(assignment.id);
  }

  function onReviewReadiness(ready: boolean, reason: string) {
    setReviewReady(ready);
    setReviewReason(reason);
  }

  function handleReviewConfirmed(assignmentId: string) {
    const taskId = workbench.active.value?.assignment?.taskId;
    const current = workbench.active.value?.assignment;
    void (async () => {
      await workbench.refreshTasks();
      if (workbench.token.value && taskId) {
        try {
          const list = await workbenchApi(workbench.token.value).list();
          const next = list.find(
            (entry) =>
              entry.taskId === taskId &&
              entry.id !== assignmentId &&
              entry.role === "reviewer" &&
              !entry.finalized &&
              entry.reviewReady,
          );
          setWorkflowBanner(
            next
              ? {
                  text: "已记录裁定。",
                  actionLabel: "继续下一份",
                  action: () => {
                    const target = next;
                    setWorkflowBanner(null);
                    void workbench.openAssignment(target);
                  },
                }
              : {
                  text: "已记录裁定，本任务当前没有更多可处理的待裁定文书。",
                  actionLabel: "返回任务",
                  action: () => goTasks(),
                },
          );
        } catch {
          setWorkflowBanner({
            text: "已记录裁定。",
            actionLabel: "返回任务",
            action: () => goTasks(),
          });
        }
      }
      if (
        current &&
        current.id === assignmentId &&
        workbench.active.value?.assignment?.id === assignmentId
      ) {
        const latest =
          workbench.assignments.value.find(
            (entry) => entry.id === assignmentId,
          ) ?? current;
        await workbench.openAssignment(latest);
      }
    })();
  }

  function requestSubmit() {
    const entry = workbench.active.value;
    if (!entry || preview) return;
    if (!workbench.token.value) {
      openLogin();
      return;
    }
    if (entry.pendingSubmission) {
      void submitAndAdvance(entry);
      return;
    }
    if (diagnose(entry.document).some(({ level }) => level === "error"))
      setDialog("submit");
    else void submitAndAdvance(entry);
  }

  async function submitAndAdvance(entry: NonNullable<typeof active>) {
    const before = entry.submission;
    await workbench.submit(entry);
    if (
      workbench.active.value !== entry ||
      !entry.submission ||
      entry.submission === before
    )
      return;
    const taskId = entry.assignment?.taskId;
    await workbench.refreshTasks();
    if (!workbench.token.value || !taskId) return;
    try {
      const list = await workbenchApi(workbench.token.value).list();
      const next = list.find(
        (item) =>
          item.taskId === taskId &&
          item.id !== entry.assignment!.id &&
          item.role === "annotator" &&
          item.actions?.submit !== false &&
          !item.closed &&
          !item.submittedVersionId,
      );
      const teaching = Boolean(
        workbench.cloudTasks.value.find((task) => task.id === taskId)?.teaching,
      );
      const receipt = entry.submission;
      const title = teaching
        ? "练习已提交"
        : entry.assignment?.stage === "cut"
          ? "命题划分已提交"
          : "标注版本已提交";
      setSubmitSuccess({
        assignmentId: entry.assignment?.id ?? "",
        title,
        number: receipt?.number,
        created: receipt?.created,
        allDone: !next,
        teaching,
        next: next ?? undefined,
      });
    } catch {
      const receipt = entry.submission;
      const teaching = Boolean(
        workbench.cloudTasks.value.find((task) => task.id === taskId)?.teaching,
      );
      setSubmitSuccess({
        assignmentId: entry.assignment?.id ?? "",
        title: teaching ? "练习已提交" : "提交成功",
        number: receipt?.number,
        created: receipt?.created,
        allDone: false,
        teaching,
      });
    }
  }

  async function archive() {
    const docs = archiveDocs;
    const name = archiveName.trim();
    const formats = [...archiveFormats];
    if (archiveBusy || !docs.length || !name || !formats.length) return;
    if (
      docs.some(({ document }) =>
        diagnose(document).some(({ level }) => level === "error"),
      )
    ) {
      workbench.notice.value = "批量导出前，请修复所选文书中的结构错误";
      return;
    }
    setArchiveBusy(true);
    setArchiveProgress(0);
    try {
      const blob = await exportArchive(docs, formats, (done) => {
        setArchiveProgress(done);
      });
      download(blob, `${name.replace(/\.zip$/i, "")}.zip`);
      setDialog(null);
      showNotice(`已导出 ${docs.length} 份文书`);
      exitSelectMode();
    } catch (failure) {
      workbench.error(failure);
    } finally {
      setArchiveBusy(false);
    }
  }

  function notifyUndoable(text: string) {
    notifyAction(text, "撤销", () => {
      setNoticeAction(null);
      travel("undo");
    });
  }

  function onEditorEditing(key: string, value: boolean) {
    setEditingDocs((docs) => {
      if (value) return { ...docs, [key]: true };
      const next = { ...docs };
      delete next[key];
      return next;
    });
  }

  function closeTab(id: string) {
    if (editingDocs[id]) {
      showNotice("当前文书正在修订原文，请先应用或取消修订后再关闭标签");
      return;
    }
    if (workbench.activeId.value === id) setPreview(null);
    workbench.close(id);
  }

  function edit(doc: ArgumentDocument, command = "编辑文书") {
    if (preview) return;
    if (active && activeEditLock !== "owned") return;
    if (noticeAction) {
      setNoticeAction(null);
      workbench.notice.value = "";
    } else if (
      workbench.notice.value.startsWith("已撤销：") ||
      workbench.notice.value.startsWith("已重做：")
    )
      workbench.notice.value = "";
    workbench.edit(doc, command);
  }

  function travel(direction: "undo" | "redo", expectedToken?: string) {
    if (preview) return;
    if (workbench.active.value && activeEditLock !== "owned") return;
    if (workbench.active.value && editingDocs[workbench.active.value.id])
      return;
    const result = workbench.travel(direction, expectedToken);
    if (!result) return;
    if (direction === "undo") {
      notifyAction(`已撤销：${result.label}`, "恢复", () => {
        setNoticeAction(null);
        travel("redo", result.token);
      });
    } else {
      showNotice(`已重做：${result.label}`);
    }
  }

  async function saveVersion() {
    const entry = workbench.active.value;
    if (!entry || preview) return;
    if (activeEditLock !== "owned") return;
    if (entry.sample) {
      showNotice("请先微信登录并创建正式文书，再保存版本");
      return;
    }
    if (editingDocs[entry.id]) {
      showNotice("请先应用或取消原文修订，再保存当前版本");
      return;
    }
    if (!entry.cloud && !entry.assignment) return;
    if (!workbench.token.value) {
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
    const entry = workbench.active.value;
    if (!entry) return;
    if (entry.sample) {
      showNotice("体验案例不会保存版本；创建正式文书后可查看版本历史");
      return;
    }
    if (editingDocs[entry.id]) {
      showNotice("请先应用或取消原文修订，再查看版本历史");
      return;
    }
    setVersionHistoryOpen(true);
  }

  function previewVersion(payload: PreviewState) {
    setVersionHistoryOpen(false);
    setPreview(payload);
  }

  function exitPreview() {
    if (!preview) return;
    setPreview(null);
    showNotice("已返回当前版本");
  }

  async function restoreVersion(document: ArgumentDocument) {
    const entry = workbench.active.value;
    if (!entry) return;
    if (activeEditLock !== "owned") {
      showNotice("这份文书正在另一个窗口编辑，当前窗口暂时只读");
      return;
    }
    setVersionHistoryOpen(false);
    setPreview(null);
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
    const entry = workbench.active.value;
    if (!entry) return;
    setVersionHistoryOpen(false);
    await workbench.copyVersion(entry, versionId);
  }

  async function onBatchUndone() {
    const entry = workbench.active.value;
    if (!entry) return;
    if (entry.cloud) await workbench.reloadCloud(entry);
    else if (entry.assignment) await workbench.reloadAssignment(entry);
  }

  function openTaskDetail(task: { id: string }) {
    setTaskView("created");
    setTaskDetailId(task.id);
    setTaskDetailSection("docs");
    setTeachingReview(null);
    setFeedbackAssignmentId(null);
    setTaskDocument(null);
    writeRoute({ name: "tasks", view: "created", id: task.id });
  }

  function openTaskDocumentWorkspace(itemId: string) {
    const taskId = taskDetailId ?? taskDetailTask?.id;
    if (!taskId) return;
    const next = { taskId, itemId };
    setTaskDocument(next);
    setTeachingReview(null);
    setFeedbackAssignmentId(null);
    setTaskDetailSection("docs");
    workbench.activeId.value = null;
    setCloudReviewOpen(false);
    writeRoute({ name: "task-document", ...next });
    if (token) void workbench.refreshTasks();
  }

  function closeTaskDocument() {
    const current = taskDocument;
    setTaskDocument(null);
    if (!current) return;
    setTaskView("created");
    setTaskDetailId(current.taskId);
    setPage("tasks");
    setTaskDetailSection("docs");
    writeRoute({ name: "tasks", view: "created", id: current.taskId }, true);
    if (token) void workbench.refreshTasks();
  }

  async function onTaskCreated(task: ApiResult<"publishTask">) {
    setTaskCreateOpen(false);
    setTaskCreatePreset(null);
    await workbench.refreshTasks();
    setPage("tasks");
    setTaskView("created");
    setTaskDetailId(task.id);
    workbench.activeId.value = null;
    writeRoute({ name: "tasks", view: "created", id: task.id });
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
    setExportItemIds(ids);
    setCloudExportsOpen(true);
  }

  function openTaskDocument(id: string) {
    setTaskCreateOpen(false);
    setTaskCreatePreset(null);
    if (workbench.library.value.some((entry) => entry.id === id))
      void workbench.open(id);
  }

  function openTaskAssignment(assignment: Assignment) {
    void workbench.openAssignment(assignment);
  }

  function openTeachingReview(target: { itemId: string; submission: string }) {
    const taskId = taskDetailId ?? taskDetailTask?.id;
    if (!taskId) return;
    const next = { taskId, ...target };
    setTeachingReview(next);
    setFeedbackAssignmentId(null);
    setTaskDetailSection("teaching");
    workbench.activeId.value = null;
    setCloudReviewOpen(false);
    writeRoute({ name: "teaching-review", ...next });
    if (token) void workbench.refreshTasks();
  }

  function navigateTeachingReview(target: {
    itemId: string;
    submission: string;
  }) {
    if (!teachingReview) return;
    const next = { taskId: teachingReview.taskId, ...target };
    setTeachingReview(next);
    writeRoute({ name: "teaching-review", ...next }, true);
  }

  function closeTeachingReview() {
    const current = teachingReview;
    setTeachingReview(null);
    if (!current) return;
    setTaskView("created");
    setTaskDetailId(current.taskId);
    setPage("tasks");
    setTaskDetailSection("teaching");
    writeRoute({ name: "tasks", view: "created", id: current.taskId }, true);
    if (token) void workbench.refreshTasks();
  }

  function openStudentFeedback(assignmentId: string) {
    setTeachingReview(null);
    setFeedbackAssignmentId(assignmentId);
    setPage("tasks");
    workbench.activeId.value = null;
    setCloudReviewOpen(false);
    writeRoute({ name: "feedback", id: assignmentId });
    if (token) void workbench.refreshTasks();
  }

  function returnToAssignment(assignment: Assignment) {
    setFeedbackAssignmentId(null);
    setPage("tasks");
    void workbench.openAssignment(assignment);
  }

  function closeStudentFeedback() {
    setFeedbackAssignmentId(null);
    goTasks();
  }

  function closeActionsMenu() {
    setMoreOpen(false);
  }

  // ---- effects ----

  const actionsRef = useRef({
    applyRoute: (hash: string): void => void hash,
    keys: (event: KeyboardEvent): void => void event,
    pointer: (event: PointerEvent): void => void event,
    focus: (): void => undefined,
    menuCommand: (command: string): void => void command,
    onHashChange: (): void => undefined,
  });

  actionsRef.current.applyRoute = applyRoute;
  actionsRef.current.onHashChange = () => {
    if (!readyForRouting.current || hashIsCurrent(location.hash)) return;
    actionsRef.current.applyRoute(location.hash);
  };
  actionsRef.current.focus = () => {
    if (
      !workbench.token.value ||
      workbench.requestBusy.value ||
      workbench.active.value?.dirty ||
      workbench.active.value?.pendingSave ||
      workbench.active.value?.pendingSubmission ||
      cloudReviewOpen
    )
      return;
    if (page === "tasks" || workbench.active.value?.assignment)
      void workbench.refreshTasks();
    void refreshWechatIdentity();
  };
  actionsRef.current.pointer = (event: PointerEvent) => {
    const target = event.target as HTMLElement | null;
    if (
      rowMenu &&
      !target?.closest(".row-menu") &&
      !target?.closest(".row-menu-btn")
    )
      setRowMenu(null);
    if (
      moreOpen &&
      !target?.closest(".doc-actions-menu") &&
      !target?.closest(".more-actions-btn")
    )
      setMoreOpen(false);
  };
  actionsRef.current.menuCommand = (command: string) => {
    if (command === "save-version") void saveVersion();
    else if (command === "version-history") openVersionHistory();
    else if (command === "back") window.history.back();
    else if (command === "forward") window.history.forward();
  };
  actionsRef.current.keys = (event: KeyboardEvent) => {
    if (
      event.isComposing ||
      event.defaultPrevented ||
      document.querySelector('[aria-modal="true"]')
    )
      return;
    if (event.key === "Escape") {
      if (rowMenu) {
        setRowMenu(null);
        return;
      }
      if (deleteDocId) {
        setDeleteDocId(null);
        return;
      }
      if (detailId) {
        setDetailId(null);
        return;
      }
      if (moreOpen) {
        setMoreOpen(false);
        return;
      }
      if (taskCreateOpen && !dialog) {
        setTaskCreateOpen(false);
        return;
      }
      if (dialog) {
        closeDialog();
        return;
      }
    }
    if (preview) {
      if (event.key === "Escape") {
        event.preventDefault();
        exitPreview();
      }
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || !workbench.active.value) return;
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
      const entry = workbench.active.value;
      if (!entry || editingDocs[entry.id]) return;
      event.preventDefault();
      travel(key === "y" || event.shiftKey ? "redo" : "undo");
    }
  };

  useEffect(() => {
    let cancelled = false;
    void workbench
      .ensureRestored()
      .then(() => {
        if (cancelled) return;
        readyForRouting.current = true;
        const store = workbench;
        if (store.active.value?.sample) {
          writeRoute({ name: "experience" }, true);
        } else if (store.token.value) {
          actionsRef.current.applyRoute(location.hash);
        } else if (parseRoute(location.hash).name === "experience") {
          actionsRef.current.applyRoute(location.hash);
        } else if (store.library.value.length) {
          actionsRef.current.applyRoute(location.hash);
        } else {
          window.history.replaceState(null, "", "#/");
        }
      })
      .catch((failure: unknown) => {
        workbench.error(failure);
      });
    const onHash = () => actionsRef.current.onHashChange();
    const onKey = (event: KeyboardEvent) => actionsRef.current.keys(event);
    const onPointer = (event: PointerEvent) =>
      actionsRef.current.pointer(event);
    const onFocus = () => actionsRef.current.focus();
    window.addEventListener("hashchange", onHash);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("focus", onFocus);
    const cleanupMenu = window.argDesktop?.onMenuCommand?.((command) => {
      actionsRef.current.menuCommand(command);
    });
    return () => {
      cancelled = true;
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("focus", onFocus);
      cleanupMenu?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const previousOwner = useRef(owner);
  useEffect(() => {
    if (previousOwner.current === owner) return;
    previousOwner.current = owner;
    setCloudExportsOpen(false);
    setCloudReviewOpen(false);
    setReviewEditing(false);
    setReviewStageReady(false);
    setWorkflowBanner(null);
    setVersionHistoryOpen(false);
    setPreview(null);
    setEditingDocs({});
    setTaskView("assigned");
    setTaskDetailId(null);
    setTaskCreateOpen(false);
  }, [owner]);

  const previousToken = useRef(token);
  useEffect(() => {
    const previous = previousToken.current;
    previousToken.current = token;
    if (previous && !token && !workbench.sessionExpired.value) {
      setPage("welcome");
      workbench.activeId.value = null;
      if (readyForRouting.current) writeRoute({ name: "welcome" }, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    setReviewEditing(false);
    setWorkflowBanner(null);
    setReviewReady(false);
    setReviewStageReady(false);
    setReviewReason("");
    const current = workbench.active.value;
    const teaching = Boolean(
      cloudTasks.find(({ id }) => id === current?.assignment?.taskId)?.teaching,
    );
    setCloudReviewOpen(
      Boolean(current?.assignment?.actions?.compare && teaching),
    );
    setVersionHistoryOpen(false);
    setPreview(null);
    if (!readyForRouting.current) return;
    if (activeId) {
      setTeachingReview(null);
      setFeedbackAssignmentId(null);
      const entry = workbench.library.value.find(
        (item) => item.id === activeId,
      );
      if (entry?.sample) writeRoute({ name: "experience" });
      else writeRoute({ name: "document", id: activeId });
    } else {
      writeRoute(currentRoute(), true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  useEffect(() => {
    if (!active?.assignment || active.assignment.role !== "annotator") return;
    if (!activeTeaching || !token) {
      setTeachingRecordingNotice(null);
      return;
    }
    const assignmentId = active.assignment.id;
    let cancelled = false;
    void workbenchApi(token)
      .lessonPolicy(assignmentId)
      .then((value) => {
        if (cancelled) return;
        if (
          workbench.token.value === token &&
          workbench.active.value?.assignment?.id === assignmentId
        )
          setTeachingRecordingNotice({
            id: assignmentId,
            record: value.policy.record,
          });
      })
      .catch(() => {
        if (cancelled) return;
        if (
          workbench.token.value === token &&
          workbench.active.value?.assignment?.id === assignmentId
        )
          setTeachingRecordingNotice(null);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.assignment?.id, active?.assignment?.role, activeTeaching, token]);

  useEffect(() => {
    if (!submitSuccess) return;
    const timer = window.setTimeout(() => setSubmitSuccess(null), 9000);
    return () => window.clearTimeout(timer);
  }, [submitSuccess]);

  useEffect(() => {
    const assignment = active?.assignment;
    if (!token || !assignment || assignment.role !== "annotator") return;
    if (!assignment.submittedVersionId) return;
    let cancelled = false;
    void workbenchApi(token)
      .assignmentHistory(assignment.id)
      .then((history) => {
        if (cancelled) return;
        const rows = history.submissions.filter(
          (row) => !assignment.stage || row.stage === assignment.stage,
        );
        const latest = rows.at(-1);
        if (!latest) return;
        setAssignmentMeta((previous) => ({
          ...previous,
          [assignment.id]: {
            number: rows.length,
            created: latest.created,
            versionId: latest.version,
          },
        }));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    token,
    active?.assignment?.id,
    active?.assignment?.stage,
    active?.assignment?.submittedVersionId,
  ]);

  useEffect(() => {
    const entry = active;
    if (
      !entry?.assignment?.actions?.save ||
      !entry.dirty ||
      requestBusy ||
      entry.pendingSave ||
      entry.pendingSubmission ||
      entry.conflict ||
      activeEditLock !== "owned" ||
      entry.sync === "error" ||
      entry.sync === "offline"
    )
      return;
    const timer = window.setTimeout(() => {
      const current = workbench.active.value;
      if (
        current === entry &&
        entry.dirty &&
        !workbench.requestBusy.value &&
        !preview
      )
        void workbench.saveCurrent(entry);
    }, 1600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.document, active?.dirty, requestBusy, activeEditLock, preview]);

  useEffect(() => {
    const text = workbench.notice.value;
    if (!text) return;
    const timer = window.setTimeout(
      () => {
        workbench.notice.value = "";
        setNoticeAction(null);
      },
      noticeAction ? 7000 : 4500,
    );
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notice, noticeAction]);

  useEffect(() => {
    if (dialog === "copy" && !copyTitleTouched)
      setCopyTitle(copySuggestedTitle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialog, copySuggestedTitle, copyTitleTouched]);

  useEffect(() => {
    const ids = new Set(personalDocuments.map(({ id }) => id));
    setSelectedDocs((list) => {
      const next = list.filter((id) => ids.has(id));
      return next.length === list.length ? list : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [personalDocuments.map(({ id }) => id).join("|")]);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      localStorage.setItem("arg.sidebar.collapsed", String(next));
      return next;
    });
  }, []);

  function navigateSidebar(next: SidebarPage) {
    go(next);
  }

  // ---- render ----

  const dialogNode =
    dialog === "new-document" ? (
      <NewDocumentDialog
        initialized={initialized}
        importing={importing}
        onImport={chooseImportFiles}
        onPaste={openPasteDialog}
        onClose={closeDialog}
      />
    ) : dialog === "paste" ? (
      <PasteDialog
        paste={paste}
        onPasteChange={setPaste}
        onBack={() => setDialog("new-document")}
        onSubmit={() => void create()}
        onClose={closeDialog}
      />
    ) : dialog === "copy" ? (
      <CopyDialog
        sourceTitle={copySource?.title ?? ""}
        title={copyTitle}
        onTitleChange={setCopyTitle}
        onTitleTouched={() => setCopyTitleTouched(true)}
        includeAnnotations={copyIncludeAnnotations}
        onIncludeAnnotations={setCopyIncludeAnnotations}
        notationChoices={notationChoices}
        notationKey={copyNotationKey}
        onNotationKeyChange={setCopyNotationKey}
        notationVersion={copyNotationVersion}
        onNotationVersionChange={setCopyNotationVersion}
        notationSpec={copyNotationSpec}
        onClose={closeDialog}
        onSubmit={() => void confirmCopy()}
      />
    ) : dialog === "submit" ? (
      <SubmitErrorDialog
        onBack={closeDialog}
        onContinue={() => {
          setDialog(null);
          const entry = workbench.active.value;
          if (entry) void submitAndAdvance(entry);
        }}
      />
    ) : dialog === "metadata" ? (
      <MetadataDialog
        count={selectedDocs.length}
        kind={batchMetadata.kind}
        onKindChange={(kind) =>
          setBatchMetadata((value) => ({ ...value, kind }))
        }
        category={batchMetadata.category}
        onCategoryChange={(category) =>
          setBatchMetadata((value) => ({ ...value, category }))
        }
        cause={batchMetadata.cause}
        onCauseChange={(cause) =>
          setBatchMetadata((value) => ({ ...value, cause }))
        }
        onClose={closeDialog}
        onSubmit={() => void saveBatchMetadata()}
      />
    ) : dialog === "archive" ? (
      <ArchiveDialog
        docs={archiveDocs}
        hasErrors={archiveHasErrors}
        name={archiveName}
        onNameChange={setArchiveName}
        formats={archiveFormats}
        onFormatsChange={setArchiveFormats}
        busy={archiveBusy}
        progress={archiveProgress}
        onClose={closeDialog}
        onSubmit={() => void archive()}
      />
    ) : dialog === "mcp" ? (
      <McpGuide
        token={token ?? ""}
        onClose={closeDialog}
        onManageConnections={() => {
          setDialog(null);
          go("me");
        }}
      />
    ) : dialog === "logout-confirm" ? (
      <LogoutConfirmDialog
        busy={requestBusy}
        onCancel={() => setDialog(null)}
        onConfirm={() => void completeLogout(true)}
      />
    ) : null;

  if (active?.sample) {
    return (
      <>
        <TrialShell
          active={active}
          loggedIn={loggedIn}
          notations={notationChoices}
          saveStatus={saveStatus}
          notice={notice}
          noticeAction={noticeAction}
          onCloseNotice={closeNotice}
          onLeave={leaveTrial}
          onReset={resetTrial}
          onLogin={() => openLogin()}
          onEdit={edit}
          onNotice={showNotice}
          onUndoNotice={notifyUndoable}
          onEditing={onEditorEditing}
        />
        {dialog === "login" ? (
          <LoginDialog
            desktop={desktop}
            busy={requestBusy}
            demoIdentity={demoIdentity}
            onDemoIdentityChange={setDemoIdentity}
            onStartDemo={() => void startDemo()}
            onDeviceSession={startDeviceSession}
            onCancel={cancelLogin}
          />
        ) : null}
      </>
    );
  }

  if (signingOut) return <main role="status">正在退出登录…</main>;

  // Session restoration can switch directly to an authenticated workspace.
  // Avoid creating a second device login while it is still in flight.
  if (!showWorkspace && !initialized) {
    return <main role="status">正在恢复工作台…</main>;
  }

  if (!showWorkspace) {
    return (
      <>
        <LandingPage
          restoreFailed={restoreFailed}
          notice={notice}
          noticeAction={noticeAction}
          onCloseNotice={closeNotice}
          onLogin={() => openLogin()}
          onOpenTrial={openTrialCase}
          onRetryRestore={() => void workbench.retryRestore()}
        />
        {dialog === "login" ? (
          <LoginDialog
            desktop={desktop}
            busy={requestBusy}
            demoIdentity={demoIdentity}
            onDemoIdentityChange={setDemoIdentity}
            onStartDemo={() => void startDemo()}
            onDeviceSession={startDeviceSession}
            onCancel={cancelLogin}
          />
        ) : null}
      </>
    );
  }

  const activeEntry = active;
  const sourceDocument = preview?.document ?? activeEntry?.document;

  return (
    <>
      <div className={sidebarCollapsed ? "shell sidebar-collapsed" : "shell"}>
        <Sidebar
          collapsed={sidebarCollapsed}
          active={
            activeEntry
              ? activeEntry.assignment
                ? "tasks"
                : null
              : page === "welcome"
                ? "welcome"
                : page === "library"
                  ? "library"
                  : page === "tasks"
                    ? "tasks"
                    : page === "notifications"
                      ? "notifications"
                      : page === "me"
                        ? "me"
                        : null
          }
          tasksActive={
            Boolean(activeEntry?.assignment) ||
            (!activeEntry && page === "tasks")
          }
          user={
            token && identity
              ? {
                  displayName: identity.displayName,
                  avatar: identity.avatar,
                }
              : null
          }
          createDisabled={!initialized || importing}
          busy={requestBusy}
          onBrand={() => go("welcome")}
          onNavigate={navigateSidebar}
          onNewAction={handleNewAction}
          onProfile={() => go("me")}
          onLogin={() => openLogin()}
        />
        <div className="main">
          {sessionExpired ? (
            <div className="session-banner" role="alert">
              <Icon name="alert-triangle" size={15} />
              <div className="session-banner-copy">
                <strong>登录已失效</strong>
                <span>
                  当前界面保留尚未保存的修改。重新微信登录后可继续保存；也可以退出并放弃这些修改。
                </span>
              </div>
              <button
                type="button"
                className="primary btn-sm"
                disabled={requestBusy}
                onClick={() => openLogin()}
              >
                重新登录
              </button>
              <button
                type="button"
                className="quiet btn-sm"
                disabled={requestBusy}
                onClick={() => void workbench.discardWorkspace()}
              >
                退出并放弃修改
              </button>
            </div>
          ) : null}
          <header className="workspace-bar">
            <button
              type="button"
              className="icon-btn sidebar-toggle"
              aria-label={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"}
              title={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"}
              aria-pressed={sidebarCollapsed}
              onClick={toggleSidebar}
            >
              <Icon
                name={sidebarCollapsed ? "panel-left" : "panel-left-close"}
                size={16}
              />
            </button>
            {tabs.length ? (
              <div className="document-tabs-wrap">
                <div
                  role="tablist"
                  aria-label="打开的文书"
                  className="document-tabs"
                >
                  {tabs.map((id) => {
                    const entry = library.find((item) => item.id === id);
                    return (
                      <div
                        key={id}
                        className={
                          activeId === id
                            ? "document-tab selected"
                            : "document-tab"
                        }
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={activeId === id}
                          title={tabTooltip(entry)}
                          onClick={() => void workbench.open(id)}
                        >
                          <Icon
                            name="file-text"
                            size={14}
                            className="tab-icon"
                          />
                          <span className="tab-label">{entry?.title}</span>
                        </button>
                        <button
                          type="button"
                          className="close-tab"
                          aria-label={`关闭 ${entry?.title}`}
                          title="关闭文书"
                          onClick={() => closeTab(id)}
                        >
                          <Icon name="x" size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </header>
          {teachingReview && token ? (
            <div className="workspace-page">
              <TeachingReviewWorkspace
                key={teachingReview.taskId}
                token={token}
                taskId={teachingReview.taskId}
                taskTitle={
                  cloudTasks.find((item) => item.id === teachingReview.taskId)
                    ?.title ?? ""
                }
                itemId={teachingReview.itemId}
                submission={teachingReview.submission}
                onNavigate={navigateTeachingReview}
                onClose={closeTeachingReview}
                onNewTask={openNewTaskFromTeaching}
                onChanged={() => void workbench.refreshTasks()}
                onUnauthorized={(failure) => {
                  setTeachingReview(null);
                  workbench.reportCloudError(failure);
                }}
              />
            </div>
          ) : feedbackAssignmentId && token ? (
            <div className="workspace-page">
              <StudentFeedbackWorkspace
                key={feedbackAssignmentId}
                token={token}
                assignmentId={feedbackAssignmentId}
                onBackToAssignment={returnToAssignment}
                onGoTasks={closeStudentFeedback}
                onUnauthorized={(failure) => {
                  setFeedbackAssignmentId(null);
                  workbench.reportCloudError(failure);
                }}
              />
            </div>
          ) : taskDocument && token ? (
            <div className="workspace-page">
              <TaskDocumentWorkspace
                key={`${token}:${taskDocument.taskId}:${taskDocument.itemId}`}
                token={token}
                taskId={taskDocument.taskId}
                taskTitle={
                  cloudTasks.find((item) => item.id === taskDocument.taskId)
                    ?.title ?? ""
                }
                itemId={taskDocument.itemId}
                onClose={closeTaskDocument}
                onUnauthorized={(failure) => {
                  setTaskDocument(null);
                  workbench.reportCloudError(failure);
                }}
              />
            </div>
          ) : activeEntry ? (
            <>
              <div className="editor-toolbar">
                <nav className="breadcrumbs" aria-label="文书路径">
                  {activeEntry.assignment ? (
                    <>
                      <button
                        type="button"
                        className="crumb-link"
                        onClick={goTasks}
                      >
                        我的任务
                      </button>
                      <Icon
                        name="chevron-right"
                        size={13}
                        className="crumb-sep"
                      />
                      <button
                        type="button"
                        className="crumb-link"
                        title={activeEntry.assignment.title}
                        onClick={goTasks}
                      >
                        {activeEntry.assignment.title}
                      </button>
                      <Icon
                        name="chevron-right"
                        size={13}
                        className="crumb-sep"
                      />
                      <span className="crumb-current">{activeEntry.title}</span>
                      <small className="crumb-meta">
                        {roleLabel(activeEntry.assignment.role)}
                      </small>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="crumb-link"
                        onClick={() => go("library")}
                      >
                        我的文书
                      </button>
                      <Icon
                        name="chevron-right"
                        size={13}
                        className="crumb-sep"
                      />
                      <span className="crumb-current">{activeEntry.title}</span>
                    </>
                  )}
                </nav>
                {!cloudReviewOpen ? (
                  <div className="toolbar-actions">
                    {!isResearchReview || reviewEditing ? (
                      <>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label="撤销"
                          title="撤销 (⌘Z / Ctrl+Z)"
                          disabled={
                            Boolean(preview) ||
                            Boolean(editingDocs[activeEntry.id]) ||
                            activeEditLock !== "owned" ||
                            !history?.undo.length
                          }
                          onClick={() => travel("undo")}
                        >
                          <Icon name="undo" size={16} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label="重做"
                          title="重做 (⇧⌘Z / Ctrl+Shift+Z)"
                          disabled={
                            Boolean(preview) ||
                            Boolean(editingDocs[activeEntry.id]) ||
                            activeEditLock !== "owned" ||
                            !history?.redo.length
                          }
                          onClick={() => travel("redo")}
                        >
                          <Icon name="redo" size={16} />
                        </button>
                        <span className="v-divider" />
                      </>
                    ) : null}
                    {!activeEntry.sample && !activeEntry.conflict ? (
                      <span
                        className={`save-state state-${activeEntry.sync ?? "idle"}`}
                        role="status"
                        title={saveStatus || "已保存"}
                      >
                        {saveStateText || "已保存"}
                      </span>
                    ) : null}
                    {teachingRecordingNotice &&
                    activeEntry.assignment?.id ===
                      teachingRecordingNotice.id ? (
                      <details className="recording-status-wrap">
                        <summary
                          className={`recording-chip${teachingRecordingNotice.record ? " active" : ""}`}
                          title="查看过程记录说明"
                        >
                          <Icon name="shield" size={13} />
                          过程记录
                          {teachingRecordingNotice.record
                            ? " · 已开启"
                            : " · 未开启"}
                        </summary>
                        <div className="recording-popover" role="note">
                          {teachingRecordingNotice.record ? (
                            <>
                              <p>
                                会记录保存的时间和版本，供本任务管理者回放查看；不记录按键或屏幕。
                              </p>
                              <p>
                                教师和管理者可以查看你的保存记录与版本变化，用于教学复核和回放。
                              </p>
                            </>
                          ) : (
                            <p>
                              本练习未开启过程记录：不会采集或向管理者披露你的编辑过程。
                            </p>
                          )}
                        </div>
                      </details>
                    ) : null}
                    {!activeEntry.sample && submissionStatus ? (
                      <span
                        className={`submission-state tone-${submissionStatus.tone}`}
                        role="status"
                        title={`${submissionStatus.label} · ${submissionStatus.detail}`}
                      >
                        <Icon
                          name={
                            submissionStatus.tone === "success"
                              ? "check-circle"
                              : submissionStatus.tone === "warning"
                                ? "alert-triangle"
                                : "circle-dot"
                          }
                          size={13}
                        />
                        <span>{submissionStatus.label}</span>
                        {submissionStatus.detail ? (
                          <small>{submissionStatus.detail}</small>
                        ) : null}
                      </span>
                    ) : null}
                    {(activeEntry.sync === "error" ||
                      activeEntry.sync === "offline") &&
                    !activeEntry.assignment &&
                    !activeEntry.conflict ? (
                      <button
                        type="button"
                        className="quiet btn-sm"
                        disabled={requestBusy || Boolean(preview)}
                        onClick={() => void saveVersion()}
                      >
                        重试保存
                      </button>
                    ) : null}
                    {!isResearchReview || reviewEditing ? (
                      <button
                        type="button"
                        className="quiet"
                        aria-label="版本历史"
                        title="版本历史"
                        disabled={Boolean(preview)}
                        onClick={openVersionHistory}
                      >
                        <Icon name="history" size={15} />
                      </button>
                    ) : null}
                    {!activeEntry.sample &&
                    !isResearchReview &&
                    (activeEntry.cloud || activeEntry.assignment) ? (
                      <div className="more-actions-wrap">
                        <button
                          type="button"
                          className="quiet more-actions-btn"
                          aria-label="更多操作"
                          title="更多操作"
                          aria-expanded={moreOpen}
                          onClick={() => setMoreOpen((open) => !open)}
                        >
                          <Icon name="more-horizontal" size={16} />
                        </button>
                        {moreOpen ? (
                          <div
                            className="context-menu doc-actions-menu"
                            role="menu"
                          >
                            {activeEntry.assignment ? (
                              <button
                                type="button"
                                role="menuitem"
                                aria-label="放入我的文书库"
                                title="将当前任务文书版本放入我的文书库"
                                disabled={
                                  requestBusy || Boolean(preview) || !token
                                }
                                onClick={() => {
                                  closeActionsMenu();
                                  void workbench.duplicate(
                                    activeEntry,
                                    undefined,
                                    false,
                                  );
                                }}
                              >
                                <Icon name="copy" size={15} />
                                <span className="btn-text">放入我的文书库</span>
                              </button>
                            ) : null}
                            {activeEntry.cloud && !activeEntry.assignment ? (
                              <button
                                type="button"
                                role="menuitem"
                                aria-label="保存当前版本"
                                title="保存当前版本 (⌘S / Ctrl+S)"
                                disabled={
                                  !canSaveVersion ||
                                  Boolean(editingDocs[activeEntry.id]) ||
                                  activeEditLock !== "owned" ||
                                  Boolean(preview)
                                }
                                onClick={() => {
                                  closeActionsMenu();
                                  void saveVersion();
                                }}
                              >
                                <Icon name="bookmark" size={15} />
                                <span className="btn-text">保存当前版本</span>
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {activeEntry.assignment &&
                    !activeEntry.assignment.actions?.compare ? (
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => {
                          if (activeTeaching && activeEntry.assignment)
                            openStudentFeedback(activeEntry.assignment.id);
                          else openReview();
                        }}
                      >
                        {activeTeaching ? "查看反馈" : "阶段反馈与定稿"}
                      </button>
                    ) : null}
                    {stagePrimary ? (
                      stagePrimary.kind === "submit" ? (
                        <button
                          type="button"
                          className={
                            annotatorAssignment &&
                            latestSubmittedVersion &&
                            submissionMatchesCurrent &&
                            !activeEntry.pendingSubmission
                              ? "primary submitted-ok"
                              : "primary"
                          }
                          title={submitButtonLabel}
                          disabled={
                            Boolean(preview) ||
                            !token ||
                            requestBusy ||
                            ((Boolean(activeEntry.conflict) ||
                              activeEntry.assignment?.closed ||
                              !activeEntry.assignment?.actions?.submit) &&
                              !activeEntry.pendingSubmission) ||
                            (Boolean(annotatorAssignment) &&
                              Boolean(latestSubmittedVersion) &&
                              submissionMatchesCurrent &&
                              !activeEntry.pendingSubmission)
                          }
                          onClick={requestSubmit}
                        >
                          {submitButtonLabel}
                        </button>
                      ) : stagePrimary.kind === "waiting" ? (
                        <span className="stage-wait" role="status">
                          {stagePrimary.label}
                        </span>
                      ) : stagePrimary.kind === "final" &&
                        activeEntry.assignment?.role !== "reviewer" ? (
                        <button
                          type="button"
                          className="primary"
                          disabled={Boolean(preview)}
                          onClick={() => {
                            if (activeTeaching && activeEntry.assignment)
                              openStudentFeedback(activeEntry.assignment.id);
                            else openReview();
                          }}
                        >
                          {stagePrimary.label}
                        </button>
                      ) : stagePrimary.kind === "final" ? (
                        <button
                          type="button"
                          className="primary"
                          disabled={Boolean(preview)}
                          onClick={() => reviewWorkspace.current?.selectFinal()}
                        >
                          {stagePrimary.label}
                        </button>
                      ) : stagePrimary.kind === "observe" ? (
                        <span className="stage-wait" role="status">
                          {stagePrimary.label}
                        </span>
                      ) : stagePrimary.kind === "confirm" ? (
                        <>
                          {reviewReason ? (
                            <span
                              className="stage-reason"
                              role="status"
                              title={reviewReason}
                            >
                              {reviewReason}
                            </span>
                          ) : null}
                          <button
                            type="button"
                            className="primary"
                            disabled={Boolean(preview) || !reviewReady}
                            title={reviewReason || stagePrimary.label}
                            onClick={() =>
                              reviewWorkspace.current?.startConfirm()
                            }
                          >
                            {stagePrimary.label}
                          </button>
                        </>
                      ) : stagePrimary.kind === "back-review" ? (
                        <button
                          type="button"
                          className="primary"
                          disabled={Boolean(preview)}
                          onClick={() => setReviewEditing(false)}
                        >
                          返回比对
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="primary"
                          disabled={Boolean(preview)}
                          onClick={() => setCloudReviewOpen(true)}
                        >
                          {stagePrimary.label}
                        </button>
                      )
                    ) : null}
                    {activeEntry.cloud &&
                    !activeEntry.assignment &&
                    !activeEntry.sample ? (
                      <button
                        type="button"
                        className="secondary"
                        disabled={Boolean(preview)}
                        onClick={() => {
                          setRowMenu(null);
                          setExportDocId(activeEntry.id);
                        }}
                      >
                        导出
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {workflowBanner ? (
                <div className="continue-banner" role="status">
                  <span>{workflowBanner.text}</span>
                  <button
                    type="button"
                    className="primary btn-sm"
                    onClick={workflowBanner.action}
                  >
                    {workflowBanner.actionLabel}
                    <Icon name="arrow-right" size={13} />
                  </button>
                  <button
                    type="button"
                    className="quiet btn-sm"
                    aria-label="关闭提示"
                    title="关闭提示"
                    onClick={() => setWorkflowBanner(null)}
                  >
                    <Icon name="x" size={13} />
                  </button>
                </div>
              ) : null}
              {activeEntry.assignment && !activeTeaching && !preview ? (
                <DocumentPhaseBar
                  key={activeEntry.assignment.id}
                  assignment={activeEntry.assignment}
                />
              ) : null}
              {preview ? (
                <div className="preview-banner" role="status">
                  <Icon name="history" size={15} />
                  <div className="preview-copy">
                    <strong>只读预览</strong>
                    <span>{previewTimeLabel}</span>
                    <span className="preview-tags">
                      {preview.tags.map((tag) => (
                        <span key={tag} className={`version-tag tag-${tag}`}>
                          {versionTagLabels[tag]}
                        </span>
                      ))}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="primary btn-sm"
                    onClick={exitPreview}
                  >
                    <Icon name="arrow-left" size={14} />
                    返回当前版本
                  </button>
                </div>
              ) : null}
              {!activeEntry.assignment &&
              activeEntry.cloud?.origin &&
              !originSummary(activeEntry.cloud.origin, cloudTasks)?.copied ? (
                <div className="origin-note">
                  <OriginText entry={activeEntry} cloudTasks={cloudTasks} />
                </div>
              ) : null}

              {activeEntry.conflict ? (
                <div className="banner">
                  云端已有较新版本，当前界面保留尚未保存的修改。
                  <button
                    type="button"
                    disabled={requestBusy}
                    onClick={() =>
                      activeEntry.assignment
                        ? void workbench.reloadAssignment(activeEntry)
                        : void workbench.reloadCloud(activeEntry)
                    }
                  >
                    载入云端最新版本
                  </button>
                </div>
              ) : null}
              {activeEditLock !== "owned" ? (
                <div className="banner edit-lock-banner" role="status">
                  {activeEditLock === "checking" ? (
                    <>正在准备编辑…</>
                  ) : (
                    <>
                      这份文书正在另一个窗口编辑，当前窗口暂时只读。
                      <button
                        type="button"
                        disabled={requestBusy}
                        onClick={() => void workbench.retryEdit(activeEntry)}
                      >
                        重新尝试编辑
                      </button>
                    </>
                  )}
                </div>
              ) : null}
              {token && isResearchReview && activeEntry.assignment ? (
                <ReviewWorkspace
                  ref={reviewWorkspace}
                  key={`${activeEntry.assignment.id}:${activeEntry.assignment.epoch ?? ""}:${activeEntry.assignment.stage ?? ""}`}
                  token={token}
                  assignment={activeEntry.assignment}
                  draft={activeEntry.document}
                  dirty={workflowDirty}
                  displayedVersion={
                    activeEntry.savedVersion === activeEntry.document.versionId
                      ? activeEntry.savedVersion
                      : undefined
                  }
                  editorBusy={requestBusy}
                  saveStatus={saveStatus}
                  onConfirmed={handleReviewConfirmed}
                  onEditDraft={(document, command) => edit(document, command)}
                  onSaveDraft={() => void saveVersion()}
                  onEditMode={(target) => {
                    setReviewFocus(
                      target
                        ? {
                            id: target.id,
                            token: ++reviewFocusSeq.current,
                          }
                        : null,
                    );
                    setReviewEditing(true);
                  }}
                  onReloadDraft={reloadReviewDraft}
                  onSync={syncActiveReview}
                  onReadiness={onReviewReadiness}
                  onStageReady={setReviewStageReady}
                  onUnauthorized={(failure) =>
                    workbench.reportCloudError(failure)
                  }
                  hideTopline
                />
              ) : null}
              {token && cloudReviewOpen && activeEntry.assignment ? (
                <CloudReview
                  key={activeEntry.assignment.id}
                  token={token}
                  assignment={activeEntry.assignment}
                  teaching={activeTeaching}
                  onClose={() => setCloudReviewOpen(false)}
                  onUnauthorized={(failure) => {
                    setCloudReviewOpen(false);
                    workbench.reportCloudError(failure);
                  }}
                />
              ) : null}
              {!cloudReviewOpen &&
              sourceDocument &&
              (!isResearchReview || reviewEditing) ? (
                <DocumentEditor
                  key={activeEntry.id}
                  cutting={activeEntry.assignment?.stage === "cut"}
                  docKey={activeEntry.id}
                  doc={sourceDocument}
                  title={activeEntry.title}
                  locked={
                    Boolean(activeEntry.assignment) ||
                    Boolean(activeEntry.sample)
                  }
                  readonly={Boolean(preview) || activeEditLock !== "owned"}
                  readonlyHint={
                    preview
                      ? "历史版本为只读预览"
                      : activeEditLock === "checking"
                        ? "正在准备编辑"
                        : "这份文书正在另一个窗口编辑，当前窗口暂时只读"
                  }
                  disableExport={Boolean(preview)}
                  focusTarget={
                    reviewEditing && !preview ? reviewFocus : undefined
                  }
                  notations={notationChoices}
                  onEdit={edit}
                  onNotice={showNotice}
                  onUndoNotice={notifyUndoable}
                  onEditing={onEditorEditing}
                />
              ) : null}
            </>
          ) : (
            <div className="page-content">
              {page === "welcome" ? (
                <WelcomePage
                  token={token ?? ""}
                  recent={recent}
                  tasks={cloudTasks}
                  assignments={assignments}
                  onOpen={openDoc}
                  onGoLibrary={() => go("library")}
                  onGoTasks={goTasks}
                  onNewAction={handleNewAction}
                  onOpenAssignment={openTaskAssignment}
                  onOpenManagedTask={(task) => {
                    setTaskView("created");
                    setPage("tasks");
                    setTaskDetailSection("docs");
                    openTaskDetail(task);
                  }}
                  onOpenMcpGuide={() => setDialog("mcp")}
                />
              ) : null}
              {page === "library" ? (
                <LibraryPage
                  documents={filteredDocuments}
                  allPersonalCount={personalDocuments.length}
                  cloudTasks={cloudTasks}
                  query={query}
                  onQueryChange={setQuery}
                  selectMode={selectMode}
                  selectedDocs={selectedDocs}
                  hiddenSelected={hiddenSelected}
                  allVisibleSelected={allVisibleSelected}
                  onStartSelectMode={startSelectMode}
                  onExitSelectMode={exitSelectMode}
                  onToggleDocSelection={toggleDocSelection}
                  onToggleAllVisible={toggleAllVisible}
                  onClearSelected={() => setSelectedDocs([])}
                  onOpenDoc={openDoc}
                  onRename={async (entry, title) => {
                    await workbench.rename(entry, title);
                  }}
                  onOpenRowMenu={openRowMenu}
                  onCloseRowMenu={() => setRowMenu(null)}
                  onOpenBatchMetadata={openBatchMetadata}
                  onOpenArchive={openArchiveDialog}
                  onOpenSample={openSample}
                  onOpenDetail={(entry) => setDetailId(entry.id)}
                  onOpenExport={(entry) => {
                    setRowMenu(null);
                    setExportDocId(entry.id);
                  }}
                  onQuickCopy={quickCopy}
                  onStartCopy={startCopyDialog}
                  onUseForTask={useForTask}
                  onAskDelete={(entry) => {
                    setRowMenu(null);
                    setDetailId(null);
                    setDeleteDocId(entry.id);
                  }}
                  rowMenu={rowMenu}
                />
              ) : null}
              {page === "tasks" && taskDetailTask && token ? (
                <TaskPage
                  key={`${token}:${taskDetailTask.id}`}
                  token={token}
                  task={taskDetailTask}
                  documents={cloudDocuments}
                  tasks={cloudTasks}
                  assignments={assignments}
                  initialSection={taskDetailSection}
                  onOpenReview={openTeachingReview}
                  onOpenAssignment={(assignment) => {
                    void workbench.openAssignment(assignment);
                  }}
                  onOpenTaskDocument={openTaskDocumentWorkspace}
                  onClose={() => go("tasks")}
                  onChanged={() => void workbench.refreshTasks()}
                  onExport={openTaskExport}
                  onNewTask={openNewTaskFromTeaching}
                  onUnauthorized={(failure) => {
                    setTaskDetailId(null);
                    workbench.reportCloudError(failure);
                  }}
                />
              ) : page === "tasks" ? (
                <>
                  {!token && !cloudTasks.length ? (
                    <div className="empty-panel task-login-panel">
                      <p>查看任务与创建任务需要微信登录。</p>
                      <p className="muted">
                        登录后可在小程序和电脑端使用同一微信身份访问同一任务与分派。
                      </p>
                      <button
                        type="button"
                        className="primary"
                        onClick={() => openLogin()}
                      >
                        微信登录
                      </button>
                    </div>
                  ) : (
                    <TasksPage
                      token={token}
                      tasks={cloudTasks}
                      assignments={assignments}
                      onOpenAssignment={openTaskAssignment}
                      onOpenTask={openTaskDetail}
                      onRefreshTasks={async () => {
                        await workbench.refreshTasks();
                      }}
                      onUnauthorized={(failure) =>
                        workbench.reportCloudError(failure)
                      }
                    />
                  )}
                </>
              ) : null}
              {page === "notifications" ? (
                token ? (
                  <NotificationsPage
                    token={token}
                    tasks={cloudTasks}
                    assignments={assignments}
                    onOpenAssignment={openTaskAssignment}
                    onOpenTeachingFeedback={openStudentFeedback}
                    onOpenManagedTask={(task) => {
                      setTaskView("created");
                      setPage("tasks");
                      setTaskDetailSection("docs");
                      openTaskDetail(task);
                    }}
                    onGoTasks={goTasks}
                    onRefreshTasks={() => workbench.refreshTasks()}
                    onAuthorizedError={workbench.reportCloudError}
                    onNoticeMessage={(text) => showNotice(text)}
                  />
                ) : (
                  <p className="empty-message">微信登录后查看通知。</p>
                )
              ) : null}
              {page === "me" && token && identity ? (
                <ProfilePage
                  key={token}
                  token={token}
                  identity={identity}
                  busy={requestBusy}
                  onUnauthorized={workbench.reportCloudError}
                  onRename={(name) =>
                    void workbench.updateProfile({ displayName: name })
                  }
                  onLogout={requestLogout}
                />
              ) : page === "me" ? (
                <div className="empty-panel task-login-panel">
                  <p>登录后查看个人资料。</p>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => openLogin()}
                  >
                    微信登录
                  </button>
                </div>
              ) : null}
            </div>
          )}
          <Statusbar
            saveStatus={saveStatus}
            submitted={Boolean(
              activeEntry?.assignment && activeEntry.submission,
            )}
            submissionText={
              submissionStatus
                ? `${submissionStatus.label}${submissionStatus.detail ? ` · ${submissionStatus.detail}` : ""}`
                : undefined
            }
            pendingSubmission={Boolean(activeEntry?.pendingSubmission)}
            recordingFailure={
              recordingFailure && activeEntry?.assignment
                ? recordingFailure
                : undefined
            }
            onRetryRecord={
              activeEntry?.assignment
                ? () => workbench.recordSave(activeEntry.assignment!)
                : undefined
            }
          />
        </div>
      </div>
      {dialog === "login" ? (
        <LoginDialog
          desktop={desktop}
          busy={requestBusy}
          demoIdentity={demoIdentity}
          onDemoIdentityChange={setDemoIdentity}
          onStartDemo={() => void startDemo()}
          onDeviceSession={startDeviceSession}
          onCancel={cancelLogin}
        />
      ) : null}
      <input
        ref={fileInput}
        type="file"
        accept=".pdf,.docx,.txt,.json,.zip"
        multiple
        hidden
        onChange={(event) => void imports(event)}
      />
      {notice && !activeEntry?.sample && showWorkspace ? (
        <Toast text={notice} action={noticeAction} onClose={closeNotice} />
      ) : null}
      {submitSuccess &&
      activeEntry?.assignment?.id === submitSuccess.assignmentId ? (
        <SubmitSuccessToast
          title={submitSuccess.title}
          number={submitSuccess.number}
          created={submitSuccess.created}
          allDone={submitSuccess.allDone}
          teaching={submitSuccess.teaching}
          hasNext={Boolean(submitSuccess.next)}
          onNext={
            submitSuccess.next
              ? () => {
                  const target = submitSuccess.next!;
                  setSubmitSuccess(null);
                  void workbench.openAssignment(target);
                }
              : undefined
          }
          onFeedback={
            submitSuccess.teaching
              ? () => {
                  const id = submitSuccess.assignmentId;
                  setSubmitSuccess(null);
                  openStudentFeedback(id);
                }
              : undefined
          }
          onBack={() => {
            setSubmitSuccess(null);
            goTasks();
          }}
          onDismiss={() => setSubmitSuccess(null)}
        />
      ) : null}
      {dialog && dialog !== "login" && showWorkspace ? dialogNode : null}
      {detailEntry ? (
        <DocumentDetailDialog
          entry={detailEntry}
          tasks={cloudTasks}
          onClose={() => setDetailId(null)}
        />
      ) : null}
      {deleteEntry ? (
        <DeleteDocumentDialog
          entry={deleteEntry}
          onCancel={() => setDeleteDocId(null)}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}
      {exportDocEntry ? (
        <DocumentExportDialog
          key={exportDocEntry.id}
          entry={exportDocEntry}
          onClose={() => setExportDocId(null)}
        />
      ) : null}
      {token ? (
        <CloudExports
          key={owner}
          open={cloudExportsOpen}
          token={token}
          assignments={assignments}
          taskId={taskDetailId}
          itemIds={exportItemIds}
          onClose={() => setCloudExportsOpen(false)}
          onUnauthorized={(failure) => {
            setCloudExportsOpen(false);
            workbench.reportCloudError(failure);
          }}
        />
      ) : null}
      {versionHistoryOpen && activeEntry && !activeEntry.sample ? (
        <VersionHistory
          key={activeEntry.id}
          entry={activeEntry}
          token={token}
          onClose={() => setVersionHistoryOpen(false)}
          onPreview={previewVersion}
          onRestore={(document) => void restoreVersion(document)}
          onCopyVersion={(versionId) => void copyVersion(versionId)}
          onUndone={() => void onBatchUndone()}
          onUnauthorized={(failure) => {
            setVersionHistoryOpen(false);
            workbench.reportCloudError(failure);
          }}
        />
      ) : null}
      {taskCreateOpen && token ? (
        <TaskCreateDialog
          key={taskCreatePreset ? JSON.stringify(taskCreatePreset) : "new"}
          ref={createTaskForm}
          token={token}
          documents={cloudDocuments}
          suspended={Boolean(dialog) || importing}
          preset={taskCreatePreset}
          onClose={() => {
            setTaskCreateOpen(false);
            setTaskCreatePreset(null);
          }}
          onCreated={(task) => void onTaskCreated(task)}
          onOpenDocument={openTaskDocument}
          onPaste={openPasteDialog}
          onImport={importDocuments}
          onNewDocument={startCreateDocument}
          onRefreshed={() => void workbench.refreshTasks()}
          onUnauthorized={(failure) => {
            setTaskCreateOpen(false);
            workbench.reportCloudError(failure);
          }}
        />
      ) : null}
    </>
  );
}
