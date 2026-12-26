<script setup lang="ts">
import { defineAsyncComponent } from "vue";
import type { ApiError, ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";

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
  <div class="dialog-backdrop" @click.self="emit('close')">
    <section
      class="dialog dialog-wide stack task-detail-dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="`任务详情 ${task.title}`"
    >
      <header class="dialog-head">
        <div>
          <h2>{{ task.title }}</h2>
          <p class="task-detail-meta">
            <span class="task-badge quiet">创建者 {{ task.creator }}</span>
          </p>
        </div>
        <button
          class="icon-btn"
          aria-label="关闭"
          title="关闭"
          @click="emit('close')"
        >
          <AppIcon name="x" :size="16" />
        </button>
      </header>
      <div v-if="task.canManage" class="task-detail-body stack">
        <CloudTaskManagement
          :key="task.id"
          :token="token"
          :tasks="tasks"
          :focus-task="task.id"
          @unauthorized="emit('unauthorized', $event)"
          @changed="emit('changed')"
        />
        <CloudTeaching
          v-if="task.teaching"
          :key="task.id"
          :token="token"
          :tasks="tasks"
          :focus-task="task.id"
          @unauthorized="emit('unauthorized', $event)"
          @published="emit('changed')"
          @graded="emit('changed')"
          @new-task="emit('newTask', $event)"
        />
      </div>
      <p v-else class="empty-message">
        当前账号不是此任务的管理者，无法调整邀请、分派或阶段。
      </p>
      <footer class="dialog-actions">
        <button type="button" class="quiet" @click="emit('export')">
          导出成果
        </button>
        <span class="detail-actions-spacer"></span>
        <button @click="emit('close')">关闭</button>
      </footer>
    </section>
  </div>
</template>
