<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import { useCloudWrite } from "./cloudWrite";
import GradeEntry from "./GradeEntry.vue";
import ReplayPanel from "./ReplayPanel.vue";
import { cloudReplay, type Replay } from "./teachingReplay";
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
const exercisePolicy = ref<ApiBody<"configureLesson">>({
  mode: "practice",
  feedback: "submitted",
  grading: "rules",
  record: true,
  studentAI: false,
});
const gradeReview = ref("");
const releaseItem = ref("");
const playback = ref<{ copy: string; data: Replay }>();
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
const policy = useCloudWrite();
const {
  status: policyStatus,
  needsRead: policyNeedsRead,
  uncertain: policyUncertain,
} = policy;
const policyItem = ref("");
const policyState = ref<ApiResult<"readItemPolicy">>();
const policyDraft = ref<ApiBody<"configureLesson">>();
const rosterLabels = {
  notAccepted: "未接受",
  accepted: "已接受未提交",
  submitted: "已提交",
  check: "待核对",
};

async function run(action: () => Promise<unknown>) {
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
      playback.value = undefined;
      policyItem.value = "";
      policyState.value = undefined;
      policyDraft.value = undefined;
      policy.reset();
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
  policyItem.value = "";
  policyState.value = undefined;
  policyDraft.value = undefined;
  policy.reset();
  gradeReview.value = releaseItem.value = "";
  playback.value = undefined;
}

function openPolicy(target: string) {
  return run(async () => {
    if (policyItem.value !== target) policy.reset();
    policyItem.value = target;
    policyState.value = undefined;
    policyDraft.value = undefined;
    await policy.read(loadPolicy);
  });
}

function editablePolicy(policy: ApiResult<"readItemPolicy">["policy"]) {
  return {
    mode: policy.mode === "demo" ? ("demo" as const) : ("practice" as const),
    feedback:
      policy.feedback === "live"
        ? ("live" as const)
        : policy.feedback === "submitted"
          ? ("submitted" as const)
          : ("manual" as const),
    grading: policy.grading === "ai" ? ("ai" as const) : ("rules" as const),
    studentAI: policy.studentAI,
    record: policy.record,
  };
}

async function loadPolicy() {
  const target = policyItem.value;
  const current = await api.itemPolicy(target);
  if (policyItem.value !== target) return;
  policyState.value = current;
  policyDraft.value = editablePolicy(current.policy);
}

function savePolicy() {
  const target = policyItem.value;
  const draft = policyDraft.value;
  if (!target || !draft || policyNeedsRead.value || policyUncertain.value)
    return;
  return run(async () => {
    const accepted = await policy.send(
      () => api.configureLesson(target, { ...draft }),
      (result) =>
        `已保存策略 · ${result.mode === "demo" ? "示范" : "练习"} · 反馈 ${
          result.feedback === "live"
            ? "实时"
            : result.feedback === "submitted"
              ? "提交后"
              : "手动发布"
        } · ${result.grading === "ai" ? "AI" : "规则"}批改`,
      "策略更新",
      "策略已由其他人更新，请核对后重新确认",
    );
    await policy.read(loadPolicy);
  });
}

