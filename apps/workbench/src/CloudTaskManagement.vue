<script setup lang="ts">
import type { LocalEntry } from "./library";
import DeadlinePicker from "./DeadlinePicker.vue";
import { computed, ref, watch } from "vue";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import CloudAllocations from "./CloudAllocations.vue";
import { useCloudWrite } from "./cloudWrite";
import { roleLabel } from "./taskDisplay";

const props = defineProps<{
  token: string;
  documents?: LocalEntry[];
  tasks: ApiResult<"myTasks">;
  focusTask?: string;
  peopleTab?: boolean;
  inviteOpen?: boolean;
  rows?: ApiResult<"taskProgress">;
  stageFilter?: string | null;
}>();
const emit = defineEmits<{
  unauthorized: [failure: ApiError];
  changed: [];
  dismiss: [];
  "update:rows": [rows: ApiResult<"taskProgress">];
  export: [ids: string[]];
  rosterCount: [count: number];
}>();
const api = workbenchApi(props.token);
const tasks = computed(() => props.tasks.filter((item) => item.canManage));
const task = ref(props.focusTask ?? "");
const selectedTask = computed(() =>
  tasks.value.find(({ id }) => id === task.value),
);
const invitations = ref<ApiResult<"shareableInvitations">>([]);
const rows = ref<ApiResult<"taskProgress">>(props.rows ?? []);
watch(
  () => props.rows,
  (next) => {
    if (next && next !== rows.value) rows.value = next;
  },
);
const writeByTask = new Map<string, ReturnType<typeof useCloudWrite>>();
const write = computed(() => {
  let state = writeByTask.get(task.value);
  if (!state) {
    state = useCloudWrite();
    writeByTask.set(task.value, state);
  }
  return state;
});
const writeStatus = computed(() => write.value.status.value);
const needsRead = computed(() => write.value.needsRead.value);
const uncertain = computed(() => write.value.uncertain.value);
const schedule = ref<{
  item: string;
  epoch: number;
  action: ApiBody<"changeSchedule">["action"];
}>();
const deadline = ref("");
const openRow = computed(() => rows.value.find((row) => !row.closed));
const target = computed(
  () => openRow.value ?? rows.value.find((row) => !row.final),
);
const picker = ref<HTMLDialogElement>();
const picking = ref(false);
const pickerQuery = ref("");
const pickerSelected = ref<string[]>([]);
const pickerDocs = computed(() => {
  const query = pickerQuery.value.trim().toLocaleLowerCase();
  return (props.documents ?? []).filter(
    (entry) =>
      entry.cloud &&
      (!query || entry.title.toLocaleLowerCase().includes(query)),
  );
});
function openPicker() {
  pickerQuery.value = "";
  pickerSelected.value = [];
  picker.value?.showModal();
}
function needsReference(entry: LocalEntry) {
  return Boolean(
    selectedTask.value?.teaching && !entry.document.annotations.length,
  );
}
function addMaterials() {
  const chosen = pickerSelected.value
    .map((id) => props.documents?.find((entry) => entry.id === id))
    .filter(
      (entry): entry is LocalEntry =>
        Boolean(entry?.cloud) && !needsReference(entry!),
    );
  if (!chosen.length || picking.value) return;
  picking.value = true;
  notice.value = "";
  void (async () => {
    try {
      for (const entry of chosen) {
        await api.addTaskItem(task.value, {
          from: { library: entry.cloud!.id, version: entry.cloud!.head },
        });
      }
      picker.value?.close();
      pickerSelected.value = [];
      await refresh();
      emit("changed");
      notice.value = `已添加 ${chosen.length} 份文书`;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401)
        emit("unauthorized", error);
      else
        notice.value =
          error instanceof Error ? error.message : "添加文书失败，请重试";
    } finally {
      picking.value = false;
    }
  })();
}
function toggleSubmission() {
  const row = target.value;
  if (row)
    schedule.value = {
      item: row.id,
      epoch: row.epoch,
      action: row.closed ? "reopen" : "close",
    };
}
function editDeadline() {
  const row = openRow.value;
  if (!row) return;
  const d = row.deadline ? new Date(row.deadline) : null;
  deadline.value = d
    ? new Date(d.getTime() - d.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16)
    : "";
  schedule.value = { item: row.id, epoch: row.epoch, action: "reschedule" };
}
watch(
  () => props.peopleTab,
  () => {
    schedule.value = undefined;
    withdrawing.value = "";
    if (!busy.value) void refresh();
  },
);

const withdrawing = ref("");
const busy = ref(false);
const notice = ref("");

function clear() {
  invitations.value = [];
  rows.value = [];
  schedule.value = undefined;
  withdrawing.value = "";
}

