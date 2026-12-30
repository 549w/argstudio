<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ApiError, workbenchApi, type ApiResult } from "./api";
import GradeDetails from "./GradeDetails.vue";
import { stageLabel } from "./taskDisplay";

const props = defineProps<{ token: string; assignmentId: string }>();
const emit = defineEmits<{ unauthorized: [failure: ApiError] }>();
const api = workbenchApi(props.token);
const policy = ref<ApiResult<"readPolicy">>();
const submissions = ref<ApiResult<"assignmentHistory">["submissions"]>([]);
const feedback = ref<ApiResult<"feedback">>();
const work = ref<ApiResult<"assignmentVersion">>();
const selected = ref("");
const busy = ref(false);
const message = ref("");

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  message.value = "";
  feedback.value = work.value = undefined;
  try {
    await action();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401)
      emit("unauthorized", error);
    else {
      if (error instanceof ApiError && [403, 404].includes(error.status)) {
        policy.value = undefined;
        submissions.value = [];
        selected.value = "";
      }
      message.value =
        error instanceof Error ? error.message : "暂时无法读取教学反馈";
    }
  } finally {
    busy.value = false;
  }
}

function refresh() {
  return run(async () => {
    const [next, history] = await Promise.all([
      api.lessonPolicy(props.assignmentId),
      api.assignmentHistory(props.assignmentId),
    ]);
    policy.value = next;
    submissions.value = history.submissions;
    selected.value = history.submissions.at(-1)?.id ?? "";
  });
}

function readFeedback(submission?: string) {
  return run(async () => {
    const result = await api.lessonFeedback(
      props.assignmentId,
      submission ? { submission } : {},
    );
    const version = await api.assignmentVersion(
      props.assignmentId,
      result.report.workVersion,
    );
    if (version.versionId !== result.report.workVersion)
      throw new Error("取得的作答版本与评价不一致，请刷新后再试。");
    work.value = version;
    feedback.value = result;
  });
}

const progressSteps = computed(() => {
  if (!policy.value) return [];
  const submitted = submissions.value.length > 0;
  const mode = policy.value.policy.feedback;
  const ready =
    mode === "live" ||
    ((mode === "submitted" || mode === "live") && submitted) ||
    (mode === "manual" && policy.value.released);
  return [
    { label: "领取练习", state: "done", hint: "已获得练习" },
    {
      label: "完成标注",
      state: submitted ? "done" : "active",
      hint: submitted ? "已提交" : "完成后提交",
    },
    {
      label: "查看反馈",
      state: ready ? "active" : "pending",
      hint: ready
        ? "可查看参考答案与差异"
        : mode === "manual"
          ? "等待教师发布"
          : "提交后开放",
    },
  ];
});

onMounted(refresh);
</script>

<template>
  <section class="inset stack">
    <h3>教学反馈</h3>
    <ol v-if="progressSteps.length" class="student-steps" aria-label="练习进度">
      <li
        v-for="step in progressSteps"
        :key="step.label"
        :class="`is-${step.state}`"
      >
        <span class="step-marker" aria-hidden="true"></span>
        <strong>{{ step.label }}</strong>
        <small>{{ step.hint }}</small>
      </li>
    </ol>
    <button :disabled="busy" @click="refresh">刷新反馈状态</button>
    <template v-if="policy">
      <p>
        此练习{{
          policy.policy.record
            ? "已开启过程记录：会记录保存的时间和版本，供本任务教师回放查看；不记录按键或屏幕。"
            : "未开启过程记录：不会采集或向教师披露你的编辑过程。"
        }}
      </p>
      <p v-if="policy.policy.feedback === 'manual' && !policy.released">
        教师尚未发布反馈。
      </p>
      <template v-else>
        <button
          v-if="policy.policy.feedback === 'live'"
          :disabled="busy"
          @click="readFeedback()"
        >
          预览已保存作答的反馈
        </button>
        <template v-if="submissions.length">
          <label
            >已提交作答
            <select
              v-model="selected"
              :disabled="busy"
              @change="feedback = work = undefined"
            >
              <option
                v-for="entry in submissions"
                :key="entry.id"
                :value="entry.id"
              >
                {{ stageLabel(entry.stage) }}阶段提交
              </option>
            </select>
          </label>
          <button :disabled="busy || !selected" @click="readFeedback(selected)">
            查看该次提交的评价
          </button>
        </template>

        <p v-else-if="policy.policy.feedback === 'submitted'">
          提交作答后可以查看反馈。
        </p>
      </template>
    </template>
    <GradeDetails v-if="feedback" :report="feedback.report" :work="work" />
    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>

<style scoped>
.student-steps {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  list-style: none;
  margin: 0;
  padding: 0;
}
.student-steps li {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--border-soft, #e3e3e3);
  border-radius: 10px;
  background: #fff;
}
.student-steps li.is-pending {
  opacity: 0.55;
}
.step-marker {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  border: 1.5px solid #999;
}
.student-steps li.is-done .step-marker {
  background: #1f1f1f;
  border-color: #1f1f1f;
}
.student-steps li.is-active .step-marker {
  border-color: #1f1f1f;
  box-shadow: inset 0 0 0 2px #1f1f1f;
}
.student-steps strong {
  font-size: 12.5px;
}
.student-steps small {
  font-size: 11px;
  color: var(--muted, #777);
}
@media (max-width: 640px) {
  .student-steps {
    grid-template-columns: 1fr;
  }
}
</style>
