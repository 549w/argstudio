<script setup lang="ts">
import { vModalFocus } from "./modalFocus";
import { computed, onMounted, ref } from "vue";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { ApiError, workbenchApi, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import type { CloudRevision, LocalEntry } from "./library";
import { stageLabel } from "./taskDisplay";
import {
  buildVersionHistory,
  versionDescription,
  versionName,
  versionTagLabels,
  type AgentBatch,
  type UnifiedVersion,
  type VersionSubmission,
  type VersionTag,
} from "./versionHistory";

const props = defineProps<{ entry: LocalEntry; token: string }>();
const emit = defineEmits<{
  close: [];
  preview: [
    {
      document: ArgumentDocument;
      versionId: string;
      time: number;
      timeText?: string;
      tags: VersionTag[];
    },
  ];
  restore: [document: ArgumentDocument];
  copyVersion: [versionId: string];
  undone: [batch: AgentBatch];
  unauthorized: [failure: ApiError];
}>();
const api = computed(() => workbenchApi(props.token));
const server = ref<ApiResult<"assignmentHistory">>();
const cloudHistory = ref<CloudRevision[]>();
const batches = ref<AgentBatch[]>([]);
const busy = ref(false);
const loadingVersion = ref("");
const message = ref("");
const receipt = ref<{ id: string; versionId: string; submission: string }>();
const versions = computed(() =>
  props.entry.sample
    ? []
    : buildVersionHistory({
        current: props.entry.document,
        updated: props.entry.updated,
        savedVersion: props.entry.savedVersion ?? props.entry.cloud?.head,
        dirty: props.entry.dirty,
        serverVersions: props.entry.assignment
          ? server.value?.versions
          : (cloudHistory.value ?? props.entry.cloud?.history),
        submissions: server.value?.submissions,
        batches: batches.value,
      }),
);

function handleError(failure: unknown, fallback: string) {
  if (failure instanceof ApiError && failure.status === 401)
    emit("unauthorized", failure);
  else if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
    server.value = undefined;
    cloudHistory.value = undefined;
    batches.value = [];
    message.value = failure.message;
  } else message.value = failure instanceof Error ? failure.message : fallback;
}

async function load() {
  if (!props.token) return;
  busy.value = true;
  message.value = "";
  try {
    if (props.entry.assignment) {
      const [history, batchRows] = await Promise.all([
        api.value.assignmentHistory(props.entry.assignment.id),
        api.value.assignmentAgentBatches(props.entry.assignment.id),
      ]);
      server.value = history;
      batches.value = batchRows;
    } else if (props.entry.cloud) {
      const [value, batchRows] = await Promise.all([
        api.value.document(props.entry.cloud.id),
        api.value.documentAgentBatches(props.entry.cloud.id),
      ]);
      cloudHistory.value = value.history;
      batches.value = batchRows;
    }
  } catch (failure) {
    handleError(failure, "读取版本历史失败");
  } finally {
    busy.value = false;
  }
}

function formatTime(version: UnifiedVersion) {
  if (version.timeText) return new Date(version.timeText).toLocaleString();
  return version.time ? new Date(version.time).toLocaleString() : "时间未提供";
}

