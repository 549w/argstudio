<script setup lang="ts">
import { computed, nextTick, onDeactivated, ref } from "vue";
import {
  defaultNotation,
  diagnose,
  displayNames,
  expression,
  orderedAnnotations,
  propositionRoles,
  reachableAnnotations,
  removeElements,
  reviseTextTo,
  type ArgumentDocument,
  type Span,
} from "@arg/annotation-engine";
import ArgumentCanvas from "./ArgumentCanvas.vue";
import AppIcon from "./AppIcon.vue";
import { automaticLayout } from "./diagram";
import { download, exportSpreadsheet, metadataFields } from "./files";

const props = defineProps<{
  doc: ArgumentDocument;
  title: string;
  locked: boolean;
}>();
const emit = defineEmits<{
  edit: [doc: ArgumentDocument];
  notice: [text: string];
}>();
const view = ref<
  "elements" | "relations" | "diagnostics" | "metadata" | "notation"
>("elements");
const selected = ref<string | null>(null);
const reading = ref<HTMLElement>();
const graph = ref<InstanceType<typeof ArgumentCanvas>>();
const fullText = ref(false);
const selection = ref<Span | null>(null);
const overlapChoices = ref<string[]>([]);
const editText = ref(false);
const sourceText = ref("");
const relationKind = ref("S");
const layoutBusy = ref(false);
const exportBusy = ref(false);
const firstWidth = ref(27);
const secondWidth = ref(39);
const names = computed(() => displayNames(props.doc));
const annotations = computed(() => orderedAnnotations(props.doc));
const sourcePoints = computed(() => Array.from(props.doc.source.text));
const roles = computed(() => propositionRoles(props.doc));
const diagnostics = computed(() => diagnose(props.doc));
const activeMarks = computed(
  () =>
    new Set(
      selected.value
        ? reachableAnnotations(props.doc, selected.value).map(({ id }) => id)
        : [],
    ),
);
const activeAnnotation = computed(() =>
  props.doc.annotations.find(({ id }) => id === selected.value),
);
const activeRelation = computed(() =>
  props.doc.relations.find(({ id }) => id === selected.value),
);
const range = computed<Span>(() =>
  fullText.value
    ? [0, sourcePoints.value.length]
    : props.doc.source.reasoningSpan,
);
const fields = computed(() => metadataFields[props.doc.metadata.kind] ?? {});
onDeactivated(() => {
  selection.value = null;
  overlapChoices.value = [];
  const selectionInDocument = window.getSelection();
  if (reading.value?.contains(selectionInDocument?.anchorNode ?? null))
    selectionInDocument?.removeAllRanges();
});
const sourceRuns = computed(() => {
  const [start, end] = range.value;
  const points = sourcePoints.value;
  const boundaries = new Set([start, end]);
  const starts = new Map<number, string[]>();
  const ends = new Map<number, string[]>();
  for (const {
    id,
    span: [from, to],
  } of annotations.value) {
    if (from < end && to > start) {
      const left = Math.max(start, from);
      const right = Math.min(end, to);
      starts.set(left, [...(starts.get(left) ?? []), id]);
      ends.set(right, [...(ends.get(right) ?? []), id]);
      boundaries.add(left);
      boundaries.add(right);
    }
  }
  const sorted = [...boundaries].sort((a, b) => a - b);
  const active = new Set<string>();
  return sorted.slice(0, -1).map((from, i) => {
    const to = sorted[i + 1]!;
    for (const id of ends.get(from) ?? []) active.delete(id);
    const starting = starts.get(from) ?? [];
    for (const id of starting) active.add(id);
    return {
      from,
      text: points.slice(from, to).join(""),
      ids: [...active],
      starting,
    };
  });
});

function captureSelection() {
  const chosen = window.getSelection();
  if (!reading.value || !chosen?.rangeCount || chosen.isCollapsed) {
    selection.value = null;
    return;
  }
  const selectedRange = chosen.getRangeAt(0);
  if (
    !reading.value.contains(selectedRange.startContainer) ||
    !reading.value.contains(selectedRange.endContainer)
  )
    return;
  const prefix = document.createRange();
  overlapChoices.value = [];
  prefix.selectNodeContents(reading.value);
  prefix.setEnd(selectedRange.startContainer, selectedRange.startOffset);
  const from = range.value[0] + Array.from(prefix.toString()).length;
  selection.value = [from, from + Array.from(selectedRange.toString()).length];
}

