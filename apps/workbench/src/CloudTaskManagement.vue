<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import { useCloudWrite } from "./cloudWrite";
import CloudAllocations from "./CloudAllocations.vue";
import { roleLabel, stageLabel } from "./taskDisplay";

const props = defineProps<{
  token: string;
  tasks: ApiResult<"myTasks">;
  focusTask?: string;
}>();
const emit = defineEmits<{ unauthorized: [failure: ApiError]; changed: [] }>();
const api = workbenchApi(props.token);
const tasks = computed(() => props.tasks.filter((item) => item.canManage));
const task = ref(props.focusTask ?? "");
const selectedTask = computed(() =>
  tasks.value.find(({ id }) => id === task.value),
);
const invitations = ref<ApiResult<"shareableInvitations">>([]);
const rows = ref<ApiResult<"taskProgress">>([]);
const schedule = ref<{
  item: string;
  epoch: number;
  action: ApiBody<"changeSchedule">["action"];
}>();
const deadline = ref("");
const withdrawing = ref("");
const busy = ref(false);
const notice = ref("");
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
      () => "阶段已更新",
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
</script>

<template>
  <section v-if="tasks.length || writeStatus" class="panel stack">
    <div>
      <h2>任务管理</h2>
      <p class="panel-desc">
        查看可管理任务的邀请、参与者与文书阶段，处理补派、截止与重开。
      </p>
    </div>
    <label v-if="!focusTask" class="field"
      >可管理的任务
      <select v-model="task" :disabled="busy" @change="refresh">
        <option value="">选择一项任务</option>
        <option v-for="item in tasks" :key="item.id" :value="item.id">
          {{ item.title }}
        </option>
      </select>
    </label>
    <template v-if="task">
      <button :disabled="busy" @click="refresh">刷新邀请与阶段</button>
      <CloudAllocations
        v-if="selectedTask"
        :key="task"
        :token="token"
        :task="selectedTask"
        :items="rows"
        @unauthorized="emit('unauthorized', $event)"
        @changed="
          emit('changed');
          refresh();
        "
        @read-invitations="refresh"
      />
      <h3>有效邀请</h3>
      <p v-if="!invitations.length && !busy">暂无可分享邀请。</p>
      <ul v-else>
        <li v-for="invitation in invitations" :key="invitation.id">
          {{ invitation.actor ? "定向邀请" : "群邀请" }} ·
          {{ roleLabel(invitation.role) }} ·
          {{ invitation.item ? "指定文书" : "任务级" }} ·
          {{ new Date(invitation.expiresAt).toLocaleString() }}
          <small v-if="invitation.restricted">
            · 请从小程序私密消息入口分享</small
          >
          <button
            :disabled="busy || needsRead || uncertain"
            @click="withdrawing = invitation.id"
          >
            停止接受此邀请
          </button>
          <div v-if="withdrawing === invitation.id" class="dialog-actions">
            <span>已接受的分派保留。</span>
            <button :disabled="busy" @click="withdraw">确认停止接受</button>
            <button :disabled="busy" @click="withdrawing = ''">取消</button>
          </div>
        </li>
      </ul>
      <h3>文书阶段</h3>
      <section v-for="(row, index) in rows" :key="row.id" class="inset">
        <p>
          文书 {{ index + 1 }} · {{ stageLabel(row.stage) }} ·
          {{ row.closed ? "已关闭" : "开放" }} · {{ row.submitted }}/{{
            row.assigned
          }}
          已提交
        </p>
        <small
          >截止
          {{
            row.deadline ? new Date(row.deadline).toLocaleString() : "未设置"
          }}
          · {{ row.final ? "已定稿" : "未定稿" }}</small
        >
        <div class="dialog-actions">
          <button
            :disabled="busy || needsRead || uncertain"
            @click="
              schedule = {
                item: row.id,
                epoch: row.epoch,
                action: row.closed ? 'reopen' : 'close',
              };
              deadline = '';
            "
          >
            {{ row.closed ? "重开提交" : "关闭提交" }}
          </button>
          <button
            v-if="!row.closed"
            :disabled="busy || needsRead || uncertain"
            @click="
              schedule = {
                item: row.id,
                epoch: row.epoch,
                action: 'reschedule',
              };
              deadline = '';
            "
          >
            修改截止
          </button>
        </div>
      </section>
      <form v-if="schedule" class="inset stack" @submit.prevent="confirm">
        <p>
          确认{{
            schedule.action === "close"
              ? "关闭提交"
              : schedule.action === "reopen"
                ? "重开提交"
                : "修改截止"
          }}
        </p>
        <label v-if="schedule.action === 'reschedule'"
          >新截止时间（留空清除）
          <input v-model="deadline" type="datetime-local"
        /></label>
        <button type="button" @click="schedule = undefined">取消</button>
        <button class="primary" :disabled="busy">确认更新阶段</button>
      </form>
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
</template>