watch(tasks, (items) => {
  if (props.focusTask) {
    task.value = items.some(({ id }) => id === props.focusTask)
      ? props.focusTask
      : "";
    return;
  }
  if (task.value && !items.some(({ id }) => id === task.value)) {
    task.value = "";
    clear();
  }
});

watch(
  () => props.focusTask,
  (id) => {
    if (!id) return;
    task.value = id;
    if (tasks.value.some((item) => item.id === id)) void refresh();
  },
  { immediate: true },
);

async function load() {
  const id = task.value;
  if (!id) return;
  const [nextInvites, nextRows] = await Promise.all([
    api.shareableInvitations(id),
    api.progress(id),
  ]);
  if (task.value === id) {
    invitations.value = nextInvites;
    rows.value = nextRows;
    emit("update:rows", nextRows);
  }
}

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try {
    await action();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401)
      emit("unauthorized", error);
    else {
      if (error instanceof ApiError && [403, 404].includes(error.status))
        clear();
      notice.value = error instanceof Error ? error.message : "管理操作失败";
    }
  } finally {
    busy.value = false;
  }
}

function refresh() {
  return run(async () => {
    clear();
    await write.value.read(load);
  });
}

function selectTaskChange() {
  clear();
  void refresh();
}

function confirm() {
  return run(async () => {
    const operation = schedule.value;
    if (!operation || needsRead.value || uncertain.value) return;
    schedule.value = undefined;
    const { item, ...body } = operation;
    const request: ApiBody<"changeSchedule"> = {
      ...body,
      ...(body.action === "reschedule"
        ? {
            deadline: deadline.value
              ? new Date(deadline.value).toISOString()
              : null,
          }
        : {}),
    };
    const update = write.value;
    const accepted = await update.send(
      () => api.schedule(item, request),
      () => "提交安排已更新",
      "阶段更新",
      "阶段已由其他人更新，请核对后重新确认",
    );
    if (accepted) emit("changed");
    clear();
    await update.read(load);
  });
}

function withdraw() {
  return run(async () => {
    const id = withdrawing.value;
    if (!id || needsRead.value || uncertain.value) return;
    const update = write.value;
    const accepted = await update.send(
      () => api.withdrawInvitation(id),
      () => "已停止该邀请的新接受",
      "撤销邀请",
      "邀请已变化，请重新核对",
    );
    if (accepted) emit("changed");
    clear();
    await update.read(load);
  });
}

function afterAllocationChange() {
  emit("changed");
  void run(async () => {
    await write.value.read(load);
  });
}
</script>

