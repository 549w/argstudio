<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  onMounted,
  onUnmounted,
  ref,
  watch,
} from "vue";
import { diagnose, type ArgumentDocument } from "@arg/annotation-engine";
import { demoEnabled, workbenchApi, type ApiResult } from "./api";
import {
  download,
  exportArchive,
  labor,
  readFile,
  textDocument,
  type ArchiveFormat,
} from "./files";
import { localCopy, type LocalEntry } from "./library";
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
const CloudHistory = defineAsyncComponent(() => import("./CloudHistory.vue"));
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
const page = ref<"welcome" | "library" | "tasks" | "notifications">("welcome");
const taskView = ref<"assigned" | "created" | "local">("assigned");
const fileInput = ref<HTMLInputElement>();
const dialog = ref<
  "paste" | "login" | "submit" | "device" | "history" | "archive" | null
>(null);
const device = ref("");
const demoIdentity = ref("demo-student");
const cloudExportsOpen = ref(false);
const cloudReviewOpen = ref(false);
const cloudHistoryOpen = ref(false);
const cloudNotifications = ref<ApiResult<"listNotifications">>([]);
const importing = ref(false);
const archiveName = ref("ARG-文书成果");
const archiveFormats = ref<ArchiveFormat[]>(["json"]);
const archiveBusy = ref(false);
const archiveProgress = ref(0);
const title = ref("");
const paste = ref("");
const query = ref("");
const sidebar = ref(true);
const desktop = Boolean(window.argDesktop);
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
const path = computed(() => {
  const entry = active.value;
  if (!entry) return [];
  return entry.assignment
    ? ["我参与的任务", entry.assignment.title, entry.title]
    : ["我的文书", entry.title];
});
const practice = computed(() =>
  active.value
    ? exercisePolicy(owner.value, active.value.document.documentId)
    : undefined,
);

function go(next: typeof page.value) {
  activeId.value = null;
  page.value = next;
  if (next === "tasks" && token.value) void workbench.refresh();
  if (next === "notifications" && token.value) void refreshNotifications();
  if (next === "library" || next === "welcome")
    void workbench.refreshLocalLibrary().catch(error);
}

watch(owner, () => {
  cloudExportsOpen.value = cloudReviewOpen.value = false;
  cloudHistoryOpen.value = false;
  cloudNotifications.value = [];
  taskView.value = "assigned";
});

watch(activeId, () => {
  cloudHistoryOpen.value = cloudReviewOpen.value = false;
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
    await workbench.refresh();
    if (session !== token.value) return;
    const assignment = assignments.value.find(
      ({ id }) => id === notice.assignmentId,
    );
    if (assignment) await workbench.openAssignment(assignment);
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
    workbench.add(
      title.value.trim() || "未命名文书",
      textDocument(paste.value),
    );
    title.value = paste.value = "";
    dialog.value = null;
  } catch (failure) {
    error(failure);
  }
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
  workbench.edit({
    ...target,
    annotations: source.annotations.map(({ id, span }) => ({
      id,
      span,
      label: null,
    })),
    relations: [],
    layout: {},
  });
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
  if (!active.value) return;
  if (active.value.pendingSubmission) {
    void workbench.submit(active.value);
    return;
  }
  if (diagnose(active.value.document).some(({ level }) => level === "error"))
    dialog.value = "submit";
  else void workbench.submit(active.value);
}

