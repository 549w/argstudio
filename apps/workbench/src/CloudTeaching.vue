<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import { useCloudWrite } from "./cloudWrite";
import type { LocalEntry } from "./library";
import { parseRosterCsv } from "./roster";

const props = defineProps<{
  token: string;
  tasks: ApiResult<"myTasks">;
  documents: LocalEntry[];
}>();
const emit = defineEmits<{
  unauthorized: [failure: ApiError];
  published: [];
  graded: [id: string];
}>();
const api = workbenchApi(props.token);
const manageable = computed(() =>
  props.tasks.filter((task) => task.canManage && task.teaching),
);
const task = ref("");
const roster = ref("");
const rosterName = ref("");
const csv = ref("");
const rosters = ref<ApiResult<"listRosters">>([]);
const reconciliation = ref<ApiResult<"checkRoster">>();
const actor = ref("");
const metadataKey = ref("");
const metadataValue = ref("");
const learning = ref<ApiResult<"filterLearning">>();
const item = ref("");
const answer = ref<ApiResult<"currentAnswer">>();
const evaluation = ref<{
  item: string;
  submission: string;
  history?: ApiResult<"gradeHistory">;
}>();
const library = ref<ApiResult<"listDocuments">>([]);
const answerSource = ref("");
const exerciseTitle = ref("");
const materialSource = ref("");
const exerciseAnswer = ref("");
const students = ref<string[]>([]);
const learner = ref("");
const creating = ref(false);
const pending = ref(false);
const message = ref("");
const grading = useCloudWrite();
const {
  status: gradeStatus,
  needsRead: gradeNeedsRead,
  uncertain: gradeUncertain,
} = grading;
const rosterLabels = {
  notAccepted: "未接受",
  accepted: "已接受未提交",
  submitted: "已提交",
  check: "待核对",
};

async function run(action: () => Promise<void>) {
  if (pending.value) return;
  pending.value = true;
  message.value = "";
  try {
    await action();
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401)
      emit("unauthorized", failure);
    else if (
      failure instanceof ApiError &&
      [403, 404].includes(failure.status)
    ) {
      learning.value = answer.value = reconciliation.value = undefined;
      evaluation.value = undefined;
      message.value = failure.message;
    } else
      message.value =
        failure instanceof Error ? failure.message : "教学操作失败";
  } finally {
    pending.value = false;
  }
}

function resetTask() {
  students.value = [];
  learning.value = answer.value = reconciliation.value = undefined;
  item.value = "";
  evaluation.value = undefined;
  grading.reset();
}

function openGradeHistory(item: string, submission: string) {
  return run(async () => {
    if (
      evaluation.value?.item !== item ||
      evaluation.value.submission !== submission
    )
      grading.reset();
    evaluation.value = { item, submission };
    await grading.read(loadGradeHistory);
  });
}

async function loadGradeHistory() {
  const selected = evaluation.value;
  if (!selected) return;
  const { item, submission } = selected;
  evaluation.value = { item, submission };
  const history = await api.gradeHistory(item, submission);
  evaluation.value = { item, submission, history };
}

function regrade() {
  const selected = evaluation.value;
  if (!selected?.history || gradeNeedsRead.value || gradeUncertain.value)
    return;
  return run(async () => {
    const accepted = await grading.send(
      () =>
        api.grade(selected.item, {
          submission: selected.submission,
        }),
      (result) => `已重批 ${result.id} · 作答版本 ${result.report.workVersion}`,
      "重批",
      "答案或阶段已变更，请核对最新记录后再次确认",
    );
    if (accepted) emit("graded", accepted.id);
    await grading.read(loadGradeHistory);
  });
}

function saveRoster() {
  return run(async () => {
    const entries = parseRosterCsv(csv.value).map(
      ({ name, studentNumber }) => ({ name, number: studentNumber }),
    );
    if (!entries.length) throw new Error("名单至少需要一行姓名和学号");
    roster.value = (
      await api.saveRoster({ title: rosterName.value.trim(), entries })
    ).id;
    rosters.value = await api.rosters();
    rosterName.value = csv.value = "";
    message.value = "已保存私有名单";
  });
}

function query() {
  return run(async () => {
    const key = metadataKey.value.trim();
    const value = metadataValue.value.trim();
    if (Boolean(key) !== Boolean(value))
      throw new Error("请同时填写元数据字段和值");
    students.value = [];
    learning.value = undefined;
    answer.value = undefined;
    item.value = "";
    evaluation.value = undefined;
    grading.reset();
    learning.value = await api.learning(task.value, {
      ...(actor.value.trim() ? { actor: actor.value.trim() } : {}),
      ...(key && value ? { metadata: { [key]: value } } : {}),
    });
  });
}

