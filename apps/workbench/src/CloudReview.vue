<script setup lang="ts">
import { pendingDisputes, agreementText } from "./cloudRules";
import { onMounted, ref, watch } from "vue";
import { displayNames, expression, textAt } from "@arg/annotation-engine";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import type { Assignment } from "./taskParticipation";

const props = defineProps<{
  token: string;
  assignment: Assignment;
  teaching?: boolean;
}>();
const emit = defineEmits<{ close: []; unauthorized: [failure: ApiError] }>();
const api = workbenchApi(props.token);
const id = props.assignment.id;
const busy = ref(false);
const message = ref("");
const workflow = ref<ApiResult<"assignmentWorkflow">>();
const results = ref<ApiResult<"compareSubmissions">>();
const source = ref<ApiResult<"reviewSource">>();
const final = ref<ApiResult<"readFinal">>();
const ownVersion = ref<ApiResult<"assignmentVersion">>();
const selected = ref("");
const selectedElement = ref("");
const category = ref<ApiBody<"recordReview">["category"]>("label");
const outcome = ref<NonNullable<ApiBody<"recordReview">["outcome"]>>("comment");
const resolves = ref("");
const reason = ref("");
const feedback = ref("");

watch([selected, resolves, outcome], () => {
  feedback.value = reason.value = selectedElement.value = "";
});
function resetEvidence() {
  source.value = undefined;
  selected.value = resolves.value = "";
}
async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    await action();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401)
      emit("unauthorized", error);
    else {
      if (error instanceof ApiError && error.status === 403) {
        resetEvidence();
        results.value =
          workflow.value =
          source.value =
          final.value =
          ownVersion.value =
            undefined;
      }
      message.value =
        error instanceof Error ? error.message : "读取裁定信息失败";
    }
  } finally {
    busy.value = false;
  }
}

function refresh() {
  return run(async () => {
    resetEvidence();
    if (props.assignment.actions?.compare)
      results.value = await api.comparison(id);
    else workflow.value = await api.workflow(id);
  });
}

function viewSource(submission: string) {
  return run(async () => {
    source.value = await api.reviewSource(id, submission);
    selected.value = results.value?.rows.some((row) => row.id === submission)
      ? submission
      : "";
    selectedElement.value = "";
  });
}

function viewFinal() {
  return run(async () => {
    final.value = undefined;
    try {
      final.value = await api.final(id);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404)
        message.value = "本分派暂无可查看的定稿";
      else throw error;
    }
  });
}

function record() {
  return run(async () => {
    const resolution = results.value?.notes.find(
      (note) => note.id === resolves.value,
    );
    const targets =
      outcome.value === "resolved" ? resolution?.targets : [selected.value];
    if (!targets?.[0] || !reason.value.trim()) return;
    const body: ApiBody<"recordReview"> = {
      category: category.value,
      reason: reason.value.trim(),
      targets: [targets[0], ...targets.slice(1)],
      outcome: outcome.value,
    };
    if (outcome.value === "resolved" && resolution)
      body.resolves = resolution.id;
    if (body.targets.length === 1 && feedback.value.trim() && !props.teaching)
      body.feedback = feedback.value.trim();
    if (source.value?.id === body.targets[0] && selectedElement.value)
      body.anchors = [
        { submission: source.value.id, element: selectedElement.value },
      ];
    try {
      await api.review(id, body);
      reason.value = feedback.value = resolves.value = "";
      results.value = await api.comparison(id);
      message.value = "已记录裁定意见";
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        results.value = await api.comparison(id);
        source.value = undefined;
        resolves.value = selected.value = selectedElement.value = "";
        message.value = "其他窗口已更新裁定，请核对刷新后的证据再提交。";
      } else throw error;
    }
  });
}

onMounted(refresh);
</script>

