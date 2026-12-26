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
      还没有参与的任务
    </p>
    <section
      v-for="task in participatingViews"
      :key="task.key"
      class="task-card"
    >
      <header class="task-card-head">
        <div class="task-card-title">
          <h2>{{ task.title }}</h2>
          <span class="task-badge" :class="`tone-${task.statusTone}`">{{
            task.statusText
          }}</span>
        </div>
        <p class="task-card-meta">
          <span>创建者 {{ task.creator }}</span>
          <span v-if="task.deadlineText !== '已结束'">{{
            task.deadlineText === "未设截止时间"
              ? "不限期"
              : task.deadlineText + " 截止"
          }}</span>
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
              {{ document.statusText }}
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
    <p v-if="!createdCards.length" class="empty-message">还没有创建的任务</p>
    <article
      v-for="card in createdCards"
      :key="card.task.id"
      class="task-card creator-row"
    >
      <button
        type="button"
        class="creator-open"
        :aria-label="`打开任务 ${card.task.title}`"
        @click="emit('openTask', card.task)"
      >
        <span class="resource-main"
          ><strong>{{ card.task.title }}</strong>
          <small v-if="card.view"
            >{{ card.view.documentCountLabel }} ·
            {{ card.view.participantsError || card.view.participantsSummary
            }}<template v-if="card.view.deadlineText !== '已结束'">
              ·
              {{
                card.view.deadlineText === "未设截止时间"
                  ? "不限期"
                  : card.view.deadlineText + " 截止"
              }}</template
            ></small
          >
          <small v-else-if="card.load?.state === 'loading'"
            >正在读取进度…</small
          ></span
        >
        <span
          v-if="card.view"
          class="task-badge"
          :class="`tone-${card.view.statusTone}`"
          >{{ card.view.statusText }}</span
        >
        <AppIcon name="chevron-right" />
      </button>
      <div
        v-if="card.load?.state === 'failed'"
        role="status"
        class="task-error"
      >
        {{ card.error
        }}<button @click="loadCreatedTask(card.task)">重试</button>
      </div>
    </article>
  </div>
</template>
