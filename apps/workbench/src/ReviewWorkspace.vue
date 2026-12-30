<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import {
  displayNames,
  expression,
  orderedAnnotations,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import { ApiError, workbenchApi, type ApiBody } from "./api";
import AppIcon from "./AppIcon.vue";
import ArgumentCanvas from "./ArgumentCanvas.vue";
import DocumentSnapshot from "./DocumentSnapshot.vue";
import { useCloudWrite } from "./cloudWrite";
import { agreementText, pendingDisputes } from "./cloudRules";
import { buildSourceRuns, markTones, toneFor } from "./annotationView";
import type { Assignment } from "./taskParticipation";
import { stageLabel } from "./taskDisplay";

type Row = {
  id: string;
  actor: string;
  display: string;
  version: string;
  body: ArgumentDocument;
};
type VersionOption = {
  key: string;
  label: string;
  body: ArgumentDocument;
  kind: "row" | "draft" | "final";
  detail: string;
  actor?: string;
};

const props = defineProps<{
  token: string;
  assignment: Assignment;
  draft: ArgumentDocument;
  dirty: boolean;
  displayedVersion?: string;
  editorBusy?: boolean;
  saveStatus?: string;
}>();
const emit = defineEmits<{
  confirmed: [assignmentId: string];
  editDraft: [document: ArgumentDocument, command?: string];
  saveDraft: [];
  editMode: [];
  reloadDraft: [];
  sync: [];
  readiness: [ready: boolean, reason: string];
  stageReady: [ready: boolean];
  unauthorized: [failure: ApiError];
}>();
const api = workbenchApi(props.token);
const id = props.assignment.id;
const busy = ref(false);
const message = ref("");
const results = ref<Awaited<ReturnType<typeof api.comparison>>>();
const write = useCloudWrite();
const { status: writeStatus, needsRead, uncertain } = write;
const leftKey = ref("");
const rightKey = ref("");
const leftPane = ref<HTMLElement>();
const rightPane = ref<HTMLElement>();
const syncScroll = ref(true);
const rightView = ref<"review" | "diagram">("review");
const showLeft = ref(window.innerWidth >= 1360);
const showRight = ref(true);
const confirmOpen = ref(false);
const confirmReason = ref("");
const pickedSpan = ref<
  { side: "left" | "right"; start: number; end: number } | undefined
>();
const noteTarget = ref("");
const noteCategory = ref<ApiBody<"recordReview">["category"]>("label");
const noteOutcome =
  ref<NonNullable<ApiBody<"recordReview">["outcome"]>>("comment");
const noteResolves = ref("");
const noteReason = ref("");
const noteFeedback = ref("");
let programmatic: "left" | "right" | null = null;
let scrollFrame = 0;

const rows = computed<Row[]>(() => results.value?.rows ?? []);
const stage = computed(() => results.value?.stage ?? props.assignment.stage);
const isCut = computed(() => stage.value === "cut");
const outputNames = computed(() => {
  const map = new Map<string, string>();
  for (const row of rows.value) map.set(row.actor, row.display || "提交");
  return map;
});

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const draftOption = computed<VersionOption>(() => ({
  key: "draft",
  label: "裁定稿",
  body: props.draft,
  kind: "draft",
  detail: props.dirty
    ? "有未保存修改"
    : `${props.draft.annotations.length} 命题 · ${props.draft.relations.length} 关系`,
}));

const options = computed<VersionOption[]>(() => {
  const list: VersionOption[] = rows.value.map((row) => ({
    key: "row:" + row.id,
    label: `${row.display || "提交"}的版本`,
    body: row.body,
    kind: "row",
    actor: row.actor,
    detail: `${row.body.annotations.length} 命题 · ${row.body.relations.length} 关系`,
  }));
  list.push(draftOption.value);
  const decision = results.value?.decisions.find(
    (entry) => entry.id === results.value?.current,
  );
  if (decision?.result)
    list.push({
      key: "final:" + decision.id,
      label: "当前定稿",
      body: decision.result,
      kind: "final",
      detail: `${decision.result.annotations.length} 命题 · ${decision.result.relations.length} 关系`,
    });
  return list;
});
function findOption(key: string) {
  return options.value.find((option) => option.key === key);
}
const leftOption = computed(() => findOption(leftKey.value));
const rightOption = computed(() => findOption(rightKey.value));

function ensureSelections() {
  if (!results.value) return;
  const keys = options.value.map((option) => option.key);
  const rowKeys = keys.filter((key) => key.startsWith("row:"));
  if (!keys.includes(leftKey.value))
    leftKey.value =
      rowKeys[0] ?? (keys.includes("draft") ? "draft" : (keys[0] ?? "draft"));
  if (!keys.includes(rightKey.value)) {
    rightKey.value =
      rowKeys.find((key) => key !== leftKey.value) ??
      (leftKey.value !== "draft"
        ? "draft"
        : (rowKeys[0] ?? keys[0] ?? "draft"));
  }
}

const sourceRuns = computed(() => {
  function make(option?: VersionOption) {
    if (!option) return [];
    const doc = option.body;
    const points = Array.from(doc.source.text);
    return buildSourceRuns(points, [0, points.length], doc.annotations);
  }
  return { left: make(leftOption.value), right: make(rightOption.value) };
});
const sourceTones = computed(() => ({
  left: leftOption.value
    ? markTones(leftOption.value.body)
    : new Map<string, number>(),
  right: rightOption.value
    ? markTones(rightOption.value.body)
    : new Map<string, number>(),
}));
function namesOf(option?: VersionOption) {
  return option ? displayNames(option.body) : new Map<string, string>();
}
const leftNames = computed(() => namesOf(leftOption.value));
const rightNames = computed(() => namesOf(rightOption.value));
function markLabel(option: VersionOption | undefined, id: string) {
  if (!option || !id) return "";
  const annotation = option.body.annotations.find((item) => item.id === id);
  if (annotation) {
    const label = annotation.label
      ? (option.body.notation.labels[annotation.label] ?? annotation.label)
      : isCut.value
        ? "已切割"
        : "待分类";
    return label;
  }
  const edge = option.body.relations.find((item) => item.id === id);
  if (edge) return option.body.notation.relations[edge.kind] ?? edge.kind;
  return "标注";
}

function selectMark(side: "left" | "right", ids: string[]) {
  if (!ids.length) return;
  const option = side === "left" ? leftOption.value : rightOption.value;
  if (!option) return;
  const annotation = option.body.annotations.find((item) => item.id === ids[0]);
  if (!annotation) return;
  pickedSpan.value = {
    side,
    start: annotation.span[0],
    end: annotation.span[1],
  };
}
function isRunPicked(side: "left" | "right", ids: string[]) {
  const span = pickedSpan.value;
  if (!span || span.side !== side) return false;
  const option = side === "left" ? leftOption.value : rightOption.value;
  return Boolean(
    option?.body.annotations.some(
      (item) =>
        ids.includes(item.id) &&
        item.span[0] === span.start &&
        item.span[1] === span.end,
    ),
  );
}

const picked = computed(() => {
  const span = pickedSpan.value;
  if (!span) return undefined;
  const option = span.side === "left" ? leftOption.value : rightOption.value;
  if (!option) return undefined;
  return {
    side: span.side,
    option,
    annotation: option.body.annotations.find(
      (item) => item.span[0] === span.start && item.span[1] === span.end,
    ),
  };
});

function versionDetail(option?: VersionOption) {
  if (!option) return { marks: [], relations: [] };
  const names = displayNames(option.body);
  return {
    marks: orderedAnnotations(option.body).map((annotation) => ({
      id: annotation.id,
      number: names.get(annotation.id) ?? "命题",
      label: annotation.label
        ? (option.body.notation.labels[annotation.label] ?? annotation.label)
        : isCut.value
          ? "已切割"
          : "待分类",
      text: textAt(option.body.source.text, annotation.span),
    })),
    relations: option.body.relations.map((relation) => ({
      id: relation.id,
      text: expression(option.body, relation.id, names),
    })),
  };
}
const leftDetail = computed(() => versionDetail(leftOption.value));
const rightDetail = computed(() => versionDetail(rightOption.value));

const localAdopt = computed(() => {
  const current = picked.value;
  if (!current || current.option.kind === "draft" || !current.annotation)
    return undefined;
  const { annotation } = current;
  const same = props.draft.annotations.find(
    (item) =>
      item.span[0] === annotation.span[0] &&
      item.span[1] === annotation.span[1],
  );
  if (same) return { kind: "label" as const, annotation, same };
  const overlap = props.draft.annotations.some(
    (item) =>
      item.span[0] < annotation.span[1] && item.span[1] > annotation.span[0],
  );
  if (overlap) return { kind: "conflict" as const, annotation };
  return { kind: "add" as const, annotation };
});
function adoptLocal() {
  const current = localAdopt.value;
  if (!current || current.kind === "conflict") return;
  const annotation = current.annotation;
  const next = clone(props.draft);
  if (current.kind === "label") {
    next.annotations = next.annotations.map((item) =>
      item.id === current.same.id
        ? { ...item, label: isCut.value ? null : annotation.label }
        : item,
    );
  } else {
    next.annotations.push({
      id: crypto.randomUUID(),
      span: [...annotation.span],
      label: isCut.value ? null : annotation.label,
    });
    next.annotations.sort((a, b) => a.span[0] - b.span[0]);
  }
  emit("editDraft", next, isCut.value ? "采用局部切割" : "采用局部标注");
  pickedSpan.value = undefined;
}
function adoptWhole(side: "left" | "right") {
  const option = side === "left" ? leftOption.value : rightOption.value;
  if (!option || props.dirty || props.editorBusy) return;
  if (
    option.body.source.revisionId !== props.draft.source.revisionId ||
    option.body.source.text !== props.draft.source.text
  ) {
    message.value = "该版本与当前题面原文不同，请刷新后核对。";
    return;
  }
  const next = clone(props.draft);
  const source = clone(option.body);
  if (isCut.value) {
    next.annotations = source.annotations.map((item) => ({
      id: item.id,
      span: [...item.span],
      label: null,
    }));
    next.relations = [];
    next.layout = {};
  } else {
    next.annotations = source.annotations;
    next.relations = source.relations;
    next.layout = source.layout;
  }
  emit(
    "editDraft",
    next,
    isCut.value ? "采用完整切割版本" : "采用完整标注版本",
  );
  message.value = `已采用${option.label}作为裁定稿基础，可继续调整后保存。`;
}

function charAnchor(pane: HTMLElement) {
  const runs = Array.from(pane.querySelectorAll<HTMLElement>("[data-from]"));
  if (!runs.length) return null;
  const top = pane.getBoundingClientRect().top + 1;
  for (const run of runs) {
    const rect = run.getBoundingClientRect();
    if (rect.bottom > top) {
      const from = Number(run.dataset.from);
      const to = Number(run.dataset.to);
      const height = rect.height || 1;
      const frac = Math.min(0.99, Math.max(0, (top - rect.top) / height));
      return from + (to - from) * frac;
    }
  }
  const last = runs.at(-1)!;
  return Number(last.dataset.to);
}
function applyAnchor(pane: HTMLElement, offset: number) {
  const runs = Array.from(pane.querySelectorAll<HTMLElement>("[data-from]"));
  if (!runs.length) return;
  const run =
    runs.find(
      (entry) =>
        Number(entry.dataset.from) <= offset &&
        offset < Number(entry.dataset.to),
    ) ?? runs.at(-1)!;
  const from = Number(run.dataset.from);
  const to = Number(run.dataset.to);
  const rect = run.getBoundingClientRect();
  const paneTop = pane.getBoundingClientRect().top;
  const relTop = rect.top - paneTop + pane.scrollTop;
  const frac =
    to > from ? Math.min(1, Math.max(0, (offset - from) / (to - from))) : 0;
  pane.scrollTop = Math.max(0, relTop + (rect.height || 1) * frac - 1);
}
function onPaneScroll(side: "left" | "right") {
  if (programmatic === side) return;
  if (!syncScroll.value) return;
  const pane = side === "left" ? leftPane.value : rightPane.value;
  const otherSide = side === "left" ? "right" : "left";
  const other = otherSide === "left" ? leftPane.value : rightPane.value;
  if (!pane || !other) return;
  cancelAnimationFrame(scrollFrame);
  scrollFrame = requestAnimationFrame(() => {
    const anchor = charAnchor(pane);
    if (anchor === null) return;
    programmatic = otherSide;
    applyAnchor(other, anchor);
    requestAnimationFrame(() => {
      if (programmatic === otherSide) programmatic = null;
    });
  });
}
async function switchVersion(side: "left" | "right", key: string) {
  const pane = side === "left" ? leftPane.value : rightPane.value;
  const anchor = pane ? charAnchor(pane) : null;
  if (side === "left") leftKey.value = key;
  else rightKey.value = key;
  pickedSpan.value = undefined;
  await nextTick();
  if (anchor !== null && pane) {
    programmatic = side;
    applyAnchor(pane, anchor);
    requestAnimationFrame(() => {
      if (programmatic === side) programmatic = null;
    });
  }
}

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
          results.value = undefined;
          write.reset();
        }
        message.value =
          error instanceof ApiError && error.status === 403
            ? "暂时无法查看。若你也负责标注这篇文书，请先独立提交。"
            : error instanceof Error
              ? error.message
              : "读取裁定信息失败";
      }
    })
    .finally(() => {
      busy.value = false;
    });
}
async function load() {
  const comparison = await api.comparison(id);
  results.value = comparison;
  emit("stageReady", comparison.ready);
  ensureSelections();
  if (!noteTarget.value && comparison.rows[0])
    noteTarget.value = comparison.rows[0].id;
  if (pickedSpan.value) {
    const current =
      pickedSpan.value.side === "left" ? leftOption.value : rightOption.value;
    const exists = current?.body.annotations.some(
      (item) =>
        item.span[0] === pickedSpan.value?.start &&
        item.span[1] === pickedSpan.value?.end,
    );
    if (!exists) pickedSpan.value = undefined;
  }
}
function refresh() {
  return run(async () => {
    await write.read(load);
  });
}
const currentDecision = computed(() =>
  results.value?.decisions.find((entry) => entry.id === results.value?.current),
);
const publishedVersion = computed(
  () =>
    Boolean(currentDecision.value) &&
    currentDecision.value?.result.versionId === props.draft.versionId,
);