<template>
  <div class="task-manage-root">
    <section v-if="tasks.length || busy || notice" class="task-manage stack">
      <label v-if="!focusTask" class="field"
        >可管理的任务
        <select v-model="task" :disabled="busy" @change="selectTaskChange">
          <option value="">选择一项任务</option>
          <option v-for="item in tasks" :key="item.id" :value="item.id">
            {{ item.title }}
          </option>
        </select>
      </label>
      <template v-if="task">
        <p role="status" v-if="busy && !rows.length">正在读取任务…</p>
        <button v-if="!busy && !rows.length && notice" @click="refresh">
          重试
        </button>
        <template v-if="!peopleTab">
          <div class="task-tools">
            <button
              v-if="documents"
              class="quiet btn-sm add-doc-btn"
              :disabled="busy || needsRead || uncertain"
              @click="openPicker"
            >
              <AppIcon name="plus" :size="14" />添加文书
            </button>
            <div v-if="rows.length" class="task-date">
              <strong>截止时间</strong>
              <span>{{
                rows[0]?.deadline
                  ? new Date(rows[0].deadline).toLocaleString("zh-CN", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })
                  : "不限"
              }}</span>
              <button
                class="quiet btn-sm"
                v-if="openRow"
                :disabled="busy || needsRead || uncertain"
                @click="editDeadline"
              >
                {{ openRow.deadline ? "修改" : "设置" }}
              </button>
            </div>
            <button
              v-if="target"
              class="quiet btn-sm task-close-btn"
              :disabled="busy || needsRead || uncertain"
              @click="toggleSubmission"
            >
              {{ openRow ? "结束任务提交" : "重开任务提交" }}
            </button>
          </div>
          <form
            v-if="schedule"
            class="inset stack schedule-form"
            @submit.prevent="confirm"
          >
            <p>
              {{ selectedTask?.title }} ·
              {{
                schedule.action === "close"
                  ? "结束所有文书当前阶段的提交，一致的标注可能自动定稿"
                  : schedule.action === "reopen"
                    ? "重开所有未定稿文书的提交"
                    : "修改截止时间"
              }}
            </p>
            <DeadlinePicker
              v-if="schedule.action === 'reschedule'"
              v-model="deadline"
              :disabled="busy"
            />
            <div class="compact-actions">
              <button
                type="button"
                :disabled="busy"
                @click="schedule = undefined"
              >
                取消
              </button>
              <button class="primary btn-sm" :disabled="busy">确认</button>
            </div>
          </form>
          <CloudAllocations
            v-if="selectedTask"
            :key="task"
            :token="token"
            :task="selectedTask"
            :items="rows"
            :stage-filter="stageFilter"
            @unauthorized="emit('unauthorized', $event)"
            @changed="afterAllocationChange"
            @read-invitations="refresh"
            @export="emit('export', $event)"
            @roster-count="emit('rosterCount', $event)"
          />
        </template>
        <template v-else>
          <CloudAllocations
            v-if="selectedTask"
            :key="task + ':people'"
            people-tab
            :token="token"
            :task="selectedTask"
            :items="rows"
            :invite-open="inviteOpen"
            @unauthorized="emit('unauthorized', $event)"
            @changed="afterAllocationChange"
            @read-invitations="refresh"
            @dismiss="emit('dismiss')"
            @roster-count="emit('rosterCount', $event)"
          />
          <details class="task-disclosure invite-list">
            <summary>有效邀请（{{ invitations.length }}）</summary>
            <p v-if="!invitations.length && !busy" class="muted small">
              暂无可分享邀请。
            </p>
            <ul v-else>
              <li v-for="invitation in invitations" :key="invitation.id">
                {{ invitation.actor ? "定向邀请" : "群邀请" }} ·
                {{ roleLabel(invitation.role) }} ·
                {{ invitation.item ? "指定文书" : "整个任务" }} ·
                {{ new Date(invitation.expiresAt).toLocaleString() }}
                <small v-if="invitation.restricted">
                  · 请从小程序私密消息入口分享</small
                >
                <button
                  class="quiet btn-sm"
                  :disabled="busy || needsRead || uncertain"
                  @click="withdrawing = invitation.id"
                >
                  停止邀请
                </button>
                <div
                  v-if="withdrawing === invitation.id"
                  class="dialog-actions"
                >
                  <span>已接受的分派保留。</span>
                  <button
                    class="primary btn-sm"
                    :disabled="busy"
                    @click="withdraw"
                  >
                    确认停止接受
                  </button>
                  <button
                    class="quiet btn-sm"
                    :disabled="busy"
                    @click="withdrawing = ''"
                  >
                    取消
                  </button>
                </div>
              </li>
            </ul>
          </details>
        </template>
      </template>
      <p v-if="writeStatus" role="status">{{ writeStatus }}</p>
      <button
        v-if="uncertain && !needsRead"
        :disabled="busy"
        @click="write.reset()"
      >
        已核对阶段，开始新的操作
      </button>
      <p v-if="notice" role="status">{{ notice }}</p>
    </section>
    <dialog ref="picker" class="team-dialog doc-picker-dialog">
      <header>
        <strong>从我的文书添加</strong>
        <button
          class="quiet"
          aria-label="关闭"
          :disabled="picking"
          @click="picker?.close()"
        >
          ×
        </button>
      </header>
      <input
        v-model="pickerQuery"
        type="search"
        aria-label="搜索文书"
        placeholder="搜索我的文书"
      />
      <p v-if="!pickerDocs.length" class="muted small">没有可用文书</p>
      <label
        v-else
        v-for="entry in pickerDocs"
        :key="entry.id"
        class="check pick-doc"
      >
        <input
          v-model="pickerSelected"
          type="checkbox"
          :value="entry.id"
          :disabled="picking || needsReference(entry)"
        />
        <span>
          {{ entry.title }}
          <small v-if="needsReference(entry)" class="muted"
            >需先标注参考答案</small
          ></span
        >
      </label>
      <p v-if="notice" role="status" class="form-error">{{ notice }}</p>
      <div class="dialog-actions">
        <button class="quiet" :disabled="picking" @click="picker?.close()">
          取消
        </button>
        <button
          class="primary btn-sm"
          :disabled="picking || !pickerSelected.length"
          @click="addMaterials"
        >
          {{ picking ? "正在添加…" : `添加（${pickerSelected.length}）` }}
        </button>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.task-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 4px 0 10px;
}
.add-doc-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.task-date {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--muted, #555);
}
.task-date strong {
  font-weight: 500;
  color: var(--muted, #777);
}
.task-date span {
  color: var(--ink, #1f1f1f);
}
.task-tools > button:last-child {
  margin-left: 0;
}
.task-close-btn {
  margin-left: auto;
}
.schedule-form {
  margin-bottom: 6px;
}
.invite-list {
  margin-top: 12px;
}
.pick-doc {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 0;
}
.pick-doc small {
  margin-left: 6px;
}
</style>
