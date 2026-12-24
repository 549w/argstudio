<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import type { LocalEntry } from "./library";
import type { Assignment } from "./taskParticipation";

const props = defineProps<{
  token: string;
  documents: LocalEntry[];
  assignments: Assignment[];
  initialDocument?: string;
}>();
const emit = defineEmits<{
  unauthorized: [failure: ApiError];
  created: [];
  consumedPreset: [];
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
  if (preset) selected.value = ["local:" + preset];
  return run(async () => {
    cloud.value = await api.documents();
  });
}

onMounted(() => {
  if (!props.initialDocument) return;
  const key = "local:" + props.initialDocument;
  if (props.documents.some(({ id }) => "local:" + id === key)) {
    void start(props.initialDocument);
    emit("consumedPreset");
  }
});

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
        从本机文书、云端版本或已有分派创建科研任务，再在任务管理中分派与推进。
      </p>
    </div>
    <button v-if="!open" :disabled="busy" @click="start()">创建科研任务</button>
    <form v-else class="inset stack" @submit.prevent="publish">
      <label
        >科研任务名称 <input v-model="title" maxlength="200" required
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
        <p v-if="!options.length && !busy">
          请先在本机导入文书，或选择可读取的云端版本。
        </p>
        <label v-for="option in options" :key="option.key" class="check"
          ><input v-model="selected" type="checkbox" :value="option.key" />{{
            option.name
          }}</label
        >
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