type Material = ApiBody<"publishTask">["materials"][number]["from"];
function material(selection: string): Material {
  const reference = selection.slice(2);
  if (selection.startsWith("l:")) {
    const entry = props.documents.find(({ id }) => id === reference);
    if (entry) return { document: entry.document };
  } else {
    const entry = library.value.find(({ id }) => id === reference);
    if (entry) return { library: entry.id, version: entry.head };
  }
  throw new Error("请重新选择可访问的文书素材");
}

function changeAnswer() {
  return run(async () => {
    if (!answer.value || !answerSource.value) return;
    try {
      await api.replaceAnswer(item.value, {
        expected: answer.value.answerRef,
        answer: material(answerSource.value),
      });
      answer.value = await api.answer(item.value);
      message.value = "答案版本已切换";
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        answer.value = await api.answer(item.value);
        answerSource.value = "";
        message.value =
          "答案已被另一窗口更新。已刷新版本，请重新确认后再切换。";
      } else throw error;
    }
  });
}

function startPractice(actor = "") {
  learner.value = actor;
  exerciseTitle.value = actor ? "再练习" : "";
  creating.value = true;
}

function publish() {
  return run(async () => {
    const actors = [
      ...new Set(learner.value.split(/[,，\s]+/u).filter(Boolean)),
    ];
    if (learner.value.trim() && !actors.length)
      throw new Error("请填写有效学生 ID");
    await api.publishTask({
      title: exerciseTitle.value.trim(),
      teaching: { mode: "practice", feedback: "submitted", grading: "rules" },
      materials: [
        {
          from: material(materialSource.value),
          answer: material(exerciseAnswer.value),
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
    });
    creating.value = false;
    emit("published");
    message.value = "教学任务已创建";
  });
}

onMounted(() =>
  run(async () => {
    [rosters.value, library.value] = await Promise.all([
      api.rosters(),
      api.documents(),
    ]);
  }),
);
</script>

<template>
  <section class="stack">
    <h2>云端教学</h2>
    <button :disabled="pending" @click="startPractice()">创建教学任务</button>
    <ul v-if="tasks.some((task) => task.canManage && !task.teaching)">
      <li
        v-for="task in tasks.filter((task) => task.canManage && !task.teaching)"
        :key="task.id"
      >
        {{ task.title }} · {{ task.id }}
      </li>
    </ul>
    <form v-if="creating" class="inset stack" @submit.prevent="publish">
      <label>任务名称 <input v-model="exerciseTitle" required /></label>
      <label>定向学生 ID（多人用逗号分隔） <input v-model="learner" /></label>
      <label
        >练习题面
        <select v-model="materialSource" aria-label="练习题面" required>
          <option value="">选择文书</option>
          <option v-for="doc in documents" :key="doc.id" :value="'l:' + doc.id">
            {{ doc.title }} · 本机
          </option>
          <option v-for="doc in library" :key="doc.id" :value="'c:' + doc.id">
            {{ doc.metadata.title || doc.id }} · {{ doc.head }}
          </option>
        </select></label
      >
      <label
        >参考答案
        <select v-model="exerciseAnswer" aria-label="参考答案" required>
          <option value="">选择文书</option>
          <option v-for="doc in documents" :key="doc.id" :value="'l:' + doc.id">
            {{ doc.title }} · 本机
          </option>
          <option v-for="doc in library" :key="doc.id" :value="'c:' + doc.id">
            {{ doc.metadata.title || doc.id }} · {{ doc.head }}
          </option>
        </select></label
      >
      <button class="primary" :disabled="pending">确认布置</button>
      <button type="button" :disabled="pending" @click="creating = false">
        取消
      </button>
    </form>
    <label
      >教学任务
      <select v-model="task" :disabled="pending" @change="resetTask">
        <option value="">选择一项任务</option>
        <option v-for="row in manageable" :key="row.id" :value="row.id">
          {{ row.title }} · {{ row.id }}
        </option>
      </select></label
    >
    <template v-if="task">
      <form class="inset stack" @submit.prevent="saveRoster">
        <label>私有名单名称 <input v-model="rosterName" required /></label>
        <label
          >姓名与学号 CSV
          <textarea v-model="csv" placeholder="姓名,学号" required />
        </label>
        <button :disabled="pending">保存名单</button>
      </form>
      <label
        >复用名单
        <select
          v-model="roster"
          :disabled="pending"
          @change="reconciliation = undefined"
        >
          <option value="">选择名单</option>
          <option v-for="row in rosters" :key="row.id" :value="row.id">
            {{ row.title }}
          </option>
        </select></label
      >
      <button
        :disabled="pending || !roster"
        @click="
          run(async () => {
            reconciliation = await api.checkRoster(task, roster);
          })
        "
      >
        核对名单
      </button>
      <ul v-if="reconciliation">
        <li v-for="(row, index) in reconciliation.rows" :key="index">
          {{ row.name }} · {{ row.number }} · {{ rosterLabels[row.status] }}
          {{ row.issues.join("、") }}
        </li>
        <li v-for="row in reconciliation.unmatched" :key="row.actor">
          {{ row.actor }} · 待核对
        </li>
      </ul>
      <form class="inset stack" @submit.prevent="query">
        <label>学生 ID <input v-model="actor" /></label>
        <label>元数据字段 <input v-model="metadataKey" /></label>
        <label>元数据值 <input v-model="metadataValue" /></label>
        <button :disabled="pending">筛选当前阶段学情</button>
      </form>
      <p v-if="learning && !learning.length">当前阶段没有符合条件的记录。</p>
      <section v-for="row in learning" :key="row.item" class="inset">
        <h3>{{ row.metadata.title || row.item }}</h3>
        <p>
          {{ row.stage }} · 已提交 {{ row.submitted }} · 已批改 {{ row.graded }}
        </p>
        <button
          :disabled="pending"
          @click="
            run(async () => {
              item = row.item;
              answerSource = '';
              answer = undefined;
              answer = await api.answer(item);
            })
          "
        >
          读取当前答案
        </button>
        <ul>
          <li v-for="student in row.students" :key="student.copy">
            <label
              ><input
                type="checkbox"
                v-model="students"
                :value="student.actor"
              />{{ student.actor }}</label
            >
            · {{ student.submission ? "已提交" : "待提交" }}
            <button
              v-if="student.submission"
              :disabled="pending"
              @click="openGradeHistory(row.item, student.submission)"
            >
              评价历史与重批
            </button>
            <button :disabled="pending" @click="startPractice(student.actor)">
              布置练习
            </button>
          </li>
        </ul>
      </section>
      <button
        v-if="students.length"
        :disabled="pending"
        @click="startPractice(students.join(', '))"
      >
        为选中的 {{ students.length }} 人布置练习
      </button>
      <form v-if="answer" class="inset stack" @submit.prevent="changeAnswer">
        <p>
          当前答案版本 {{ answer.answer.versionId }} · 引用
          {{ answer.answerRef }}
        </p>
        <label
          >替换为
          <select v-model="answerSource" aria-label="替换为" required>
            <option value="">选择文书</option>
            <option
              v-for="doc in documents"
              :key="doc.id"
              :value="'l:' + doc.id"
            >
              {{ doc.title }} · 本机
            </option>
            <option v-for="doc in library" :key="doc.id" :value="'c:' + doc.id">
              {{ doc.metadata.title || doc.id }} · {{ doc.head }}
            </option>
          </select></label
        >
        <button :disabled="pending || !answerSource">确认切换答案</button>
      </form>
    </template>
    <section v-if="evaluation" class="inset stack">
      <h3>评价历史</h3>
      <p>
        固定提交 {{ evaluation.submission }}
        <span v-if="evaluation.history">
          · 作答版本 {{ evaluation.history.work.versionId }}</span
        >
      </p>
      <p v-if="evaluation.history && !evaluation.history.grades.length">
        暂无评价记录。
      </p>
      <ul v-else-if="evaluation.history">
        <li v-for="grade in evaluation.history.grades" :key="grade.id">
          {{ grade.id }} · {{ new Date(grade.created).toLocaleString() }} ·
          {{ grade.report.method === "ai" ? "AI" : "规则" }} · 答案版本
          {{ grade.report.answerVersion }} · 答案引用
          {{ grade.report.answerRef ?? "历史记录未提供" }}
        </li>
      </ul>
      <button
        :disabled="pending"
        @click="run(() => grading.read(loadGradeHistory))"
      >
        刷新评价历史
      </button>
      <button
        :disabled="
          pending || !evaluation.history || gradeNeedsRead || gradeUncertain
        "
        @click="regrade"
      >
        使用当前答案重批此提交
      </button>
      <button
        v-if="gradeUncertain && !gradeNeedsRead && evaluation.history"
        :disabled="pending"
        @click="grading.reset()"
      >
        已核对评价记录，开始新的确认
      </button>
    </section>
    <p v-if="gradeStatus" role="status">{{ gradeStatus }}</p>
    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>
