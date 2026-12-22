<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import qrcode from "qrcode-generator";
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
const request = ref<{ code: string; expiresAt: string; image: string }>();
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

function cancel() {
  const previous = clear();
  if (previous) void api.cancelDeviceLogin(previous).catch(() => {});
  message.value = "本次登录已取消。";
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
    const code = qrcode(0, "M");
    code.addData(value.requestId);
    code.make();
    request.value = {
      code: value.code,
      expiresAt: value.expiresAt,
      image: code.createDataURL(5),
    };
    later(current);
  } catch (error) {
    if (current !== generation) return;
    const previous = clear();
    if (previous) void api.cancelDeviceLogin(previous).catch(() => {});
    message.value =
      error instanceof ApiError && error.status === 503
        ? "电脑端微信登录暂不可用。你仍可导入和编辑本机文书。"
        : "无法发起微信登录，请稍后重试。";
  } finally {
    starting.value = false;
  }
}

onBeforeUnmount(() => {
  const previous = clear();
  if (previous) void api.cancelDeviceLogin(previous).catch(() => {});
});
</script>

<template>
  <div class="stack">
    <p>用 ARG 微信小程序扫描，核对设备和六位数字后确认。</p>
    <div v-if="request" class="stack">
      <img
        :src="request.image"
        width="180"
        height="180"
        alt="电脑登录请求二维码"
      />
      <strong>核对码 {{ request.code }}</strong>
      <small
        >{{ client === "electron" ? "Electron 桌面" : "Web 浏览器" }} ·
        {{ new Date(request.expiresAt).toLocaleTimeString() }} 到期</small
      >
      <button @click="cancel">取消本次登录</button>
    </div>
    <button v-else class="primary" :disabled="starting || busy" @click="start">
      {{ starting ? "发起中…" : busy ? "正在连接…" : "发起微信确认" }}
    </button>
    <p v-if="message" role="status">{{ message }}</p>
  </div>
</template>
