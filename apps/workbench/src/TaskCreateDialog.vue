<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  notationVersionLabel,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import { ApiError, workbenchApi, type ApiBody } from "./api";
import AppIcon from "./AppIcon.vue";
import { readFile, textDocument } from "./files";
import type { LocalEntry } from "./library";

const props = defineProps<{
  token: string;
  documents: LocalEntry[];
  createDocument: (
    title: string,
    document: ArgumentDocument,
  ) => Promise<LocalEntry>;
  preset?: {
    type?: "research" | "teaching";
    title?: string;
    learner?: string;
    material?: string;
    answer?: string;
  } | null;
}>();
const emit = defineEmits<{
  close: [];
  created: [
    task: Awaited<ReturnType<ReturnType<typeof workbenchApi>["publishTask"]>>,
  ];
  refreshed: [];
  unauthorized: [failure: ApiError];
  documentsChanged: [];
}>();
const api = workbenchApi(props.token);
const type = ref<"research" | "teaching">(props.preset?.type ?? "research");
const title = ref(props.preset?.title ?? "");
const selected = ref<string[]>(
  props.preset?.material ? [props.preset.material] : [],
);
const workflow = ref(false);
const questionId = ref(props.preset?.material ?? "");
const answerId = ref(props.preset?.answer ?? "");
const learners = ref(props.preset?.learner ?? "");
const policy = ref<ApiBody<"configureLesson">>({
  mode: "practice",
  feedback: "submitted",
  grading: "rules",
  studentAI: false,
  record: true,
});
const busy = ref(false);
const notice = ref("");
const unknown = ref(false);
const importing = ref(false);
const pasteOpen = ref(false);
const pasteTitle = ref("");
const pasteText = ref("");
const fileInput = ref<HTMLInputElement>();

watch(
  () => props.preset,
  (preset) => {
    if (!preset) return;
    if (preset.type) type.value = preset.type;
    if (preset.title !== undefined) title.value = preset.title;
    if (preset.learner !== undefined) learners.value = preset.learner;
    if (preset.material) {
      questionId.value = preset.material;
      if (!selected.value.includes(preset.material))
        selected.value = [...selected.value, preset.material];
    }
    if (preset.answer) answerId.value = preset.answer;
  },
  { immediate: true },
);

const question = computed(() =>
  props.documents.find(({ id }) => id === questionId.value),
);
const answerOptions = computed(() => {
  const source = question.value;
  if (!source) return props.documents;
  return props.documents.filter(
    (entry) =>
      entry.document.source.text === source.document.source.text &&
      JSON.stringify(entry.document.notation) ===
        JSON.stringify(source.document.notation),
  );
});
watch(question, () => {
  if (
    answerId.value &&
    !answerOptions.value.some(({ id }) => id === answerId.value)
  )
    answerId.value = "";
});

function documentLine(entry: LocalEntry) {
  return `规范 ${notationVersionLabel(entry.document.notation.version)} · ${entry.document.annotations.length} 命题 · ${entry.document.relations.length} 关系`;
}

async function addCreated(entry: LocalEntry) {
  emit("documentsChanged");
  if (type.value === "teaching") {
    if (!questionId.value) questionId.value = entry.id;
    else if (!answerId.value) answerId.value = entry.id;
  } else if (!selected.value.includes(entry.id)) {
    selected.value = [...selected.value, entry.id];
  }
}

async function importFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (!files.length) return;
  importing.value = true;
  notice.value = "";
  const failures: string[] = [];
  let count = 0;
  for (const file of files) {
    try {
      const entries = await readFile(file);
      for (const entry of entries) {
        const created = await props.createDocument(entry.title, entry.document);
        await addCreated(created);
        count += 1;
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        importing.value = false;
        emit("unauthorized", failure);
        return;
      }
      failures.push(
        `${file.name}：${failure instanceof Error ? failure.message : "导入失败"}`,
      );
    }
  }
  importing.value = false;
  notice.value = [count ? `已导入 ${count} 份文书并加入素材` : "", ...failures]
    .filter(Boolean)
    .join(" · ");
}

