<script setup lang="ts">
import { pendingDisputes, agreementText } from "./cloudRules";
import { computed, onMounted, ref, watch } from "vue";
import {
  displayNames,
  expression,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import { useCloudWrite } from "./cloudWrite";
import DocumentSnapshot from "./DocumentSnapshot.vue";
import CloudStudentFeedback from "./CloudStudentFeedback.vue";
import type { Assignment } from "./taskParticipation";

const props = defineProps<{
  token: string;
  assignment: Assignment;
  teaching?: boolean;
  dirty: boolean;
  displayedVersion?: string;
  editorBusy?: boolean;
}>();
const emit = defineEmits<{
  close: [];
  confirmed: [assignmentId: string];
  reloadDraft: [];
  syncView: [assignmentId: string];
  adoptCut: [document: ArgumentDocument];
  unauthorized: [failure: ApiError];
}>();
const api = workbenchApi(props.token);
const id = props.assignment.id;
const openedVersion = props.displayedVersion;
const busy = ref(false);
const message = ref("");
const workflow = ref<ApiResult<"assignmentWorkflow">>();
const results = ref<ApiResult<"compareSubmissions">>();
const source = ref<ApiResult<"reviewSource">>();
const pastEvidence = ref<{
  decision: string;
  source: ApiResult<"reviewSource">;
}>();
const final = ref<ApiResult<"readFinal">>();
const ownVersion = ref<ApiResult<"assignmentVersion">>();
const selected = ref("");
const selectedElement = ref("");
const category = ref<ApiBody<"recordReview">["category"]>("label");
const outcome = ref<NonNullable<ApiBody<"recordReview">["outcome"]>>("comment");
const resolves = ref("");
const reason = ref("");
const feedback = ref("");
const decisionVersion = ref("");
const decisionTargets = ref<string[]>([]);
const decisionReason = ref("");
const lastDecision = ref<{ id: string; version: string }>();
const write = useCloudWrite();
const { status: writeStatus, needsRead, uncertain } = write;
const aligned = computed(
  () =>
    props.assignment.id === id &&
    props.assignment.actions?.compare &&
    Boolean(decisionVersion.value) &&
    openedVersion === decisionVersion.value &&
    props.displayedVersion === decisionVersion.value,
);
const publishedVersion = computed(
  () =>
    Boolean(decisionVersion.value && results.value?.current) &&
    (results.value?.decisions.find(({ id }) => id === results.value?.current)
      ?.result?.versionId === decisionVersion.value ||
      (lastDecision.value?.id === results.value?.current &&
        lastDecision.value?.version === decisionVersion.value)),
);
const canConfirm = computed(
  () =>
    aligned.value &&
    !props.dirty &&
    !props.editorBusy &&
    !needsRead.value &&
    !uncertain.value &&
    !publishedVersion.value,
);

watch([selected, resolves, outcome], () => {
  feedback.value = reason.value = selectedElement.value = "";
});
function resetEvidence() {
  source.value = undefined;
  pastEvidence.value = undefined;
  selected.value = resolves.value = "";
  decisionVersion.value = "";
  resetConfirmation();
}
function resetConfirmation() {
  decisionTargets.value = [];
  decisionReason.value = "";
}
watch(() => [props.displayedVersion, props.dirty], resetConfirmation);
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
      if (error instanceof ApiError && [403, 404].includes(error.status)) {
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
    if (props.assignment.actions?.compare) {
      const loaded = await write.read(readComparison);
      if (loaded && (lastDecision.value || uncertain.value))
        emit("syncView", id);
    } else {
      resetEvidence();
      results.value = undefined;
      workflow.value = await api.workflow(id);
    }
  });
}

async function readComparison() {
  resetEvidence();
  results.value = undefined;
  const [comparison, workspace] = await Promise.all([
    api.comparison(id),
    api.open(id),
  ]);
  if (
    workspace.assignment.id !== id ||
    workspace.assignment.versionId !== workspace.document.versionId ||
    workspace.assignment.stage !== comparison.stage
  )
    throw new Error("分派或阶段已变化，请刷新工作流后重新核对。");
  results.value = comparison;
  decisionVersion.value = workspace.assignment.actions?.decide
    ? workspace.document.versionId
    : "";
}