const readinessReason = computed(() => {
  if (!results.value) return "正在读取提交…";
  if (!rows.value.length) return "还没有有效提交";
  if (isCut.value && rows.value.length < 2)
    return "当前需要至少两份独立切割提交";
  if (publishedVersion.value)
    return "此版本已发布，保存新的裁定稿后可以再次确认";
  if (
    !props.displayedVersion ||
    props.displayedVersion !== props.draft.versionId
  )
    return "裁定稿版本已发生变化，请载入或保存裁定稿";
  if (props.dirty || props.editorBusy || needsRead.value || uncertain.value)
    return "裁定稿有未保存修改";
  if (!results.value.ready)
    return rows.value.length < (results.value.assigned || 0)
      ? "尚有人员未提交，提交尚未结束"
      : "尚未结束当前阶段提交";
  return "";
});
const canConfirm = computed(() => !readinessReason.value && !busy.value);
watch(readinessReason, (reason) => emit("readiness", !reason, reason), {
  immediate: true,
});
const confirmTitle = computed(() =>
  isCut.value ? "确认统一切割" : "确认定稿",
);
const submitVerb = computed(() => (isCut.value ? "提交统一切割" : "提交定稿"));
watch(
  [
    () => results.value?.epoch,
    () => results.value?.stage,
    () => rows.value.map((row) => row.id).join(","),
  ],
  () => {
    if (confirmOpen.value) confirmOpen.value = false;
  },
);