async function archive() {
  const docs = localDocs.value;
  const name = archiveName.value.trim();
  const formats = [...archiveFormats.value];
  if (archiveBusy.value || !docs.length || !name || !formats.length) return;
  if (
    docs.some(({ document }) =>
      diagnose(document).some(({ level }) => level === "error"),
    )
  ) {
    notice.value = "批量导出前，请修复当前列表中的文书结构错误";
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

function edit(doc: ArgumentDocument) {
  const before = active.value?.document;
  workbench.edit(doc);
  record(before);
}

function travel(direction: "undo" | "redo") {
  const before = active.value?.document;
  workbench.travel(direction);
  record(before, direction === "undo" ? "撤销" : "重做");
}

function keys(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || !active.value) return;
  const target = event.target as HTMLElement;
  const key = event.key.toLowerCase();
  if (key === "s") {
    event.preventDefault();
    if (active.value.assignment && !active.value.conflict)
      void workbench.sync(active.value);
    else if (!active.value.assignment) workbench.checkpoint(active.value);
  } else if (
    !target.matches("input, textarea, select, [contenteditable]") &&
    (key === "z" || key === "y")
  ) {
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
onMounted(() => {
  void workbench.load("local").catch(error);
  window.addEventListener("keydown", keys);
  window.addEventListener("online", deviceSync);
});
onUnmounted(() => {
  window.clearTimeout(syncTimer);
  window.removeEventListener("keydown", keys);
  window.removeEventListener("online", deviceSync);
});
</script>

<template>
  <div class="shell">
    <header class="topbar">
      <button class="brand" aria-label="ARG 首页" @click="go('welcome')">
        <span class="brand-mark">A</span
        ><span><strong>ARG</strong><small>Argument Studio</small></span>
      </button>
      <button
        class="icon-button sidebar-toggle"
        aria-label="切换侧栏"
        :aria-expanded="sidebar"
        @click="sidebar = !sidebar"
      >
        ☰
      </button>
      <div class="top-actions">
        <span class="connection"
          ><i></i>{{ token ? "联调会话" : "本机工作区" }}</span
        >
        <button v-if="token" @click="cloudExportsOpen = true">云端成果</button>
        <button
          v-if="token && desktop"
          class="quiet"
          @click="dialog = 'device'"
        >
          设备用途
        </button>
        <button
          v-if="token"
          :disabled="requestBusy"
          @click="workbench.signOut()"
        >
          退出会话
        </button>
        <button v-else :disabled="requestBusy" @click="dialog = 'login'">
          微信登录
        </button>
      </div>
    </header>
    <div class="shell-body">
      <aside v-if="sidebar" class="sidebar">
        <div class="sidebar-main">
          <button
            class="primary import-primary"
            :disabled="!initialized || importing"
            @click="fileInput?.click()"
          >
            ＋ {{ importing ? "正在导入…" : "导入文书" }}
          </button>
          <nav aria-label="工作区导航">
            <button
              :class="{ current: !active && page === 'welcome' }"
              @click="go('welcome')"
            >
              <span aria-hidden="true">⌂</span> 概览
            </button>
            <button
              :class="{ current: !active && page === 'library' }"
              @click="go('library')"
            >
              <span aria-hidden="true">▤</span> 我的文书
            </button>
            <button
              :class="{ current: !active && page === 'tasks' }"
              @click="go('tasks')"
            >
              <span aria-hidden="true">☷</span> 我的任务
            </button>
            <button
              :class="{ current: !active && page === 'notifications' }"
              @click="go('notifications')"
            >
              <span aria-hidden="true">◌</span> 通知
            </button>
          </nav>
          <div v-if="recent.length" class="sidebar-recent">
            <h2>最近打开</h2>
            <button
              v-for="entry in recent"
              :key="entry.id"
              :class="{ current: entry.id === activeId }"
              @click="openRecent(entry)"
              :title="entry.title"
            >
              <span aria-hidden="true">▧</span>{{ entry.title }}
            </button>
          </div>
        </div>
        <div class="sidebar-footer">
          <span class="status-dot"></span
          >{{ desktop ? "桌面工作台" : "Web 工作台" }}
        </div>
      </aside>
      <main class="main">
        <div
          v-if="tabs.length"
          role="tablist"
          aria-label="打开的文书"
          class="document-tabs"
        >
          <div
            v-for="id in tabs"
            :key="id"
            class="document-tab"
            :class="{ selected: activeId === id }"
          >
            <button
              role="tab"
              :aria-selected="activeId === id"
              @click="workbench.open(id)"
            >
              {{ library.find((entry) => entry.id === id)?.title }}
            </button>
            <button
              class="close-tab"
              :aria-label="`关闭 ${library.find((entry) => entry.id === id)?.title}`"
              @click="workbench.close(id)"
            >
              ×
            </button>
          </div>
        </div>
        <template v-if="active">
          <div class="editor-toolbar">
            <nav class="breadcrumbs" aria-label="文书路径">
              <span v-for="(part, index) in path" :key="index">{{ part }}</span>
              <small v-if="active.assignment" class="muted"
                >分派 {{ active.assignment.id }}</small
              >
            </nav>
            <div class="toolbar-actions">
              <button
                class="quiet"
                :disabled="!history?.undo.length"
                @click="travel('undo')"
              >
                ↶ 撤销
              </button>
              <button
                class="quiet"
                :disabled="!history?.redo.length"
                @click="travel('redo')"
              >
                ↷ 重做
              </button>
              <button
                v-if="active.assignment"
                :disabled="requestBusy"
                @click="workbench.duplicate(active)"
              >
                另存到我的文书
              </button>
              <button
                v-if="!active.assignment || active.checkpoints?.length"
                class="quiet"
                @click="dialog = 'history'"
              >
                {{ active.assignment ? "本机草稿" : "版本历史" }}
              </button>
              <button
                v-if="active.assignment"
                :disabled="
                  !token ||
                  requestBusy ||
                  !!active.conflict ||
                  !active.assignment.actions?.save
                "
                @click="workbench.sync(active)"
              >
                云端保存
              </button>
              <button
                v-if="active.assignment"
                class="primary"
                :disabled="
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
                @click="cloudHistoryOpen = true"
              >
                云端提交历史
              </button>
              <button
                v-if="token && active.assignment"
                @click="cloudReviewOpen = true"
              >
                {{
                  active.assignment.actions?.compare
                    ? "裁定与证据"
                    : "阶段反馈与定稿"
                }}
              </button>
              <button
                v-if="active.assignment?.closed"
                :disabled="!token || requestBusy"
                @click="workbench.openAssignment(active.assignment)"
              >
                刷新分派
              </button>
            </div>
          </div>
          <div v-if="active.origin" class="origin-note">
            来源任务 {{ active.origin.taskTitle }} ·
            {{ active.origin.taskId }} · 分派 {{ active.origin.assignmentId }}
          </div>
          <div v-if="active.conflict" class="banner">
            云端 {{ active.conflict.versionId }} 与本机草稿不同。<button
              :disabled="requestBusy"
              @click="workbench.resolveConflict(active)"
            >
              另存草稿并打开云端版本
            </button>
          </div>
          <div v-if="practice" class="banner">
            {{
              practice.recording
                ? "本机练习记录标记、关系和撤销等编辑操作，供教师查看。"
                : "本机练习已关闭教学过程记录。"
            }}
          </div>
          <KeepAlive :max="4">
            <DocumentEditor
              :key="active.id"
              :doc="active.document"
              :title="active.title"
              :locked="!!active.assignment || !!practice"
              @edit="edit"
              @notice="notice = $event"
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
                    导入文书
                  </button>
                  <button :disabled="!initialized" @click="dialog = 'paste'">
                    粘贴原文
                  </button>
                  <button
                    class="quiet"
                    :disabled="!initialized"
                    @click="sample"
                  >
                    打开劳务案样例 →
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
                  查看我的文书 →
                </button>
              </div>
              <p v-if="!recent.length" class="empty-message">
                导入文书或打开样例后，可从这里继续工作。
              </p>
              <button
                v-for="entry in recent"
                :key="entry.id"
                class="resource-row"
                @click="openRecent(entry)"
              >
                <span class="resource-icon">▤</span
                ><span
                  ><strong>{{ entry.title }}</strong
                  ><small>{{
                    entry.assignment
                      ? `任务分派 · ${entry.assignment.id}`
                      : "我的文书"
                  }}</small></span
                ><span class="row-arrow">→</span>
              </button>
            </section>
          </template>
          <template v-if="page === 'library'">
            <div class="section-heading">
              <h1>我的文书</h1>
              <button :disabled="!localDocs.length" @click="dialog = 'archive'">
                批量导出当前列表
              </button>
            </div>
            <div class="filter-strip">
              <input
                v-model="query"
                type="search"
                aria-label="搜索文书"
                placeholder="按文书名称搜索"
              /><button @click="dialog = 'paste'">粘贴原文</button>
            </div>
            <h2>本机文书</h2>
            <p v-if="!localDocs.length" class="empty-message">
              当前列表没有文书。
            </p>
            <div
              v-for="entry in localDocs"
              :key="entry.id"
              class="resource-row"
            >
              <span class="resource-icon">▤</span>
              <button class="resource-title" @click="workbench.open(entry.id)">
                {{ entry.title }}
                <small v-if="entry.origin"
                  >来源任务 {{ entry.origin.taskTitle }} · 分派
                  {{ entry.origin.assignmentId }}</small
                >
              </button>
              <button class="quiet" @click="workbench.duplicate(entry)">
                复制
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
            <div class="section-heading">
              <h1>我的任务</h1>
              <button
                v-if="token && taskView === 'assigned'"
                :disabled="requestBusy"
                @click="workbench.refresh()"
              >
                刷新任务
              </button>
            </div>
            <nav class="editor-tabs">
              <button
                :class="{ chosen: taskView === 'assigned' }"
                @click="taskView = 'assigned'"
              >
                我参与的任务</button
              ><button
                :class="{ chosen: taskView === 'created' }"
                @click="taskView = 'created'"
              >
                我创建的任务
              </button>
              <button
                :class="{ chosen: taskView === 'local' }"
                @click="taskView = 'local'"
              >
                本机演练
              </button>
            </nav>
            <template v-if="taskView === 'assigned'">
              <p v-if="!token" class="empty-message">
                用接受任务时的微信登录，再查看你的分派。
              </p>
              <button v-if="!token" class="primary" @click="dialog = 'login'">
                微信登录
              </button>
              <template v-else>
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
                  <button
                    v-for="assignment in group.assignments"
                    :key="assignment.id"
                    class="resource-row"
                    :disabled="requestBusy"
                    @click="workbench.openAssignment(assignment)"
                  >
                    <span class="resource-icon">☷</span
                    ><span
                      ><strong>{{ assignment.title }}</strong
                      ><small
                        >分派 {{ assignment.id }} · 已保存
                        {{ assignment.versionId }}
                        <template v-if="assignment.submittedVersionId">
                          · 已提交 {{ assignment.submittedVersionId }}</template
                        ></small
                      ></span
                    ><span class="row-arrow">打开 →</span>
                  </button>
                </section>
              </template>
            </template>
            <template v-else-if="token && taskView === 'created'">
              <CloudResearchTask
                :key="owner"
                :token="token"
                :documents="personalDocuments"
                :assignments="assignments"
                @created="workbench.refresh"
                @unauthorized="workbench.reportCloudError"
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
            </template>
            <WorkflowLab
              v-else
              :key="owner"
              :owner="owner"
              :documents="personalDocuments"
              @open="workbench.open"
              @exercise="workbench.add"
            />
          </template>
          <template v-if="page === 'notifications'">
            <div class="section-heading">
              <h1>通知中心</h1>
              <button
                v-if="token"
                :disabled="requestBusy"
                @click="refreshNotifications"
              >
                刷新通知
              </button>
            </div>
            <p v-if="!cloudNotifications.length" class="empty-message">
              {{ token ? "暂无可查看的通知。" : "微信登录后查看通知。" }}
            </p>
            <button
              v-for="item in cloudNotifications"
              :key="item.id"
              class="resource-row"
              @click="openNotification(item.id)"
            >
              {{
                cloudTasks.find(({ id }) => id === item.taskId)?.title ??
                item.taskId
              }}
              · {{ item.kind }} ·
              {{ new Date(item.createdAt).toLocaleString() }}
            </button>
            <button class="primary" @click="go('tasks')">查看我的任务</button>
          </template>
        </div>
        <footer class="statusbar">
          <span>{{
            localStatus || (initialized ? "工作区就绪" : "正在读取本机文书")
          }}</span><span v-if="active?.assignment"
            >云端 {{ active.savedVersion || "待同步"
            }}{{ active.dirty ? " · 有本机修改" : "" }}</span
          ><span v-if="active?.submission"
            >已提交 {{ active.submission.versionId }}</span
          ><span v-if="active?.pendingSubmission"
            >待确认提交 {{ active.pendingSubmission.versionId }}</span
          >
          <span v-if="recordingFailure && active?.assignment" role="status">
            {{ recordingFailure }}
            <button @click="workbench.recordSave(active.assignment)">
              重试录制
            </button>
          </span>
        </footer>
      </main>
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
      <span>{{ notice }}</span><button
        class="quiet"
        aria-label="关闭提示"
        @click="notice = ''"
      >
        ×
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
        class="dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="
          {
            paste: '粘贴原文',
            login: '微信登录',
            submit: '确认提交',
            device: '设备用途',
            history: '版本历史',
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
          <h2>批量导出 {{ localDocs.length }} 份文书</h2>
          <form class="stack" @submit.prevent="archive">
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
              已整理 {{ archiveProgress }} / {{ localDocs.length }} 份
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
                :disabled="archiveBusy || !archiveFormats.length"
              >
                下载 ZIP
              </button>
            </div>
          </form>
        </template>
        <template v-else-if="dialog === 'history' && active">
          <h2>{{ active.assignment ? "本机分派草稿" : "本机版本历史" }}</h2>
          <button
            v-if="!active.assignment"
            @click="workbench.checkpoint(active)"
          >
            保留当前版本
          </button>
          <p v-if="!active.checkpoints?.length" class="empty-message">
            保留重要版本后可在这里打开副本。
          </p>
          <button
            v-for="(version, index) in active.checkpoints"
            :key="`${version.time}-${index}`"
            class="resource-row"
            :disabled="requestBusy"
            @click="
              active.assignment
                ? workbench.restoreAssignmentDraft(active, version.document)
                : workbench.add(
                    active.title + '（历史副本）',
                    localCopy(version.document),
                    active.origin,
                  );
              dialog = null;
            "
          >
            <span>{{ new Date(version.time).toLocaleString() }}</span><span
              class="row-arrow"
              >{{
                active.assignment ? "恢复到当前分派" : "打开为独立副本"
              }}
              →</span
            >
          </button>
          <div class="dialog-actions">
            <button @click="dialog = null">关闭</button>
          </div>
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
  <CloudHistory
    v-if="token && cloudHistoryOpen && active?.assignment"
    :key="active.assignment.id"
    :token="token"
    :assignment="active.assignment"
    @close="cloudHistoryOpen = false"
    @unauthorized="workbench.reportCloudError"
  />
</template>