function chooseSourceMark(ids: string[]) {
  if (selection.value || !ids.length) {
    overlapChoices.value = [];
    return;
  }
  if (ids.length > 1) overlapChoices.value = ids;
  else select(ids[0]!, "source");
}

function report(error: unknown) {
  emit("notice", error instanceof Error ? error.message : "操作失败，请重试");
}

function addAnnotation() {
  const span = selection.value;
  if (!span) return;
  const [left, right] = props.doc.source.reasoningSpan;
  if (span[0] < left || span[1] > right) {
    emit("notice", "选区需位于裁判理由范围内");
    return;
  }
  const id = crypto.randomUUID();
  emit("edit", {
    ...props.doc,
    annotations: [...props.doc.annotations, { id, span, label: null }],
  });
  selected.value = id;
  view.value = "elements";
  selection.value = null;
  window.getSelection()?.removeAllRanges();
}

function setReasoning() {
  if (!selection.value || props.locked) return;
  const span = selection.value;
  emit("edit", {
    ...props.doc,
    source: { ...props.doc.source, reasoningSpan: span },
  });
  fullText.value = false;
  selection.value = null;
}

function select(id: string, from: "source" | "list" | "graph") {
  overlapChoices.value = [];
  selected.value = id;
  if (from !== "list") {
    view.value = props.doc.relations.some((relation) => relation.id === id)
      ? "relations"
      : "elements";
    void nextTick(() =>
      document
        .getElementById(`element-${id}`)
        ?.scrollIntoView({ block: "nearest" }),
    );
  }
  if (from !== "graph") graph.value?.center(id);
  if (from !== "source")
    void nextTick(() => {
      for (const item of reading.value?.querySelectorAll<HTMLElement>(
        "[data-marks]",
      ) ?? []) {
        if (
          JSON.parse(item.dataset.marks ?? "[]").some((key: string) =>
            activeMarks.value.has(key),
          )
        ) {
          item.scrollIntoView({ block: "nearest" });
          break;
        }
      }
    });
}

function label(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  emit("edit", {
    ...props.doc,
    annotations: props.doc.annotations.map((item) =>
      item.id === selected.value ? { ...item, label: value || null } : item,
    ),
  });
}

function addRelation(
  source: string | null = selected.value,
  target: string | null = null,
) {
  const id = crypto.randomUUID();
  emit("edit", {
    ...props.doc,
    relations: [
      ...props.doc.relations,
      { id, kind: relationKind.value, args: [source, target] },
    ],
  });
  selected.value = id;
  view.value = "relations";
}

function updateOperand(index: number, value: string | null, remove = false) {
  if (!activeRelation.value) return;
  const { id, args } = activeRelation.value;
  const next = [...args];
  if (remove) next.splice(index, 1);
  else next[index] = value;
  emit("edit", {
    ...props.doc,
    relations: props.doc.relations.map((relation) =>
      relation.id === id ? { ...relation, args: next } : relation,
    ),
  });
}

function deleteSelected() {
  if (!selected.value) return;
  emit("edit", removeElements(props.doc, new Set([selected.value])));
  selected.value = null;
}

function startEdit() {
  sourceText.value = props.doc.source.text;
  editText.value = true;
}

function applyText() {
  try {
    const next = reviseTextTo(
      props.doc,
      sourceText.value.replace(/\r\n?/g, "\n"),
      crypto.randomUUID(),
    );
    if (next !== props.doc) emit("edit", next);
    editText.value = false;
  } catch (error) {
    report(error);
  }
}

function move(id: string, x: number, y: number) {
  const previous = props.doc.layout[id];
  if (previous?.[0] === x && previous[1] === y) return;
  emit("edit", { ...props.doc, layout: { ...props.doc.layout, [id]: [x, y] } });
}

async function arrange() {
  const doc = props.doc;
  layoutBusy.value = true;
  try {
    const layout = await automaticLayout(doc);
    if (props.doc === doc) emit("edit", { ...doc, layout });
  } catch (error) {
    report(error);
  } finally {
    layoutBusy.value = false;
  }
}

function updateMetadata(key: string, value: string) {
  emit("edit", {
    ...props.doc,
    metadata: { ...props.doc.metadata, [key]: value },
  });
}