function startConfirm() {
  if (!canConfirm.value) return;
  confirmReason.value = "";
  confirmOpen.value = true;
}
function selectFinal() {
  const option = options.value.find((entry) => entry.kind === "final");
  if (!option) {
    message.value = "当前还没有定稿。";
    return;
  }
  rightKey.value = option.key;
  rightView.value = "review";
}
defineExpose({ startConfirm, selectFinal });
async function submitDecision() {
  const current = results.value;
  if (!current || !canConfirm.value) return;
  const [first, ...rest] = current.rows.map((row) => row.id);
  if (!first) return;
  const body: ApiBody<"decideCase"> = {
    epoch: current.epoch,
    expectedFinal: current.current ?? null,
    version: props.draft.versionId,
    targets: [first, ...rest],
    reason: confirmReason.value.trim() || "人工比对后确认",
  };
  const accepted = await write.send(
    () => api.decide(id, body),
    () => "已记录裁定",
    "裁定",
    "裁定依据已更新，请核对新的阶段、提交和草稿版本后重新确认",
  );
  confirmOpen.value = false;
  if (accepted) emit("confirmed", id);
  const loaded = await write.read(load);
  if (!accepted && loaded && uncertain.value) emit("sync");
}

function recordNote() {
  return run(async () => {
    if (needsRead.value || uncertain.value || !noteReason.value.trim()) return;
    const resolution = results.value?.notes.find(
      (note) => note.id === noteResolves.value,
    );
    const targets =
      noteOutcome.value === "resolved"
        ? resolution?.targets
        : [noteTarget.value];
    if (!targets?.[0]) return;
    const body: ApiBody<"recordReview"> = {
      category: noteCategory.value,
      reason: noteReason.value.trim(),
      targets: [targets[0], ...targets.slice(1)],
      outcome: noteOutcome.value,
    };
    if (noteOutcome.value === "resolved" && resolution)
      body.resolves = resolution.id;
    if (body.targets.length === 1 && noteFeedback.value.trim())
      body.feedback = noteFeedback.value.trim();
    await write.send(
      () => api.review(id, body),
      () => "已添加批注",
      "批注",
      "其他窗口已更新裁定，请核对刷新后的提交内容再提交",
    );
    noteReason.value = noteFeedback.value = "";
    await write.read(load);
  });
}
const outcomeLabels: Record<string, string> = {
  comment: "意见",
  disputed: "提出争议",
  resolved: "解决争议",
  approved: "认可",
  changes: "需修改",
};
function viewNoteTarget(target: string) {
  const option = options.value.find((entry) => entry.key === "row:" + target);
  if (!option) return;
  rightKey.value = option.key;
  pickedSpan.value = undefined;
}
watch(
  () => [noteOutcome.value, noteResolves.value],
  () => {
    if (noteOutcome.value === "resolved" && !noteResolves.value)
      noteResolves.value =
        pendingDisputes(results.value?.notes ?? [])[0]?.id ?? "";
  },
);
watch(
  () => noteTarget.value,
  () => {
    noteFeedback.value = "";
  },
);