<template>
  <div class="dialog-backdrop" @click.self="!busy && emit('close')">
    <section
      class="dialog stack"
      role="dialog"
      aria-modal="true"
      aria-label="云端工作流"
    >
      <h2>
        {{ assignment.actions?.compare ? "裁定与证据" : "阶段反馈与定稿" }}
      </h2>
      <button :disabled="busy" @click="refresh">刷新工作流</button>
      <template v-if="workflow">
        <p>阶段 {{ workflow.stage }} · 保存版本 {{ workflow.versionId }}</p>
        <p v-for="warning in workflow.warnings" :key="warning">
          {{
            warning === "EARLY_ANNOTATIONS"
              ? "切分阶段已提前标注"
              : warning === "BOUNDARIES_CHANGED"
                ? "草稿边界与统一起点不同"
                : warning
          }}
        </p>
        <div v-for="item in workflow.feedback" :key="item.id" class="inset">
          <p>{{ item.feedback }}</p>
          <small
            >提交 {{ item.submission }} · 版本 {{ item.version }} ·
            {{ item.elements.join("、") }}</small
          >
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
          <strong>本人提交 {{ ownVersion.versionId }}</strong>
          <p v-for="mark in ownVersion.annotations" :key="mark.id">
            {{ mark.id }} · {{ mark.label }} ·
            {{ textAt(ownVersion.source.text, mark.span) }}
          </p>
        </div>
        <button v-if="!teaching" :disabled="busy" @click="viewFinal">
          对照本人提交与定稿
        </button>
        <div v-if="final" class="inset">
          <p>
            定稿 {{ final.result.versionId }} · 本人引用版本
            {{ final.work?.versionId ?? "无" }}
          </p>
          <ul v-if="final.differences">
            <li>
              边界缺少
              {{
                final.differences.boundaries.missing.join("、") || "无"
              }}，额外
              {{ final.differences.boundaries.extra.join("、") || "无" }}
            </li>
            <li>标签差异 {{ final.differences.labels.different.length }} 处</li>
            <li>
              关系缺少
              {{ final.differences.relations.missing.join("、") || "无" }}，额外
              {{ final.differences.relations.extra.join("、") || "无" }}
            </li>
          </ul>
          <details v-if="final.work">
            <summary>本人提交标注</summary>
            <p v-for="mark in final.work.annotations" :key="mark.id">
              {{ mark.id }} · {{ mark.label }} ·
              {{ textAt(final.work.source.text, mark.span) }}
            </p>
          </details>
          <details>
            <summary>定稿标注</summary>
            <p v-for="mark in final.result.annotations" :key="mark.id">
              {{ mark.id }} · {{ mark.label }} ·
              {{ textAt(final.result.source.text, mark.span) }}
            </p>
          </details>
        </div>
      </template>
      <template v-if="results">
        <p>阶段 {{ results.stage }} · {{ results.rows.length }} 份当前提交</p>
        <p v-for="pair in results.agreement" :key="pair.actors.join()">
          {{ pair.actors.join(" / ") }} · 切割一致率 {{ agreementText(pair) }}
        </p>
        <button
          v-for="row in results.rows"
          :key="row.id"
          :disabled="busy"
          @click="viewSource(row.id)"
        >
          {{ row.actor }} · {{ row.version }}
        </button>
        <div v-if="source" class="inset">
          <strong>证据 {{ source.version }}</strong>
          <p>{{ source.body.source.text }}</p>
          <label
            >定位要素
            <select v-model="selectedElement">
              <option value="">整份提交</option>
              <option
                v-for="[element, label] in displayNames(source.body)"
                :key="element"
                :value="element"
              >
                {{ label }} · {{ expression(source.body, element) }}
              </option>
            </select></label
          >
        </div>
        <div v-for="note in results.notes" :key="note.id" class="inset">
          <p>{{ note.reason }}</p>
          <small
            >{{ note.outcome }} · {{ note.current ? "当前" : "历史" }}</small
          >
          <button
            v-for="target in note.targets"
            :key="target"
            :disabled="busy"
            @click="viewSource(target)"
          >
            查看原证据 {{ target }}
          </button>
        </div>
        <form class="stack" @submit.prevent="record">
          <label
            >分类
            <select v-model="category">
              <option value="label">标签</option>
              <option value="cut">切分</option>
              <option value="relation">关系</option>
              <option value="graph">图示</option>
              <option value="expert">专业判断</option>
            </select></label
          >
          <label
            >意见类型
            <select v-model="outcome">
              <option value="comment">意见</option>
              <option value="disputed">提出争议</option>
              <option value="resolved">解决争议</option>
            </select></label
          >
          <label v-if="outcome === 'resolved'"
            >待解决争议
            <select v-model="resolves" required>
              <option value="">选择一条争议</option>
              <option
                v-for="note in pendingDisputes(results.notes)"
                :key="note.id"
                :value="note.id"
              >
                {{ note.reason }}
              </option>
            </select>
          </label>
          <label>裁定理由 <textarea v-model="reason" required /></label>
          <label v-if="!teaching"
            >发给作者的定向反馈 <textarea v-model="feedback" />
          </label>
          <button
            class="primary"
            :disabled="busy || (outcome === 'resolved' ? !resolves : !selected)"
          >
            保存裁定意见
          </button>
        </form>
      </template>
      <p v-if="message" role="status">{{ message }}</p>
      <button :disabled="busy" @click="emit('close')">关闭</button>
    </section>
  </div>
</template>