function confirmDecision() {
  return run(async () => {
    const current = results.value;
    const [first, ...rest] = decisionTargets.value;
    if (
      !canConfirm.value ||
      !current?.closed ||
      !decisionVersion.value ||
      !first ||
      !decisionReason.value.trim()
    )
      return;
    const version = decisionVersion.value;
    const body: ApiBody<"decideCase"> = {
      epoch: current.epoch,
      expectedFinal: current.current,
      version,
      targets: [first, ...rest],
      reason: decisionReason.value.trim(),
    };
    const decision = await write.send(
      () => api.decide(id, body),
      (result) => `已记录裁定 ${result.id} · 阶段编号 ${result.epoch}`,
      "裁定",
      "裁定依据已更新，请核对新的阶段、提交和草稿版本后重新确认",
    );
    if (decision) {
      lastDecision.value = { id: decision.id, version };
      emit("confirmed", id);
    }
    const loaded = await write.read(readComparison);
    if (!decision && loaded && uncertain.value) emit("syncView", id);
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

function viewPastEvidence(decision: string, submission: string) {
  return run(async () => {
    pastEvidence.value = undefined;
    const evidence = await api.reviewSource(id, submission);
    if (
      evidence.id !== submission ||
      evidence.body.versionId !== evidence.version
    )
      throw new Error("证据与选中的历史提交不一致，请刷新后核对。");
    pastEvidence.value = { decision, source: evidence };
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
    if (needsRead.value || uncertain.value) return;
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
    await write.send(
      () => api.review(id, body),
      (note) => `已记录裁定意见 ${note.id}`,
      "裁定意见",
      "其他窗口已更新裁定，请核对刷新后的证据再提交",
    );
    reason.value = feedback.value = "";
    await write.read(readComparison);
  });
}

onMounted(refresh);
</script>

<template>
  <div class="dialog-backdrop" @click.self="!busy && emit('close')">
    <section
      class="dialog dialog-wide stack"
      role="dialog"
      aria-modal="true"
      aria-label="云端工作流"
    >
      <header class="dialog-head">
        <h2>
          {{ assignment.actions?.compare ? "裁定与证据" : "阶段反馈与定稿" }}
        </h2>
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
      <div class="compact-actions">
        <button :disabled="busy" @click="refresh">
          <AppIcon name="rotate-ccw" :size="14" />刷新工作流
        </button>
      </div>
      <CloudStudentFeedback
        v-if="teaching && assignment.role === 'student'"
        :token="token"
        :assignment-id="id"
        @unauthorized="emit('unauthorized', $event)"
      />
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
        <p v-if="results.current">当前定稿 {{ results.current }}</p>
        <details
          v-for="decision in results.decisions"
          :key="decision.id"
          class="inset"
        >
          <summary>
            裁定记录 {{ decision.id }} ·
            {{ decision.stage === "cut" ? "统一切割" : "定稿"
            }}{{ decision.id === results.current ? "（当前）" : "" }}
          </summary>
          <div class="stack">
            <p>
              {{ decision.reviewer }} ·
              {{ new Date(decision.created).toLocaleString() }}
            </p>
            <p>裁定理由 {{ decision.reason }}</p>
            <p v-if="decision.previous">上一份裁定 {{ decision.previous }}</p>
            <p
              v-for="pair in decision.agreement ?? []"
              :key="pair.actors.join('/')"
            >
              {{ pair.actors.join(" / ") }} · 当次一致率
              {{ agreementText(pair) }}
            </p>
            <DocumentSnapshot
              v-if="decision.result"
              title="裁定成果"
              :document="decision.result"
            />
            <button
              v-for="submission in decision.reviewed"
              :key="submission"
              :disabled="busy"
              @click="viewPastEvidence(decision.id, submission)"
            >
              查看裁定依据 {{ submission }}
            </button>
            <DocumentSnapshot
              v-if="pastEvidence?.decision === decision.id"
              :key="pastEvidence.source.id"
              :title="'引用提交 · ' + pastEvidence.source.actor"
              :document="pastEvidence.source.body"
            />
          </div>
        </details>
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
          <button
            v-if="results.stage === 'cut'"
            :disabled="busy || !selected"
            @click="emit('adoptCut', source.body)"
          >
            采用这份切割作为裁定草稿
          </button>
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
            :disabled="
              busy ||
              needsRead ||
              uncertain ||
              (outcome === 'resolved' ? !resolves : !selected)
            "
          >
            保存裁定意见
          </button>
        </form>
        <form
          v-if="decisionVersion && results.closed"
          class="inset stack"
          @submit.prevent="confirmDecision"
        >
          <h3>{{ results.stage === "cut" ? "确认统一切割" : "确认定稿" }}</h3>
          <p v-if="aligned">采用已保存的裁定草稿 {{ decisionVersion }}。</p>
          <p v-else>
            云端裁定稿为
            {{
              decisionVersion
            }}。请载入并核对编辑器中的原文、标注和关系，再打开裁定窗口。
          </p>
          <button
            v-if="!aligned"
            type="button"
            :disabled="busy || dirty || editorBusy"
            @click="emit('reloadDraft')"
          >
            载入云端裁定稿
          </button>
          <p v-if="dirty">请先处理本机修改、待同步操作或版本冲突。</p>
          <p v-if="publishedVersion">
            此版本已发布。保存新的裁定稿后可以再次确认。
          </p>
          <p v-if="results.agreement.some((pair) => pair.warn)">
            存在切割一致率提醒。核对依据后仍可确认。
          </p>
          <label v-for="row in results.rows" :key="row.id">
            <input
              v-model="decisionTargets"
              type="checkbox"
              :value="row.id"
              :disabled="busy"
            />
            引用 {{ row.actor }} 的提交 {{ row.version }}
          </label>
          <label>确认理由 <textarea v-model="decisionReason" required /></label>
          <button
            class="primary"
            :disabled="
              busy ||
              !canConfirm ||
              !decisionTargets.length ||
              !decisionReason.trim()
            "
          >
            {{ results.stage === "cut" ? "提交统一切割" : "提交定稿" }}
          </button>
        </form>
      </template>
      <p v-if="writeStatus" role="status">{{ writeStatus }}</p>
      <button
        v-if="uncertain && !needsRead && results"
        :disabled="busy"
        @click="write.reset()"
      >
        已核对记录，开始新的确认
      </button>
      <p v-if="message" role="status">{{ message }}</p>
      <button :disabled="busy" @click="emit('close')">关闭</button>
    </section>
  </div>
</template>
