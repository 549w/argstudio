<script setup lang="ts">
import { vModalFocus } from "./modalFocus";
import { exportName } from "./cloudRules";
import { computed, nextTick, ref, watch } from "vue";
import type { ArgumentDocument } from "@arg/annotation-engine";
import ArgumentCanvas from "./ArgumentCanvas.vue";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import { download } from "./files";
import type { Assignment } from "./taskParticipation";

const props = defineProps<{
  token: string;
  open: boolean;
  assignments: Assignment[];
  taskId?: string | null;
  itemIds?: string[];
}>();
const emit = defineEmits<{ close: []; unauthorized: [failure: ApiError] }>();
type ExportEntry = ApiBody<"requestExport">["entries"][number];
type Selection = {
  kind: "assignment" | "library" | "item";
  id: string;
  version: string;
  decision?: string;
  name: string;
  png: boolean;
};
const documents = ref<ApiResult<"listDocuments">>([]);
const taskItems = ref<ApiResult<"taskProgress">>([]);
const history = ref<{ id: string; created: string }[]>([]);
const source = ref("");
const version = ref("");
const name = ref("");
const includePng = ref(true);
const batch = ref<Selection[]>([]);
const format = ref<"json" | "zip">("zip");
const job = ref("");
const status = ref<ApiResult<"exportStatus">>();
const busy = ref(false);
const message = ref("");
const stage = ref<ArgumentDocument>();
const canvas = ref<InstanceType<typeof ArgumentCanvas>>();
const mib = 1024 * 1024;

function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.readAsDataURL(blob);
  });
}

async function run(
  action: (api: ReturnType<typeof workbenchApi>) => Promise<void>,
) {
  if (busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    await action(workbenchApi(props.token));
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401)
      emit("unauthorized", failure);
    else
      message.value =
        failure instanceof Error ? failure.message : "成果操作失败";
  } finally {
    busy.value = false;
    stage.value = undefined;
  }
}

function taskItemLabel(item: ApiResult<"taskProgress">[number]) {
  const meta = item.metadata ?? {};
  const title = typeof meta.title === "string" ? meta.title.trim() : "";
  if (title) return title;
  const candidate = [meta.cause, meta.caseName, item.kind].find(
    (value) => typeof value === "string" && value.trim(),
  );
  return String(candidate ?? "任务成果");
}
watch(
  () => props.open,
  (open) => {
    if (!open) return;
    void run(async (api) => {
      documents.value = await api.documents();
      taskItems.value = props.taskId ? await api.progress(props.taskId) : [];
      if (props.taskId && props.itemIds?.length) {
        batch.value = [];
        let skipped = 0;
        for (const id of props.itemIds) {
          const row = taskItems.value.find((item) => item.id === id);
          if (!row?.final) {
            skipped += 1;
            continue;
          }
          batch.value.push({
            kind: "item",
            id: row.id,
            version: "",
            decision: row.final,
            name: exportName(taskItemLabel(row)),
            png: false,
          });
        }
        if (batch.value.length)
          message.value = `已加入 ${batch.value.length} 份已定稿成果${
            skipped ? `，${skipped} 份尚未定稿未加入` : ""
          }`;
      }
    });
  },
);

function selectedSource() {
  const [kind, ...parts] = source.value.split(":");
  if (kind === "item") {
    const [id = "", decision = ""] = parts;
    return {
      kind: "item" as const,
      id,
      decision: decision || undefined,
    };
  }
  return {
    kind:
      kind === "assignment" ? ("assignment" as const) : ("library" as const),
    id: parts.join(":"),
  };
}
const isItemSource = computed(() => source.value.startsWith("item:"));

function loadHistory() {
  version.value = "";
  history.value = [];
  return run(async (api) => {
    const { kind, id } = selectedSource();
    if (!id) return;
    if (kind === "item") {
      const row = taskItems.value.find((item) => item.id === id);
      if (!row?.final) {
        message.value = "该文书尚未定稿，不能作为任务最终成果导出。";
        return;
      }
      history.value = [];
      version.value = row.final;
      includePng.value = false;
      name.value = exportName(taskItemLabel(row));
      return;
    }
    if (kind === "assignment") {
      history.value = (await api.assignmentHistory(id)).versions;
      name.value =
        props.assignments.find((item) => item.id === id)?.title ?? "分派成果";
    } else {
      const value = await api.document(id);
      history.value = value.history;
      const title = value.document.metadata.title;
      name.value = typeof title === "string" ? title : "个人文书";
    }
    includePng.value = true;
    name.value = exportName(name.value);
  });
}

