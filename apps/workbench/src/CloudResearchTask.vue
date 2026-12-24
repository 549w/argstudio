<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import { readFile, textDocument } from "./files";
import type { LocalEntry } from "./library";
import type { Assignment } from "./taskParticipation";

const props = defineProps<{
  token: string;
  documents: LocalEntry[];
  assignments: Assignment[];
  initialDocument?: string;
  startOpen?: boolean;
}>();
const emit = defineEmits<{
  unauthorized: [failure: ApiError];
  created: [];
  consumedPreset: [];
  opened: [];
  addDocuments: [entries: { title: string; document: ArgumentDocument }[]];
}>();
const api = workbenchApi(props.token);
type Material = ApiBody<"publishTask">["materials"][number];
const cloud = ref<ApiResult<"listDocuments">>([]);
const options = computed(() => [
  ...props.documents.map(({ id, title, document }) => ({
    key: "local:" + id,
    name: `${title} · 本机`,
    from: { document },
  })),
  ...cloud.value.map(({ id, metadata, head }) => ({
    key: "cloud:" + id,
    name: `${metadata.title || id} · 云端 ${head}`,
    from: { library: id, version: head },
  })),
  ...props.assignments.map(({ id, title, versionId }) => ({
    key: "assigned:" + id,
    name: `${title} · 分派 ${id} · ${versionId}`,
    from: { assignment: id, version: versionId },
  })),
]);
const selected = ref<string[]>([]);
const title = ref("");
const owner = ref("");
const workflow = ref(true);
const open = ref(false);
const busy = ref(false);
const notice = ref("");
const unknown = ref(false);
const cloudIssue = ref("");
const taskFileInput = ref<HTMLInputElement>();
const importingFiles = ref(false);
const pasteOpen = ref(false);
const pasteTitle = ref("");
const pasteText = ref("");

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try {
    await action();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401)
      emit("unauthorized", error);
    else
      notice.value =
        error instanceof Error ? error.message : "暂时无法完成任务操作";
  } finally {
    busy.value = false;
  }
}

function start(preset?: string) {
  open.value = true;
  cloudIssue.value = "";
  if (preset) selected.value = ["local:" + preset];
  return run(async () => {
    try {
      cloud.value = await api.documents();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) throw error;
      cloud.value = [];
      cloudIssue.value = "云端文书暂不可读取，当前显示本机与分派文书。";
    }
  });
}

function applyPreset(preset: string) {
  const key = "local:" + preset;
  if (!props.documents.some(({ id }) => "local:" + id === key)) return;
  if (!open.value) void start(preset);
  else if (!selected.value.includes(key))
    selected.value = [...selected.value, key];
  emit("consumedPreset");
}

watch(
  () => props.startOpen,
  (requested) => {
    if (!requested) return;
    if (!open.value) void start();
    emit("opened");
  },
  { immediate: true },
);

onMounted(() => {
  if (props.initialDocument) applyPreset(props.initialDocument);
});

async function importTaskFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (!files.length) return;
  importingFiles.value = true;
  notice.value = "";
  const added: { title: string; document: ArgumentDocument }[] = [];
  const failures: string[] = [];
  for (const file of files) {
    try {
      added.push(...(await readFile(file)));
    } catch (failure) {
      failures.push(
        `${file.name}：${failure instanceof Error ? failure.message : "导入失败"}`,
      );
    }
  }
  if (added.length) {
    emit("addDocuments", added);
    const keys = added.map(({ document }) => "local:" + document.documentId);
    selected.value = [...new Set([...selected.value, ...keys])];
  }
  notice.value = [
    added.length ? `已导入 ${added.length} 份文书并加入素材` : "",
    ...failures,
  ]
    .filter(Boolean)
    .join(" · ");
  importingFiles.value = false;
}

function addPastedMaterial() {
  try {
    const document = textDocument(pasteText.value);
    const entry = {
      title: pasteTitle.value.trim() || "未命名文书",
      document,
    };
    emit("addDocuments", [entry]);
    const key = "local:" + document.documentId;
    if (!selected.value.includes(key))
      selected.value = [...selected.value, key];
    pasteTitle.value = "";
    pasteText.value = "";
    pasteOpen.value = false;
    notice.value = "已创建文书并加入任务素材";
  } catch (failure) {
    notice.value = failure instanceof Error ? failure.message : "无法创建文书";
  }
}

