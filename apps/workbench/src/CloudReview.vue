<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import {
  displayNames,
  expression,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import { ApiError, workbenchApi, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import CloudStudentFeedback from "./CloudStudentFeedback.vue";
import DocumentSnapshot from "./DocumentSnapshot.vue";
import { compactMetrics } from "./feedbackMetrics";
import type { Assignment } from "./taskParticipation";
import { stageLabel } from "./taskDisplay";

const props = defineProps<{
  token: string;
  assignment: Assignment;
  teaching?: boolean;
}>();
const emit = defineEmits<{
  close: [];
  unauthorized: [failure: ApiError];
}>();
const api = workbenchApi(props.token);
const id = props.assignment.id;
const busy = ref(false);
const message = ref("");
const workflow = ref<ApiResult<"assignmentWorkflow">>();
const results = ref<ApiResult<"compareSubmissions">>();
const source = ref<ApiResult<"reviewSource">>();
const grading = ref<ApiResult<"gradeHistory">>();
const final = ref<ApiResult<"readFinal">>();
const ownVersion = ref<ApiResult<"assignmentVersion">>();
const selected = ref("");
const comment = ref("");
const isCompare = computed(() => Boolean(props.assignment.actions?.compare));
const isTeachingCompare = computed(() => props.teaching && isCompare.value);

function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  message.value = "";
  return action()
    .catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401)
        emit("unauthorized", error);
      else {
        if (error instanceof ApiError && [403, 404].includes(error.status)) {
          results.value =
            workflow.value =
            source.value =
            final.value =
            ownVersion.value =
              undefined;
        }
        message.value =
          error instanceof ApiError && error.status === 403
            ? "暂时无法查看。若你也负责标注这篇文书，请先独立提交。"
            : error instanceof Error
              ? error.message
              : "读取阶段信息失败";
      }
    })
    .finally(() => {
      busy.value = false;
    });
}
function refresh() {
  return run(async () => {
    if (isTeachingCompare.value) {
      results.value = await api.comparison(id);
      selected.value = results.value.rows[0]?.id ?? "";
      if (results.value.rows[0]) await readSource(results.value.rows[0].id);
    } else if (!isCompare.value) {
      workflow.value = await api.workflow(id);
    }
  });
}
async function readSource(submission: string) {
  grading.value = undefined;
  comment.value = "";
  source.value = await api.reviewSource(id, submission);
  selected.value = results.value?.rows.some((row) => row.id === submission)
    ? submission
    : "";
  if (props.assignment.taskDocumentId && props.teaching)
    grading.value = await api.gradeHistory(
      props.assignment.taskDocumentId,
      submission,
    );
}
function viewSource(submission: string) {
  return run(() => readSource(submission));
}
function saveComment() {
  return run(async () => {
    const item = props.assignment.taskDocumentId;
    const submission = source.value?.id;
    if (
      !item ||
      !submission ||
      !comment.value.trim() ||
      selected.value !== submission
    )
      return;
    await api.grade(item, {
      submission,
      review: comment.value.trim(),
    });
    grading.value = await api.gradeHistory(item, submission);
    comment.value = "";
  });
}
function viewFinal() {
  return run(async () => {
    final.value = undefined;
    try {
      final.value = await api.final(id);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404)
        message.value = "当前没有可查看的定稿";
      else throw error;
    }
  });
}
function displayElement(document: ArgumentDocument, markId: string) {
  return displayNames(document).get(markId) ?? "标注对象";
}
function displayLabel(document: ArgumentDocument, label: string | null) {
  return label ? (document.notation.labels[label] ?? "已分类命题") : "待分类";
}
watch(
  () => props.assignment.id,
  () => void refresh(),
);
onMounted(refresh);
</script>