function addSelection() {
  const selected = selectedSource();
  const selection = {
    ...selected,
    version: version.value,
    name: name.value.trim(),
    png: selected.kind === "item" ? false : includePng.value,
  };
  if (
    !selection.id ||
    !selection.name ||
    (selection.kind === "item" ? !selection.decision : !selection.version)
  )
    return;
  if (exportName(selection.name) !== selection.name) {
    message.value = "成果名称限 80 个字，仅支持文字、数字、下划线和短横线";
    return;
  }
  message.value = "";
  batch.value.push(selection);
}

async function build(api: ReturnType<typeof workbenchApi>) {
  let failure: unknown;
  try {
    await api.buildExport(job.value);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw error;
    failure = error;
  }
  status.value = await api.exportStatus(job.value);
  if (failure) {
    for (
      let attempt = 0;
      attempt < 3 && status.value.state === "queued";
      attempt++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 700));
      status.value = await api.exportStatus(job.value);
    }
  }
  if (failure && status.value.state === "queued")
    message.value = "构建结果暂未确认。可刷新任务状态，或重试同一个构建任务。";
}

function start() {
  return run(async (api) => {
    if (
      !batch.value.length ||
      (format.value === "json" && batch.value.length !== 1)
    )
      throw new Error("单份 JSON 请选择一项。批量成果请选择 ZIP。");
    const entries: ExportEntry[] = [];
    let pixels = 0;
    for (const item of batch.value) {
      const source =
        item.kind === "item"
          ? {
              item: item.id,
              ...(item.decision ? { decision: item.decision } : {}),
            }
          : item.kind === "assignment"
            ? { assignment: item.id, version: item.version }
            : { library: item.id, version: item.version };
      const entry: ExportEntry = { name: item.name, source };
      if (format.value === "zip" && item.png && item.kind !== "item") {
        const document =
          item.kind === "assignment"
            ? await api.assignmentVersion(item.id, item.version)
            : await api.revision(item.id, item.version);
        stage.value = document;
        await nextTick();
        if (!canvas.value) throw new Error("画布尚未准备好，请重试");
        const png = await canvas.value.saveImage("png");
        const size = new DataView(await png.slice(16, 24).arrayBuffer());
        const width = size.getUint32(0),
          height = size.getUint32(4);
        pixels += width * height;
        if (
          width > 8192 ||
          height > 8192 ||
          pixels > 12_000_000 ||
          4 * Math.ceil(png.size / 3) > 4 * mib
        )
          throw new Error("图片超出容量限制，请减少图示或拆批导出");
        entry.diagram = {
          documentId: document.documentId,
          versionId: document.versionId,
          png: await base64(png),
        };
      }
      entries.push(entry);
    }
    const body = { format: format.value, entries };
    if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 10 * mib)
      throw new Error("成果请求超过 10 MiB，请拆批导出");
    try {
      const requested = await api.createExport(body);
      job.value = requested.id;
      status.value = undefined;
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        documents.value = await api.documents();
        const { kind, id } = selectedSource();
        history.value = !id
          ? []
          : kind === "assignment"
            ? (await api.assignmentHistory(id)).versions
            : (await api.document(id)).history;
        version.value = "";
        message.value =
          "版本或图示已不匹配，已刷新可选版本。请重新选择并渲染图示。";
        return;
      }
      throw failure;
    }
    await build(api);
  });
}

function retrieve() {
  return run(async (api) => {
    if (status.value?.state !== "ready") return;
    const result = await api.downloadExport(job.value);
    const bytes = Uint8Array.from(atob(result.base64), (ch) =>
      ch.charCodeAt(0),
    );
    download(new Blob([bytes]), result.filename);
  });
}

function reimport(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  return run(async (api) => {
    if (file.size > 24 * mib) throw new Error("ZIP 超过 24 MiB，请拆批导入");
    await api.importResults({ zip: await base64(file) });
    documents.value = await api.documents();
    message.value = "已导入为独立文书";
  });
}

function libraryTitle(item: { metadata: Record<string, unknown> }) {
  const title = item.metadata.title;
  return typeof title === "string" && title.trim()
    ? title.trim()
    : "未命名文书";
}

function historyLabel(item: { created: string }, index: number) {
  return `版本 ${index + 1} · ${new Date(item.created).toLocaleString()}`;
}
</script>

