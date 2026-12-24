<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { diagnose, type ArgumentDocument } from "@arg/annotation-engine";
import type { LocalEntry } from "./library";
import { cutAgreement } from "@arg/domain";
import { agreementText } from "./cloudRules";
import { compareVersions } from "./review";
import { readFile } from "./files";
import { localCopy } from "./library";
import AppIcon from "./AppIcon.vue";
import ReplayPanel from "./ReplayPanel.vue";
import TaskRoster from "./TaskRoster.vue";

type Attempt = {
  title: string;
  name: string;
  document: ArgumentDocument;
  time: string;
};
type LocalTask = {
  id: string;
  title: string;
  sources: {
    id: string;
    title: string;
    doc: ArgumentDocument;
    fromTask?: string;
  }[];
  participants: string;
  reviewer: string;
  deadline: string;
  closed: boolean;
  stages: boolean;
  teaching: boolean;
  feedback: "live" | "after" | "manual";
  grading: "rule" | "ai";
  aiAllowed: boolean;
  recording: boolean;
  published: boolean;
  answerSource?: string;
  exerciseIds?: string[];
  grades?: {
    answer: string;
    attempt: string;
    exercise: string;
    time: string;
    result: ReturnType<typeof compareVersions>;
  }[];
  reason: string;
  attempts: Attempt[];
  decisions: {
    kind: string;
    name: string;
    version: string;
    time: string;
    reason: string;
  }[];
};
const props = defineProps<{ owner: string; documents: LocalEntry[] }>();
const emit = defineEmits<{
  open: [id: string];
  exercise: [title: string, doc: ArgumentDocument];
}>();
const storageKey = `arg.local-workflows.${props.owner}`;
const tasks = ref<LocalTask[]>(
  JSON.parse(localStorage.getItem(storageKey) ?? "[]") as LocalTask[],
);
const focused = ref("");
const creating = ref(false);
const title = ref("");
const sources = ref<string[]>([]);
const reusedSources = ref<string[]>([]);
const attachments = ref<LocalTask["sources"]>([]);
const stages = ref(false);
const teaching = ref(false);
const participants = ref("");
const reviewer = ref("");
const selectedDocument = ref("");
const author = ref("");
const first = ref("0");
const second = ref("1");
const message = ref("");
const studentPreview = ref(false);
const replayId = ref("");
const task = computed(() => tasks.value.find(({ id }) => id === focused.value));
const answer = computed(() =>
  task.value?.sources.find(({ id }) => id === task.value?.answerSource),
);
const latestGrade = computed(() => task.value?.grades?.at(-1));
const exercises = computed(() =>
  props.documents.filter(({ id }) => task.value?.exerciseIds?.includes(id)),
);
const studentGradeRecord = computed(() =>
  [...(task.value?.grades ?? [])]
    .reverse()
    .find(({ exercise }) => exercise === selectedDocument.value),
);
const studentGrade = computed(() => {
  const current = task.value;
  if (!current || current.grading !== "rule") return undefined;
  if (current.feedback === "manual")
    return current.published ? studentGradeRecord.value?.result : undefined;
  if (current.feedback === "after") return studentGradeRecord.value?.result;
  const attempt = exercises.value.find(
    ({ id }) => id === selectedDocument.value,
  );
  if (!answer.value || !attempt) return undefined;
  try {
    return compareVersions(answer.value.doc, attempt.document);
  } catch {
    return undefined;
  }
});
const comparison = computed(() => {
  if (!task.value) return null;
  const a = task.value.attempts[Number(first.value)];
  const b = task.value.attempts[Number(second.value)];
  if (!a || !b || a === b) return null;
  try {
    return {
      ...compareVersions(a.document, b.document),
      cut: cutAgreement(a.document.annotations, b.document.annotations),
    };
  } catch {
    return null;
  }
});
const closed = computed(
  () =>
    task.value?.closed ||
    (!!task.value?.deadline &&
      new Date(task.value.deadline).getTime() <= Date.now()),
);
watch(
  tasks,
  (state) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
    } catch {
      message.value = "本机演练保存失败，请检查存储空间";
    }
  },
  { deep: true, flush: "sync" },
);

