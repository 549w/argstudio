<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import { useCloudWrite } from "./cloudWrite";
import { compactMetrics } from "./feedbackMetrics";
import GradeEntry from "./GradeEntry.vue";
import ReplayPanel from "./ReplayPanel.vue";
import { cloudReplay, type Replay } from "./teachingReplay";
import { parseRosterCsv } from "./roster";
import { stageLabel } from "./taskDisplay";

const props = defineProps<{
  token: string;
  tasks: ApiResult<"myTasks">;
  focusTask?: string;
}>();
const emit = defineEmits<{
  unauthorized: [failure: ApiError];
  published: [];
  graded: [id: string];
  newTask: [preset: { learners?: string[]; material?: string }];
}>();
const api = workbenchApi(props.token);
const manageable = computed(() =>
  props.tasks.filter(
    (task) =>
      task.canManage &&
      task.teaching &&
      (!props.focusTask || task.id === props.focusTask),
  ),
);
const task = ref(props.focusTask ?? "");
const roster = ref("");
const rosterName = ref("");
const csv = ref("");
const rosters = ref<ApiResult<"listRosters">>([]);
const reconciliation = ref<ApiResult<"checkRoster">>();
const people = ref<ApiResult<"participants">>([]);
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
const gradeReview = ref("");
const releaseItem = ref("");
const playback = ref<{ copy: string; data: Replay }>();
const learners = ref<string[]>([]);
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
const rosterIssueLabels: Record<string, string> = {
  duplicateName: "姓名重复",
  duplicateNumber: "学号重复",
  actorConflict: "账号冲突",
  unmatched: "未关联账号",
};

function rosterIssueText(issues: string[]) {
  return issues
    .map((issue) => rosterIssueLabels[issue] ?? "需人工核对")
    .join("、");
}

function libraryTitle(doc: { metadata?: Record<string, unknown> }) {
  const title = doc.metadata?.title;
  return typeof title === "string" && title.trim()
    ? title.trim()
    : "未命名文书";
}

function actorName(id: string) {
  return people.value.find((person) => person.actor === id)?.display || "学生";
}

function feedbackLabel(value: string | undefined) {
  return value === "live"
    ? "实时反馈"
    : value === "manual"
      ? "教师手动发布反馈"
      : "提交后立即反馈";
}

function studentMetrics(student: {
  report?: { differences?: Parameters<typeof compactMetrics>[0] } | null;
}) {
  return student.report?.differences
    ? compactMetrics(student.report.differences)
    : "";
}

async function loadPeople() {
  if (!task.value) {
    people.value = [];
    return;
  }
  try {
    const current = task.value;
    const list = await api.participants(current);
    if (current === task.value)
      people.value = [
        ...new Map(
          list.filter((p) => p.role === "annotator").map((p) => [p.actor, p]),
        ).values(),
      ];
  } catch {
    people.value = [];
  }
}

watch(
  () => props.focusTask,
  (id) => {
    if (id) {
      task.value = id;
      resetTask();
      void loadPeople();
    }
  },
  { immediate: true },
);

function selectTaskChange() {
  resetTask();
  void loadPeople();
}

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
  learners.value = [];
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
  actor.value = "";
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
    feedback:
      policy.feedback === "live"
        ? ("live" as const)
        : policy.feedback === "submitted"
          ? ("submitted" as const)
          : ("manual" as const),
    record: true,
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
    await policy.send(
      () => api.configureLesson(target, { ...draft }),
      (result) =>
        `已保存设置 · ${feedbackLabel(result.feedback)} · ${
          result.record ? "记录编辑过程" : "不记录编辑过程"
        }`,
      "设置更新",
      "设置已由其他人更新，请核对后重新确认",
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
      () => `${review ? "已记录人工复核" : "已重批"}`,
      review ? "人工复核" : "重批",
      "参考版本或阶段已变更，请核对最新记录后再次确认",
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
    if (result.released) message.value = "已发布该文书的反馈";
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
    learners.value = [];
    learning.value = undefined;
    answer.value = undefined;
    item.value = "";
    evaluation.value = undefined;
    grading.reset();
    playback.value = undefined;
    learning.value = await api.learning(task.value, {
      ...(actor.value ? { actor: actor.value } : {}),
      ...(key && value ? { metadata: { [key]: value } } : {}),
    });
  });
}

type Material = NonNullable<
  ApiBody<"publishTask">["materials"]
>[number]["from"];
function material(id: string): Material {
  const entry = library.value.find((row) => row.id === id);
  if (entry) return { library: entry.id, version: entry.head };
  throw new Error("请重新选择可访问的文书");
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
      message.value = "参考版本已切换；需要重新批改时请手动重批";
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        answer.value = await api.answer(item.value);
        answerSource.value = "";
        message.value =
          "参考版本已被另一窗口更新。已刷新，请重新确认后再切换。";
      } else throw error;
    }
  });
}

function requestNewTask(selected: string[] = learners.value) {
  if (!selected.length) return;
  emit("newTask", { learners: [...new Set(selected)] });
}

onMounted(() => {
  void run(async () => {
    [rosters.value, library.value] = await Promise.all([
      api.rosters(),
      api.documents(),
    ]);
    if (props.focusTask && task.value)
      learning.value = await api.learning(task.value, {});
  });
  if (task.value) void loadPeople();
});
</script>