<template>
  <div v-if="open" class="dialog-backdrop" @click.self="!busy && emit('close')">
    <section
      class="dialog dialog-wide stack"
      role="dialog"
      v-modal-focus="() => !busy && emit('close')"
      aria-modal="true"
      aria-label="成果导出"
    >
      <header class="dialog-head">
        <h2>成果导出</h2>
        <button
          class="icon-btn"
          aria-label="关闭"
          title="关闭"
          :disabled="busy"
          @click="emit('close')"
        >
          <AppIcon name="x" :size="16" />
        </button>
      </header>
      <label
        >成果来源
        <select v-model="source" :disabled="busy" @change="loadHistory">
          <option value="">选择一份文书</option>
          <optgroup label="任务分派">
            <option
              v-for="item in assignments"
              :key="item.id"
              :value="'assignment:' + item.id"
            >
              {{ item.title
              }}<template v-if="item.creator"> · {{ item.creator }}</template>
            </option>
          </optgroup>
          <optgroup v-if="taskItems.length" label="任务最终成果">
            <option
              v-for="item in taskItems"
              :key="'item:' + item.id"
              :value="'item:' + item.id + ':' + (item.final ?? '')"
              :disabled="!item.final"
            >
              {{ taskItemLabel(item) }}{{ item.final ? "" : "（未定稿）" }}
            </option>
          </optgroup>
          <optgroup label="我的文书">
            <option
              v-for="item in documents"
              :key="item.id"
              :value="'library:' + item.id"
            >
              {{ libraryTitle(item) }}
            </option>
          </optgroup>
        </select>
      </label>
      <label
        >固定版本
        <select
          v-model="version"
          :disabled="busy || !history.length || isItemSource"
        >
          <option v-if="!isItemSource" value="">选择一个版本</option>
          <option v-if="isItemSource && version" :value="version">
            当前定稿
          </option>
          <option
            v-for="(item, index) in history"
            :key="item.id"
            :value="item.id"
          >
            {{ historyLabel(item, index) }}
          </option>
        </select>
      </label>
      <label>成果名称 <input v-model="name" :disabled="busy" /></label>
      <label
        ><input
          v-model="includePng"
          type="checkbox"
          :disabled="busy || isItemSource"
        />
        ZIP 附所选版本的 PNG</label
      >
      <button
        :disabled="busy || !name.trim() || (isItemSource ? !version : !version)"
        @click="addSelection"
      >
        加入导出列表
      </button>
      <ul v-if="batch.length">
        <li v-for="(item, index) in batch" :key="index">
          {{ item.name }}
          <button :disabled="busy" @click="batch.splice(index, 1)">移除</button>
        </li>
      </ul>
      <label
        >格式
        <select v-model="format" :disabled="busy">
          <option value="zip">ZIP</option>
          <option value="json">单份 JSON</option>
        </select></label
      >
      <button class="primary" :disabled="busy || !batch.length" @click="start">
        创建并构建成果
      </button>
      <div v-if="job">
        <p v-if="status?.state === 'ready'">成果已就绪</p>
        <p v-else-if="status?.state === 'failed'">
          {{
            status.retryable
              ? "构建服务暂不可用，服务恢复后可重试原任务。"
              : "构建失败，请重新渲染图示或拆批后另建任务。"
          }}
        </p>
        <p v-else>等待构建状态 · {{ status?.progress ?? 0 }}%</p>
        <button
          :disabled="busy"
          @click="
            run(async (api) => {
              status = await api.exportStatus(job);
            })
          "
        >
          刷新状态
        </button>
        <button
          v-if="status?.retryable || status?.state === 'queued'"
          :disabled="busy"
          @click="run(build)"
        >
          重试原构建
        </button>
        <button
          v-if="status?.state === 'ready'"
          :disabled="busy"
          @click="retrieve"
        >
          下载成果
        </button>
      </div>
      <label
        >导入成果 ZIP
        <input type="file" accept=".zip" :disabled="busy" @change="reimport"
      /></label>
      <p v-if="message" role="status">{{ message }}</p>
      <button :disabled="busy" @click="emit('close')">关闭</button>
    </section>
    <div
      v-if="stage"
      aria-hidden="true"
      inert
      style="
        position: fixed;
        left: -10000px;
        top: 0;
        width: 1024px;
        height: 768px;
      "
    >
      <ArgumentCanvas
        ref="canvas"
        :key="stage.versionId"
        :doc="stage"
        :selected="null"
      />
    </div>
  </div>
</template>
