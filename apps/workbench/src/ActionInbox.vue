<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ApiError, workbenchApi, type ApiResult } from "./api";

const props = defineProps<{ token: string }>();
const emit = defineEmits<{ unauthorized: [failure: ApiError] }>();
const message = ref("");

const confirmations = ref<ApiResult<"pendingConfirmations">>([]);
const loading = ref(false);

const deciding = ref("");

function errorText(failure: unknown) {
  if (failure instanceof ApiError) return failure.message;
  return failure instanceof Error ? failure.message : "操作失败，请稍后重试";
}

async function loadConfirmations() {
  try {
    confirmations.value = await workbenchApi(
      props.token,
    ).pendingConfirmations();
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401)
      emit("unauthorized", failure);
    else message.value = "暂时无法读取授权操作，请重试";
  }
}

async function refresh() {
  if (loading.value) return;
  loading.value = true;
  message.value = "";
  await loadConfirmations();
  loading.value = false;
}

async function decideConfirmation(id: string, decision: "approve" | "deny") {
  if (deciding.value) return;
  deciding.value = id;
  message.value = "";
  try {
    const result = await workbenchApi(props.token).decideConfirmation(id, {
      decision,
    });
    await loadConfirmations();
    message.value =
      decision === "deny"
        ? "已拒绝该操作"
        : result.status === "applied"
          ? "已确认并执行该操作"
          : "已确认该操作";
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401)
      emit("unauthorized", failure);
    else {
      message.value =
        failure instanceof ApiError && failure.status === 409
          ? "操作内容或权限已发生变化，请刷新后让应用重新发起确认。"
          : failure instanceof ApiError && failure.status === 403
            ? "关联授权已撤销或当前无权执行该操作。"
            : errorText(failure);
      await loadConfirmations();
    }
  } finally {
    deciding.value = "";
  }
}

function summaryLines(summary: unknown): string[] {
  if (!summary || typeof summary !== "object") return [];
  const lines: string[] = [];
  const heading = (summary as Record<string, unknown>).heading;
  if (typeof heading === "string" && heading.trim()) lines.push(heading);
  const list = (summary as Record<string, unknown>).lines;
  if (Array.isArray(list))
    for (const line of list)
      if (typeof line === "string" && line.trim()) lines.push(line);
  return lines;
}

function summaryHeading(summary: unknown) {
  if (summary && typeof summary === "object") {
    const heading = (summary as Record<string, unknown>).heading;
    if (typeof heading === "string" && heading.trim()) return heading;
  }
  return "待确认操作";
}

defineExpose({ refresh, confirmations, loading, message });
onMounted(() => {
  void refresh();
});
</script>

<template>
  <section
    v-if="confirmations.length"
    class="inset stack"
    aria-label="待确认的操作"
  >
    <h2 class="section-title">待确认的操作</h2>
    <article v-for="item in confirmations" :key="item.id" class="confirm-card">
      <h3>{{ summaryHeading(item.summary) }}</h3>
      <ul class="confirm-lines">
        <li v-for="(line, index) in summaryLines(item.summary)" :key="index">
          {{ line }}
        </li>
      </ul>
      <p class="muted small">
        来自应用：{{ item.clientName || summaryHeading(item.summary) }}
      </p>
      <p class="muted small">
        有效期至 {{ new Date(item.expiresAt).toLocaleString() }}
      </p>
      <div class="confirm-actions">
        <button
          type="button"
          class="primary btn-sm"
          :disabled="!!deciding"
          @click="decideConfirmation(item.id, 'approve')"
        >
          确认执行
        </button>
        <button
          type="button"
          class="quiet btn-sm"
          :disabled="!!deciding"
          @click="decideConfirmation(item.id, 'deny')"
        >
          拒绝
        </button>
      </div>
    </article>
  </section>

  <p v-if="message" role="status">{{ message }}</p>
</template>