<template>
  <section class="panel stack">
    <div><h2>教学管理</h2></div>
    <label v-if="!focusTask"
      >教学任务
      <select
        v-model="task"
        aria-label="教学任务"
        :disabled="pending"
        @change="selectTaskChange"
      >
        <option value="">选择一项任务</option>
        <option v-for="row in manageable" :key="row.id" :value="row.id">
          {{ row.title }}
        </option>
      </select></label
    >
    <template v-if="task">
      <details class="task-disclosure">
        <summary>导入与核对名单</summary>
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
            {{ rosterIssueText(row.issues) }}
          </li>
          <li v-for="row in reconciliation.unmatched" :key="row.actor">
            {{ actorName(row.actor) }} · 待核对
          </li>
        </ul>
      </details>
      <form class="inset stack learning-query" @submit.prevent="query">
        <label
          >学生
          <select v-model="actor" :disabled="pending">
            <option value="">全部学生</option>
            <option
              v-for="person in people"
              :key="person.actor"
              :value="person.actor"
            >
              {{ person.display || "学生" }}
            </option>
          </select>
        </label>
        <label>元数据字段 <input v-model="metadataKey" /></label>
        <label>元数据值 <input v-model="metadataValue" /></label>
        <button :disabled="pending">筛选当前阶段学情</button>
      </form>
      <p v-if="learning && !learning.length">当前阶段没有符合条件的记录。</p>
      <section v-for="row in learning" :key="row.item" class="inset">
        <h3>{{ row.metadata.title || "教学文书" }}</h3>
        <p>
          {{ stageLabel(row.stage) }}阶段 · 已提交 {{ row.submitted }} · 已批改
          {{ row.graded }}
        </p>
        <div class="compact-actions">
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
            查看参考版本
          </button>
          <button :disabled="pending" @click="openPolicy(row.item)">
            反馈设置
          </button>
          <button
            v-if="
              policyState?.policy.feedback === 'manual' &&
              policyItem === row.item
            "
            :disabled="pending"
            @click="releaseItem = row.item"
          >
            发布反馈
          </button>
        </div>
        <form
          v-if="releaseItem === row.item"
          class="inset stack"
          @submit.prevent="releaseFeedback"
        >
          <p>发布后已提交的学生将可查看参考答案与完整比对。</p>
          <button :disabled="pending">确认发布反馈</button>
          <button type="button" :disabled="pending" @click="releaseItem = ''">
            取消
          </button>
        </form>
        <form
          v-if="policyItem === row.item && policyDraft"
          class="inset stack"
          @submit.prevent="savePolicy"
        >
          <h4>反馈时机</h4>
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
            >反馈时机
            <select
              v-model="policyDraft.feedback"
              aria-label="既有题目反馈时机"
            >
              <option value="submitted">提交后立即反馈</option>
              <option value="live">实时反馈</option>
              <option value="manual">教师手动发布反馈</option>
            </select></label
          >
          <p v-if="policyDraft.feedback === 'live'" class="muted small">
            实时反馈允许学生在提交前查看完整参考答案与差异，可能影响独立判断。
          </p>

          <button
            class="primary"
            :disabled="pending || policyNeedsRead || policyUncertain"
          >
            保存设置
          </button>
          <button type="button" :disabled="pending" @click="policyItem = ''">
            关闭设置
          </button>
        </form>
        <ul>
          <li
            class="learning-result"
            v-for="student in row.students"
            :key="student.copy"
          >
            <label
              ><input
                type="checkbox"
                v-model="learners"
                :value="student.actor"
              />{{ actorName(student.actor) }}</label
            >
            · {{ student.submission ? "已提交" : "待提交" }}
            <span v-if="studentMetrics(student)" class="muted small">
              · {{ studentMetrics(student) }}
            </span>
            <button
              v-if="student.submission"
              :disabled="pending"
              @click="openGradeHistory(row.item, student.submission)"
            >
              差异与评价
            </button>
            <button
              :disabled="pending"
              @click="openReplay(row.item, student.copy)"
            >
              查看编辑回放
            </button>
            <button
              :disabled="pending"
              @click="requestNewTask([student.actor])"
            >
              布置练习
            </button>
          </li>
        </ul>
      </section>
      <button
        v-if="learners.length"
        :disabled="pending"
        @click="requestNewTask()"
      >
        为选中的 {{ learners.length }} 人布置练习
      </button>
      <form v-if="answer" class="inset stack" @submit.prevent="changeAnswer">
        <p>
          当前参考版本：{{ answer.answer.annotations.length }} 命题 ·
          {{ answer.answer.relations.length }} 关系 · 规范
          {{ answer.answer.notation.version }}
        </p>
        <label
          >更换为
          <select v-model="answerSource" aria-label="更换参考版本" required>
            <option value="">选择文书</option>
            <option v-for="doc in library" :key="doc.id" :value="doc.id">
              {{ libraryTitle(doc) }}
            </option>
          </select></label
        >
        <p class="muted small">
          仅可选择与题面原文和规范一致且已完成标注的文书。
        </p>
        <button :disabled="pending || !answerSource">确认更换</button>
      </form>
    </template>
    <ReplayPanel v-if="playback" :key="playback.copy" :cloud="playback.data" />
    <section v-if="evaluation" class="inset stack">
      <h3>评价历史</h3>
      <p v-if="evaluation.history && !evaluation.history.grades.length">
        暂无评价记录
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
        使用当前参考版本重批此提交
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
      已核对设置，开始新的操作
    </button>
    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>