const draftMarks = computed(() => {
  const ordered = [...props.draft.annotations].sort(
    (a, b) => a.span[0] - b.span[0],
  );
  const names = displayNames(props.draft);
  const tones = markTones(props.draft);
  return ordered.map((annotation) => ({
    id: annotation.id,
    name: names.get(annotation.id) ?? "命题",
    label: annotation.label
      ? (props.draft.notation.labels[annotation.label] ?? annotation.label)
      : isCut.value
        ? "已切割"
        : "待分类",
    text: textAt(props.draft.source.text, annotation.span),
    tone: toneFor(tones, annotation.id),
    span: annotation.span,
  }));
});
const draftRelations = computed(() =>
  props.draft.relations.map((relation) => ({
    id: relation.id,
    text: expression(props.draft, relation.id),
  })),
);

onMounted(refresh);
</script>

<template>
  <section class="review-workspace" :class="{ 'left-hidden': !showLeft }">
    <div class="review-topline">
      <div class="review-title">
        <strong>
          {{
            assignment.role === "reviewer"
              ? isCut
                ? "切割裁定"
                : "标注裁定"
              : "标注比对"
          }}
        </strong>
        <span class="review-stage">{{ stageLabel(stage) }}</span>
        <span v-if="results?.closed" class="review-closed">提交已结束</span>
        <span v-else class="review-open">
          提交开放中
          <template v-if="results?.assigned">
            · {{ results.submitted }}/{{ results.assigned }} 已提交
          </template>
        </span>
      </div>
      <div class="review-tools">
        <label class="check sync-toggle">
          <input v-model="syncScroll" type="checkbox" />同步滚动
        </label>
        <button
          class="quiet btn-sm"
          :aria-pressed="showLeft"
          title="显示或收起命题与关系栏"
          @click="showLeft = !showLeft"
        >
          <AppIcon name="panel-left" :size="14" />命题
        </button>
        <button
          class="quiet btn-sm"
          :aria-pressed="showRight"
          title="显示或收起裁定操作栏"
          @click="showRight = !showRight"
        >
          裁定栏
        </button>
        <button
          class="quiet btn-sm"
          title="刷新提交与裁定状态"
          aria-label="刷新提交与裁定状态"
          :disabled="busy"
          @click="refresh"
        >
          <AppIcon name="rotate-ccw" :size="14" />
        </button>
      </div>
    </div>

    <div
      class="review-columns"
      :class="{
        'left-collapsed': !showLeft,
        'right-collapsed': !showRight,
        'diagram-view': rightView === 'diagram' && showRight,
      }"
    >
      <aside v-if="showLeft" class="review-draft-pane" aria-label="命题与关系">
        <header>
          <strong>命题与关系</strong>
          <small
            >{{ draftMarks.length }} 命题 ·
            {{ draftRelations.length }} 关系</small
          >
        </header>
        <p v-if="!draftMarks.length" class="muted small">
          裁定稿还没有命题，可从右侧采用版本或在编辑裁定稿中标注。
        </p>
        <div class="draft-list">
          <div
            v-for="mark in draftMarks"
            :key="mark.id"
            class="draft-item"
            :class="`tone-${mark.tone}`"
          >
            <span class="draft-pill">{{ mark.name }}</span>
            <div>
              <strong>{{ mark.label }}</strong>
              <small>{{ mark.text }}</small>
            </div>
          </div>
        </div>
        <header v-if="draftRelations.length" class="draft-relation-head">
          <strong>关系</strong>
        </header>
        <div class="draft-relations">
          <code v-for="relation in draftRelations" :key="relation.id">{{
            relation.text
          }}</code>
        </div>
      </aside>

      <div class="review-compare">
        <div class="compare-pane">
          <header class="compare-head">
            <select
              :value="leftKey"
              aria-label="左侧版本"
              :disabled="busy"
              @change="
                switchVersion(
                  'left',
                  ($event.target as HTMLSelectElement).value,
                )
              "
            >
              <option
                v-for="option in options"
                :key="option.key"
                :value="option.key"
              >
                {{ option.label }}
              </option>
            </select>
            <small class="compare-meta">{{
              leftOption?.detail || "暂无版本"
            }}</small>
          </header>
          <details
            v-if="leftDetail.marks.length || leftDetail.relations.length"
            class="version-details"
          >
            <summary>
              命题与关系明细（{{ leftDetail.marks.length }} 命题 ·
              {{ leftDetail.relations.length }} 关系）
            </summary>
            <div class="version-detail-body">
              <div
                v-for="mark in leftDetail.marks"
                :key="mark.id"
                class="version-mark"
              >
                <b>{{ mark.number }}</b>
                <span>{{ mark.label }} · {{ mark.text }}</span>
              </div>
              <code
                v-for="relation in leftDetail.relations"
                :key="relation.id"
                >{{ relation.text }}</code
              >
            </div>
          </details>
          <article
            v-if="leftOption"
            ref="leftPane"
            class="review-source-pane"
            aria-label="左侧完整原文与标注"
            @scroll.passive="onPaneScroll('left')"
          >
            <div class="review-source-inner">
              <div class="review-case-meta">
                <strong>{{ leftOption.label }}</strong>
                <span v-if="leftOption.kind === 'row'">{{
                  leftOption.actor ? "独立提交" : ""
                }}</span>
              </div>
              <div class="source-text reasoning-block review-source">
                <span
                  v-for="run in sourceRuns.left"
                  :key="run.from"
                  :data-from="run.from"
                  :data-to="run.to"
                  :data-number="
                    run.starting
                      .map((markId) => leftNames.get(markId))
                      .join(' · ') || undefined
                  "
                  :class="[
                    run.ids.length
                      ? `tone-${toneFor(sourceTones.left, run.ids[0])}`
                      : '',
                    {
                      marked: run.ids.length,
                      overlap: run.ids.length > 1,
                      picked: isRunPicked('left', run.ids),
                    },
                  ]"
                  :title="
                    run.ids.length
                      ? run.ids
                          .map((markId) => markLabel(leftOption, markId))
                          .join(' / ')
                      : undefined
                  "
                  @click="selectMark('left', run.ids)"
                  >{{ run.text }}</span
                >
              </div>
            </div>
          </article>
        </div>
        <div class="compare-pane">
          <header class="compare-head">
            <select
              :value="rightKey"
              aria-label="右侧版本"
              :disabled="busy"
              @change="
                switchVersion(
                  'right',
                  ($event.target as HTMLSelectElement).value,
                )
              "
            >
              <option
                v-for="option in options"
                :key="option.key"
                :value="option.key"
              >
                {{ option.label }}
              </option>
            </select>
            <small class="compare-meta">{{
              rightOption?.detail || "暂无版本"
            }}</small>
          </header>
          <details
            v-if="rightDetail.marks.length || rightDetail.relations.length"
            class="version-details"
          >
            <summary>
              命题与关系明细（{{ rightDetail.marks.length }} 命题 ·
              {{ rightDetail.relations.length }} 关系）
            </summary>
            <div class="version-detail-body">
              <div
                v-for="mark in rightDetail.marks"
                :key="mark.id"
                class="version-mark"
              >
                <b>{{ mark.number }}</b>
                <span>{{ mark.label }} · {{ mark.text }}</span>
              </div>
              <code
                v-for="relation in rightDetail.relations"
                :key="relation.id"
                >{{ relation.text }}</code
              >
            </div>
          </details>
          <article
            v-if="rightOption"
            ref="rightPane"
            class="review-source-pane"
            aria-label="右侧完整原文与标注"
            @scroll.passive="onPaneScroll('right')"
          >
            <div class="review-source-inner">
              <div class="review-case-meta">
                <strong>{{ rightOption.label }}</strong>
                <span v-if="rightOption.kind === 'row'">{{
                  rightOption.actor ? "独立提交" : ""
                }}</span>
              </div>
              <div class="source-text reasoning-block review-source">
                <span
                  v-for="run in sourceRuns.right"
                  :key="run.from"
                  :data-from="run.from"
                  :data-to="run.to"
                  :data-number="
                    run.starting
                      .map((markId) => rightNames.get(markId))
                      .join(' · ') || undefined
                  "
                  :class="[
                    run.ids.length
                      ? `tone-${toneFor(sourceTones.right, run.ids[0])}`
                      : '',
                    {
                      marked: run.ids.length,
                      overlap: run.ids.length > 1,
                      picked: isRunPicked('right', run.ids),
                    },
                  ]"
                  :title="
                    run.ids.length
                      ? run.ids
                          .map((markId) => markLabel(rightOption, markId))
                          .join(' / ')
                      : undefined
                  "
                  @click="selectMark('right', run.ids)"
                  >{{ run.text }}</span
                >
              </div>
            </div>
          </article>
        </div>
      </div>

      <aside v-if="showRight" class="review-action-pane" aria-label="裁定操作">
        <div class="segmented action-tabs" role="tablist" aria-label="裁定视图">
          <button
            type="button"
            role="tab"
            :aria-selected="rightView === 'review'"
            :class="{ active: rightView === 'review' }"
            @click="rightView = 'review'"
          >
            裁定
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="rightView === 'diagram'"
            :class="{ active: rightView === 'diagram' }"
            @click="rightView = 'diagram'"
          >
            论证图
          </button>
        </div>

        <div v-if="rightView === 'diagram'" class="review-diagram">
          <ArgumentCanvas :doc="draft" :selected="null" readonly />
        </div>

        <div v-if="rightView === 'review'" class="review-actions stack">
          <div v-if="!rows.length" class="inset">
            <p>还没有人提交{{ stageLabel(stage) }}结果。</p>
            <p class="muted small">
              标注者提交后可直接在此比对；也可先编辑裁定稿。
            </p>
          </div>
          <div class="action-group">
            <strong>采用整份版本</strong>
            <div class="adopt-grid">
              <button
                type="button"
                :disabled="
                  !leftOption ||
                  busy ||
                  editorBusy ||
                  dirty ||
                  leftOption.kind === 'draft'
                "
                :title="
                  dirty ? '请先保存当前裁定稿修改' : '以左侧版本作为裁定稿基础'
                "
                @click="adoptWhole('left')"
              >
                采用左侧
              </button>
              <button
                type="button"
                :disabled="
                  !rightOption ||
                  busy ||
                  editorBusy ||
                  dirty ||
                  rightOption.kind === 'draft'
                "
                :title="
                  dirty ? '请先保存当前裁定稿修改' : '以右侧版本作为裁定稿基础'
                "
                @click="adoptWhole('right')"
              >
                采用右侧
              </button>
            </div>
            <button
              type="button"
              class="quiet btn-sm"
              @click="
                rightKey = 'draft';
                rightView = 'review';
              "
            >
              查看当前裁定稿
            </button>
            <p v-if="dirty" class="muted small">
              当前裁定稿有未保存修改，请先保存后再采用整份版本。
            </p>
          </div>
          <div
            v-if="picked?.annotation && picked.side"
            class="action-group inset"
          >
            <strong>{{
              markLabel(picked.option, picked.annotation.id)
            }}</strong>
            <small class="muted">{{
              textAt(picked.option.body.source.text, picked.annotation.span)
            }}</small>
            <template v-if="picked.option.kind === 'draft'">
              <small class="muted">当前正在查看裁定稿。</small>
            </template>
            <template v-else-if="localAdopt">
              <p v-if="localAdopt.kind === 'conflict'" class="muted small">
                该标注边界与裁定稿重叠但范围不同，请在「编辑裁定稿」中手动调整。
              </p>
              <button
                v-else
                type="button"
                :disabled="busy || editorBusy"
                @click="adoptLocal"
              >
                采用此处
              </button>
            </template>
          </div>
          <div class="action-group">
            <button
              type="button"
              class="quiet"
              :disabled="busy || editorBusy"
              @click="emit('editMode')"
            >
              <AppIcon name="pen-line" :size="14" />编辑裁定稿
            </button>
            <button
              type="button"
              class="quiet"
              :disabled="!dirty || busy || editorBusy"
              @click="emit('saveDraft')"
            >
              保存裁定稿
            </button>
            <span v-if="saveStatus" class="save-state" role="status">{{
              saveStatus
            }}</span>
          </div>
          <div v-if="results?.agreement.length" class="agreement-list">
            <p
              v-for="(pair, index) in results.agreement"
              :key="index"
              class="muted small"
            >
              {{
                pair.actors
                  .map((actor) => outputNames.get(actor))
                  .filter(Boolean)
                  .join(" / ") || "第 " + (index + 1) + " 组"
              }}
              · 切割一致率 {{ agreementText(pair) }}
            </p>
          </div>
          <div class="action-group confirm-group">
            <button
              type="button"
              class="primary"
              :disabled="!canConfirm || confirmOpen"
              :title="readinessReason || confirmTitle"
              @click="startConfirm"
            >
              {{ confirmTitle }}
            </button>
            <p v-if="readinessReason" class="muted small" role="status">
              {{ readinessReason }}
            </p>
            <p v-if="!readinessReason" class="muted small">
              已满足确认条件；确认前可在下方展开核对全部依据版本。
            </p>
            <div v-if="confirmOpen" class="confirm-box stack">
              <strong>{{ confirmTitle }}</strong>
              <p class="muted small">
                将记录以下你正在确认的当前提交版本作为裁定依据：
              </p>
              <ul class="basis-list">
                <li v-for="row in rows" :key="row.id">
                  <strong>{{ row.display || "提交" }}</strong> ·
                  {{ row.body.annotations.length }} 命题 ·
                  {{ row.body.relations.length }} 关系
                </li>
              </ul>
              <p class="muted small">
                裁定稿版本将作为确认结果；原始提交保持不变。
              </p>
              <label
                >裁定说明（可选）
                <textarea
                  v-model="confirmReason"
                  maxlength="4000"
                  rows="2"
                  placeholder="默认记录为“人工比对后确认”"
                />
              </label>
              <div class="compact-actions">
                <button
                  type="button"
                  class="quiet btn-sm"
                  :disabled="busy"
                  @click="confirmOpen = false"
                >
                  取消
                </button>
                <button
                  type="button"
                  class="primary btn-sm"
                  :disabled="!canConfirm"
                  @click="submitDecision"
                >
                  {{ submitVerb }}
                </button>
              </div>
            </div>
            <button
              v-if="!displayedVersion && !dirty"
              type="button"
              class="quiet btn-sm"
              :disabled="busy || editorBusy"
              @click="emit('reloadDraft')"
            >
              载入裁定稿
            </button>
          </div>

          <details class="review-disclosure">
            <summary>批注与争议（{{ results?.notes.length ?? 0 }}）</summary>
            <div class="stack">
              <div
                v-for="note in results?.notes ?? []"
                :key="note.id"
                class="note-item"
              >
                <p>{{ note.reason }}</p>
                <small class="muted"
                  >{{ outcomeLabels[note.outcome] ?? "批注" }} ·
                  {{ note.current ? "当前" : "历史" }}
                  <template v-if="note.feedback">
                    · 反馈 {{ note.feedback }}</template
                  ></small
                >
                <div class="compact-actions">
                  <button
                    v-for="(target, index) in note.targets"
                    :key="target"
                    type="button"
                    class="quiet btn-sm"
                    @click="viewNoteTarget(target)"
                  >
                    查看关联提交 {{ index + 1 }}
                  </button>
                </div>
              </div>
              <form
                v-if="rows.length"
                class="stack note-form"
                @submit.prevent="recordNote"
              >
                <label
                  >关联提交
                  <select v-model="noteTarget">
                    <option v-for="row in rows" :key="row.id" :value="row.id">
                      {{ row.display || "提交" }}
                    </option>
                  </select>
                </label>
                <label
                  >分类
                  <select v-model="noteCategory">
                    <option value="label">标签</option>
                    <option value="cut">切分</option>
                    <option value="relation">关系</option>
                    <option value="graph">图示</option>
                    <option value="expert">专业判断</option>
                  </select>
                </label>
                <label
                  >意见类型
                  <select v-model="noteOutcome">
                    <option value="comment">意见</option>
                    <option value="disputed">提出争议</option>
                    <option value="resolved">解决争议</option>
                  </select>
                </label>
                <label v-if="noteOutcome === 'resolved'"
                  >待解决争议
                  <select v-model="noteResolves">
                    <option
                      v-for="note in pendingDisputes(results?.notes ?? [])"
                      :key="note.id"
                      :value="note.id"
                    >
                      {{ note.reason }}
                    </option>
                  </select>
                </label>
                <label
                  >批注内容
                  <textarea v-model="noteReason" required rows="2" />
                </label>
                <label
                  >发给作者的定向反馈
                  <textarea v-model="noteFeedback" rows="2" />
                </label>
                <button
                  type="submit"
                  class="quiet btn-sm"
                  :disabled="
                    busy ||
                    !noteReason.trim() ||
                    (noteOutcome === 'resolved' && !noteResolves)
                  "
                >
                  添加批注
                </button>
              </form>
            </div>
          </details>

          <details class="review-disclosure">
            <summary>裁定记录（{{ results?.decisions.length ?? 0 }}）</summary>
            <div class="stack">
              <p v-if="!results?.decisions.length" class="muted small">
                暂无裁定记录。
              </p>
              <div
                v-for="decision in results?.decisions ?? []"
                :key="decision.id"
                class="decision-item"
              >
                <strong>
                  {{ stageLabel(decision.stage) }} ·
                  {{
                    decision.method === "automatic"
                      ? "完全一致 · 自动入库"
                      : "人工确认"
                  }}
                  {{ decision.id === results?.current ? "（当前）" : "" }}
                </strong>
                <small class="muted"
                  >{{ new Date(decision.created).toLocaleString() }} ·
                  {{ decision.reason }}</small
                >
                <p
                  v-for="(pair, index) in decision.agreement ?? []"
                  :key="index"
                  class="muted small"
                >
                  当次一致率 {{ agreementText(pair) }}
                </p>
                <DocumentSnapshot
                  v-if="decision.result"
                  :key="decision.id"
                  title="查看裁定成果"
                  :document="decision.result"
                />
              </div>
            </div>
          </details>
        </div>
      </aside>
    </div>
    <p v-if="writeStatus" role="status" class="review-message">
      {{ writeStatus }}
    </p>
    <button
      v-if="uncertain && !needsRead"
      type="button"
      class="quiet btn-sm"
      :disabled="busy"
      @click="write.reset()"
    >
      已核对记录，开始新的确认
    </button>
    <p v-if="message" role="status" class="review-message">{{ message }}</p>
    <p v-if="busy && !results" role="status" class="review-message">
      正在读取提交与裁定信息…
    </p>
  </section>
