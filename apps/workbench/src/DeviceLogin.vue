<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";

type Session = Extract<
  ApiResult<"pollDeviceLogin">,
  { status: "approved" }
>["session"];
const props = defineProps<{
  client: ApiBody<"startDeviceLogin">["client"];
  busy: boolean;
  connect: (session: Session) => Promise<boolean>;
}>();
const api = workbenchApi("");
const request = ref<{ expiresAt: string; image: string }>();
const starting = ref(false);
const message = ref("");
let credentials: ApiBody<"pollDeviceLogin"> | undefined;
let generation = 0;
let timer: number | undefined;

function clear() {
  window.clearTimeout(timer);
  const previous = credentials;
  credentials = undefined;
  request.value = undefined;
  generation++;
  return previous;
}

function later(current: number) {
  timer = window.setTimeout(() => void poll(current), 1250);
}

async function poll(current: number) {
  if (!credentials || current !== generation) return;
  if (request.value && Date.now() >= Date.parse(request.value.expiresAt)) {
    clear();
    message.value = "登录请求已到期，请重新发起。";
    return;
  }
  try {
    const result = await api.pollDeviceLogin(credentials);
    if (current !== generation) {
      if (result.status === "approved")
        void workbenchApi(result.session.token)
          .logout()
          .catch(() => {});
      return;
    }
    if (result.status === "pending") {
      later(current);
      return;
    }
    clear();
    if (!(await props.connect(result.session))) {
      void workbenchApi(result.session.token)
        .logout()
        .catch(() => {});
      message.value = "本次会话未完成，请重新发起。";
    }
  } catch (error) {
    if (current !== generation) return;
    clear();
    message.value =
      error instanceof ApiError && error.status === 410
        ? "登录请求已结束，可能已拒绝、到期或领取。请重新发起。"
        : error instanceof ApiError && error.status === 503
          ? "电脑端微信登录暂不可用。"
          : "登录结果未确认，请重新发起。";
  }
}

async function start() {
  if (starting.value || credentials) return;
  const current = ++generation;
  starting.value = true;
  message.value = "";
  try {
    const value = await api.startDeviceLogin(props.client);
    const proof = { requestId: value.requestId, pollToken: value.pollToken };
    if (current !== generation) {
      void api.cancelDeviceLogin(proof).catch(() => {});
      return;
    }
    credentials = proof;
    if (!value.qrImage.startsWith("data:image/")) {
      clear();
      void api.cancelDeviceLogin(proof).catch(() => {});
      message.value = "登录小程序码生成失败，请重新发起。";
      return;
    }
    request.value = {
      expiresAt: value.expiresAt,
      image: value.qrImage,
    };
    later(current);
  } catch (error) {
    if (current !== generation) return;
    const previous = clear();
    if (previous) void api.cancelDeviceLogin(previous).catch(() => {});
    message.value =
      error instanceof ApiError && error.status === 503
        ? "电脑端微信登录暂不可用，请稍后重试。"
        : "无法发起微信登录，请稍后重试。";
  } finally {
    starting.value = false;
  }
}

onMounted(start);
onBeforeUnmount(() => {
  const previous = clear();
  if (previous) void api.cancelDeviceLogin(previous).catch(() => {});
});
</script>

<template>
  <div class="stack login-center">
    <div v-if="request" class="stack login-center">
      <img
        :src="request.image"
        width="218"
        height="218"
        alt="ARG 登录小程序码"
      />
    </div>
    <button v-else class="primary" :disabled="starting || busy" @click="start">
      {{ starting ? "发起中…" : busy ? "正在连接…" : "发起微信确认" }}
    </button>
    <p v-if="message" role="status">{{ message }}</p>
  </div>
</template>
