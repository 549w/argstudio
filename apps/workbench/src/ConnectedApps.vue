<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ApiError, workbenchApi, type ApiResult } from "./api";

const props = defineProps<{ token: string }>();
const emit = defineEmits<{ unauthorized: [failure: ApiError] }>();
const message = ref("");
const connections = ref<ApiResult<"connectedApps">>([]);
const revokeTarget = ref("");
const deciding = ref("");
const scopeText: Record<string, string> = {
  "arg:read": "读取获准访问的文书、版本、任务进度与学情",
  "arg:write":
    "编辑获准文书、创建个人文书，并提交需在 ARG 中确认的邀请、发布、删除与教学设置",
};

function errorText(failure: unknown) {
  if (failure instanceof ApiError) return failure.message;
  return failure instanceof Error ? failure.message : "操作失败，请稍后重试";
}

async function loadConnections() {
  try {
    connections.value = await workbenchApi(props.token).connectedApps();
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401)
      emit("unauthorized", failure);
    else message.value = "暂时无法读取授权操作，请重试";
  }
}

async function revokeConnection(id: string) {
  if (deciding.value) return;
  deciding.value = id;
  message.value = "";
  try {
    await workbenchApi(props.token).revokeConnection(id);
    revokeTarget.value = "";
    await loadConnections();
    message.value = "已撤销该应用的访问权限";
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401)
      emit("unauthorized", failure);
    else message.value = errorText(failure);
  } finally {
    deciding.value = "";
  }
}

onMounted(loadConnections);
</script>
<template>
  <section class="stack">
    <h2 class="section-title">已连接的应用</h2>
    <p class="muted small">
      通过 MCP 授权的外部助手可以在你允许的范围内使用
      ARG。涉及邀请、删除或发布的请求，请到「通知」确认。
    </p>
    <p v-if="!connections.length && !message" class="muted">尚未授权任何应用</p>
    <article
      v-for="connection in connections"
      :key="connection.id"
      class="connection-card"
    >
      <div class="connection-main">
        <strong>{{ connection.clientName }}</strong>
        <small class="muted">
          {{
            connection.scopes
              .map((scope) => scopeText[scope] ?? scope)
              .join("；")
          }}
        </small>
        <small class="muted">
          连接于 {{ new Date(connection.createdAt).toLocaleString() }}
        </small>
      </div>
      <div v-if="revokeTarget === connection.id" class="confirm-actions">
        <p>
          撤销后，此应用将无法继续访问，未确认的请求也会失效。已完成的修改会保留。
        </p>
        <button
          type="button"
          class="danger btn-sm"
          :disabled="!!deciding"
          @click="revokeConnection(connection.id)"
        >
          确认撤销
        </button>
        <button
          type="button"
          class="quiet btn-sm"
          :disabled="!!deciding"
          @click="revokeTarget = ''"
        >
          取消
        </button>
      </div>
      <button
        v-else
        type="button"
        class="quiet btn-sm"
        @click="revokeTarget = connection.id"
      >
        撤销
      </button>
    </article>
    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>