<template>
  <section class="review-page stage-page">
    <div class="review-content stack">
      <header class="section-heading">
        <h2>
          {{
            isTeachingCompare
              ? "作业批阅"
              : props.assignment.role === "annotator" && props.teaching
                ? "查看反馈与定稿"
                : "阶段反馈与定稿"
          }}
        </h2>
        <div class="compact-actions">
          <button
            class="quiet"
            title="刷新"
            aria-label="刷新"
            :disabled="busy"
            @click="refresh"
          >
            <AppIcon name="rotate-ccw" :size="15" />
          </button>
          <button :disabled="busy" @click="emit('close')">
            {{ isTeachingCompare ? "返回作业" : "返回文书" }}
          </button>
        </div>
      </header>
      <CloudStudentFeedback
        v-if="teaching && assignment.role === 'annotator'"
        :token="token"
        :assignment-id="id"
        @unauthorized="emit('unauthorized', $event)"
      />
      <template v-if="workflow">
        <p>当前阶段：{{ stageLabel(workflow.stage) }}</p>
        <p v-for="warning in workflow.warnings" :key="warning">
          {{
            warning === "EARLY_ANNOTATIONS"
              ? "切分阶段已提前标注"
              : warning === "BOUNDARIES_CHANGED"
                ? "草稿边界与统一起点不同"
                : "请核对当前阶段提醒"
          }}
        </p>
        <div v-for="item in workflow.feedback" :key="item.id" class="inset">
          <p>{{ item.feedback }}</p>
          <button
            :disabled="busy"
            @click="
              run(async () => {
                ownVersion = await api.assignmentVersion(id, item.version);
              })
            "
          >
            查看反馈所指版本
          </button>
        </div>
        <div v-if="ownVersion" class="inset">
          <strong>本人提交</strong>
          <p v-for="mark in ownVersion.annotations" :key="mark.id">
            {{ displayElement(ownVersion, mark.id) }} ·
            {{ displayLabel(ownVersion, mark.label) }} ·
            {{ textAt(ownVersion.source.text, mark.span) }}
          </p>
        </div>
        <button v-if="!teaching" :disabled="busy" @click="viewFinal">
          对照本人提交与定稿
        </button>
        <div v-if="final" class="inset">
          <p>定稿对比</p>
          <ul v-if="final.differences">
            <li>
              边界缺少
              {{ final.differences.boundaries.missing.length }} 处，额外
              {{ final.differences.boundaries.extra.length }} 处
            </li>
            <li>标签差异 {{ final.differences.labels.different.length }} 处</li>
            <li>
              关系缺少
              {{ final.differences.relations.missing.length }} 处，额外
              {{ final.differences.relations.extra.length }} 处
            </li>
          </ul>
          <details v-if="final.work">
            <summary>本人提交标注</summary>
            <p v-for="mark in final.work.annotations" :key="mark.id">
              {{ displayElement(final.work, mark.id) }} ·
              {{ displayLabel(final.work, mark.label) }} ·
              {{ textAt(final.work.source.text, mark.span) }}
            </p>
          </details>
          <details>
            <summary>定稿标注</summary>
            <p v-for="mark in final.result.annotations" :key="mark.id">
              {{ displayElement(final.result, mark.id) }} ·
              {{ displayLabel(final.result, mark.label) }} ·
              {{ textAt(final.result.source.text, mark.span) }}
            </p>
          </details>
        </div>
      </template>
      <template v-if="isTeachingCompare && results">
        <p v-if="!results.rows.length">
          还没有学生提交{{ stageLabel(results.stage) }}结果。
        </p>
        <template v-else>
          <div class="compact-actions">
            <button
              v-for="(row, index) in results.rows"
              :key="row.id"
              :disabled="busy"
              :class="{ primary: selected === row.id }"
              @click="viewSource(row.id)"
            >
              {{ row.display || "学生 " + (index + 1) }}的作业 ·
              {{ row.body.annotations.length }} 个命题
            </button>
          </div>
          <div v-if="source" class="stack">
            <strong
              >{{
                results.rows.find((r) => r.id === source?.id)?.display ||
                "学生作业"
              }}
              · {{ source.body.annotations.length }} 个命题 ·
              {{ source.body.relations.length }} 条关系</strong
            >
            <div v-if="grading && grading.grades.length" class="stack inset">
              <strong>参考答案比对</strong>
              <p>
                {{ compactMetrics(grading.grades.at(-1)?.report.differences) }}
              </p>
              <p v-if="grading.grades.at(-1)?.report.review">
                评语 · {{ grading.grades.at(-1)?.report.review }}
              </p>
              <label
                >补充评语<textarea v-model="comment" maxlength="4000" />
              </label>
              <button
                :disabled="busy || !comment.trim() || selected !== source.id"
                @click="saveComment"
              >
                保存评语
              </button>
            </div>
            <DocumentSnapshot
              :key="source.id"
              title="查看完整原文、命题和关系"
              :document="source.body"
            />
          </div>
        </template>
        <details v-for="note in results.notes" :key="note.id" class="inset">
          <summary>{{ note.reason }}</summary>
          <small class="muted"
            >{{ note.outcome }} · {{ note.current ? "当前" : "历史" }}</small
          >
        </details>
      </template>
      <p v-if="message" role="status">{{ message }}</p>
    </div>
  </section>
</template>