async function addFiles(event: Event) {
  const files = Array.from((event.target as HTMLInputElement).files ?? []);
  try {
    for (const file of files) {
      for (const entry of await readFile(file))
        attachments.value.push({
          id: entry.document.documentId,
          title: entry.title,
          doc: entry.document,
        });
    }
  } catch (failure) {
    message.value = failure instanceof Error ? failure.message : "无法读取文件";
  }
}
function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
function create() {
  const chosen = props.documents
    .filter(({ id }) => sources.value.includes(id))
    .map(({ id, title, document }) => ({ id, title, doc: snapshot(document) }));
  const reused = tasks.value.flatMap((previous) =>
    previous.sources.flatMap((source) =>
      reusedSources.value.includes(JSON.stringify([previous.id, source.id]))
        ? [
            {
              ...snapshot(source),
              id: crypto.randomUUID(),
              fromTask: previous.title,
            },
          ]
        : [],
    ),
  );
  if (
    !title.value.trim() ||
    !(chosen.length || reused.length || attachments.value.length)
  ) {
    message.value = "填写任务名并加入至少一份文书";
    return;
  }
  const entry: LocalTask = {
    id: crypto.randomUUID(),
    title: title.value.trim(),
    sources: [...chosen, ...reused, ...attachments.value],
    participants: participants.value,
    reviewer: reviewer.value,
    deadline: "",
    closed: false,
    stages: stages.value,
    teaching: teaching.value,
    feedback: "after",
    grading: "rule",
    aiAllowed: false,
    recording: true,
    published: false,
    reason: "",
    attempts: [],
    decisions: [],
  };
  tasks.value.unshift(entry);
  focused.value = entry.id;
  creating.value = false;
  title.value = participants.value = reviewer.value = "";
  sources.value = [];
  reusedSources.value = [];
  attachments.value = [];
  message.value = "";
}
function addAttempt() {
  const selected = props.documents.find(
    ({ id }) => id === selectedDocument.value,
  );
  if (!task.value || !selected || !author.value.trim() || closed.value) return;
  if (
    !task.value.sources.some(
      ({ doc }) =>
        doc.source.text === selected.document.source.text &&
        doc.notation.version === selected.document.notation.version,
    )
  ) {
    message.value = "所选工作副本需匹配已锁定的原文和规范版本";
    return;
  }
  task.value.attempts.push({
    title: selected.title,
    name: author.value.trim(),
    document: snapshot(selected.document),
    time: new Date().toLocaleString(),
  });
  message.value = `已记录版本 ${selected.document.versionId}`;
  if (
    task.value.teaching &&
    task.value.grading === "rule" &&
    task.value.feedback !== "manual"
  )
    grade();
}

function exercise() {
  if (!task.value || !answer.value) return;
  const document = localCopy(answer.value.doc);
  task.value.exerciseIds ??= [];
  task.value.exerciseIds.push(document.documentId);
  emit("exercise", task.value.title + "（练习副本）", {
    ...document,
    annotations: [],
    relations: [],
    layout: {},
  });
}

function grade() {
  const current = task.value;
  const attempt = current?.attempts.at(-1);
  if (!current || !answer.value || !attempt || current.grading !== "rule")
    return;
  try {
    const result = compareVersions(answer.value.doc, attempt.document);
    current.grades ??= [];
    current.grades.push({
      answer: answer.value.doc.versionId,
      attempt: attempt.document.versionId,
      exercise: attempt.document.documentId,
      time: new Date().toLocaleString(),
      result,
    });
    current.published = false;
    message.value = "规则比对已记录";
  } catch (failure) {
    message.value = failure instanceof Error ? failure.message : "规则比对失败";
  }
}
function decide(kind: string) {
  const current = task.value;
  const chosen = current?.attempts[Number(first.value)];
  if (!current || !closed.value || !chosen) return;
  if (
    kind === "定稿" &&
    diagnose(chosen.document).some(({ level }) => level === "error")
  ) {
    message.value = "所选版本包含结构错误，请修复并重新提交";
    return;
  }
  current.decisions.push({
    kind,
    name: chosen.name,
    version: chosen.document.versionId,
    time: new Date().toLocaleString(),
    reason: current.reason,
  });
  message.value =
    kind === "统一切割" && comparison.value?.cut.warn
      ? "已记录统一切割；请复核本机切割结果"
      : `已记录${kind}`;
}
</script>

