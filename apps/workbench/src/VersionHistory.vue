<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { ApiError, workbenchApi, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import type { LocalEntry } from "./library";
import {
  buildVersionHistory,
  versionDescription,
  versionName,
  versionTagLabels,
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
  restoreDraft: [document: ArgumentDocument];
  openCopy: [{ document: ArgumentDocument; versionId: string; label: string }];
  unauthorized: [failure: ApiError];
}>();
const api = computed(() => workbenchApi(props.token));
const server = ref<ApiResult<"assignmentHistory">>();
const busy = ref(false);
const loadingVersion = ref("");
const message = ref("");
const receipt = ref<{ id: string; versionId: string; submission: string }>();
const versions = computed(() =>
  buildVersionHistory({
    current: props.entry.document,
    updated: props.entry.updated,
    checkpoints: props.entry.checkpoints,
    assignment: Boolean(props.entry.assignment),
    savedVersion: props.entry.savedVersion,
    dirty: props.entry.dirty,
    conflict: props.entry.conflict,
    serverVersions: server.value?.versions,
    submissions: server.value?.submissions,
  }),
);

function handleError(failure: unknown, fallback: string) {
  if (failure instanceof ApiError && failure.status === 401)
    emit("unauthorized", failure);
  else if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
    server.value = undefined;
    message.value = failure.message;
  } else message.value = failure instanceof Error ? failure.message : fallback;
}

async function load() {
  const assignment = props.entry.assignment;
  if (!assignment || !props.token) return;
  busy.value = true;
  message.value = "";
  try {
    server.value = await api.value.assignmentHistory(assignment.id);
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
  if (!props.entry.assignment || !props.token) {
    message.value = "当前无法读取该版本内容";
    return;
  }
  loadingVersion.value = version.versionId;
  message.value = "";
  void api.value
    .assignmentVersion(props.entry.assignment.id, version.versionId)
    .then((document) => {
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
    handleError(failure, "找回回执失败");
  } finally {
    busy.value = false;
  }
}

function canCopy(version: UnifiedVersion) {
  return !props.entry.assignment && !version.current && !!version.document;
}

function canRestore(version: UnifiedVersion) {
  return (
    Boolean(props.entry.assignment) &&
    !version.current &&
    !!version.document &&
    (version.tags.includes("draft") || version.tags.includes("conflict"))
  );
}

function openCopyVersion(version: UnifiedVersion) {
  if (version.document)
    emit("openCopy", {
      document: version.document,
      versionId: version.versionId,
      label: versionName(version),
    });
}

function restoreVersion(version: UnifiedVersion) {
  if (version.document) emit("restoreDraft", version.document);
}

onMounted(load);
</script>

<template>
  <div class="dialog-backdrop" @click.self="!busy && emit('close')">
    <section
      class="dialog dialog-wide stack"
      role="dialog"
      aria-modal="true"
      aria-label="版本历史"
    >
      <header class="dialog-head">
        <div>
          <h2>版本历史</h2>
          <p class="version-subtitle">
            {{ entry.title }}{{ entry.dirty ? " · 有未同步修改" : "" }}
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
          v-if="entry.assignment"
          class="btn-sm"
          :disabled="busy"
          @click="load"
        >
          <AppIcon name="rotate-ccw" :size="14" />刷新版本历史
        </button>
      </div>
      <p v-if="message" role="status" class="form-error">{{ message }}</p>
      <p v-if="!versions.length" class="empty-message">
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
              <span v-if="version.author">· {{ version.author }}</span>
              <span v-if="version.submissions.length">
                · 提交 {{ version.submissions.length }} 次</span
              >
            </div>
            <div v-if="version.submissions.length" class="version-submissions">
              <div
                v-for="submission in version.submissions"
                :key="submission.id"
                class="version-submission"
              >
                <span>
                  提交 · {{ submission.stage }} ·
                  {{ new Date(submission.created).toLocaleString() }}
                </span>
                <button
                  v-if="submission.operationId"
                  class="btn-sm quiet"
                  :disabled="busy"
                  @click="recover(version, submission)"
                >
                  找回原回执
                </button>
                <small v-else>历史提交无操作号</small>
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
              v-if="canCopy(version)"
              class="btn-sm quiet"
              :disabled="busy"
              @click="openCopyVersion(version)"
            >
              另存为独立副本
            </button>
            <button
              v-if="canRestore(version)"
              class="btn-sm quiet"
              :disabled="busy"
              @click="restoreVersion(version)"
            >
              恢复为当前草稿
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