function saveNotation(event: Event) {
  const form = new FormData(event.target as HTMLFormElement);
  const section = form.get("section") === "relations" ? "relations" : "labels";
  const code = String(form.get("code")).trim();
  const name = String(form.get("name")).trim();
  if (!code || !name) return;
  emit("edit", {
    ...props.doc,
    notation: {
      ...props.doc.notation,
      version: `local-${crypto.randomUUID().slice(0, 8)}`,
      [section]: { ...props.doc.notation[section], [code]: name },
    },
  });
  (event.target as HTMLFormElement).reset();
}

function useDefaultNotation() {
  emit("edit", { ...props.doc, notation: structuredClone(defaultNotation) });
}

async function exportFile(event: Event) {
  const select = event.target as HTMLSelectElement;
  const format = select.value;
  select.value = "";
  if (!format) return;
  if (diagnostics.value.some(({ level }) => level === "error")) {
    view.value = "diagnostics";
    emit("notice", "请修复结构错误，再导出成果");
    return;
  }
  exportBusy.value = true;
  try {
    let blob: Blob | undefined;
    if (format === "json")
      blob = new Blob([JSON.stringify(props.doc, null, 2)], {
        type: "application/json",
      });
    if (format === "xlsx") blob = await exportSpreadsheet(props.doc);
    if (format === "svg" || format === "png" || format === "jpg")
      blob = await graph.value?.saveImage(format);
    if (blob) download(blob, `${props.title}.${format}`);
  } catch (error) {
    report(error);
  } finally {
    exportBusy.value = false;
  }
}

function resizePanel(event: PointerEvent, panel: "first" | "second") {
  const grip = event.currentTarget as HTMLButtonElement;
  const width = grip.parentElement?.clientWidth ?? 1;
  const start = event.clientX;
  const initial = panel === "first" ? firstWidth.value : secondWidth.value;
  grip.setPointerCapture(event.pointerId);
  const resize = (moveEvent: PointerEvent) => {
    const other = panel === "first" ? secondWidth.value : firstWidth.value;
    const next = Math.min(
      78 - other,
      Math.max(17, initial + ((moveEvent.clientX - start) / width) * 100),
    );
    if (panel === "first") firstWidth.value = next;
    else secondWidth.value = next;
  };
  grip.addEventListener("pointermove", resize);
  grip.addEventListener(
    "lostpointercapture",
    () => grip.removeEventListener("pointermove", resize),
    { once: true },
  );
}
</script>

