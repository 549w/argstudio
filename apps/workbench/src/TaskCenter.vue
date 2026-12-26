<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ApiError, workbenchApi } from "./api";
import AppIcon from "./AppIcon.vue";
import type { Assignment } from "./taskParticipation";
import {
  describeCreatorTask,
  describeParticipatingTask,
  type AcceptedParticipant,
  type CreatorTaskView,
  type TaskListItem,
} from "./taskDisplay";

const props = defineProps<{
  token: string;
  tasks: TaskListItem[];
  assignments: Assignment[];
  view: "assigned" | "created";
}>();
const emit = defineEmits<{
  openAssignment: [assignment: Assignment];
  openTask: [task: TaskListItem];
  unauthorized: [failure: ApiError];
}>();

type LoadState =
  | { state: "loading" }
  | { state: "ready"; view: CreatorTaskView }
  | { state: "failed"; error: string };

const createdLoads = ref<Record<string, LoadState>>({});

const participatingViews = computed(() => {
  const seen = new Set<string>();
  const list: TaskListItem[] = [];
  for (const task of props.tasks) {
    if (!task.participating || seen.has(task.id)) continue;
    seen.add(task.id);
    list.push(task);
  }
  return list.map((task) =>
    describeParticipatingTask(
      task,
      props.assignments.filter((assignment) => assignment.taskId === task.id),
    ),
  );
});

const createdTasks = computed(() => props.tasks.filter((task) => task.created));

const createdCards = computed(() =>
  createdTasks.value.map((task) => {
    const load = createdLoads.value[task.id];
    return {
      task,
      load,
      view: load?.state === "ready" ? load.view : undefined,
      error: load?.state === "failed" ? load.error : "",
    };
  }),
);

function setLoad(id: string, state: LoadState) {
  createdLoads.value = { ...createdLoads.value, [id]: state };
}

async function loadCreatedTask(task: TaskListItem) {
  setLoad(task.id, { state: "loading" });
  const api = workbenchApi(props.token);
  const [progressResult, participantsResult] = await Promise.allSettled([
    api.progress(task.id),
    api.participants(task.id),
  ]);
  if (progressResult.status === "rejected") {
    const failure = progressResult.reason;
    if (failure instanceof ApiError && failure.status === 401) {
      emit("unauthorized", failure);
      return;
    }
    setLoad(task.id, {
      state: "failed",
      error:
        failure instanceof Error ? failure.message : "任务进度暂不可读，请重试",
    });
    return;
  }
  let participants: AcceptedParticipant[] = [];
  let participantsError = "";
  if (participantsResult.status === "fulfilled") {
    participants = participantsResult.value;
  } else {
    const failure = participantsResult.reason;
    if (failure instanceof ApiError && failure.status === 401) {
      emit("unauthorized", failure);
      return;
    }
    participantsError = "参与者信息暂不可读";
  }
  setLoad(task.id, {
    state: "ready",
    view: describeCreatorTask(
      task,
      progressResult.value,
      participants,
      Date.now(),
      participantsError,
    ),
  });
}

watch(
  [() => props.view, createdTasks],
  ([view, tasks]) => {
    if (view !== "created") return;
    for (const task of tasks) void loadCreatedTask(task);
  },
  { immediate: true },
);
</script>