function openGradeHistory(item: string, submission: string) {
  return run(async () => {
    if (
      evaluation.value?.item !== item ||
      evaluation.value.submission !== submission
    )
      grading.reset();
    gradeReview.value = "";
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

function regrade(review?: string) {
  const selected = evaluation.value;
  if (!selected?.history || gradeNeedsRead.value || gradeUncertain.value)
    return;
  return run(async () => {
    const accepted = await grading.send(
      () =>
        api.grade(selected.item, {
          submission: selected.submission,
          ...(review ? { review } : {}),
        }),
      (result) =>
        `${review ? "已记录人工复核" : "已重批"} ${result.id} · 作答版本 ${result.report.workVersion}`,
      review ? "人工复核" : "重批",
      "答案或阶段已变更，请核对最新记录后再次确认",
    );
    if (accepted) {
      gradeReview.value = "";
      emit("graded", accepted.id);
    }
    await grading.read(loadGradeHistory);
  });
}

function saveGradeReview() {
  const review = gradeReview.value.trim();
  if (review) return regrade(review);
}

function releaseFeedback() {
  return run(async () => {
    const target = releaseItem.value;
    if (!target) return;
    const result = await api.releaseLesson(target);
    if (result.released) message.value = `已发布文书 ${target} 的反馈`;
    releaseItem.value = "";
  });
}

function openReplay(item: string, copy: string) {
  return run(async () => {
    playback.value = undefined;
    playback.value = {
      copy,
      data: cloudReplay(await api.lessonReplay(item, copy)),
    };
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
    playback.value = undefined;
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
      teaching: { ...exercisePolicy.value },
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
  <section class="panel stack">
    <div>
      <h2>云端教学</h2>
      <p class="panel-desc">
        创建教学任务、核对名单与学情，查看评价历史、反馈策略与编辑回放。
      </p>
    </div>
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
        >教学方式
        <select v-model="exercisePolicy.mode">
          <option value="practice">练习</option>
          <option value="demo">示范</option>
        </select></label
      >
      <label
        >反馈时机
        <select v-model="exercisePolicy.feedback">
          <option value="live">实时</option>
          <option value="submitted">提交后</option>
          <option value="manual">教师手动发布</option>
        </select></label
      >
      <label
        >批改方式
        <select v-model="exercisePolicy.grading">
          <option value="rules">规则</option>
          <option value="ai">AI</option>
        </select></label
      >
      <label class="check"
        ><input
          v-model="exercisePolicy.studentAI"
          type="checkbox"
        />允许学生使用 AI 辅助</label
      >
      <label class="check"
        ><input
          v-model="exercisePolicy.record"
          type="checkbox"
        />允许记录编辑操作供教师回放</label
      >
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
      <select
        v-model="task"
        aria-label="教学任务"
        :disabled="pending"
        @change="resetTask"
      >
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
        <button :disabled="pending" @click="releaseItem = row.item">
          发布反馈
        </button>
        <form
          v-if="releaseItem === row.item"
          class="inset stack"
          @submit.prevent="releaseFeedback"
        >
          <p>确认向有权的学生发布此文书的评价。</p>
          <button :disabled="pending">确认发布反馈</button>
          <button type="button" :disabled="pending" @click="releaseItem = ''">
            取消
          </button>
        </form>
        <button :disabled="pending" @click="openPolicy(row.item)">
          查看教学策略
        </button>
        <form
          v-if="policyItem === row.item && policyDraft"
          class="inset stack"
          @submit.prevent="savePolicy"
        >
          <h4>教学策略</h4>
          <p>
            当前状态：{{ policyState?.released ? "反馈已发布" : "反馈未发布" }}
            <span
              v-if="
                policyState &&
                policyState.policy.feedback !== policyDraft.feedback
              "
            >
              · 修改反馈时机将重置已发布状态</span
            >
          </p>
          <label
            >教学方式
            <select v-model="policyDraft.mode" aria-label="既有题目教学方式">
              <option value="practice">练习</option>
              <option value="demo">示范</option>
            </select></label
          >
          <label
            >反馈时机
            <select
              v-model="policyDraft.feedback"
              aria-label="既有题目反馈时机"
            >
              <option value="live">实时</option>
              <option value="submitted">提交后</option>
              <option value="manual">教师手动发布</option>
            </select></label
          >
          <label
            >批改方式
            <select v-model="policyDraft.grading" aria-label="既有题目批改方式">
              <option value="rules">规则</option>
              <option value="ai">AI</option>
            </select></label
          >
          <label class="check"
            ><input
              v-model="policyDraft.studentAI"
              type="checkbox"
            />允许学生使用 AI 辅助</label
          >
          <label class="check"
            ><input
              v-model="policyDraft.record"
              type="checkbox"
            />允许记录编辑操作供教师回放</label
          >
          <button
            class="primary"
            :disabled="pending || policyNeedsRead || policyUncertain"
          >
            保存教学策略
          </button>
          <button type="button" :disabled="pending" @click="policyItem = ''">
            关闭策略
          </button>
        </form>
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
            <button
              :disabled="pending"
              @click="openReplay(row.item, student.copy)"
            >
              查看编辑回放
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
    <ReplayPanel v-if="playback" :key="playback.copy" :cloud="playback.data" />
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
      <template v-else-if="evaluation.history">
        <GradeEntry
          v-for="grade in evaluation.history.grades"
          :key="grade.id"
          :grade="grade"
          :work="evaluation.history.work"
        />
      </template>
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
        @click="regrade()"
      >
        使用当前答案重批此提交
      </button>
      <form
        v-if="evaluation.history?.grades.length"
        class="stack"
        @submit.prevent="saveGradeReview"
      >
        <label
          >为当前最新评价添加人工复核
          <textarea v-model="gradeReview" required maxlength="4000" />
        </label>
        <button
          :disabled="
            pending || gradeNeedsRead || gradeUncertain || !gradeReview.trim()
          "
        >
          保存人工复核
        </button>
      </form>
      <button
        v-if="gradeUncertain && !gradeNeedsRead && evaluation.history"
        :disabled="pending"
        @click="grading.reset()"
      >
        已核对评价记录，开始新的确认
      </button>
    </section>
    <p v-if="gradeStatus" role="status">{{ gradeStatus }}</p>
    <p v-if="policyStatus" role="status">{{ policyStatus }}</p>
    <button
      v-if="policyUncertain && !policyNeedsRead && policyDraft"
      :disabled="pending"
      @click="policy.reset()"
    >
      已核对教学策略，开始新的操作
    </button>
    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>
