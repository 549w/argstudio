<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { ApiError, workbenchApi, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  token: string;
  identity: ApiResult<"currentUser"> | null;
  updateProfile: (body: {
    displayName?: string;
    avatar?: string | null;
  }) => Promise<ApiResult<"currentUser"> | undefined>;
  busy: boolean;
}>();
const emit = defineEmits<{ logout: []; unauthorized: [failure: ApiError] }>();

const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"];
const AVATAR_MAX = 256 * 1024;

const displayName = ref(props.identity?.displayName ?? "");
const avatar = ref<string | null>(props.identity?.avatar ?? null);
const saving = ref(false);
const message = ref("");
const fileInput = ref<HTMLInputElement>();
const connections = ref<ApiResult<"connectedApps">>([]);
const confirmations = ref<ApiResult<"pendingConfirmations">>([]);
const loading = ref(false);
const revokeTarget = ref("");
const deciding = ref("");

watch(
  () => props.identity,
  (next) => {
    if (!next) return;
    displayName.value = next.displayName;
    avatar.value = next.avatar;
  },
);

const initial = computed(() => {
  const name = (displayName.value || props.identity?.displayName || "").trim();
  return name ? Array.from(name)[0]!.toUpperCase() : "·";
});

const scopeText: Record<string, string> = {
  "arg:read": "读取获准访问的文书、版本、任务进度与学情",
  "arg:write":
    "编辑获准文书、创建个人文书，并提交需在 ARG 中确认的邀请、发布、删除与教学设置",
};

function errorText(failure: unknown) {
  if (failure instanceof ApiError) return failure.message;
  return failure instanceof Error ? failure.message : "操作失败，请稍后重试";
}

function chooseAvatar() {
  fileInput.value?.click();
}

async function onAvatarFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  message.value = "";
  if (!AVATAR_TYPES.includes(file.type)) {
    message.value = "头像仅支持 PNG、JPEG 或 WebP 图片";
    return;
  }
  if (file.size > AVATAR_MAX) {
    message.value = "头像不能超过 256 KB";
    return;
  }
  if (file.size === 0) {
    message.value = "头像文件为空";
    return;
  }
  try {
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error ?? new Error("读取失败"));
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(file);
    });
    if (!data.startsWith("data:" + file.type + ";base64,")) {
      message.value = "无法读取头像文件";
      return;
    }
    avatar.value = data;
  } catch {
    message.value = "无法读取头像文件";
  }
}

function removeAvatar() {
  avatar.value = null;
}

async function saveProfile() {
  if (saving.value || props.busy) return;
  const name = displayName.value.trim();
  if (!name) {
    message.value = "请填写显示名称";
    return;
  }
  if (Array.from(name).length > 40) {
    message.value = "显示名称不能超过 40 个字";
    return;
  }
  saving.value = true;
  message.value = "";
  try {
    const body: { displayName?: string; avatar?: string | null } = {};
    if (name !== (props.identity?.displayName ?? "")) body.displayName = name;
    if (avatar.value !== (props.identity?.avatar ?? null))
      body.avatar = avatar.value;
    if (!body.displayName && body.avatar === undefined) {
      message.value = "资料没有变化";
      return;
    }
    const updated = await props.updateProfile(body);
    if (updated) message.value = "已保存个人资料";
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401)
      emit("unauthorized", failure);
    else message.value = errorText(failure);
  } finally {
    saving.value = false;
  }
}

async function loadConnections() {
  try {
    connections.value = await workbenchApi(props.token).connectedApps();
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401)
      emit("unauthorized", failure);
  }
}

async function loadConfirmations() {
  try {
    confirmations.value = await workbenchApi(
      props.token,
    ).pendingConfirmations();
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401)
      emit("unauthorized", failure);
  }
}

async function refresh() {
  if (loading.value) return;
  loading.value = true;
  await Promise.all([loadConnections(), loadConfirmations()]);
  loading.value = false;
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

onMounted(() => {
  void refresh();
});
</script>

<template>
  <section class="panel stack profile-page">
    <header class="profile-head">
      <div class="profile-avatar">
        <img
          v-if="avatar"
          :src="avatar"
          alt="我的头像"
          class="profile-avatar-img"
        />
        <span v-else>{{ initial }}</span>
      </div>
      <div class="profile-head-copy">
        <h1>我的</h1>
        <p class="profile-name">{{ displayName || "微信用户" }}</p>
      </div>
    </header>

    <section class="inset stack" aria-label="个人资料">
      <h2 class="section-title">个人资料</h2>
      <label class="field"
        >显示名称
        <input
          v-model="displayName"
          maxlength="40"
          :disabled="saving || busy"
          placeholder="设置显示名称"
        />
      </label>
      <div class="profile-avatar-actions">
        <button
          type="button"
          class="quiet btn-sm"
          :disabled="saving || busy"
          @click="chooseAvatar"
        >
          <AppIcon name="upload" :size="14" />更换头像
        </button>
        <button
          v-if="avatar"
          type="button"
          class="quiet btn-sm"
          :disabled="saving || busy"
          @click="removeAvatar"
        >
          移除头像
        </button>
        <input
          ref="fileInput"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          @change="onAvatarFile"
        />
      </div>
      <p class="muted small">头像支持 PNG、JPEG、WebP，不超过 256 KB。</p>
      <div class="profile-actions">
        <button
          type="button"
          class="primary btn-sm"
          :disabled="saving || busy"
          @click="saveProfile"
        >
          {{ saving ? "正在保存…" : "保存资料" }}
        </button>
      </div>
    </section>

    <section class="inset stack" aria-label="待确认的操作">
      <div class="section-head">
        <h2 class="section-title">待确认的操作</h2>
        <button
          type="button"
          class="icon-btn has-tip"
          data-tip="刷新待确认操作"
          aria-label="刷新待确认操作"
          title="刷新待确认操作"
          :disabled="loading"
          @click="refresh"
        >
          <AppIcon name="rotate-ccw" :size="15" />
        </button>
      </div>
      <p v-if="!confirmations.length" class="muted small">暂无待确认的操作</p>
      <article
        v-for="item in confirmations"
        :key="item.id"
        class="confirm-card"
      >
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

    <section class="inset stack" aria-label="已连接的应用">
      <div class="section-head">
        <h2 class="section-title">已连接的应用</h2>
      </div>
      <p v-if="!connections.length" class="muted small">暂无已连接的应用</p>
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
    </section>

    <section class="inset stack" aria-label="关于 ARG">
      <h2 class="section-title">关于</h2>
      <p class="muted small">
        ARG · Argument Studio，面向裁判文书说理的法律论证标注、协作与教学工具。
      </p>
      <a
        class="statusbar-beian about-beian"
        href="https://beian.miit.gov.cn/"
        target="_blank"
        rel="noopener noreferrer"
        >苏ICP备2026015844号</a
      >
    </section>

    <section class="inset stack" aria-label="账号">
      <h2 class="section-title">账号</h2>
      <button
        type="button"
        class="quiet"
        :disabled="busy"
        @click="emit('logout')"
      >
        <AppIcon name="log-out" :size="15" />退出登录
      </button>
    </section>

    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>