<template>
  <section class="workflow">
    <div class="banner">本机流程演练。此处记录仅供个人验证。</div>
    <p v-if="message" role="status">{{ message }}</p>
    <div v-if="!task && !creating">
      <div class="section-heading">
        <h2>本机任务草拟</h2>
        <button class="primary" @click="creating = true">创建任务草稿</button>
      </div>
      <button
        v-for="entry in tasks"
        :key="entry.id"
        class="resource-row"
        @click="focused = entry.id"
      >
        <span class="resource-icon">
          <AppIcon name="layers" :size="16" />
        </span>
        <span
          ><strong>{{ entry.title }}</strong
          ><small>本机 · {{ entry.sources.length }} 份文书</small></span
        >
      </button>
    </div>
    <form v-if="creating" class="workflow-card stack" @submit.prevent="create">
      <h2>新建任务草稿</h2>
      <label class="field">任务名称<input v-model="title" required /></label>
      <fieldset>
        <legend>从我的文书选择</legend>
        <label v-for="entry in documents" :key="entry.id" class="check"
          ><input v-model="sources" type="checkbox" :value="entry.id" />
          {{ entry.title }}</label
        >
      </fieldset>
      <fieldset v-if="tasks.length">
        <legend>从已有本机任务选择</legend>
        <template v-for="prior in tasks" :key="prior.id">
          <label v-for="source in prior.sources" :key="source.id" class="check">
            <input
              v-model="reusedSources"
              type="checkbox"
              :value="JSON.stringify([prior.id, source.id])"
            />
            {{ prior.title }} · {{ source.title }} · 版本
            {{ source.doc.versionId }}
          </label>
        </template>
      </fieldset>
      <label class="field"
        >从本机文件导入<input
          type="file"
          multiple
          accept=".pdf,.docx,.txt,.json,.zip"
          @change="addFiles"
      /></label>
      <div v-for="item in attachments" :key="item.id">{{ item.title }}</div>
      <label class="field"
        >标注者名单<input v-model="participants" placeholder="用逗号分隔姓名"
      /></label>
      <label class="field"
        >裁定者名单<input v-model="reviewer" placeholder="用逗号分隔姓名"
      /></label>
      <label class="check"
        ><input v-model="stages" type="checkbox" />
        启用独立切割和统一切割</label
      >
      <label class="check"
        ><input v-model="teaching" type="checkbox" /> 启用教学扩展</label
      >
      <div class="compact-actions">
        <button type="button" @click="creating = false">取消</button
        ><button class="primary">保存到本机</button>
      </div>
    </form>
    <template v-else-if="task">
      <div class="section-heading">
        <h2>{{ task.title }}</h2>
        <button
          @click="
            focused = '';
            message = '';
          "
        >
          返回本机任务
        </button>
      </div>
      <div v-if="studentPreview && task.teaching" class="workflow-card stack">
        <div class="section-heading">
          <h3>学生反馈预览</h3>
          <button
            @click="
              studentPreview = false;
              message = '';
            "
          >
            返回教学设置
          </button>
        </div>
        <label class="field"
          >练习副本<select v-model="selectedDocument">
            <option value="">选择练习副本</option>
            <option
              v-for="entry in exercises"
              :key="entry.id"
              :value="entry.id"
            >
              {{ entry.title }}
            </option>
          </select></label
        >
        <div class="compact-actions">
          <button
            :disabled="!selectedDocument"
            @click="emit('open', selectedDocument)"
          >
            打开练习
          </button>
          <button
            :disabled="!selectedDocument || closed"
            class="primary"
            @click="
              author = '本机学生';
              addAttempt();
            "
          >
            提交练习版本
          </button>
        </div>
        <p class="muted">
          {{
            task.recording
              ? "练习记录命题、关系和撤销等编辑操作，供教师查看。"
              : "当前练习已关闭过程记录。"
          }}
        </p>
        <p v-if="!studentGrade" class="muted">当前还没有可查看的教学反馈。</p>
        <template v-else>
          <h3>边界差异 · {{ studentGrade.boundaries.length }}</h3>
          <div
            v-for="(item, index) in studentGrade.boundaries"
            :key="'boundary-' + index"
            class="definition"
          >
            {{ item }}
          </div>
          <h3>标签差异 · {{ studentGrade.labels.length }}</h3>
          <div
            v-for="(item, index) in studentGrade.labels"
            :key="'label-' + index"
            class="definition"
          >
            {{ item }}
          </div>
          <h3>关系差异 · {{ studentGrade.relationships.length }}</h3>
          <div
            v-for="(item, index) in studentGrade.relationships"
            :key="'relation-' + index"
            class="definition"
          >
            {{ item }}
          </div>
        </template>
      </div>
      <div v-else class="workflow-grid">
        <section class="workflow-card stack">
          <h3>文书与分派</h3>
          <div v-for="item in task.sources" :key="item.id" class="definition">
            {{ item.title }} · {{ item.doc.metadata.kind }}
            <small v-if="item.fromTask"> · 来源任务 {{ item.fromTask }}</small>
            <button
              v-if="documents.some(({ id }) => id === item.id)"
              class="quiet"
              @click="emit('open', item.id)"
            >
              打开本机来源
            </button>
          </div>
          <label class="field"
            >标注者名单<input v-model="task.participants" /></label
          ><label class="field"
            >裁定者名单<input v-model="task.reviewer"
          /></label>
          <label class="field"
            >提交截止<input v-model="task.deadline" type="datetime-local"
          /></label>
          <button
            @click="
              task.closed = !task.closed;
              if (!task.closed) task.deadline = '';
            "
          >
            {{ task.closed ? "重开提交" : "手动结束提交" }}
          </button>
          <h3>记录已保存版本</h3>
          <label class="field">标注者<input v-model="author" /></label>
          <select v-model="selectedDocument" aria-label="选择已保存文书">
            <option value="">选择本机工作副本</option>
            <option
              v-for="entry in documents"
              :key="entry.id"
              :value="entry.id"
            >
              {{ entry.title }}
            </option>
          </select>
          <button
            :disabled="closed || !author || !selectedDocument"
            @click="addAttempt"
          >
            记录提交
          </button>
          <div
            v-for="(attempt, index) in task.attempts"
            :key="index"
            class="definition"
          >
            {{ attempt.name }} · {{ attempt.title }} ·
            {{ attempt.document.versionId }} · {{ attempt.time }}
          </div>
        </section>
        <section class="workflow-card stack">
          <h3>版本比对与裁定</h3>
          <div class="compact-actions">
            <select v-model="first" aria-label="参考版本">
              <option
                v-for="(entry, index) in task.attempts"
                :key="index"
                :value="String(index)"
              >
                {{ entry.name }} · {{ entry.document.versionId }}
              </option>
            </select>
            <select v-model="second" aria-label="对照版本">
              <option
                v-for="(entry, index) in task.attempts"
                :key="index"
                :value="String(index)"
              >
                {{ entry.name }} · {{ entry.document.versionId }}
              </option>
            </select>
          </div>
          <template v-if="comparison">
            <p v-if="task.stages">
              本机切割一致率 {{ agreementText(comparison.cut) }}
            </p>
            <details open>
              <summary>边界差异 · {{ comparison.boundaries.length }}</summary>
              <div
                v-for="(item, i) in comparison.boundaries"
                :key="i"
                class="definition"
              >
                {{ item }}
              </div>
            </details>
            <details>
              <summary>标签差异 · {{ comparison.labels.length }}</summary>
              <div
                v-for="(item, i) in comparison.labels"
                :key="i"
                class="definition"
              >
                {{ item }}
              </div>
            </details>
            <details>
              <summary>
                关系差异 · {{ comparison.relationships.length }}
              </summary>
              <div
                v-for="(item, i) in comparison.relationships"
                :key="i"
                class="definition"
              >
                {{ item }}
              </div>
            </details>
          </template>
          <label class="field"
            >裁定理由<textarea v-model="task.reason" rows="3" />
          </label>
          <div class="compact-actions">
            <button
              v-if="task.stages"
              :disabled="!closed || !task.attempts.length"
              @click="decide('统一切割')"
            >
              确认统一切割
            </button>
            <button
              :disabled="!closed || !task.attempts.length"
              @click="decide('定稿')"
            >
              确认所选版本定稿
            </button>
          </div>
          <p v-for="(decision, index) in task.decisions" :key="index">
            {{ decision.kind }} · {{ decision.version }} · {{ decision.name }} ·
            {{ decision.reason }}
          </p>
        </section>
        <TaskRoster
          v-if="task.teaching"
          :key="task.id"
          :owner="owner"
          :task-id="task.id"
        />
        <section v-if="task.teaching" class="workflow-card stack">
          <h3>教学设置</h3>
          <label class="field"
            >参考答案版本<select v-model="task.answerSource">
              <option value="">选择已固定的文书版本</option>
              <option
                v-for="item in task.sources"
                :key="item.id"
                :value="item.id"
              >
                {{ item.title }} · {{ item.doc.versionId }}
              </option>
            </select></label
          >
          <div class="compact-actions">
            <button :disabled="!answer" @click="exercise">
              创建空白练习副本
            </button>
            <button
              :disabled="!exercises.length"
              @click="
                selectedDocument = exercises.at(-1)?.id || '';
                studentPreview = true;
                message = '';
              "
            >
              学生反馈预览
            </button>
          </div>
          <label class="field"
            >反馈时机<select v-model="task.feedback">
              <option value="live">实时反馈</option>
              <option value="after">提交后开放</option>
              <option value="manual">教师手动发布</option>
            </select></label
          >
          <label class="field"
            >批改方式<select v-model="task.grading">
              <option value="rule">规则匹配</option>
              <option value="ai">AI 批改 · 等待服务</option>
            </select></label
          >
          <label class="check"
            ><input v-model="task.aiAllowed" type="checkbox" /> 允许学生使用 AI
            辅助</label
          >
          <label class="check"
            ><input v-model="task.recording" type="checkbox" />
            开启教学过程记录</label
          >
          <label v-if="exercises.length" class="field"
            >选择练习回放<select v-model="replayId">
              <option value="">选择练习副本</option>
              <option
                v-for="entry in exercises"
                :key="entry.id"
                :value="entry.id"
              >
                {{ entry.title }}
              </option>
            </select></label
          >
          <ReplayPanel
            v-if="replayId && exercises.some(({ id }) => id === replayId)"
            :key="replayId"
            :owner="owner"
            :document-id="replayId"
          />
          <button
            v-if="task.feedback === 'manual'"
            :disabled="task.published || !latestGrade"
            @click="task.published = true"
          >
            {{ task.published ? "本机已记录发布" : "记录手动发布操作" }}
          </button>
          <button
            :disabled="
              !answer || !task.attempts.length || task.grading !== 'rule'
            "
            @click="grade"
          >
            运行规则比对
          </button>
          <details v-if="task.grades?.length">
            <summary>历次比对 · {{ task.grades.length }}</summary>
            <div
              v-for="(result, index) in task.grades"
              :key="index"
              class="definition"
            >
              {{ result.time }} · 作答 {{ result.attempt }} · 参考
              {{ result.answer }}
            </div>
          </details>
          <p v-if="task.feedback === 'live' && task.stages" class="muted">
            实时开放完整反馈可能影响学生的独立判断。
          </p>
        </section>
      </div>
    </template>
  </section>
</template>