function publish() {
  return run(async () => {
    if (unknown.value) return;
    const materials: Material[] = selected.value.map((key) => {
      const option = options.value.find((entry) => entry.key === key);
      if (!option) throw new Error("选中的素材已无法读取，请重新选择。");
      return { from: option.from };
    });
    let task: ApiResult<"publishTask">;
    try {
      task = await api.publishTask({
        title: title.value.trim(),
        materials,
        workflow: workflow.value,
        ...(owner.value.trim() ? { onBehalfOf: owner.value.trim() } : {}),
      });
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408
      )
        throw error;
      unknown.value = true;
      emit("created");
      notice.value = "创建结果未确认。请先从任务列表核对，再决定是否继续。";
      return;
    }
    open.value = false;
    selected.value = [];
    title.value = owner.value = "";
    emit("created");
    notice.value = `已创建任务 ${task.id} · ${task.items.length} 份文书，可在任务管理中分派。`;
  });
}
</script>

<template>
  <section class="panel stack">
    <div>
      <h2>科研任务</h2>
      <p class="panel-desc">
        从本机文书、云端版本或已有任务成果创建科研任务，再在任务管理中分派与推进。
      </p>
    </div>
    <button v-if="!open" :disabled="busy" @click="start()">创建科研任务</button>
    <form v-else class="inset stack" @submit.prevent="publish">
      <p class="muted small task-relation-note">
        文书是编辑对象；任务是组织若干文书、人员、分派与进度的协作单元。创建任务会固定所选文书的版本副本，不自动改写或并入个人文书。
      </p>
      <label
        >科研任务名称
        <input
          v-model="title"
          maxlength="200"
          placeholder="例如：劳务合同案练习"
          required
      /></label>
      <label>代哪位创建者办理（可选） <input v-model="owner" /></label>
      <label class="check"
        ><input
          v-model="workflow"
          type="checkbox"
        />使用切割、标注与裁定阶段</label
      >
      <fieldset>
        <legend>文书素材（可多选）</legend>
        <div class="compact-actions material-actions">
          <button
            type="button"
            class="quiet btn-sm"
            :disabled="busy || importingFiles"
            @click="taskFileInput?.click()"
          >
            <AppIcon name="upload" :size="14" />
            {{ importingFiles ? "正在导入…" : "导入本地文件" }}
          </button>
          <button
            type="button"
            class="quiet btn-sm"
            :disabled="busy"
            @click="pasteOpen = !pasteOpen"
          >
            <AppIcon name="file-text" :size="14" />粘贴原文新建
          </button>
        </div>
        <input
          ref="taskFileInput"
          type="file"
          accept=".pdf,.docx,.txt,.json,.zip"
          multiple
          hidden
          @change="importTaskFiles"
        />
        <div v-if="pasteOpen" class="inset stack task-material-paste">
          <p class="muted small">
            新文书会保存到“我的文书”并绑定内置规范，同时加入本任务素材。
          </p>
          <label
            >文书名称<input
              v-model="pasteTitle"
              maxlength="200"
              placeholder="文书标题"
          /></label>
          <label
            >裁判文书原文<textarea v-model="pasteText" rows="4" required />
          </label>
          <div class="compact-actions">
            <button
              type="button"
              class="primary btn-sm"
              :disabled="!pasteText.trim()"
              @click="addPastedMaterial"
            >
              创建并加入素材
            </button>
            <button
              type="button"
              class="quiet btn-sm"
              @click="pasteOpen = false"
            >
              取消
            </button>
          </div>
        </div>
        <p v-if="cloudIssue" class="muted small">{{ cloudIssue }}</p>
        <p v-if="!options.length && !busy">
          请先导入本地文书、新建文书，或选择可读取的云端版本与任务成果。
        </p>
        <label
          v-for="option in options"
          :key="option.key"
          class="check material-option"
          ><input v-model="selected" type="checkbox" :value="option.key" />{{
            option.name
          }}</label
        >
        <p v-if="selected.length" class="muted small">
          已选 {{ selected.length }} 份文书作为任务素材。
        </p>
      </fieldset>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="open = false">
          关闭创建表单
        </button>
        <button
          v-if="unknown"
          type="button"
          :disabled="busy"
          @click="unknown = false"
        >
          已核对任务列表
        </button>
        <button
          class="primary"
          :disabled="busy || unknown || !selected.length || !title.trim()"
        >
          确认创建科研任务
        </button>
      </div>
    </form>
    <p v-if="notice" role="status">{{ notice }}</p>
  </section>
</template>