async function addPasted() {
  try {
    const document = textDocument(pasteText.value);
    const created = await props.createDocument(
      pasteTitle.value.trim() || "未命名文书",
      document,
    );
    await addCreated(created);
    pasteTitle.value = "";
    pasteText.value = "";
    pasteOpen.value = false;
    notice.value = "已创建文书并加入素材";
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401) {
      emit("unauthorized", failure);
      return;
    }
    notice.value = failure instanceof Error ? failure.message : "无法创建文书";
  }
}

function publish() {
  if (busy.value || unknown.value) return;
  void (async () => {
    busy.value = true;
    notice.value = "";
    try {
      let body: ApiBody<"publishTask">;
      if (type.value === "teaching") {
        const questionEntry = question.value;
        const answerEntry = props.documents.find(
          ({ id }) => id === answerId.value,
        );
        if (!questionEntry?.cloud || !answerEntry?.cloud)
          throw new Error("请选择有效的题面与参考答案");
        const actors = [
          ...new Set(learners.value.split(/[,，\s]+/u).filter(Boolean)),
        ];
        body = {
          title: title.value.trim(),
          teaching: { ...policy.value },
          materials: [
            {
              from: {
                library: questionEntry.cloud.id,
                version: questionEntry.cloud.head,
              },
              answer: {
                library: answerEntry.cloud.id,
                version: answerEntry.cloud.head,
              },
            },
          ],
          ...(actors.length
            ? {
                targets: actors.map((actor) => ({
                  actor,
                  duty: "student" as const,
                })),
              }
            : {}),
        };
      } else {
        const entries = selected.value
          .map((id) => props.documents.find((entry) => entry.id === id))
          .filter((entry): entry is LocalEntry => Boolean(entry));
        if (!entries.length) throw new Error("请至少选择一份文书作为任务素材");
        if (entries.some((entry) => !entry.cloud))
          throw new Error("所选文书尚未保存在云端");
        body = {
          title: title.value.trim(),
          workflow: workflow.value,
          materials: entries.map((entry) => ({
            from: {
              library: entry.cloud!.id,
              version: entry.cloud!.head,
            },
          })),
        };
      }
      let task;
      try {
        task = await api.publishTask(body);
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 401) {
          emit("unauthorized", failure);
          return;
        }
        if (
          failure instanceof ApiError &&
          failure.status >= 400 &&
          failure.status < 500 &&
          failure.status !== 408
        ) {
          notice.value = failure.message;
          return;
        }
        unknown.value = true;
        emit("refreshed");
        notice.value =
          "创建结果未确认。请先刷新任务列表核对，再决定是否继续创建。";
        return;
      }
      emit("created", task);
    } catch (failure) {
      notice.value =
        failure instanceof Error ? failure.message : "暂时无法创建任务";
    } finally {
      busy.value = false;
    }
  })();
}
</script>