<template>
  <div v-if="view === 'assigned'" class="task-center">
    <p v-if="!participatingViews.length" class="empty-message">
      暂无已接受的任务。在微信小程序中接受邀请后，可在这里刷新查看。
    </p>
    <section
      v-for="task in participatingViews"
      :key="task.key"
      class="task-card"
    >
      <header class="task-card-head">
        <div class="task-card-title">
          <h2>{{ task.title }}</h2>
          <span class="task-badge quiet"
            >邀请状态：{{ task.invitationLabel }}</span
          >
          <span class="task-badge" :class="`tone-${task.statusTone}`">{{
            task.statusText
          }}</span>
        </div>
        <p class="task-card-meta">
          <span>创建者 {{ task.creator }}</span>
          <span
            >截止 {{ task.deadlineText }}
            <template v-if="task.deadlineRelative"
              >（{{ task.deadlineRelative }}）</template
            ></span
          >
        </p>
      </header>
      <p v-if="!task.documents.length" class="empty-message">
        已接受任务，等待创建者分派文书。
      </p>
      <div v-else class="list-rows task-doc-list">
        <button
          v-for="document in task.documents"
          :key="document.key"
          class="resource-row task-doc-row"
          type="button"
          @click="emit('openAssignment', document.assignment)"
        >
          <span class="resource-icon">
            <AppIcon name="layers" :size="16" />
          </span>
          <span class="resource-main">
            <strong>{{ document.label }}</strong>
            <small>
              {{ document.role }} · {{ document.stage }} ·
              {{ document.statusText }} · 截止 {{ document.deadlineText }}
            </small>
          </span>
          <span class="row-arrow">
            打开
            <AppIcon name="arrow-right" :size="14" />
          </span>
        </button>
      </div>
    </section>
  </div>
  <div v-else class="task-center">
    <p v-if="!createdCards.length" class="empty-message">
      还没有创建的任务。点击右下角的 +，选择“新建任务”创建科研或教学任务。
    </p>
    <section v-for="card in createdCards" :key="card.task.id" class="task-card">
      <header class="task-card-head">
        <div class="task-card-title">
          <button
            class="task-card-open"
            type="button"
            :aria-label="`打开任务 ${card.task.title}`"
            @click="emit('openTask', card.task)"
          >
            <h2>{{ card.task.title }}</h2>
          </button>
          <span class="task-badge">{{
            card.task.teaching ? "教学任务" : "科研任务"
          }}</span>
          <span v-if="card.task.workflow" class="task-badge quiet"
            >含工作流</span
          >
        </div>
        <div v-if="card.view" class="task-card-meta">
          <span class="task-badge" :class="`tone-${card.view.statusTone}`">
            {{ card.view.statusText }}
          </span>
          <span
            >截止 {{ card.view.deadlineText }}
            <template v-if="card.view.deadlineRelative"
              >（{{ card.view.deadlineRelative }}）</template
            ></span
          >
          <span>{{ card.view.documentCountLabel }}</span>
        </div>
      </header>
      <p
        v-if="card.load?.state === 'loading'"
        class="task-loading"
        role="status"
      >
        正在读取任务进度…
      </p>
      <div
        v-else-if="card.load?.state === 'failed'"
        class="task-error"
        role="status"
      >
        <span>{{ card.error }}</span>
        <button class="btn-sm" @click="loadCreatedTask(card.task)">重试</button>
      </div>
      <template v-else-if="card.view">
        <p class="task-card-summary">
          {{ card.view.participantsSummary }}
          <template v-if="card.view.participantsError">
            · {{ card.view.participantsError }}
          </template>
        </p>
        <ul
          v-if="card.view.participants.length"
          class="task-participant-list"
          aria-label="参与者提交状态"
        >
          <li
            v-for="person in card.view.participants"
            :key="person.key"
            class="task-participant"
          >
            <strong>{{ person.name }}</strong>
            <span class="task-badge quiet">{{ person.role }}</span>
            <span class="task-badge" :class="`tone-${person.statusTone}`">
              {{ person.statusText }}
              <template v-if="person.statusDetail">
                · {{ person.statusDetail }}
              </template>
            </span>
          </li>
        </ul>
        <div v-if="card.view.documents.length" class="task-doc-progress">
          <section
            v-for="document in card.view.documents"
            :key="document.key"
            class="task-doc-progress-item"
          >
            <div class="task-doc-progress-head">
              <strong>{{ document.label }}</strong>
              <span class="task-badge quiet">{{ document.stage }}</span>
              <span class="task-badge" :class="`tone-${document.statusTone}`">{{
                document.statusText
              }}</span>
              <span class="muted small"
                >已提交 {{ document.submittedCount }}/{{
                  document.assignedCount
                }}</span
              >
              <span class="muted small"
                >截止 {{ document.deadline.text
                }}<template v-if="document.deadline.relative">
                  （{{ document.deadline.relative }}）</template
                ></span
              >
              <span class="task-badge" :class="`tone-${document.finalTone}`">{{
                document.finalText
              }}</span>
            </div>
            <ul
              v-if="document.participants.length"
              class="task-doc-participants"
            >
              <li v-for="person in document.participants" :key="person.key">
                {{ person.name }} · {{ person.role }} ·
                {{ person.statusText }}
                <template v-if="person.statusDetail">
                  （{{ person.statusDetail }}）</template
                >
              </li>
            </ul>
          </section>
        </div>
        <footer class="task-card-actions">
          <button
            class="quiet btn-sm"
            type="button"
            @click="emit('openTask', card.task)"
          >
            进入任务管理
            <AppIcon name="arrow-right" :size="14" />
          </button>
        </footer>
      </template>
    </section>
  </div>
</template>