function dateTime(version: UnifiedVersion) {
  const date = version.timeText
    ? new Date(version.timeText)
    : new Date(version.time);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

async function loadDocument(version: UnifiedVersion) {
  if (version.document) return version.document;
  if (props.entry.assignment && props.token)
    return api.value.assignmentVersion(
      props.entry.assignment.id,
      version.versionId,
    );
  if (props.entry.cloud && props.token)
    return api.value.revision(props.entry.cloud.id, version.versionId);
  return undefined;
}

function previewVersion(version: UnifiedVersion) {
  if (loadingVersion.value || busy.value) return;
  if (version.document) {
    emit("preview", {
      document: version.document,
      versionId: version.versionId,
      time: version.time,
      timeText: version.timeText,
      tags: version.tags,
    });
    return;
  }
  if (!props.token) {
    message.value = "请先微信登录后预览历史版本";
    return;
  }
  loadingVersion.value = version.versionId;
  message.value = "";
  void loadDocument(version)
    .then((document) => {
      if (!document) throw new Error("当前无法读取该版本内容");
      emit("preview", {
        document,
        versionId: version.versionId,
        time: version.time,
        timeText: version.timeText,
        tags: version.tags,
      });
    })
    .catch((failure: unknown) => handleError(failure, "读取历史版本失败"))
    .finally(() => {
      loadingVersion.value = "";
    });
}

function restoreVersion(version: UnifiedVersion) {
  if (loadingVersion.value || busy.value) return;
  loadingVersion.value = version.versionId;
  message.value = "";
  void loadDocument(version)
    .then((document) => {
      if (!document) throw new Error("当前无法读取该版本内容");
      emit("restore", document);
    })
    .catch((failure: unknown) => handleError(failure, "读取历史版本失败"))
    .finally(() => {
      loadingVersion.value = "";
    });
}

async function recover(version: UnifiedVersion, submission: VersionSubmission) {
  const assignment = props.entry.assignment;
  if (!submission.operationId || !assignment || busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    const result = await api.value.submissionReceipt(assignment.id, {
      id: submission.id,
      version: submission.version,
      stage: submission.stage,
      created: submission.created,
      operationId: submission.operationId,
    });
    if (!result) throw new Error("未找到原回执");
    receipt.value = {
      id: result.id,
      versionId: result.versionId,
      submission: submission.id,
    };
    message.value = "";
  } catch (failure) {
    handleError(failure, "核对回执失败");
  } finally {
    busy.value = false;
  }
}

function batchSummary(batch: AgentBatch) {
  const { annotations, relations, layoutChanged } = batch.summary;
  const parts: string[] = [];
  if (annotations.added) parts.push(`新增 ${annotations.added} 个命题`);
  if (annotations.updated) parts.push(`修改 ${annotations.updated} 个命题`);
  if (annotations.removed) parts.push(`删除 ${annotations.removed} 个命题`);
  if (relations.added) parts.push(`新增 ${relations.added} 条关系`);
  if (relations.updated) parts.push(`修改 ${relations.updated} 条关系`);
  if (relations.removed) parts.push(`删除 ${relations.removed} 条关系`);
  if (layoutChanged) parts.push("调整图示布局");
  return parts.length ? parts.join("、") : "没有可见内容变化";
}

function currentServerHead() {
  return (
    props.entry.savedVersion ??
    props.entry.cloud?.head ??
    props.entry.assignment?.versionId ??
    props.entry.document.versionId
  );
}

function isLatestBatch(batch: AgentBatch) {
  return batch.resultVersion === currentServerHead();
}

const canUndoNow = computed(
  () =>
    !props.entry.sample &&
    !props.entry.dirty &&
    !props.entry.pendingSave &&
    !props.entry.conflict &&
    !props.entry.pendingSubmission &&
    !busy.value,
);

async function undoBatch(batch: AgentBatch) {
  if (busy.value || !canUndoNow.value) return;
  busy.value = true;
  message.value = "";
  try {
    await api.value.undoAgentBatch(batch.id);
    await load();
    emit("undone", batch);
    message.value = "已撤销该批修改，撤销结果保留为新的版本。";
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 409)
      message.value =
        "该批修改之后已有新的编辑，无法直接撤销。可只读预览历史版本后手动恢复需要的内容。";
    else handleError(failure, "撤销该批修改失败");
  } finally {
    busy.value = false;
  }
}

function canCopy(version: UnifiedVersion) {
  return (
    !version.current &&
    !props.entry.sample &&
    Boolean(props.entry.cloud || props.entry.assignment)
  );
}

function copyVersion(version: UnifiedVersion) {
  if (!props.token) {
    message.value = "请先微信登录后另存为独立副本";
    return;
  }
  if (loadingVersion.value || busy.value) return;
  emit("copyVersion", version.versionId);
}

onMounted(load);
</script>