<template>
  <div class="dialog-backdrop" @click.self="!busy && emit('close')">
    <section
      class="dialog dialog-wide stack task-create-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="新建任务"
    >
      <header class="dialog-head">
        <div>
          <h2>新建任务</h2>
          <p class="muted small">
            任务基于至少一份云端文书创建，所选文书会为任务生成独立副本。
          </p>
        </div>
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
      <form class="stack" @submit.prevent="publish">
        <fieldset class="task-type-picker">
          <legend>任务类型</legend>
          <label class="check"
            ><input
              v-model="type"
              type="radio"
              value="research"
            />科研任务</label
          >
          <label class="check"
            ><input
              v-model="type"
              type="radio"
              value="teaching"
            />教学任务</label
          >
        </fieldset>
        <label class="field"
          >任务名称
          <input
            v-model="title"
            maxlength="200"
            placeholder="例如：劳务合同案练习"
            required
            :disabled="busy"
          />
        </label>
        <template v-if="type === 'research'">
          <label class="check"
            ><input
              v-model="workflow"
              type="checkbox"
              :disabled="busy"
            />使用切割、标注与裁定阶段</label
          >
          <fieldset class="task-materials">
            <legend>文书素材（可多选）</legend>
            <div class="compact-actions material-actions">
              <button
                type="button"
                class="quiet btn-sm"
                :disabled="busy || importing"
                @click="fileInput?.click()"
              >
                <AppIcon name="upload" :size="14" />
                {{ importing ? "正在导入…" : "导入本地文件" }}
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
              ref="fileInput"
              type="file"
              accept=".pdf,.docx,.txt,.json,.zip"
              multiple
              hidden
              @change="importFiles"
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
                  :disabled="!pasteText.trim() || busy"
                  @click="addPasted"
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
            <p v-if="!documents.length && !busy" class="muted small">
              请先导入本地文件或粘贴原文，也可以先在“我的文书”中创建文书。
            </p>
            <label
              v-for="entry in documents"
              :key="entry.id"
              class="check material-option"
              ><input
                v-model="selected"
                type="checkbox"
                :value="entry.id"
                :disabled="busy"
              />{{ entry.title }}
              <small class="muted">{{ documentLine(entry) }}</small></label
            >
            <p v-if="selected.length" class="muted small">
              已选 {{ selected.length }} 份文书作为任务素材。
            </p>
          </fieldset>
        </template>
        <template v-else>
          <div class="task-teaching-grid">
            <label
              >教学方式
              <select v-model="policy.mode" :disabled="busy">
                <option value="practice">练习</option>
                <option value="demo">示范</option>
              </select></label
            >
            <label
              >反馈时机
              <select v-model="policy.feedback" :disabled="busy">
                <option value="live">实时</option>
                <option value="submitted">提交后</option>
                <option value="manual">教师手动发布</option>
              </select></label
            >
            <label
              >批改方式
              <select v-model="policy.grading" :disabled="busy">
                <option value="rules">规则</option>
                <option value="ai">AI</option>
              </select></label
            >
          </div>
          <label class="check"
            ><input
              v-model="policy.studentAI"
              type="checkbox"
              :disabled="busy"
            />允许学生使用 AI 辅助</label
          >
          <label class="check"
            ><input
              v-model="policy.record"
              type="checkbox"
              :disabled="busy"
            />允许记录编辑操作供教师回放</label
          >
          <div class="compact-actions material-actions">
            <button
              type="button"
              class="quiet btn-sm"
              :disabled="busy || importing"
              @click="fileInput?.click()"
            >
              <AppIcon name="upload" :size="14" />
              {{ importing ? "正在导入…" : "导入本地文件" }}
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
            ref="fileInput"
            type="file"
            accept=".pdf,.docx,.txt,.json,.zip"
            multiple
            hidden
            @change="importFiles"
          />
          <div v-if="pasteOpen" class="inset stack task-material-paste">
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
                :disabled="!pasteText.trim() || busy"
                @click="addPasted"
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
          <label class="field"
            >练习题面
            <select v-model="questionId" :disabled="busy" required>
              <option value="">选择文书</option>
              <option
                v-for="entry in documents"
                :key="entry.id"
                :value="entry.id"
              >
                {{ entry.title }}
              </option>
            </select>
          </label>
          <label class="field"
            >参考答案
            <select v-model="answerId" :disabled="busy || !questionId" required>
              <option value="">选择文书</option>
              <option
                v-for="entry in answerOptions"
                :key="entry.id"
                :value="entry.id"
              >
                {{ entry.title }}
              </option>
            </select>
          </label>
          <p class="muted small">
            参考答案需与题面使用同一原文与规范版本；可从已有标注文书中选择。
          </p>
          <label class="field"
            >定向学生账号（可选，多个用逗号分隔）
            <input v-model="learners" :disabled="busy" />
          </label>
        </template>
        <p v-if="unknown" class="muted small">
          如果尚未在任务列表中看到新任务，可刷新列表核对后再尝试。
        </p>
        <div class="dialog-actions">
          <button
            v-if="unknown"
            type="button"
            :disabled="busy"
            @click="unknown = false"
          >
            已核对任务列表
          </button>
          <span class="detail-actions-spacer"></span>
          <button type="button" :disabled="busy" @click="emit('close')">
            取消
          </button>
          <button
            class="primary"
            :disabled="
              busy ||
              unknown ||
              !title.trim() ||
              (type === 'research'
                ? !selected.length
                : !questionId || !answerId)
            "
          >
            {{ busy ? "正在创建…" : "创建任务" }}
          </button>
        </div>
      </form>
      <p v-if="notice" role="status" class="task-create-notice">{{ notice }}</p>
    </section>
  </div>
</template>
