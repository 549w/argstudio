<script setup lang="ts">
import { defineAsyncComponent } from "vue";
import type { ApiError, ApiResult } from "./api";
import { ref } from "vue";
const section = ref("progress");

const CloudTaskManagement = defineAsyncComponent(
  () => import("./CloudTaskManagement.vue"),
);
const CloudTeaching = defineAsyncComponent(() => import("./CloudTeaching.vue"));

defineProps<{
  token: string;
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
  export: [];
}>();
</script>

<template>
  <section class="task-page stack">
    <button class="quiet task-back" @click="emit('close')">
      ‹ 我创建的任务
    </button>
    <header class="section-heading page-head">
      <h1>{{ task.title }}</h1>
      <button class="quiet" @click="emit('export')">导出成果</button>
    </header>
    <template v-if="task.canManage">
      <nav class="editor-tabs page-tabs" aria-label="任务管理">
        <button
          v-for="tab in [
            { key: 'progress', label: '文书进度' },
            { key: 'people', label: '参与者与邀请' },
            ...(task.teaching ? [{ key: 'teaching', label: '练习反馈' }] : []),
          ]"
          :key="tab.key"
          :class="{ chosen: section === tab.key }"
          :aria-pressed="section === tab.key"
          @click="section = tab.key"
        >
          {{ tab.label }}
        </button>
      </nav>
      <CloudTaskManagement
        v-show="section !== 'teaching'"
        :people-tab="section === 'people'"
        :key="task.id"
        :token="token"
        :tasks="tasks"
        :focus-task="task.id"
        @unauthorized="emit('unauthorized', $event)"
        @changed="emit('changed')"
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