</template>

<style scoped>
.review-workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 18px 14px;
}
.review-topline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.review-title {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.review-stage,
.review-closed,
.review-open {
  font-size: 11.5px;
  color: var(--muted, #666);
  border: 1px solid var(--border-soft, #e1e1e1);
  border-radius: 999px;
  padding: 2px 8px;
}
.review-closed {
  background: #f3f3f3;
}
.review-open {
  color: #226644;
  border-color: #b9d9c5;
  background: #f2faf5;
}
.review-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.sync-toggle {
  font-size: 12px;
  color: var(--muted, #555);
}
.review-columns {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 196px minmax(0, 1fr) 230px;
  gap: 12px;
}
.review-columns.left-collapsed {
  grid-template-columns: minmax(0, 1fr) 230px;
}
.review-columns.right-collapsed {
  grid-template-columns: 196px minmax(0, 1fr);
}
.review-columns.left-collapsed.right-collapsed {
  grid-template-columns: minmax(0, 1fr);
}
.review-columns.diagram-view {
  grid-template-columns: 196px minmax(0, 1fr) minmax(380px, 46%);
}
.review-columns.diagram-view.left-collapsed {
  grid-template-columns: minmax(0, 1fr) minmax(380px, 46%);
}
.review-columns.right-collapsed.diagram-view {
  grid-template-columns: 196px minmax(0, 1fr);
}
.review-draft-pane,
.compare-pane,
.review-action-pane {
  min-height: 0;
  background: var(--surface, #fff);
  border: 1px solid var(--border-soft, #e7e7e7);
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.review-draft-pane {
  padding: 10px;
  gap: 8px;
  overflow: auto;
}
.review-draft-pane header {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.review-draft-pane header small {
  color: var(--muted, #777);
  font-size: 11px;
}
.draft-list,
.draft-relations {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.draft-item {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  padding: 6px 7px;
  border-radius: 8px;
  background: var(--tone-bg, #f6f6f6);
  border-left: 2px solid var(--tone-line, #ccc);
}
.draft-pill {
  flex: none;
  font-size: 11px;
  font-weight: 600;
  color: var(--tone-ink, #333);
}
.draft-item strong {
  display: block;
  font-size: 11.5px;
  font-weight: 600;
}
.draft-item small {
  display: block;
  font-size: 11px;
  color: var(--muted, #666);
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.draft-relations code {
  font-size: 11px;
  color: var(--muted, #555);
  white-space: pre-wrap;
  word-break: break-all;
}
.draft-relation-head {
  margin-top: 4px;
}
.review-compare {
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
}
.compare-pane {
  min-width: 0;
}
.compare-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-soft, #eee);
  background: #fbfbfb;
}
.compare-head select {
  min-width: 0;
  max-width: 62%;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--border-soft, #ddd);
  background: #fff;
  font-size: 12.5px;
  font-weight: 600;
  padding: 0 6px;
}
.compare-meta {
  font-size: 11px;
  color: var(--muted, #777);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.version-details {
  flex: none;
  border-bottom: 1px solid var(--border-soft, #eee);
  background: #fff;
  font-size: 11.5px;
}
.version-details summary {
  cursor: pointer;
  padding: 5px 10px;
  color: var(--muted, #666);
}
.version-detail-body {
  max-height: 150px;
  overflow: auto;
  padding: 0 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.version-mark {
  display: flex;
  gap: 6px;
  align-items: baseline;
}
.version-mark b {
  flex: none;
  font-weight: 600;
  color: var(--ink, #1f1f1f);
}
.version-mark span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted, #555);
}
.version-detail-body code {
  font-size: 11px;
  color: var(--muted, #555);
  word-break: break-all;
}
.review-source-pane {
  flex: 1;
  min-height: 0;
  overflow: auto;
  position: relative;
}
.review-source-inner {
  padding: 14px 18px 40px;
}
.review-case-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
  color: var(--muted, #777);
  font-size: 11.5px;
}
.review-case-meta strong {
  color: var(--ink, #1f1f1f);
  font-size: 12.5px;
}
.review-source {
  font: 15.5px/1.95 var(--font-serif, Georgia, serif);
  white-space: pre-wrap;
  word-break: break-word;
}
.review-source span.marked {
  cursor: pointer;
}
.review-source span.picked {
  outline: 2px solid var(--tone-ink, #333);
  outline-offset: 1px;
  border-radius: 2px;
}
.review-action-pane {
  padding: 10px;
  gap: 8px;
  overflow: auto;
}
.action-tabs {
  flex: none;
}
.review-diagram {
  flex: 1;
  min-height: 320px;
  display: flex;
  flex-direction: column;
}
.review-diagram > :deep(*) {
  flex: 1;
  min-height: 280px;
}
.review-actions {
  gap: 10px;
}
.action-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: stretch;
}
.action-group > button {
  justify-content: center;
}
.adopt-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.confirm-group {
  padding-top: 8px;
  border-top: 1px solid var(--border-soft, #eee);
}
.confirm-box {
  padding: 10px;
  border: 1px solid var(--border-soft, #e1e1e1);
  border-radius: 10px;
  background: #fafafa;
}
.basis-list {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
}
.agreement-list p {
  margin: 2px 0;
}
.review-disclosure {
  border-top: 1px solid var(--border-soft, #eee);
  padding-top: 8px;
  font-size: 12px;
}
.review-disclosure summary {
  cursor: pointer;
  font-weight: 600;
}
.review-disclosure > div {
  padding-top: 8px;
}
.note-item,
.decision-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--border-soft, #eee);
}
.note-item p,
.decision-item p {
  margin: 0;
}
.note-form label {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 12px;
}
.note-form select,
.note-form textarea {
  font: inherit;
  border-radius: 8px;
  border: 1px solid var(--border-soft, #ddd);
  padding: 5px 7px;
}
.review-message {
  margin: 0;
  font-size: 12.5px;
}
@media (max-width: 1100px) {
  .review-columns {
    grid-template-columns: minmax(0, 1fr) 220px;
  }
  .review-draft-pane {
    display: none;
  }
  .review-columns.left-collapsed {
    grid-template-columns: minmax(0, 1fr) 220px;
  }
}
@media (max-width: 860px) {
  .review-columns,
  .review-columns.left-collapsed,
  .review-columns.right-collapsed {
    grid-template-columns: minmax(0, 1fr);
    overflow: auto;
  }
  .review-compare {
    grid-template-columns: minmax(0, 1fr);
    min-height: 60vh;
  }
  .review-source-pane {
    max-height: 55vh;
  }
}
</style>
