<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ApiError, workbenchApi, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import type { Assignment } from "./taskParticipation";

const props = defineProps<{ token: string; assignment: Assignment }>();
const emit = defineEmits<{ close: []; unauthorized: [failure: ApiError] }>();
const api = workbenchApi(props.token);
const history = ref<ApiResult<"assignmentHistory">>();
const receipt = ref<{ id: string; versionId: string }>();
const status = ref<{ versionId: string; submittedVersionId?: string | null }>();
const busy = ref(false);
const message = ref("");

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    await action();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401)
      emit("unauthorized", error);
    else {
      if (error instanceof ApiError && [403, 404].includes(error.status))
        history.value = receipt.value = status.value = undefined;
      message.value = error instanceof Error ? error.message : "历史读取失败";
    }
  } finally {
    busy.value = false;
  }
}

function refresh() {
  return run(async () => {
    const id = props.assignment.id;
    const [rows, workspace] = await Promise.all([
      api.assignmentHistory(id),
      api.open(id),
    ]);
    receipt.value = undefined;
    history.value = rows;
    status.value = workspace.assignment;
  });
}

function recover(row: ApiResult<"assignmentHistory">["submissions"][number]) {
  return run(async () => {
    receipt.value = undefined;
    receipt.value = await api.submissionReceipt(props.assignment.id, row);
  });
}

onMounted(refresh);
</script>

<template>
  <div class="dialog-backdrop" @click.self="emit('close')">
    <section
      role="dialog"
      aria-modal="true"
      aria-label="云端提交历史"
      class="dialog dialog-mid stack"
    >
      <header class="dialog-head">
        <h2>云端提交历史</h2>
        <button
          class="icon-btn"
          aria-label="关闭"
          title="关闭"
          @click="emit('close')"
        >
          <AppIcon name="x" :size="16" />
        </button>
      </header>
      <p v-if="status">
        当前保存 {{ status.versionId }} · 本阶段已交
        {{ status.submittedVersionId ?? "无" }}
      </p>
      <button :disabled="busy" @click="refresh">
        <AppIcon name="rotate-ccw" :size="14" />刷新提交历史
      </button>
      <p v-if="history && !history.submissions.length">暂无提交。</p>
      <section v-for="row in history?.submissions" :key="row.id" class="inset">
        <p>{{ row.stage }} · {{ new Date(row.created).toLocaleString() }}</p>
        <p>提交 {{ row.id }} · 版本 {{ row.version }}</p>
        <button v-if="row.operationId" :disabled="busy" @click="recover(row)">
          找回原回执
        </button>
        <small v-else>历史提交无操作号</small>
      </section>
      <p v-if="receipt" role="status">
        回执 {{ receipt.id }} · 版本 {{ receipt.versionId }}
      </p>
      <p v-if="message" role="status">{{ message }}</p>
      <button @click="emit('close')">关闭</button>
    </section>
  </div>
</template>