<template>
  <div class="dialog-backdrop" @click.self="!busy && emit('close')">
    <section
      class="dialog dialog-wide stack"
      role="dialog"
      v-modal-focus="() => !busy && emit('close')"
      aria-modal="true"
      aria-label="版本历史"
    >
      <header class="dialog-head">
        <div>
          <h2>版本历史</h2>
          <p class="version-subtitle">
            {{ entry.title }}{{ entry.dirty ? " · 有未保存的修改" : "" }}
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
      <div class="compact-actions">
        <button
          v-if="entry.cloud || entry.assignment"
          class="btn-sm"
          :disabled="busy"
          @click="load"
        >
          <AppIcon name="rotate-ccw" :size="14" />刷新版本历史
        </button>
      </div>
      <p v-if="entry.sample" class="empty-message">
        体验案例不会保存版本。创建正式文书后可查看版本历史。
      </p>
      <p v-if="message" role="status" class="form-error">{{ message }}</p>
      <p v-if="!entry.sample && !versions.length" class="empty-message">
        当前还没有可显示的版本。
      </p>
      <ol v-else class="version-timeline" aria-label="版本时间线">
        <li
          v-for="version in versions"
          :key="version.versionId"
          class="version-entry"
          :class="{ current: version.current }"
        >
          <span class="version-marker" aria-hidden="true"></span>
          <div class="version-main">
            <div class="version-top">
              <time class="version-time" :datetime="dateTime(version)">{{
                formatTime(version)
              }}</time>
              <span class="version-tags">
                <span
                  v-for="tag in version.tags"
                  :key="tag"
                  class="version-tag"
                  :class="`tag-${tag}`"
                  >{{ versionTagLabels[tag] }}</span
                >
              </span>
            </div>
            <div class="version-meta">
              <span>{{ versionDescription(version) }}</span>
            </div>
            <div v-if="version.batch" class="version-batch">
              <p>
                <strong>{{ version.batch.clientName }}</strong>
                发起的外部应用编辑 · {{ batchSummary(version.batch) }}
              </p>
              <details v-if="version.batch.changes.length">
                <summary>查看修改内容</summary>
                <ul>
                  <li
                    v-for="(change, index) in version.batch.changes"
                    :key="index"
                  >
                    {{ change }}
                  </li>
                </ul>
              </details>
              <p v-if="version.batch.undoneAt" class="muted small">
                该批次已撤销，撤销结果保留为新版本。
              </p>
              <template v-else>
                <p v-if="!isLatestBatch(version.batch)" class="muted small">
                  此批次之后已有新的编辑，无法直接撤销；可只读预览历史版本后手动恢复需要的内容。
                </p>
                <button
                  v-else
                  class="btn-sm quiet"
                  :disabled="!canUndoNow"
                  @click="undoBatch(version.batch)"
                >
                  撤销该批修改
                </button>
                <p
                  v-if="isLatestBatch(version.batch) && !canUndoNow && !busy"
                  class="muted small"
                >
                  请先保存或处理当前未保存的修改，再撤销该批修改。
                </p>
              </template>
            </div>
            <div v-if="version.undoOf" class="version-batch">
              <p class="muted small">
                已撤销 <strong>{{ version.undoOf.clientName }}</strong> 的修改。
              </p>
            </div>
            <div v-if="version.submissions.length" class="version-submissions">
              <div
                v-for="submission in version.submissions"
                :key="submission.id"
                class="version-submission"
              >
                <span>
                  已提交（{{ stageLabel(submission.stage) }}） ·
                  {{ new Date(submission.created).toLocaleString() }}
                </span>
                <button
                  v-if="submission.operationId"
                  class="btn-sm quiet"
                  :disabled="busy"
                  @click="recover(version, submission)"
                >
                  核对提交回执
                </button>
                <p
                  v-if="receipt && receipt.submission === submission.id"
                  class="receipt-line"
                  role="status"
                >
                  原提交回执已确认
                </p>
              </div>
            </div>
          </div>
          <div class="version-actions">
            <button
              v-if="!version.current"
              class="btn-sm"
              :disabled="!!loadingVersion || busy"
              @click="previewVersion(version)"
            >
              <AppIcon name="eye" :size="14" />
              {{
                loadingVersion === version.versionId ? "读取中…" : "只读预览"
              }}
            </button>
            <button
              v-if="!version.current && !entry.sample"
              class="btn-sm quiet"
              :disabled="busy || !!loadingVersion"
              @click="restoreVersion(version)"
            >
              {{ entry.cloud ? "恢复为当前版本" : "载入历史版本" }}
            </button>
            <button
              v-if="canCopy(version)"
              class="btn-sm quiet"
              :disabled="busy"
              @click="copyVersion(version)"
            >
              {{ entry.assignment ? "放入我的文书库" : "复制该版本" }}
            </button>
          </div>
        </li>
      </ol>
      <footer class="dialog-actions">
        <button @click="emit('close')">关闭</button>
      </footer>
    </section>
  </div>
</template>
