<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ApiError, workbenchApi } from "./api";
import TeamAvatar from "./TeamAvatar.vue";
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
  filter?: "all" | "annotator" | "reviewer";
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
    if ((!task.participating && !task.canManage) || seen.has(task.id)) continue;
    seen.add(task.id);
    list.push(task);
  }
  return list.flatMap((task) => {
    const filter = props.filter ?? "all";
    const items = props.assignments.filter(
      (a) =>
        a.taskId === task.id &&
        (filter === "all" ||
          (filter === "annotator"
            ? a.role === "annotator" && !a.closed && !a.submittedVersionId
            : a.role === "reviewer" &&
              (a.reviewReady ??
                Boolean(a.closed && a.actions?.decide && !a.finalized)) &&
              !task.teaching)),
    );
    if (filter !== "all" && !items.length) return [];
    return [{ ...describeParticipatingTask(task, items), task }];
  });
});
const createdTasks = computed(() =>
  props.tasks.filter((task) => task.canManage),
);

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

function phaseBrief(view: CreatorTaskView) {
  return view.phases
    .filter((phase) => phase.count > 0 || phase.state === "active")
    .slice(0, 3)
    .map((phase) => `${phase.label} ${phase.hint}`)
    .join(" · ");
}
</script>

<template>
  <div v-if="view === 'assigned'" class="task-center">
    <p v-if="!participatingViews.length" class="empty-message">
      {{
        filter === "annotator"
          ? "暂无待标注文书"
          : filter === "reviewer"
            ? "暂无待裁定文书"
            : "暂无任务"
      }}
    </p>
    <section
      v-for="task in participatingViews"
      :key="task.key"
      class="task-card"
    >
      <header class="task-card-head">
        <div class="task-card-title">
          <h2>{{ task.title }}</h2>
          <button
            v-if="task.task.canManage"
            class="quiet btn-sm"
            @click="emit('openTask', task.task)"
          >
            管理任务
          </button>
          <span
            v-if="task.documents.length || !task.task.canManage"
            class="task-badge"
            :class="[
              'tone-' + task.statusTone,
              { ongoing: task.statusText === '进行中' },
            ]"
            >{{ task.statusText }}</span
          >
        </div>
        <p class="task-card-meta">
          <span class="author-line"
            ><TeamAvatar
              :person="{ display: task.creator, avatar: task.creatorAvatar }"
            />创建者 {{ task.creator }}</span
          >
          <span v-if="task.deadlineText !== '已结束'">{{
            task.deadlineText === "未设截止时间"
              ? "不限期"
              : task.deadlineText + " 截止"
          }}</span>
          <span v-else>提交已结束</span>
        </p>
      </header>
      <template v-if="task.documents.length">
        <div class="task-progress-row">
          <div class="task-role-progress">
            <span v-if="task.annotator" class="role-progress-chip">
              {{ task.task.teaching ? "练习" : "标注" }} 已完成
              <strong>{{ task.annotator.completed }}</strong>/{{
                task.annotator.assigned
              }}
            </span>
            <span v-if="task.reviewer" class="role-progress-chip">
              裁定 已定稿
              <strong>{{ task.reviewer.completed }}</strong>/{{
                task.reviewer.assigned
              }}
              <template v-if="task.reviewer.remaining">
                · 待处理 {{ task.reviewer.remaining }} 份
              </template>
            </span>
          </div>
          <div class="task-continue">
            <button
              v-if="task.continueAssignment && task.continueLabel"
              class="primary btn-sm"
              @click="emit('openAssignment', task.continueAssignment)"
            >
              {{ task.continueLabel }}
              <AppIcon name="arrow-right" :size="13" />
            </button>
            <small class="muted">{{ task.continueHint }}</small>
          </div>
        </div>
        <details class="task-doc-details">
          <summary>查看全部文书（{{ task.documents.length }}）</summary>
          <div class="list-rows task-doc-list">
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
                  {{
                    document.assignment.role === "reviewer" &&
                    task.task.teaching
                      ? "作业批阅"
                      : document.statusText
                  }}
                </small>
              </span>
              <span class="row-arrow">
                打开
                <AppIcon name="arrow-right" :size="14" />
              </span>
            </button>
          </div>
        </details>
      </template>
      <p v-else class="empty-message">
        {{
          task.task.canManage
            ? "尚未分配给你具体文书"
            : "已加入任务，等待分配文书。"
        }}
      </p>
    </section>
  </div>
  <div v-else class="task-center">
    <p v-if="!createdCards.length" class="empty-message">还没有管理的任务</p>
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
          ><strong>{{ card.task.title }}</strong
          ><small class="author-line"
            ><TeamAvatar
              :person="{
                display: card.task.creator,
                avatar: card.task.creatorAvatar,
              }"
            />创建者 {{ card.task.creator }}</small
          >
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
          <small
            v-if="card.view && phaseBrief(card.view)"
            class="task-phase-brief"
            >{{ phaseBrief(card.view) }}</small
          >
          <small v-else-if="card.load?.state === 'loading'"
            >正在读取进度…</small
          ></span
        >
        <span
          v-if="card.view"
          class="task-badge"
          :class="[
            'tone-' + card.view.statusTone,
            { ongoing: card.view.statusText === '进行中' },
          ]"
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
