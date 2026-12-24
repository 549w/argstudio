<script setup lang="ts">
import { ref } from "vue";
import { ApiError, workbenchApi, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import { localCopy, type LocalEntry } from "./library";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { useCloudWrite } from "./cloudWrite";

const props = defineProps<{
  token: string;
  owner: string;
  documents: LocalEntry[];
}>();
const emit = defineEmits<{
  unauthorized: [failure: ApiError];
  openCopy: [title: string, document: ArgumentDocument];
}>();
const api = workbenchApi(props.token);
const rows = ref<ApiResult<"listDocuments">>();
const selection = ref("");
const busy = ref(false);
const message = ref("");
const write = useCloudWrite();
const { status, needsRead, uncertain } = write;

async function run(action: () => Promise<unknown>) {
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
        rows.value = undefined;
      message.value =
        error instanceof Error ? error.message : "云端文书操作失败";
    }
  } finally {
    busy.value = false;
  }
}

async function load() {
  rows.value = undefined;
  rows.value = await api.documents();
}

type UploadOperation = { operationId: string; signature: string };

function operationKey(id: string) {
  return `arg.upload-op.${JSON.stringify([props.owner, id])}`;
}

function uploadOperation(entry: LocalEntry) {
  const key = operationKey(entry.id);
  const signature = `${entry.document.versionId}\u0000${entry.title}`;
  try {
    const saved = JSON.parse(
      localStorage.getItem(key) ?? "null",
    ) as UploadOperation | null;
    if (saved?.operationId && saved.signature === signature)
      return saved.operationId;
  } catch {
    // Regenerate an unusable local entry below.
  }
  const operationId = crypto.randomUUID();
  localStorage.setItem(key, JSON.stringify({ operationId, signature }));
  return operationId;
}

function forgetOperation(id: string) {
  localStorage.removeItem(operationKey(id));
}

function upload() {
  return run(async () => {
    if (needsRead.value || uncertain.value) return;
    const entry = props.documents.find(({ id }) => id === selection.value);
    if (!entry) return;
    const document = {
      ...entry.document,
      metadata: { ...entry.document.metadata, title: entry.title },
    };
    const operationId = uploadOperation(entry);
    const uploaded = await write.send(
      () => api.createDocument({ operationId, document }),
      (result) => `已创建独立云端副本 ${result.documentId}`,
      "上传",
      "云端文书状态已变化，请刷新核对",
    );
    if (uploaded) selection.value = "";
    if (uploaded || !uncertain.value) forgetOperation(entry.id);
    await write.read(load);
  });
}

function cloudOrigin(origin: unknown) {
  if (!origin || typeof origin !== "object") return "";
  const item = origin as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof item.task === "string") parts.push(`来源任务 ${item.task}`);
  if (typeof item.assignment === "string")
    parts.push(`分派 ${item.assignment}`);
  if (typeof item.inviter === "string") parts.push(`分派者 ${item.inviter}`);
  return parts.join(" · ");
}

function openCopy(id: string) {
  return run(async () => {
    const { document } = await api.document(id);
    if (document.documentId !== id) throw new Error("无法确认取得的云端文书。");
    emit(
      "openCopy",
      (document.metadata.title || id) + "（云端副本）",
      localCopy(document),
    );
  });
}
</script>

<template>
  <section class="panel stack">
    <div>
      <h2>个人云端文书</h2>
      <p class="panel-desc">
        上传本机文书为独立云端副本，或读取个人云端文书另存为本机副本。
      </p>
    </div>
    <button class="quiet" :disabled="busy" @click="run(() => write.read(load))">
      <AppIcon name="rotate-ccw" :size="14" />读取个人云端文书
    </button>
    <form v-if="documents.length" class="inset stack" @submit.prevent="upload">
      <label
        >选择本机文书
        <select v-model="selection" :disabled="busy || needsRead || uncertain">
          <option value="">请选择</option>
          <option v-for="entry in documents" :key="entry.id" :value="entry.id">
            {{ entry.title }}
          </option>
        </select>
      </label>
      <p>上传将在 {{ owner }} 的个人云端文书中创建独立副本。</p>
      <button :disabled="busy || !selection || needsRead || uncertain">
        上传所选文书
      </button>
    </form>
    <p v-if="rows && !rows.length">当前账号没有个人云端文书。</p>
    <ul v-else-if="rows" class="cloud-list">
      <li v-for="row in rows" :key="row.id" class="cloud-row">
        <div class="cloud-main">
          <strong>{{ row.metadata.title || row.id }}</strong>
          <small>标识 {{ row.id }} · 版本 {{ row.head }}</small>
          <small v-if="cloudOrigin(row.origin)">{{
            cloudOrigin(row.origin)
          }}</small>
        </div>
        <button :disabled="busy" @click="openCopy(row.id)">
          另存为本机副本
        </button>
      </li>
    </ul>
    <p v-if="status" role="status">{{ status }}</p>
    <button
      v-if="uncertain && !needsRead"
      :disabled="busy"
      @click="write.reset()"
    >
      已核对云端文书列表
    </button>
    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>
