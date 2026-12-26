<script setup lang="ts">
import { onMounted, ref } from "vue";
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

onMounted(refresh);
</script>

<template>
  <section class="inset stack">
    <h3>教学反馈</h3>
    <button :disabled="busy" @click="refresh">刷新反馈状态</button>
    <template v-if="policy">
      <p>
        此练习{{
          policy.policy.record
            ? "会记录云端保存的时间和版本供教师回放"
            : "已关闭编辑记录"
        }}。
      </p>
      <p v-if="policy.policy.feedback === 'manual' && !policy.released">
        教师尚未发布反馈。
      </p>
      <template v-else>
        <button
          v-if="
            policy.policy.feedback === 'live' ||
            (policy.policy.mode === 'demo' && policy.released)
          "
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