<template>
  <div
    class="editor-grid"
    :style="{
      '--left-width': firstWidth + '%',
      '--source-width': secondWidth + '%',
    }"
  >
    <section class="pane element-pane" aria-label="标注与关系">
      <div class="pane-heading">
        <h2>标注与要素</h2>
        <button
          class="quiet danger"
          title="删除选中"
          :disabled="!selected"
          @click="deleteSelected"
        >
          <AppIcon name="trash" :size="14" />
          <span class="btn-text">删除选中</span>
        </button>
      </div>
      <nav class="editor-tabs" aria-label="编辑面板">
        <button
          :class="{ chosen: view === 'elements' }"
          @click="view = 'elements'"
        >
          标记 <small>{{ annotations.length }}</small>
        </button>
        <button
          :class="{ chosen: view === 'relations' }"
          @click="view = 'relations'"
        >
          关系 <small>{{ doc.relations.length }}</small>
        </button>
        <button
          :class="{ chosen: view === 'diagnostics' }"
          @click="view = 'diagnostics'"
        >
          诊断 <small>{{ diagnostics.length }}</small>
        </button>
        <button
          :class="{ chosen: view === 'metadata' }"
          @click="view = 'metadata'"
        >
          案例
        </button>
        <button
          :class="{ chosen: view === 'notation' }"
          @click="view = 'notation'"
        >
          规范
        </button>
      </nav>
      <div class="pane-body">
        <template v-if="view === 'elements'">
          <p v-if="!annotations.length" class="muted empty-message">
            在原文中选中文字，再点“新建标记”。
          </p>
          <button
            v-for="item in annotations"
            :id="`element-${item.id}`"
            :key="item.id"
            class="element-row"
            :class="{ active: selected === item.id }"
            @click="select(item.id, 'list')"
          >
            <span class="element-kicker"
              ><b>{{ names.get(item.id) }}</b
              ><span>{{ item.label || "待分类" }}</span
              ><span v-if="roles.has(item.id)">{{
                roles.get(item.id)
              }}</span></span
            >
            <span>{{ sourcePoints.slice(...item.span).join("") }}</span>
          </button>
          <label v-if="activeAnnotation" class="field inset"
            >标记标签
            <select :value="activeAnnotation.label || ''" @change="label">
              <option value="">待分类</option>
              <option
                v-for="(name, code) in doc.notation.labels"
                :key="code"
                :value="code"
              >
                {{ code }} · {{ name }}
              </option>
            </select>
          </label>
        </template>
        <template v-else-if="view === 'relations'">
          <div class="compact-actions">
            <select v-model="relationKind" aria-label="新关系类型">
              <option
                v-for="(name, code) in doc.notation.relations"
                :key="code"
                :value="code"
              >
                {{ code }} · {{ name }}
              </option>
            </select>
            <button @click="addRelation()">新建关系</button>
          </div>
          <button
            v-for="item in doc.relations"
            :id="`element-${item.id}`"
            :key="item.id"
            class="element-row"
            :class="{ active: selected === item.id }"
            @click="select(item.id, 'list')"
          >
            <span class="element-kicker"
              ><b>{{ names.get(item.id) }}</b
              ><span>{{ doc.notation.relations[item.kind] }}</span></span
            >
            <code>{{ expression(doc, item.id, names) }}</code>
          </button>
          <div v-if="activeRelation" class="inset">
            <label
              v-for="(arg, index) in activeRelation.args"
              :key="index"
              class="field"
              >操作数 {{ index + 1 }}
              <select
                :value="arg || ''"
                @change="
                  updateOperand(
                    index,
                    ($event.target as HTMLSelectElement).value || null,
                  )
                "
              >
                <option value="">□ 等待连接</option>
                <template v-for="[id, name] in names" :key="id"
                  ><option v-if="id !== selected" :value="id">
                    {{ name }}
                  </option></template
                >
              </select>
              <button
                v-if="activeRelation.args.length > 2"
                @click="updateOperand(index, null, true)"
              >
                移除此操作数
              </button>
            </label>
            <button
              v-if="['J', 'I'].includes(activeRelation.kind)"
              @click="updateOperand(activeRelation.args.length, null)"
            >
              添加操作数
            </button>
          </div>
        </template>
        <template v-else-if="view === 'diagnostics'">
          <p v-if="!diagnostics.length" class="muted empty-message">
            没有需要处理的结构问题。
          </p>
          <button
            v-for="(item, i) in diagnostics"
            :key="i"
            class="element-row"
            @click="select(item.id, 'graph')"
          >
            <span class="element-kicker"
              ><b>{{ names.get(item.id) || "原文" }}</b
              ><span :class="item.level">{{
                item.level === "error" ? "错误" : "提示"
              }}</span></span
            >
            <span>{{ item.message }}</span>
          </button>
        </template>
        <div v-else-if="view === 'metadata'" class="inset">
          <label class="field"
            >文书类型<select
              :disabled="locked"
              :value="doc.metadata.kind"
              @change="
                updateMetadata(
                  'kind',
                  ($event.target as HTMLSelectElement).value,
                )
              "
            >
              <option v-for="(_, kind) in metadataFields" :key="kind">
                {{ kind }}
              </option>
            </select>
          </label>
          <label v-for="(name, key) in fields" :key="key" class="field"
            >{{ name }}
            <input
              :disabled="locked"
              :value="doc.metadata[key] || ''"
              @change="
                updateMetadata(key, ($event.target as HTMLInputElement).value)
              "
            />
          </label>
        </div>
        <div v-else class="inset">
          <p>
            当前版本 <strong>{{ doc.notation.version }}</strong>
          </p>
          <div
            v-for="(name, code) in doc.notation.labels"
            :key="code"
            class="definition"
          >
            <code>{{ code }}</code> {{ name }}
          </div>
          <div
            v-for="(name, code) in doc.notation.relations"
            :key="code"
            class="definition"
          >
            <code>{{ code }}</code> {{ name }}
          </div>
          <form v-if="!locked" class="stack" @submit.prevent="saveNotation">
            <h3>另存自定义规范版本</h3>
            <select name="section" aria-label="规范类别">
              <option value="labels">标签</option>
              <option value="relations">关系</option>
            </select>
            <input
              name="code"
              aria-label="符号"
              placeholder="符号"
              required
            /><input
              name="name"
              aria-label="显示名称"
              placeholder="显示名称"
              required
            />
            <button>保存新版本</button
            ><button type="button" @click="useDefaultNotation">
              切换内置 v1.2
            </button>
          </form>
        </div>
      </div>
    </section>
    <button
      class="resize-grip"
      aria-label="调整标注栏宽度"
      @pointerdown="resizePanel($event, 'first')"
    ></button>
    <section class="pane source-pane" aria-label="裁判原文">
      <div class="pane-heading source-heading">
        <h2>裁判原文</h2>
        <div class="segmented" role="tablist" aria-label="阅读范围">
          <button
            role="tab"
            :aria-selected="!fullText"
            :class="{ active: !fullText }"
            title="只看裁判理由"
            @click="
              fullText = false;
              selection = null;
            "
          >
            理由
          </button>
          <button
            role="tab"
            :aria-selected="fullText"
            :class="{ active: fullText }"
            title="查看全文"
            @click="
              fullText = true;
              selection = null;
            "
          >
            全文
          </button>
        </div>
      </div>
      <div class="source-toolbar">
        <button
          :disabled="!selection || editText"
          class="primary"
          @pointerdown.prevent
          @click="addAnnotation"
        >
          <AppIcon name="plus" :size="14" />新建标记
        </button>
        <button v-if="!locked && !editText" class="quiet" @click="startEdit">
          <AppIcon name="pen-line" :size="14" />修订原文
        </button>
        <button
          v-if="!locked && fullText"
          :disabled="!selection || editText"
          class="quiet"
          @pointerdown.prevent
          @click="setReasoning"
        >
          设为理由范围
        </button>
      </div>
      <div v-if="editText" class="source-edit pane-body">
        <textarea v-model="sourceText" aria-label="修订原文" />
        <div class="compact-actions">
          <button class="primary" @click="applyText">应用修订</button
          ><button @click="editText = false">取消</button>
        </div>
      </div>
      <article v-else class="document-paper pane-body">
        <h3>{{ title }}</h3>
        <div v-if="doc.metadata.caseNumber" class="case-number">
          {{ doc.metadata.caseNumber }}
        </div>
        <div
          ref="reading"
          class="source-text"
          tabindex="0"
          @pointerup="captureSelection"
          @keyup="captureSelection"
        >
          <span
            v-for="run in sourceRuns"
            :key="run.from"
            :data-marks="JSON.stringify(run.ids)"
            :data-number="
              run.starting.map((id) => names.get(id)).join(' · ') || undefined
            "
            :class="{
              marked: run.ids.length,
              overlap: run.ids.length > 1,
              focused: run.ids.some((id) => activeMarks.has(id)),
            }"
            @click="chooseSourceMark(run.ids)"
            >{{ run.text }}</span
          >
        </div>
        <div
          v-if="overlapChoices.length"
          class="compact-actions"
          aria-label="重叠标记选择"
        >
          <span>选择重叠标记</span>
          <button
            v-for="id in overlapChoices"
            :key="id"
            @click="select(id, 'source')"
          >
            {{ names.get(id) }}
          </button>
        </div>
      </article>
    </section>
    <button
      class="resize-grip"
      aria-label="调整原文栏宽度"
      @pointerdown="resizePanel($event, 'second')"
    ></button>
    <section class="pane diagram-pane" aria-label="论证图">
      <div class="pane-heading">
        <h2>论证图</h2>
        <button
          class="quiet"
          title="自动排版"
          :disabled="layoutBusy"
          @click="arrange"
        >
          <AppIcon name="sparkle" :size="14" />
          <span class="btn-text">{{
            layoutBusy ? "正在排版…" : "自动排版"
          }}</span>
        </button>
        <select
          :disabled="exportBusy"
          aria-label="导出成果"
          @change="exportFile"
        >
          <option value="">{{ exportBusy ? "生成中…" : "导出" }}</option>
          <option
            v-for="format in ['svg', 'png', 'jpg', 'xlsx', 'json']"
            :key="format"
            :value="format"
          >
            {{ format.toUpperCase() }}
          </option>
        </select>
      </div>
      <ArgumentCanvas
        ref="graph"
        :doc="doc"
        :selected="selected"
        @select="select($event, 'graph')"
        @move="move"
        @connect="addRelation"
      />
    </section>
  </div>
</template>
