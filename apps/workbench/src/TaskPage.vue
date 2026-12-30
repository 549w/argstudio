<script setup lang="ts">
import type { LocalEntry } from "./library";
import { computed, defineAsyncComponent, ref } from "vue";
import type { ApiError, ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import TaskPhaseBar from "./TaskPhaseBar.vue";
import { researchTaskPhases, teachingTaskPhases } from "./taskDisplay";

const inviteOpen = ref(false);
const section = ref<"docs" | "people" | "teaching">("docs");
const rows = ref<ApiResult<"taskProgress">>([]);
const participantCount = ref<number | null>(null);
const stageFilter = ref<string | null>(null);

const CloudTaskManagement = defineAsyncComponent(
  () => import("./CloudTaskManagement.vue"),
);
const CloudTeaching = defineAsyncComponent(() => import("./CloudTeaching.vue"));

const props = defineProps<{
  token: string;
  documents?: LocalEntry[];
  task: ApiResult<"myTasks">[number];
  tasks: ApiResult<"myTasks">;
}>();
const emit = defineEmits<{
  close: [];
  unauthorized: [failure: ApiError];
  changed: [];

  newTask: [
    preset: { learner?: string; learners?: string[]; material?: string },
  ];
  export: [ids: string[]];
}>();

const phaseModel = computed(() =>
  props.task.teaching
    ? teachingTaskPhases(rows.value)
    : researchTaskPhases(Boolean(props.task.workflow), rows.value),
);
const tabs = computed(() => [
  { key: "docs" as const, label: "文书", count: rows.value.length },
  {
    key: "people" as const,
    label: "参与者",
    count: participantCount.value,
  },
  ...(props.task.teaching
    ? [{ key: "teaching" as const, label: "练习反馈", count: null }]
    : []),
]);
function selectSection(key: "docs" | "people" | "teaching") {
  section.value = key;
  if (key !== "docs") inviteOpen.value = false;
}
function openInvite() {
  section.value = "people";
  inviteOpen.value = true;
}
function selectPhase(key: string) {
  if (props.task.teaching) return;
  stageFilter.value = stageFilter.value === key ? null : key;
  if (stageFilter.value) section.value = "docs";
}
</script>

<template>
  <section class="task-page stack">
    <button class="quiet task-back" @click="emit('close')">
      ‹ 我管理的任务
    </button>
    <header class="section-heading page-head task-page-head">
      <h1>{{ task.title }}</h1>
      <div class="compact-actions" v-if="task.canManage">
        <button
          class="quiet icon-label"
          aria-label="导出成果"
          title="导出成果"
          @click="emit('export', [])"
        >
          <AppIcon name="download" :size="15" />
          <span class="btn-text">导出</span>
        </button>
        <button class="primary" @click="openInvite">邀请成员</button>
      </div>
    </header>
    <template v-if="task.canManage">
      <div class="task-progress-strip">
        <TaskPhaseBar
          :phases="phaseModel.phases"
          :empty="phaseModel.empty"
          :active-key="!task.teaching ? stageFilter : null"
          :clickable="!task.teaching"
          :label="task.teaching ? '教学任务阶段进度' : '科研任务阶段进度'"
          @select="selectPhase"
        />
        <button
          v-if="stageFilter"
          class="quiet btn-sm clear-stage-filter"
          @click="stageFilter = null"
        >
          清除阶段筛选
        </button>
      </div>
      <nav class="editor-tabs page-tabs" aria-label="任务管理">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          :class="{ chosen: section === tab.key }"
          :aria-pressed="section === tab.key"
          :data-count="tab.count === null ? undefined : tab.count"
          @click="selectSection(tab.key)"
        >
          {{ tab.label }}
        </button>
      </nav>
      <CloudTaskManagement
        v-show="section !== 'teaching'"
        :documents="documents"
        :people-tab="section === 'people'"
        :invite-open="inviteOpen"
        @dismiss="inviteOpen = false"
        :key="task.id"
        :token="token"
        :tasks="tasks"
        :focus-task="task.id"
        :rows="rows"
        :stage-filter="section === 'docs' ? stageFilter : null"
        @update:rows="rows = $event"
        @roster-count="participantCount = $event"
        @unauthorized="emit('unauthorized', $event)"
        @changed="emit('changed')"
        @export="emit('export', $event)"
      />
      <CloudTeaching
        v-if="task.teaching && section === 'teaching'"
        :key="task.id"
        :token="token"
        :tasks="tasks"
        :focus-task="task.id"
        @unauthorized="emit('unauthorized', $event)"
        @published="emit('changed')"
        @graded="emit('changed')"
        @new-task="emit('newTask', $event)"
      />
    </template>
    <p v-else>你没有管理此任务的权限。</p>
  </section>
</template>

<style scoped>
.task-progress-strip {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 2px 0 6px;
}
.task-progress-strip :deep(.phase-bar) {
  flex: 1 1 520px;
  min-width: 0;
}
.clear-stage-filter {
  flex: none;
}
.page-tabs button[data-count]::after {
  content: attr(data-count);
  margin-left: 6px;
  font-size: 11px;
  font-weight: 500;
  color: var(--muted, #888);
  padding: 0 5px;
  border-radius: 999px;
  background: var(--surface-muted, #f2f2f2);
}
.page-tabs button.chosen[data-count]::after {
  color: inherit;
  background: rgba(0, 0, 0, 0.07);
}
.icon-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
</style>
