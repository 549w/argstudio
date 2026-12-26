<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  watch,
} from "vue";
import {
  diagnose,
  displayNames,
  expression,
  isNotationLocked,
  notationVersionLabel,
  orderedAnnotations,
  propositionRoles,
  reachableAnnotations,
  removeElements,
  reviseTextTo,
  textAt,
  validateRelationChange,
  type ArgumentDocument,
  type Relation,
  type Span,
} from "@arg/annotation-engine";
import ArgumentCanvas from "./ArgumentCanvas.vue";
import AppIcon from "./AppIcon.vue";
import { automaticLayout, placeRelationNode } from "./diagram";
import { matchRelationShortcut, relationTypeChoices } from "./relationMenu";
import {
  describeRevisionImpact,
  normalizeSourceText,
  revisionImpact,
} from "./documentText";
import {
  documentFromSource,
  download,
  exportSpreadsheet,
  metadataFields,
} from "./files";
import {
  applyReadingAnchor,
  captureReadingAnchor,
  selectSourceRange,
  sourceOffsetForNode,
  visibleSelectionRect,
  type ReadingAnchor,
  type SelectionRect,
} from "./readingAnchor";

type CanvasMenuTarget =
  | { target: "node"; id: string; x: number; y: number }
  | { target: "edge"; id: string; x: number; y: number }
  | { target: "blank"; x: number; y: number };

type MenuTarget = {
  kind: "element" | "relation" | "blank";
  id?: string;
  source: "list" | "canvas";
  x: number;
  y: number;
};

type MenuItem = {
  label?: string;
  icon?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  action?: () => void;
  children?: MenuItem[];
};

type QuickEditor =
  | { type: "label"; id: string; x: number; y: number }
  | { type: "relation"; id: string; x: number; y: number };

type CanvasRelationMenu = {
  operands: string[];
  x: number;
  y: number;
  source: "connect" | "selection";
};

type NotationChoice = {
  id: string;
  name: string;
  notation: ArgumentDocument["notation"];
};

const props = defineProps<{
  doc: ArgumentDocument;
  title: string;
  locked: boolean;
  readonly?: boolean;
  readonlyHint?: string;
  allowReadonlyExport?: boolean;
  disableExport?: boolean;
  docKey: string;
  notations?: NotationChoice[];
}>();
const emit = defineEmits<{
  edit: [doc: ArgumentDocument, command?: string];
  derive: [payload: { title: string; document: ArgumentDocument }];
  notice: [text: string];
  undoNotice: [text: string];
  editing: [key: string, value: boolean];
}>();

const view = ref<
  "elements" | "relations" | "diagnostics" | "metadata" | "notation"
>("elements");
const selected = ref<string | null>(null);
const multiSelected = ref<string[]>([]);
const multiMode = ref(false);
const canvasMode = ref<"select" | "pan">("select");
const paper = ref<HTMLElement>();
const reading = ref<HTMLElement>();
const editingEl = ref<HTMLElement>();
const prefixEl = ref<HTMLElement>();
const suffixEl = ref<HTMLElement>();
const graph = ref<InstanceType<typeof ArgumentCanvas>>();
const fullText = ref(false);
const selection = ref<Span | null>(null);
const selectionRect = ref<SelectionRect | null>(null);
const overlapChoices = ref<string[]>([]);
const editing = ref(false);
const sourceText = ref("");
const prefixText = ref("");
const suffixText = ref("");
const originalText = ref("");
const editConfirmCancel = ref(false);
const layoutBusy = ref(false);
const exportBusy = ref(false);
const firstWidth = ref(27);
const secondWidth = ref(39);
const isActive = ref(true);
const menu = ref<MenuTarget | null>(null);
const quickEditor = ref<QuickEditor | null>(null);
const canvasRelationMenu = ref<CanvasRelationMenu | null>(null);
const relationMenuError = ref("");
const relationMenuEl = ref<HTMLElement>();
let relationMenuReturnFocus: HTMLElement | null = null;
const relationComposer = ref<{
  kind: string;
  operands: string[];
  query: string;
  x: number;
  y: number;
} | null>(null);
const deriveOpen = ref(false);
const deriveTitle = ref("");
const deriveTitleTouched = ref(false);
const deriveChoice = ref("");
const deriveVersion = ref("");
const menuEl = ref<HTMLElement>();
const quickEditorEl = ref<HTMLElement>();
let menuReturnFocus: HTMLElement | null = null;
let editStartAnchor: ReadingAnchor | null = null;
let editStartScroll = 0;
let selectionFrame = 0;
const autoPlacedRelations = new Set<string>();
const canEdit = computed(() => !props.readonly);
const canExport = computed(
  () =>
    !props.disableExport &&
    (canEdit.value || Boolean(props.allowReadonlyExport)),
);
const names = computed(() => displayNames(props.doc));
const annotations = computed(() => orderedAnnotations(props.doc));
const sourcePoints = computed(() => Array.from(props.doc.source.text));
const roles = computed(() => propositionRoles(props.doc));
const diagnostics = computed(() => diagnose(props.doc));
const annotationIds = computed(
  () => new Set(props.doc.annotations.map((annotation) => annotation.id)),
);
const relationIds = computed(
  () => new Set(props.doc.relations.map((relation) => relation.id)),
);

const reasoningSpan = computed<Span>(() => {
  const length = sourcePoints.value.length;
  const [rawStart, rawEnd] = props.doc.source.reasoningSpan;
  const start = Math.min(Math.max(0, rawStart), length);
  const end = Math.min(Math.max(start, rawEnd), length);
  return [start, end];
});
const contextPrefix = computed(() =>
  sourcePoints.value.slice(0, reasoningSpan.value[0]).join(""),
);
const contextSuffix = computed(() =>
  sourcePoints.value.slice(reasoningSpan.value[1]).join(""),
);
const hasReasoningRange = computed(
  () => reasoningSpan.value[1] > reasoningSpan.value[0],
);

const sourceRuns = computed(() => {
  const [start, end] = reasoningSpan.value;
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

const activeMarkIds = computed(() => {
  const roots = multiSelected.value.length
    ? multiSelected.value
    : selected.value
      ? [selected.value]
      : [];
  const result = new Set<string>();
  for (const root of roots)
    for (const item of reachableAnnotations(props.doc, root))
      result.add(item.id);
  return result;
});
const selectedAnnotations = computed(() =>
  multiSelected.value.flatMap((id) => {
    const annotation = props.doc.annotations.find((item) => item.id === id);
    return annotation ? [annotation] : [];
  }),
);
const selectedRelations = computed(() =>
  multiSelected.value.flatMap((id) => {
    const relation = props.doc.relations.find((item) => item.id === id);
    return relation ? [relation] : [];
  }),
);
const singleAnnotation = computed(() =>
  multiSelected.value.length === 1 ? selectedAnnotations.value[0] : undefined,
);
const singleRelation = computed(() =>
  multiSelected.value.length === 1 ? selectedRelations.value[0] : undefined,
);
const selectionIsMixed = computed(
  () =>
    selectedAnnotations.value.length > 0 && selectedRelations.value.length > 0,
);
const batchLabelValue = computed(() => {
  const labels = selectedAnnotations.value.map((item) => item.label ?? "");
  const first = labels[0] ?? "";
  return labels.every((label) => label === first) ? first : "__mixed";
});
const selectionSummaryText = computed(() => {
  const parts: string[] = [];
  if (selectedAnnotations.value.length)
    parts.push(`${selectedAnnotations.value.length} 个命题`);
  if (selectedRelations.value.length)
    parts.push(`${selectedRelations.value.length} 个关系`);
  return `已选 ${multiSelected.value.length} 项${
    parts.length ? `：${parts.join(" · ")}` : ""
  }`;
});
const fields = computed(() => metadataFields[props.doc.metadata.kind] ?? {});
const markTones = computed(() => {
  const tones = new Map<string, number>();
  annotations.value.forEach((item, index) => tones.set(item.id, index % 6));
  return tones;
});
function toneFor(id: string) {
  return markTones.value.get(id) ?? 0;
}
const notationLocked = computed(() => isNotationLocked(props.doc));
const notationChoices = computed(() => props.notations ?? []);
const deriveNotationSpec = computed<ArgumentDocument["notation"] | null>(() => {
  if (deriveChoice.value === "__custom__") {
    const base = notationChoices.value[0]?.notation;
    const version = deriveVersion.value.trim();
    if (!base || !version) return null;
    return {
      ...(JSON.parse(JSON.stringify(base)) as ArgumentDocument["notation"]),
      version,
    };
  }
  return (
    notationChoices.value.find(({ id }) => id === deriveChoice.value)
      ?.notation ?? null
  );
});
const deriveSameNotation = computed(
  () =>
    !!deriveNotationSpec.value &&
    JSON.stringify(deriveNotationSpec.value) ===
      JSON.stringify(props.doc.notation),
);
const deriveNotationLabel = computed(() => {
  const notation = deriveNotationSpec.value;
  if (!notation) return "";
  const version = notationVersionLabel(notation.version);
  const choice = notationChoices.value.find(
    ({ notation: candidate }) =>
      JSON.stringify(candidate) === JSON.stringify(notation),
  );
  return choice && choice.id !== "builtin:default"
    ? choice.name
    : `规范 ${version}`;
});
const deriveSuggestedTitle = computed(() => {
  const suffix = deriveNotationLabel.value;
  if (!suffix) return `${props.title} · 新规范`;
  return `${props.title} · ${suffix}`;
});

const selectionInfo = computed<{
  status: "none" | "valid" | "empty" | "outside" | "unavailable";
  reason: string;
  canSetReasoning: boolean;
}>(() => {
  if (editing.value)
    return {
      status: "unavailable",
      reason: "修订原文时不可新建命题",
      canSetReasoning: false,
    };
  if (props.readonly)
    return {
      status: "unavailable",
      reason: props.readonlyHint ?? "只读预览不可新建命题",
      canSetReasoning: false,
    };
  if (!selection.value)
    return {
      status: "none",
      reason: "在原文中选中文字后新建命题",
      canSetReasoning: false,
    };
  const [start, end] = selection.value;
  const content = textAt(props.doc.source.text, selection.value);
  if (!content.trim())
    return {
      status: "empty",
      reason: "请选择包含文字的片段",
      canSetReasoning: false,
    };
  const [reasonStart, reasonEnd] = reasoningSpan.value;
  if (start < reasonStart || end > reasonEnd)
    return {
      status: "outside",
      reason: "选区在裁判理由范围外",
      canSetReasoning: !props.locked && fullText.value,
    };
  return {
    status: "valid",
    reason: `已选 ${Array.from(content).length} 字`,
    canSetReasoning: false,
  };
});

const selectionToolbarStyle = computed(() => {
  const rect = selectionRect.value;
  if (!rect) return {};
  const width = 270;
  const left = Math.min(
    Math.max(12, rect.left),
    Math.max(12, window.innerWidth - width - 12),
  );
  const above = rect.top > 70;
  const top = above
    ? Math.max(8, rect.top - 46)
    : Math.min(window.innerHeight - 52, rect.bottom + 10);
  return { left: `${left}px`, top: `${top}px` };
});

const editedFullText = computed(
  () =>
    (fullText.value ? prefixText.value : contextPrefix.value) +
    sourceText.value +
    (fullText.value ? suffixText.value : contextSuffix.value),
);
const editImpact = computed(() =>
  editing.value ? revisionImpact(props.doc, editedFullText.value) : null,
);
const editImpactText = computed(() =>
  editImpact.value ? describeRevisionImpact(editImpact.value) : "",
);

const quickLabelAnnotation = computed(() => {
  const editor = quickEditor.value;
  if (editor?.type !== "label") return undefined;
  return props.doc.annotations.find((item) => item.id === editor.id);
});
const quickRelation = computed(() => {
  const editor = quickEditor.value;
  if (editor?.type !== "relation") return undefined;
  return props.doc.relations.find((item) => item.id === editor.id);
});

type ComposerOption = {
  id: string;
  name: string;
  kindLabel: string;
  detail: string;
  issue: string;
  search: string;
};

function composerOperandIssue(id: string) {
  const editor = relationComposer.value;
  if (!editor) return "";
  if (editor.operands.includes(id)) return "已添加";
  if (editor.kind === "I" && relationIds.value.has(id))
    return "同一关系仅连接命题";
  if (!["J", "I"].includes(editor.kind) && editor.operands.length >= 2)
    return "该关系只需要两个操作数";
  return "";
}

const composerOptions = computed<ComposerOption[]>(() => {
  const editor = relationComposer.value;
  if (!editor) return [];
  const query = editor.query.trim().toLowerCase();
  const options: ComposerOption[] = [];
  for (const [id, name] of names.value) {
    const annotation = props.doc.annotations.find((item) => item.id === id);
    const relation = props.doc.relations.find((item) => item.id === id);
    if (!annotation && !relation) continue;
    const detail = annotation
      ? textAt(props.doc.source.text, annotation.span)
      : expression(props.doc, id, names.value);
    const kindLabel = annotation
      ? `命题 · ${
          annotation.label
            ? (props.doc.notation.labels[annotation.label] ?? annotation.label)
            : "待分类"
        }`
      : `关系 · ${props.doc.notation.relations[relation!.kind] ?? relation!.kind}`;
    const search = [
      id,
      name,
      kindLabel,
      detail,
      annotation ? (annotation.label ?? "") : relation!.kind,
    ]
      .join(" ")
      .toLowerCase();
    if (query && !search.includes(query)) continue;
    options.push({
      id,
      name,
      kindLabel,
      detail: truncate(detail, 36),
      issue: composerOperandIssue(id),
      search,
    });
  }
  return options;
});
const composerError = computed(() => {
  const editor = relationComposer.value;
  if (!editor) return null;
  return validateRelationChange(props.doc, editor.kind, editor.operands);
});
const composerPreview = computed(() => {
  const editor = relationComposer.value;
  if (!editor) return "";
  return `${editor.kind}(${editor.operands
    .map((id) => elementName(id))
    .join(", ")})`;
});

const canvasRelationChoices = computed(() => {
  const menu = canvasRelationMenu.value;
  if (!menu) return [];
  return relationTypeChoices(props.doc, menu.operands);
});

const canvasRelationStyle = computed(() => {
  const menu = canvasRelationMenu.value;
  if (!menu) return {};
  const width = 248;
  const height = 344;
  const left =
    menu.x + width + 16 <= window.innerWidth
      ? menu.x + 12
      : Math.max(12, menu.x - width - 12);
  const top =
    menu.y + height + 16 <= window.innerHeight
      ? menu.y + 12
      : Math.max(12, menu.y - height - 12);
  return {
    left: `${Math.min(Math.max(8, left), Math.max(8, window.innerWidth - width - 8))}px`,
    top: `${Math.min(Math.max(8, top), Math.max(8, window.innerHeight - height - 8))}px`,
    width: `${width}px`,
  };
});

const relationComposerStyle = computed(() => {
  const composer = relationComposer.value;
  if (!composer) return {};
  const width = 380;
  const height = 580;
  return {
    left: `${Math.min(Math.max(12, composer.x), Math.max(12, window.innerWidth - width - 12))}px`,
    top: `${Math.min(Math.max(12, composer.y), Math.max(12, window.innerHeight - height - 12))}px`,
    width: `min(${width}px, calc(100vw - 24px))`,
  };
});

const menuItems = computed<MenuItem[]>(() => {
  const target = menu.value;
  if (!target) return [];
  const { x, y } = target;
  if (target.kind === "blank") {
    const items: MenuItem[] = [];
    if (!props.readonly)
      items.push({
        label: "自动排版",
        icon: "sparkle",
        disabled: layoutBusy.value,
        action: () => void arrange(),
      });
    items.push(
      {
        label: "适应窗口",
        icon: "maximize",
        action: () => graph.value?.fit(),
      },
      {
        label: "重置为 100%",
        icon: "rotate-ccw",
        action: () => graph.value?.resetZoom(),
      },
    );
    if (selected.value || multiSelected.value.length)
      items.push(
        { separator: true },
        {
          label: "取消选择",
          icon: "x",
          action: () => clearAllSelection(),
        },
      );
    return items;
  }
  const id = target.id;
  if (!id) return [];
  const batchDeleteIds =
    multiSelected.value.length > 1 && multiSelected.value.includes(id)
      ? [...multiSelected.value]
      : [id];
  if (!relationIds.value.has(id)) {
    const items: MenuItem[] = [];
    if (target.source === "list")
      items.push({
        label: "在画布中显示",
        icon: "circle-dot",
        action: () => revealInGraph(id),
      });
    else
      items.push({
        label: "定位到原文",
        icon: "crosshair",
        action: () => revealInSource(id),
      });
    if (target.source === "canvas")
      items.push({
        label: "定位到列表",
        icon: "list",
        action: () => revealInList(id),
      });
    if (!props.readonly) {
      items.push({
        label: "修改命题标签…",
        icon: "pen-line",
        action: () => openLabelEditor(id, x, y),
      });
      if (target.source === "list")
        items.push({
          label: "新建关系…",
          icon: "link",
          action: () => openRelationComposer("S", [id], { x, y }),
        });
      items.push(
        { separator: true },
        {
          label:
            batchDeleteIds.length > 1
              ? `删除所选 ${batchDeleteIds.length} 个对象`
              : "删除命题",
          icon: "trash",
          danger: true,
          action: () => deleteElements(batchDeleteIds),
        },
      );
    }
    return items;
  }
  const relation = props.doc.relations.find((item) => item.id === id);
  if (!relation) return [];
  const items: MenuItem[] = [];
  if (!props.readonly)
    items.push({
      label: "编辑操作数…",
      icon: "pen-line",
      action: () => {
        selectForEdit(id);
        openRelationEditor(id, x, y);
      },
    });
  if (target.source === "canvas")
    items.push({
      label: "定位到列表",
      icon: "list",
      action: () => revealInList(id),
    });
  items.push(
    {
      label: "查看关联对象",
      icon: "link",
      children: relation.args.map((arg, index) => ({
        label: arg
          ? `${operandLabel(relation, index)} · ${elementName(arg)}`
          : `${operandLabel(relation, index)} · 等待连接`,
        icon: arg ? "corner-down-right" : "circle-dot",
        disabled: !arg,
        action: () => {
          if (arg) revealElement(arg);
        },
      })),
    },
    {
      label: "定位所属论证",
      icon: "crosshair",
      action: () => focusRelationArgument(id),
    },
  );
  if (!props.readonly) {
    items.push(
      { separator: true },
      {
        label:
          batchDeleteIds.length > 1
            ? `删除所选 ${batchDeleteIds.length} 个对象`
            : "删除关系",
        icon: "trash",
        danger: true,
        action: () => deleteElements(batchDeleteIds),
      },
    );
  }
  return items;
});

const menuStyle = computed(() => {
  const target = menu.value;
  if (!target) return {};
  const width = 236;
  const height = 320;
  return {
    left: `${Math.min(Math.max(8, target.x), Math.max(8, window.innerWidth - width - 8))}px`,
    top: `${Math.min(Math.max(8, target.y), Math.max(8, window.innerHeight - height - 8))}px`,
    width: `${width}px`,
  };
});
const quickEditorStyle = computed(() => {
  const editor = quickEditor.value;
  if (!editor) return {};
  const width = 304;
  const height = 420;
  return {
    left: `${Math.min(Math.max(12, editor.x), Math.max(12, window.innerWidth - width - 12))}px`,
    top: `${Math.min(Math.max(12, editor.y), Math.max(12, window.innerHeight - height - 12))}px`,
    width: `${width}px`,
  };
});

function report(error: unknown) {
  emit("notice", error instanceof Error ? error.message : "操作失败，请重试");
}

function clearSourceSelection() {
  selection.value = null;
  selectionRect.value = null;
  overlapChoices.value = [];
  const chosen = window.getSelection();
  if (
    chosen?.rangeCount &&
    paper.value?.contains(chosen.getRangeAt(0).commonAncestorContainer)
  )
    chosen.removeAllRanges();
}

function clearObjectSelection() {
  selected.value = null;
  multiSelected.value = [];
  overlapChoices.value = [];
}

function clearAllSelection() {
  clearObjectSelection();
  clearSourceSelection();
  multiMode.value = false;
  closeMenu();
  closeQuickEditor();
  closeCanvasRelationMenu();
}

function closeMenu(focusBack = false) {
  menu.value = null;
  if (focusBack && menuReturnFocus?.isConnected)
    menuReturnFocus.focus({ preventScroll: true });
  menuReturnFocus = null;
}

function closeQuickEditor() {
  quickEditor.value = null;
}

function closeCanvasRelationMenu(focusBack = false) {
  canvasRelationMenu.value = null;
  relationMenuError.value = "";
  if (focusBack && relationMenuReturnFocus?.isConnected)
    relationMenuReturnFocus.focus({ preventScroll: true });
  relationMenuReturnFocus = null;
}

function closeSelectionOverlays() {
  closeMenu();
  closeQuickEditor();
  closeCanvasRelationMenu();
}

function scheduleSelectionSync() {
  if (!isActive.value || editing.value || props.readonly) return;
  window.cancelAnimationFrame(selectionFrame);
  selectionFrame = window.requestAnimationFrame(() => {
    if (isActive.value && !editing.value && !props.readonly)
      syncSelectionFromDOM();
  });
}

function syncSelectionFromDOM() {
  if (!paper.value) return;
  const chosen = window.getSelection();
  if (!chosen?.rangeCount || chosen.isCollapsed) {
    selection.value = null;
    selectionRect.value = null;
    return;
  }
  const range = chosen.getRangeAt(0);
  if (!paper.value.contains(range.commonAncestorContainer)) {
    selection.value = null;
    selectionRect.value = null;
    return;
  }
  const from = sourceOffsetForNode(
    paper.value,
    range.startContainer,
    range.startOffset,
  );
  const to = sourceOffsetForNode(
    paper.value,
    range.endContainer,
    range.endOffset,
  );
  if (from === null || to === null) {
    selection.value = null;
    selectionRect.value = null;
    return;
  }
  const left = Math.min(from, to);
  const right = Math.max(from, to);
  if (left === right) {
    selection.value = null;
    selectionRect.value = null;
    return;
  }
  selection.value = [left, right];
  selectionRect.value = visibleSelectionRect(paper.value);
  overlapChoices.value = [];
}

function updateSelectionRect() {
  if (!selection.value || !paper.value) {
    selectionRect.value = null;
    return;
  }
  selectionRect.value = visibleSelectionRect(paper.value);
}

function onPaperScroll() {
  updateSelectionRect();
}

function onSelectionChange() {
  if (!isActive.value || editing.value || props.readonly) return;
  scheduleSelectionSync();
}

function onGlobalPointerDown(event: PointerEvent) {
  if (!isActive.value) return;
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (
    target.closest(".context-menu") ||
    target.closest(".quick-editor") ||
    target.closest(".relation-type-menu") ||
    target.closest(".relation-composer") ||
    target.closest(".selection-toolbar") ||
    target.closest(".source-toolbar") ||
    target.closest(".list-action-bar")
  )
    return;
  closeMenu();
  closeQuickEditor();
  closeCanvasRelationMenu();
  if (relationComposer.value) closeRelationComposer();
  if (!target.closest(".document-paper") && selection.value)
    clearSourceSelection();
}

function onWindowResize() {
  closeMenu();
  closeQuickEditor();
  closeCanvasRelationMenu();
  updateSelectionRect();
}

function onWindowScroll(event: Event) {
  const target = event.target;
  if (
    target instanceof Element &&
    target.closest(
      ".quick-editor, .context-menu, .relation-type-menu, .relation-composer",
    )
  )
    return;
  if (menu.value) closeMenu();
  if (quickEditor.value) closeQuickEditor();
  if (canvasRelationMenu.value) closeCanvasRelationMenu();
}

function elementName(id: string) {
  return (
    names.value.get(id) ??
    (annotationIds.value.has(id)
      ? "命题"
      : relationIds.value.has(id)
        ? "关系"
        : "标注对象")
  );
}

function truncate(text: string, max = 18) {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join("") + "…" : text;
}

function operandLabel(relation: Relation, index: number) {
  if (relation.kind === "S" || relation.kind === "A")
    return index === 0 ? "前提" : "结论";
  if (relation.kind === "M") return index === 0 ? "个别判断" : "一般判断";
  return `操作数 ${index + 1}`;
}

function operandDetail(id: string | null) {
  if (!id) return "等待连接";
  const annotation = props.doc.annotations.find((item) => item.id === id);
  if (annotation)
    return truncate(textAt(props.doc.source.text, annotation.span), 22);
  const relation = props.doc.relations.find((item) => item.id === id);
  if (relation) return truncate(expression(props.doc, id, names.value), 26);
  return elementName(id);
}

function operandOptions(relation: Relation, index: number) {
  return [...names.value.entries()]
    .filter(([id]) => id !== relation.id)
    .filter(([id]) => {
      if (id === relation.args[index]) return true;
      const nextArgs = [...relation.args];
      nextArgs[index] = id;
      return (
        validateRelationChange(props.doc, relation.kind, nextArgs, {
          id: relation.id,
          checkDuplicate: false,
        }) === null
      );
    })
    .map(([id, name]) => ({
      id,
      label: relationIds.value.has(id)
        ? `${name} · ${expression(props.doc, id, names.value)}`
        : `${name} · ${operandDetail(id)}`,
    }));
}

function relationKindOptions(relation: Relation) {
  const annotationIds = new Set(props.doc.annotations.map(({ id }) => id));
  const length = relation.args.length;
  return Object.entries(props.doc.notation.relations).filter(([code]) => {
    if (code === relation.kind) return true;
    if (code === "J" || code === "I") {
      if (
        code === "I" &&
        relation.args.some((arg) => arg !== null && !annotationIds.has(arg))
      )
        return false;
      return true;
    }
    return length === 2;
  });
}

function scrollSourceMarks() {
  if (!paper.value) return;
  const marks = paper.value.querySelectorAll<HTMLElement>(
    ".reasoning-block [data-marks]",
  );
  for (const item of marks) {
    const ids = JSON.parse(item.dataset.marks ?? "[]") as string[];
    if (ids.some((id) => activeMarkIds.value.has(id))) {
      item.scrollIntoView({ block: "nearest" });
      break;
    }
  }
}

function focusRow(id: string) {
  if (id === "") return;
  void nextTick(() => {
    document
      .getElementById(`element-${id}`)
      ?.scrollIntoView({ block: "nearest" });
  });
}

function select(
  id: string,
  from: "source" | "list" | "graph" | "diagnostic",
  additive = false,
) {
  if (additive) {
    toggleMultiSelection(id);
    return;
  }
  if (from !== "list" && multiMode.value) multiMode.value = false;
  overlapChoices.value = [];
  selected.value = id;
  multiSelected.value = [id];
  closeSelectionOverlays();
  if (from !== "list") {
    view.value = relationIds.value.has(id) ? "relations" : "elements";
    focusRow(id);
  }
  if (from !== "graph") graph.value?.center(id);
  if (from !== "source" && from !== "list") void nextTick(scrollSourceMarks);
  if (from === "list") void nextTick(scrollSourceMarks);
}

function switchView(
  next: "elements" | "relations" | "diagnostics" | "metadata" | "notation",
) {
  view.value = next;
}

function startListMulti() {
  if (!canEdit.value) return;
  if (view.value !== "elements" && view.value !== "relations") return;
  multiMode.value = true;
  if (!multiSelected.value.length && selected.value)
    multiSelected.value = [selected.value];
  selected.value = multiSelected.value.at(-1) ?? null;
  closeSelectionOverlays();
}

function exitListMulti() {
  if (!multiMode.value) return;
  multiMode.value = false;
  const primary =
    selected.value && multiSelected.value.includes(selected.value)
      ? selected.value
      : (multiSelected.value.at(-1) ?? null);
  selected.value = primary;
  multiSelected.value = primary ? [primary] : [];
}

function onListRowClick(id: string) {
  if (multiMode.value) {
    toggleMultiSelection(id);
    return;
  }
  select(id, "list");
}

function clearSelectionInMultiMode() {
  selected.value = null;
  multiSelected.value = [];
  overlapChoices.value = [];
  closeSelectionOverlays();
}

function toggleMultiSelection(id: string) {
  closeSelectionOverlays();
  overlapChoices.value = [];
  const index = multiSelected.value.indexOf(id);
  if (index >= 0) {
    multiSelected.value.splice(index, 1);
    if (selected.value === id)
      selected.value = multiSelected.value.at(-1) ?? null;
  } else {
    multiSelected.value.push(id);
    selected.value = id;
  }
}

function selectForEdit(id: string) {
  overlapChoices.value = [];
  selected.value = id;
  if (!multiSelected.value.includes(id)) multiSelected.value = [id];
}

function revealInSource(id: string) {
  selectForEdit(id);
  closeMenu();
  void nextTick(scrollSourceMarks);
}

function revealInGraph(id: string) {
  selectForEdit(id);
  closeMenu();
  void nextTick(() => graph.value?.center(id));
}

function revealInList(id: string) {
  selectForEdit(id);
  view.value = relationIds.value.has(id) ? "relations" : "elements";
  closeMenu();
  focusRow(id);
}

function revealElement(id: string) {
  selectForEdit(id);
  view.value = relationIds.value.has(id) ? "relations" : "elements";
  closeMenu();
  focusRow(id);
  void nextTick(() => {
    scrollSourceMarks();
    graph.value?.center(id);
  });
}

function focusRelationArgument(id: string) {
  selectForEdit(id);
  closeMenu();
  void nextTick(() => {
    graph.value?.center(id);
    graph.value?.focusArgument();
  });
}

function captureSelectionFromReading() {
  scheduleSelectionSync();
}

function chooseSourceMark(ids: string[]) {
  if (selection.value || !ids.length) {
    overlapChoices.value = [];
    return;
  }
  if (ids.length > 1) overlapChoices.value = ids;
  else select(ids[0]!, "source");
}

function addAnnotation() {
  if (!canEdit.value || selectionInfo.value.status !== "valid") return;
  const span = selection.value;
  if (!span) return;
  const rect = selectionRect.value;
  const id = crypto.randomUUID();
  const next: ArgumentDocument = {
    ...props.doc,
    annotations: [...props.doc.annotations, { id, span, label: null }],
  };
  emit("edit", next, `新建命题 ${displayNames(next).get(id) ?? ""}`.trim());
  selected.value = id;
  multiSelected.value = [id];
  view.value = "elements";
  focusRow(id);
  selection.value = null;
  selectionRect.value = null;
  window.getSelection()?.removeAllRanges();
  const point = rect
    ? { x: rect.left + rect.width / 2, y: rect.bottom + 8 }
    : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  openLabelEditor(id, point.x, point.y);
}

function setReasoning() {
  if (!selection.value || props.locked || !canEdit.value) return;
  const span: Span = [selection.value[0], selection.value[1]];
  if (span[0] === reasoningSpan.value[0] && span[1] === reasoningSpan.value[1])
    return;
  const scrollTop = paper.value?.scrollTop ?? 0;
  emit(
    "edit",
    { ...props.doc, source: { ...props.doc.source, reasoningSpan: span } },
    "调整理由范围",
  );
  emit("notice", "已更新理由范围");
  void nextTick(() => {
    if (!paper.value) return;
    paper.value.scrollTop = scrollTop;
    if (selectSourceRange(paper.value, span)) syncSelectionFromDOM();
    else clearSourceSelection();
  });
}

function setReadingMode(next: boolean) {
  if (editing.value || next === fullText.value) return;
  const anchor = paper.value ? captureReadingAnchor(paper.value) : null;
  const [reasonStart, reasonEnd] = reasoningSpan.value;
  let target = anchor;
  if (!next && anchor) {
    if (anchor.offset < reasonStart)
      target = { offset: reasonStart, screenY: 8 };
    else if (anchor.offset > reasonEnd)
      target = { offset: reasonEnd, screenY: 8 };
  }
  fullText.value = next;
  clearSourceSelection();
  closeSelectionOverlays();
  if (target)
    void nextTick(() =>
      window.requestAnimationFrame(() => {
        if (paper.value) applyReadingAnchor(paper.value, target!);
      }),
    );
}

function placeCaret(el: HTMLElement, point: number) {
  const node = el.firstChild;
  const selected = window.getSelection();
  if (!selected) return;
  if (node?.nodeType === Node.TEXT_NODE) {
    const text = node as Text;
    const safe = Math.max(0, Math.min(point, Array.from(text.data).length));
    const utf = Array.from(text.data).slice(0, safe).join("").length;
    const range = document.createRange();
    range.setStart(text, utf);
    range.collapse(true);
    selected.removeAllRanges();
    selected.addRange(range);
  } else {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    selected.removeAllRanges();
    selected.addRange(range);
  }
}

function readEditableText() {
  const el = editingEl.value;
  if (!el) return sourceText.value;
  return normalizeSourceText(el.innerText ?? el.textContent ?? "");
}

function editableCaretOffset(el: HTMLElement, fallback: number) {
  const chosen = window.getSelection();
  if (!chosen?.rangeCount) return fallback;
  const range = chosen.getRangeAt(0);
  if (!el.contains(range.startContainer)) return fallback;
  try {
    const before = document.createRange();
    before.selectNodeContents(el);
    before.setEnd(range.startContainer, range.startOffset);
    return Array.from(before.toString()).length;
  } catch {
    return fallback;
  }
}

function onEditableInput() {
  if (prefixEl.value)
    prefixText.value = normalizeSourceText(
      prefixEl.value.innerText ?? prefixEl.value.textContent ?? "",
    );
  if (suffixEl.value)
    suffixText.value = normalizeSourceText(
      suffixEl.value.innerText ?? suffixEl.value.textContent ?? "",
    );
}

function scrollEditCaretToAnchor(
  el: HTMLElement,
  container: HTMLElement,
  point: number,
  screenY: number,
) {
  const node = el.firstChild;
  if (node?.nodeType !== Node.TEXT_NODE) {
    container.scrollTop = editStartScroll;
    return;
  }
  const text = node as Text;
  const points = Array.from(text.data);
  const utf = points
    .slice(0, Math.max(0, Math.min(point, points.length)))
    .join("").length;
  const range = document.createRange();
  range.setStart(text, utf);
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  const area = container.getBoundingClientRect();
  if (rect.height || rect.top)
    container.scrollTop += rect.top - area.top - screenY;
  else container.scrollTop = editStartScroll;
}

function startEdit() {
  if (props.locked || !canEdit.value || editing.value) return;
  clearAllSelection();
  editStartAnchor = paper.value ? captureReadingAnchor(paper.value) : null;
  editStartScroll = paper.value?.scrollTop ?? 0;
  originalText.value = props.doc.source.text;
  const text = sourcePoints.value.slice(...reasoningSpan.value).join("");
  sourceText.value = text;
  prefixText.value = contextPrefix.value;
  suffixText.value = contextSuffix.value;
  editConfirmCancel.value = false;
  editing.value = true;
  void nextTick(() => {
    const el = editingEl.value;
    if (!el) return;
    el.textContent = text;
    if (prefixEl.value) prefixEl.value.textContent = contextPrefix.value;
    if (suffixEl.value) suffixEl.value.textContent = contextSuffix.value;
    const [reasonStart, reasonEnd] = reasoningSpan.value;
    let targetEl: HTMLElement = el;
    let local = 0;
    let anchored = false;
    const prefixAnchor =
      fullText.value &&
      editStartAnchor?.blockFrom === 0 &&
      contextPrefix.value &&
      editStartAnchor.offset <= reasonStart;
    const suffixAnchor =
      fullText.value &&
      editStartAnchor?.blockFrom === reasonEnd &&
      contextSuffix.value;
    if (prefixAnchor && prefixEl.value) {
      targetEl = prefixEl.value;
      local = Math.min(
        editStartAnchor!.offset,
        Array.from(contextPrefix.value).length,
      );
      anchored = true;
    } else if (suffixAnchor && suffixEl.value) {
      targetEl = suffixEl.value;
      local = Math.min(
        Math.max(0, editStartAnchor!.offset - reasonEnd),
        Array.from(contextSuffix.value).length,
      );
      anchored = true;
    } else if (editStartAnchor) {
      local = Math.min(
        Math.max(0, editStartAnchor.offset - reasonStart),
        Array.from(text).length,
      );
      anchored = true;
    }
    targetEl.focus({ preventScroll: true });
    placeCaret(targetEl, local);
    if (!paper.value) return;
    if (editStartAnchor && anchored)
      scrollEditCaretToAnchor(
        targetEl,
        paper.value,
        local,
        editStartAnchor.screenY,
      );
    else paper.value.scrollTop = editStartScroll;
  });
}

function onEditInput() {
  sourceText.value = readEditableText();
  onEditableInput();
  editConfirmCancel.value = false;
}

function pastePlain(event: ClipboardEvent) {
  event.preventDefault();
  const text = event.clipboardData?.getData("text/plain") ?? "";
  if (!text) return;
  const normalized = normalizeSourceText(text);
  const inserted = document.execCommand("insertText", false, normalized);
  if (!inserted) {
    const current = window.getSelection();
    if (current?.rangeCount) {
      const range = current.getRangeAt(0);
      range.deleteContents();
      const node = document.createTextNode(normalized);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      current.removeAllRanges();
      current.addRange(range);
    }
  }
  onEditInput();
}

function onEditKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  if (mod && key === "s") {
    event.preventDefault();
    event.stopPropagation();
    applyText();
    return;
  }
  if (mod && (key === "z" || key === "y")) {
    event.preventDefault();
    event.stopPropagation();
    const redo = key === "y" || event.shiftKey;
    document.execCommand(redo ? "redo" : "undo");
    onEditInput();
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    cancelEdit();
  }
}

function exitEdit(
  anchor: ReadingAnchor | null = editStartAnchor,
  scroll = editStartScroll,
) {
  editing.value = false;
  editConfirmCancel.value = false;
  originalText.value = "";
  sourceText.value = "";
  prefixText.value = "";
  suffixText.value = "";
  void nextTick(() => {
    window.requestAnimationFrame(() => {
      if (paper.value) {
        if (anchor) applyReadingAnchor(paper.value, anchor);
        else paper.value.scrollTop = scroll;
      }
      reading.value?.focus({ preventScroll: true });
    });
  });
}

function caretRegion(el: HTMLElement, fallback: number) {
  const anchorNode = window.getSelection()?.anchorNode ?? null;
  if (
    prefixEl.value &&
    (prefixEl.value.contains(document.activeElement) ||
      (anchorNode && prefixEl.value.contains(anchorNode)))
  ) {
    return {
      region: "prefix" as const,
      local: editableCaretOffset(prefixEl.value, 0),
    };
  }
  if (
    suffixEl.value &&
    (suffixEl.value.contains(document.activeElement) ||
      (anchorNode && suffixEl.value.contains(anchorNode)))
  ) {
    return {
      region: "suffix" as const,
      local: editableCaretOffset(suffixEl.value, 0),
    };
  }
  return {
    region: "reasoning" as const,
    local: editableCaretOffset(el, fallback),
  };
}

function applyText() {
  if (!editing.value) return;
  const nextReasoning = readEditableText();
  onEditableInput();
  const nextPrefix = fullText.value ? prefixText.value : contextPrefix.value;
  const nextSuffix = fullText.value ? suffixText.value : contextSuffix.value;
  const nextText = nextPrefix + nextReasoning + nextSuffix;
  if (nextText === originalText.value) {
    exitEdit();
    return;
  }
  const reasonStart = reasoningSpan.value[0];
  const caret = editingEl.value
    ? caretRegion(
        editingEl.value,
        editStartAnchor ? Math.max(0, editStartAnchor.offset - reasonStart) : 0,
      )
    : { region: "reasoning" as const, local: 0 };
  try {
    let next = reviseTextTo(props.doc, nextText, crypto.randomUUID());
    const nextPrefixLength = Array.from(nextPrefix).length;
    const nextReasoningLength = Array.from(nextReasoning).length;
    if (nextReasoningLength > 0) {
      next = {
        ...next,
        source: {
          ...next.source,
          reasoningSpan: [
            nextPrefixLength,
            nextPrefixLength + nextReasoningLength,
          ],
        },
      };
    }
    const [nextStart, nextEnd] = next.source.reasoningSpan;
    const nextLength = Array.from(next.source.text).length;
    const anchor =
      caret.region === "prefix"
        ? {
            offset: Math.min(caret.local, nextStart),
            screenY: editStartAnchor?.screenY ?? 0,
          }
        : caret.region === "suffix"
          ? {
              offset: nextEnd + Math.min(caret.local, nextLength - nextEnd),
              screenY: editStartAnchor?.screenY ?? 0,
            }
          : {
              offset: nextStart + Math.min(caret.local, nextReasoningLength),
              screenY: editStartAnchor?.screenY ?? 0,
            };
    if (next !== props.doc) {
      emit("edit", next, "修改原文");
      emit("undoNotice", "已应用原文修订");
    }
    exitEdit(anchor);
  } catch (error) {
    report(error);
  }
}

function cancelEdit() {
  if (!editing.value) return;
  onEditableInput();
  const nextText = editedFullText.value;
  if (nextText !== originalText.value && !editConfirmCancel.value) {
    editConfirmCancel.value = true;
    return;
  }
  exitEdit();
}

function discardEdit() {
  if (!editing.value) return;
  exitEdit();
}

function updateLabel(id: string, value: string | null) {
  if (!canEdit.value) return;
  const annotation = props.doc.annotations.find((item) => item.id === id);
  if (!annotation || (annotation.label ?? null) === (value || null)) return;
  emit(
    "edit",
    {
      ...props.doc,
      annotations: props.doc.annotations.map((item) =>
        item.id === id ? { ...item, label: value || null } : item,
      ),
    },
    `修改命题标签 ${names.value.get(id) ?? ""}`.trim(),
  );
}

function handleLabelSelect(event: Event) {
  if (!singleAnnotation.value) return;
  updateLabel(
    singleAnnotation.value.id,
    (event.target as HTMLSelectElement).value || null,
  );
}

function handleBatchLabelSelect(event: Event) {
  if (!canEdit.value) return;
  const value = (event.target as HTMLSelectElement).value;
  if (value === "__mixed") return;
  const items = selectedAnnotations.value;
  if (!items.length) return;
  const label = value || null;
  if (items.every((item) => (item.label ?? null) === label)) return;
  if (items.length === 1) {
    updateLabel(items[0]!.id, label);
    return;
  }
  const ids = new Set(items.map(({ id }) => id));
  emit(
    "edit",
    {
      ...props.doc,
      annotations: props.doc.annotations.map((item) =>
        ids.has(item.id) ? { ...item, label } : item,
      ),
    },
    `修改 ${items.length} 个命题标签`,
  );
}

function chooseLabel(value: string) {
  const editor = quickEditor.value;
  if (editor?.type !== "label") return;
  updateLabel(editor.id, value || null);
  closeQuickEditor();
}

function relationExpressionLabel(
  kind: string,
  args: readonly (string | null)[],
) {
  return `${kind}(${args
    .map((arg) => (arg ? elementName(arg) : "□"))
    .join(", ")})`;
}

function relationChangeCommand(
  relation: Relation,
  kind: string,
  args: readonly (string | null)[],
) {
  const name = names.value.get(relation.id) ?? "";
  if (relation.kind !== kind) return `修改关系类型 ${name}`.trim();
  if (args.length > relation.args.length)
    return `添加关系操作数 ${name}`.trim();
  if (args.length < relation.args.length)
    return `移除关系操作数 ${name}`.trim();
  return `修改关系操作数 ${name}`.trim();
}

function openCanvasRelationMenu(
  operands: string[],
  x: number,
  y: number,
  source: CanvasRelationMenu["source"],
) {
  if (!canEdit.value || operands.length < 2) return;
  closeMenu();
  closeQuickEditor();
  if (relationComposer.value) closeRelationComposer();
  selection.value = null;
  selectionRect.value = null;
  relationMenuReturnFocus =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  relationMenuError.value = "";
  canvasRelationMenu.value = {
    operands: [...new Set(operands)],
    x,
    y,
    source,
  };
  void nextTick(() => {
    const first = relationMenuEl.value?.querySelector<HTMLButtonElement>(
      ".relation-menu-item:not(:disabled)",
    );
    if (first) first.focus({ preventScroll: true });
    else relationMenuEl.value?.focus({ preventScroll: true });
  });
}

function chooseRelationType(code: string) {
  const menu = canvasRelationMenu.value;
  if (!menu) return;
  const choice = canvasRelationChoices.value.find((item) => item.code === code);
  if (!choice) return;
  if (choice.error) {
    relationMenuError.value = `${choice.code} · ${choice.error}`;
    return;
  }
  const id = createRelation(choice.code, [...menu.operands], {
    notice: `已创建 ${choice.code} · ${choice.name}`,
  });
  if (id) closeCanvasRelationMenu();
}

function onRelationMenuKeydown(event: KeyboardEvent) {
  if (!relationMenuEl.value) return;
  const items = [
    ...relationMenuEl.value.querySelectorAll<HTMLButtonElement>(
      ".relation-menu-item:not(:disabled)",
    ),
  ];
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === "ArrowDown") {
    event.preventDefault();
    event.stopPropagation();
    items[(index + 1 + items.length) % items.length]?.focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    event.stopPropagation();
    items[(index - 1 + items.length) % items.length]?.focus();
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeCanvasRelationMenu(true);
  }
}

function openCanvasCompose() {
  if (!canEdit.value || multiSelected.value.length < 2) return;
  const anchor = graph.value?.selectionAnchor(multiSelected.value) ?? {
    x: window.innerWidth / 2,
    y: window.innerHeight / 2,
  };
  openCanvasRelationMenu(
    [...multiSelected.value],
    anchor.x,
    anchor.y,
    "selection",
  );
}

function openListCompose(event?: Event) {
  if (!canEdit.value || multiSelected.value.length < 2) return;
  const choices = relationTypeChoices(props.doc, multiSelected.value);
  const kind =
    choices.find(({ code, error }) => code === "J" && !error)?.code ??
    choices.find(({ error }) => !error)?.code ??
    Object.keys(props.doc.notation.relations)[0] ??
    "S";
  const point = anchorPoint(event);
  openRelationComposer(kind, [...multiSelected.value], point);
}

function anchorPoint(event?: Event) {
  if (event?.currentTarget instanceof HTMLElement) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: rect.left, y: rect.bottom + 6 };
  }
  if (event instanceof MouseEvent && event.clientX && event.clientY)
    return { x: event.clientX, y: event.clientY };
  return { x: 232, y: 120 };
}

function createRelation(
  kind: string,
  args: (string | null)[],
  options: {
    point?: { x: number; y: number };
    edit?: boolean;
    notice?: string;
  } = {},
) {
  if (!canEdit.value) return null;
  const error = validateRelationChange(props.doc, kind, args);
  if (error) {
    report(new Error(error));
    return null;
  }
  const id = crypto.randomUUID();
  const position = placeRelationNode(props.doc, kind, args);
  const next: ArgumentDocument = {
    ...props.doc,
    relations: [...props.doc.relations, { id, kind, args }],
    layout: { ...props.doc.layout, [id]: position },
  };
  autoPlacedRelations.add(id);
  const expressionLabel = relationExpressionLabel(kind, args);
  emit("edit", next, `新建关系 ${expressionLabel}`);
  selected.value = id;
  multiSelected.value = [id];
  view.value = "relations";
  multiMode.value = false;
  overlapChoices.value = [];
  emit("undoNotice", options.notice ?? `已新建关系 ${expressionLabel}`);
  if (options.edit && options.point)
    openRelationEditor(id, options.point.x, options.point.y);
  focusRow(id);
  return id;
}

function openRelationComposer(
  kind = "S",
  operands: string[] = [],
  point: { x: number; y: number } = { x: 232, y: 120 },
  query = "",
) {
  if (!canEdit.value) return;
  closeMenu();
  closeQuickEditor();
  closeCanvasRelationMenu();
  selection.value = null;
  selectionRect.value = null;
  relationComposer.value = {
    kind,
    operands: [...new Set(operands)],
    query,
    x: point.x,
    y: point.y,
  };
}

function closeRelationComposer() {
  relationComposer.value = null;
}

function addComposerOperand(id: string) {
  const editor = relationComposer.value;
  if (!editor || composerOperandIssue(id)) return;
  editor.operands.push(id);
  editor.query = "";
}

function removeComposerOperand(index: number) {
  relationComposer.value?.operands.splice(index, 1);
}

function createFromComposer() {
  const editor = relationComposer.value;
  if (!editor || composerError.value) return;
  const id = createRelation(editor.kind, [...editor.operands]);
  if (id) closeRelationComposer();
}

function openBlankRelation(event?: Event) {
  openRelationComposer("S", [], anchorPoint(event));
}

function updateRelation(id: string, kind: string, args: (string | null)[]) {
  if (!canEdit.value) return false;
  const relation = props.doc.relations.find((item) => item.id === id);
  if (!relation) return false;
  if (
    relation.kind === kind &&
    relation.args.length === args.length &&
    relation.args.every((arg, index) => arg === args[index])
  )
    return true;
  const error = validateRelationChange(props.doc, kind, args, { id });
  if (error) {
    emit("notice", error);
    return false;
  }
  const layout = autoPlacedRelations.has(id)
    ? {
        ...props.doc.layout,
        [id]: placeRelationNode(props.doc, kind, args, id),
      }
    : props.doc.layout;
  emit(
    "edit",
    {
      ...props.doc,
      relations: props.doc.relations.map((item) =>
        item.id === id ? { ...item, kind, args } : item,
      ),
      layout,
    },
    relationChangeCommand(relation, kind, args),
  );
  return true;
}

function handleKindChange(id: string, event: Event) {
  const relation = props.doc.relations.find((item) => item.id === id);
  if (!relation) return;
  const selectElement = event.target as HTMLSelectElement;
  if (!updateRelation(id, selectElement.value, relation.args))
    selectElement.value = relation.kind;
}

function handleOperandChange(id: string, index: number, event: Event) {
  const relation = props.doc.relations.find((item) => item.id === id);
  if (!relation) return;
  const selectElement = event.target as HTMLSelectElement;
  const nextArgs = [...relation.args];
  nextArgs[index] = selectElement.value || null;
  if (!updateRelation(id, relation.kind, nextArgs))
    selectElement.value = relation.args[index] ?? "";
}

function addRelationOperand(id: string) {
  const relation = props.doc.relations.find((item) => item.id === id);
  if (!relation || !["J", "I"].includes(relation.kind)) return;
  updateRelation(id, relation.kind, [...relation.args, null]);
}

function removeRelationOperand(id: string, index: number) {
  const relation = props.doc.relations.find((item) => item.id === id);
  if (!relation || relation.args.length <= 2) return;
  const nextArgs = [...relation.args];
  nextArgs.splice(index, 1);
  updateRelation(id, relation.kind, nextArgs);
}

function deleteElements(ids: string[]) {
  if (!canEdit.value || !ids.length) return;
  const unique = [...new Set(ids)];
  const command =
    unique.length === 1
      ? `${annotationIds.value.has(unique[0]!) ? "删除命题" : "删除关系"} ${elementName(unique[0]!)}`
      : `删除 ${unique.length} 个对象`;
  for (const id of unique) autoPlacedRelations.delete(id);
  emit("edit", removeElements(props.doc, new Set(unique)), command);
  emit("undoNotice", command.replace(/^删除/, "已删除"));
  clearObjectSelection();
  closeSelectionOverlays();
}

function deleteSelected() {
  const ids = multiSelected.value.length
    ? multiSelected.value
    : selected.value
      ? [selected.value]
      : [];
  deleteElements(ids);
}

function openLabelEditor(id: string, x: number, y: number) {
  if (!canEdit.value) return;
  closeMenu();
  selectForEdit(id);
  view.value = "elements";
  multiMode.value = false;
  selection.value = null;
  selectionRect.value = null;
  quickEditor.value = { type: "label", id, x, y };
}

function openRelationEditor(id: string, x: number, y: number) {
  if (!canEdit.value) return;
  closeMenu();
  selectForEdit(id);
  view.value = "relations";
  multiMode.value = false;
  selection.value = null;
  selectionRect.value = null;
  quickEditor.value = { type: "relation", id, x, y };
}

function onCanvasSelect(id: string, additive: boolean) {
  select(id, "graph", additive);
}

function onCanvasSelectRange(ids: string[], additive: boolean) {
  multiMode.value = false;
  closeSelectionOverlays();
  overlapChoices.value = [];
  if (!ids.length) {
    if (!additive) clearObjectSelection();
    return;
  }
  const next = additive ? [...new Set([...multiSelected.value, ...ids])] : ids;
  multiSelected.value = next;
  selected.value = ids.at(-1) ?? next.at(-1) ?? null;
  void nextTick(scrollSourceMarks);
}

function onCanvasClear() {
  multiMode.value = false;
  clearObjectSelection();
  closeSelectionOverlays();
}

function onCanvasContextMenu(target: CanvasMenuTarget) {
  if (multiMode.value) multiMode.value = false;
  if (target.target === "blank") {
    openMenuAt({ kind: "blank", source: "canvas", x: target.x, y: target.y });
    return;
  }
  const id = target.id;
  if (!multiSelected.value.includes(id)) {
    selected.value = id;
    multiSelected.value = [id];
    overlapChoices.value = [];
  } else if (selected.value !== id) selected.value = id;
  openMenuAt({
    kind: relationIds.value.has(id) ? "relation" : "element",
    id,
    source: "canvas",
    x: target.x,
    y: target.y,
  });
}

function onCanvasEdit(target: {
  target: "node" | "edge";
  id: string;
  x: number;
  y: number;
}) {
  if (!canEdit.value) return;
  if (target.target === "edge" || relationIds.value.has(target.id))
    openRelationEditor(target.id, target.x, target.y);
  else openLabelEditor(target.id, target.x, target.y);
}

function onCanvasConnect(
  source: string,
  target: string,
  point: { x: number; y: number },
) {
  if (!canEdit.value) return;
  openCanvasRelationMenu([source, target], point.x, point.y, "connect");
}

function openListMenu(event: Event, id: string) {
  event.preventDefault();
  event.stopPropagation();
  const element = event.currentTarget as HTMLElement;
  const mouse = event as MouseEvent;
  const rect = element.getBoundingClientRect();
  const x = mouse.clientX || rect.right - 8;
  const y = mouse.clientY || rect.bottom;
  if (multiMode.value) {
    if (!multiSelected.value.includes(id)) toggleMultiSelection(id);
    else if (selected.value !== id) selected.value = id;
  } else if (!multiSelected.value.includes(id)) {
    selected.value = id;
    multiSelected.value = [id];
    overlapChoices.value = [];
  } else if (selected.value !== id) selected.value = id;
  openMenuAt({
    kind: relationIds.value.has(id) ? "relation" : "element",
    id,
    source: "list",
    x,
    y,
  });
}

function openMenuAt(target: MenuTarget) {
  closeQuickEditor();
  menuReturnFocus =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  menu.value = target;
  void nextTick(() => {
    menuEl.value
      ?.querySelector<HTMLButtonElement>(".menu-item:not(:disabled)")
      ?.focus({ preventScroll: true });
  });
}

function runMenuItem(item: MenuItem) {
  if (item.disabled || !item.action) return;
  closeMenu();
  item.action();
}

function onMenuKeydown(event: KeyboardEvent) {
  if (!menuEl.value) return;
  const items = [
    ...menuEl.value.querySelectorAll<HTMLButtonElement>(
      ".menu-item:not(:disabled)",
    ),
  ].filter((item) => item.offsetParent !== null);
  if (!items.length) return;
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === "ArrowDown") {
    event.preventDefault();
    items[(index + 1 + items.length) % items.length]?.focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    items[(index - 1 + items.length) % items.length]?.focus();
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
  }
}

function onWindowKeyDown(event: KeyboardEvent) {
  if (!isActive.value || event.defaultPrevented) return;
  const mod = event.metaKey || event.ctrlKey;
  const target = event.target as HTMLElement | null;
  const typing = Boolean(
    target?.closest(
      "input, textarea, select, [contenteditable], [contenteditable='true'], [contenteditable='plaintext-only']",
    ),
  );
  if (canvasRelationMenu.value) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeCanvasRelationMenu(true);
      return;
    }
    if (!mod && !event.altKey && !typing) {
      const choice = matchRelationShortcut(
        canvasRelationChoices.value,
        event.key,
      );
      if (choice) {
        event.preventDefault();
        event.stopPropagation();
        chooseRelationType(choice.code);
        return;
      }
    }
  }
  if (event.key === "Escape") {
    if (deriveOpen.value) {
      event.preventDefault();
      deriveOpen.value = false;
      return;
    }
    if (relationComposer.value) {
      event.preventDefault();
      closeRelationComposer();
      return;
    }
    if (menu.value) {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (quickEditor.value) {
      event.preventDefault();
      closeQuickEditor();
      return;
    }
  }
  if (typing) return;
  if (event.key === "Escape") {
    if (props.readonly) return;
    if (selected.value || multiSelected.value.length || selection.value) {
      event.preventDefault();
      clearAllSelection();
    }
    return;
  }
  if (mod && (event.key === "1" || event.key === "2")) {
    event.preventDefault();
    setReadingMode(event.key === "2");
    return;
  }
  if (mod && event.key === "0") {
    event.preventDefault();
    graph.value?.fit();
    return;
  }
  if (
    !mod &&
    (event.key === "Delete" || event.key === "Backspace") &&
    !props.readonly
  ) {
    if (selected.value || multiSelected.value.length) {
      event.preventDefault();
      deleteSelected();
    }
  }
}

function onDesktopResize() {
  onWindowResize();
}

function move(id: string, x: number, y: number) {
  if (!canEdit.value) return;
  const previous = props.doc.layout[id];
  if (previous?.[0] === x && previous[1] === y) return;
  autoPlacedRelations.delete(id);
  emit(
    "edit",
    { ...props.doc, layout: { ...props.doc.layout, [id]: [x, y] } },
    `移动节点 ${names.value.get(id) ?? ""}`.trim(),
  );
}

async function arrange() {
  if (!canEdit.value) return;
  const doc = props.doc;
  layoutBusy.value = true;
  try {
    const layout = await automaticLayout(doc);
    if (props.doc === doc) {
      autoPlacedRelations.clear();
      emit("edit", { ...doc, layout }, "自动排版");
    }
  } catch (error) {
    report(error);
  } finally {
    layoutBusy.value = false;
  }
}

function updateMetadata(key: string, value: string) {
  if (!canEdit.value) return;
  emit(
    "edit",
    {
      ...props.doc,
      metadata: { ...props.doc.metadata, [key]: value },
    },
    `修改${fields.value[key] ?? "案例信息"}`,
  );
}

function openDerive() {
  if (!canEdit.value || props.locked) return;
  const current = JSON.stringify(props.doc.notation);
  const alternative = notationChoices.value.find(
    ({ notation }) => JSON.stringify(notation) !== current,
  );
  deriveChoice.value = alternative?.id ?? "__custom__";
  deriveVersion.value = alternative
    ? ""
    : `local-${crypto.randomUUID().slice(0, 8)}`;
  deriveTitleTouched.value = false;
  deriveTitle.value = deriveSuggestedTitle.value;
  deriveOpen.value = true;
}

function confirmDerive() {
  const notation = deriveNotationSpec.value;
  if (!notation || deriveSameNotation.value) return;
  emit("derive", {
    title: deriveTitle.value.trim() || deriveSuggestedTitle.value,
    document: documentFromSource(props.doc, notation),
  });
  deriveOpen.value = false;
}

watch(deriveNotationSpec, () => {
  if (deriveOpen.value && !deriveTitleTouched.value)
    deriveTitle.value = deriveSuggestedTitle.value;
});

async function exportFile(event: Event) {
  const select = event.target as HTMLSelectElement;
  const format = select.value;
  select.value = "";
  if (!format || !canExport.value) return;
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

watch(editing, (value) => emit("editing", props.docKey, value));
watch(
  () => props.readonly,
  (readonly) => {
    if (!readonly) return;
    closeSelectionOverlays();
    if (relationComposer.value) closeRelationComposer();
    clearSourceSelection();
    if (editing.value) exitEdit();
  },
);
watch(
  () => props.doc,
  (doc) => {
    if (canvasRelationMenu.value) closeCanvasRelationMenu();
    const ids = new Set([
      ...doc.annotations.map(({ id }) => id),
      ...doc.relations.map(({ id }) => id),
    ]);
    if (selected.value && !ids.has(selected.value)) selected.value = null;
    multiSelected.value = multiSelected.value.filter((id) => ids.has(id));
    if (!selected.value) selected.value = multiSelected.value.at(-1) ?? null;
    const editor = quickEditor.value;
    if (editor && !ids.has(editor.id)) closeQuickEditor();
  },
);
watch(quickEditor, (editor) => {
  if (!editor) return;
  void nextTick(() => {
    const target = quickEditorEl.value?.querySelector<HTMLElement>(
      editor.type === "label"
        ? ".label-option"
        : "select, button:not(:disabled)",
    );
    target?.focus({ preventScroll: true });
  });
});

onMounted(() => {
  window.addEventListener("pointerdown", onGlobalPointerDown, true);
  window.addEventListener("keydown", onWindowKeyDown);
  window.addEventListener("resize", onDesktopResize);
  window.addEventListener("scroll", onWindowScroll, true);
  document.addEventListener("selectionchange", onSelectionChange);
});
onActivated(() => {
  isActive.value = true;
  if (editing.value) {
    void nextTick(() => {
      if (editingEl.value && !editingEl.value.textContent)
        editingEl.value.textContent = sourceText.value;
    });
  }
});
onDeactivated(() => {
  isActive.value = false;
  window.cancelAnimationFrame(selectionFrame);
  clearSourceSelection();
  closeSelectionOverlays();
  if (relationComposer.value) closeRelationComposer();
});
onBeforeUnmount(() => {
  isActive.value = false;
  window.cancelAnimationFrame(selectionFrame);
  window.removeEventListener("pointerdown", onGlobalPointerDown, true);
  window.removeEventListener("keydown", onWindowKeyDown);
  window.removeEventListener("resize", onDesktopResize);
  window.removeEventListener("scroll", onWindowScroll, true);
  document.removeEventListener("selectionchange", onSelectionChange);
  if (editing.value) emit("editing", props.docKey, false);
});
</script>

<template>
  <div
    class="editor-grid"
    :style="{
      '--left-width': firstWidth + '%',
      '--source-width': secondWidth + '%',
    }"
  >
    <section class="pane element-pane" aria-label="命题与关系">
      <div class="pane-heading">
        <h2>命题与关系</h2>
        <button
          v-if="
            canEdit &&
            (view === 'elements' || view === 'relations') &&
            !multiMode
          "
          class="quiet btn-sm multi-entry"
          title="进入多选模式，可跨命题与关系选择"
          @click="startListMulti"
        >
          <AppIcon name="list-checks" :size="14" />
          <span class="btn-text">多选</span>
        </button>
        <button
          v-else-if="multiMode"
          class="btn-sm multi-entry active"
          title="完成多选"
          :aria-pressed="true"
          @click="exitListMulti"
        >
          <AppIcon name="check" :size="13" />
          完成
        </button>
      </div>
      <nav class="editor-tabs" aria-label="编辑面板">
        <button
          :class="{ chosen: view === 'elements' }"
          @click="switchView('elements')"
        >
          命题 <small>{{ annotations.length }}</small>
        </button>
        <button
          :class="{ chosen: view === 'relations' }"
          @click="switchView('relations')"
        >
          关系 <small>{{ doc.relations.length }}</small>
        </button>
        <button
          :class="{ chosen: view === 'diagnostics' }"
          @click="switchView('diagnostics')"
        >
          诊断 <small>{{ diagnostics.length }}</small>
        </button>
        <button
          :class="{ chosen: view === 'metadata' }"
          @click="switchView('metadata')"
        >
          案例
        </button>
        <button
          :class="{ chosen: view === 'notation' }"
          @click="switchView('notation')"
        >
          规范
        </button>
      </nav>
      <div
        v-if="multiMode && (view === 'elements' || view === 'relations')"
        class="multi-bar"
        aria-label="多选操作"
      >
        <div class="multi-summary" aria-live="polite">
          <span class="multi-count">{{ selectionSummaryText }}</span>
          <div class="multi-chips">
            <span
              v-for="id in multiSelected"
              :key="id"
              class="multi-chip"
              :class="{
                relation: relationIds.has(id),
                [`tone-${toneFor(id)}`]: annotationIds.has(id),
              }"
              >{{ elementName(id) }}</span
            >
            <span v-if="!multiSelected.length" class="multi-hint"
              >点击列表行或复选框选择命题与关系，可跨标签页保留</span
            >
            <span v-else class="multi-hint">切换标签页保留所选</span>
          </div>
        </div>
        <div class="compact-actions">
          <button
            class="primary btn-sm"
            :disabled="!canEdit || multiSelected.length < 2"
            @click="openListCompose($event)"
          >
            <AppIcon name="plus" :size="13" />创建关系…
          </button>
          <button
            class="quiet btn-sm danger"
            :disabled="!canEdit || !multiSelected.length"
            @click="deleteSelected"
          >
            删除选中
          </button>
          <button
            class="quiet btn-sm"
            :disabled="!multiSelected.length"
            @click="clearSelectionInMultiMode"
          >
            清除选择
          </button>
        </div>
      </div>
      <div
        v-else-if="view === 'elements' && !multiMode"
        class="list-action-bar"
      >
        <button
          class="primary btn-sm"
          :disabled="selectionInfo.status !== 'valid'"
          :title="selectionInfo.reason"
          @pointerdown.prevent
          @click="addAnnotation"
        >
          <AppIcon name="plus" :size="14" />新建命题
        </button>
        <span class="list-hint inline">{{ selectionInfo.reason }}</span>
      </div>
      <div
        v-else-if="view === 'relations' && !multiMode"
        class="list-action-bar"
      >
        <button
          class="primary btn-sm"
          :disabled="!canEdit"
          @click="openBlankRelation($event)"
        >
          <AppIcon name="plus" :size="14" />新建关系
        </button>
        <span class="list-hint inline"
          >在列表中选择操作数创建；画布中可直接拖线或框选创建</span
        >
      </div>
      <div class="pane-body">
        <template v-if="view === 'elements'">
          <p v-if="!annotations.length" class="muted empty-message">
            在原文中选中文字后，点击“新建命题”。
          </p>
          <div
            v-for="item in annotations"
            :id="`element-${item.id}`"
            :key="item.id"
            class="element-row"
            :class="{
              active: multiSelected.includes(item.id),
              multi: multiSelected.includes(item.id) && selected !== item.id,
              [`tone-${toneFor(item.id)}`]: true,
            }"
          >
            <button
              v-if="multiMode"
              class="row-multi-toggle"
              :class="{ selected: multiSelected.includes(item.id) }"
              :aria-pressed="multiSelected.includes(item.id)"
              :aria-label="`${names.get(item.id)} ${
                multiSelected.includes(item.id) ? '取消多选' : '加入多选'
              }`"
              :title="multiSelected.includes(item.id) ? '取消多选' : '加入多选'"
              @click.stop="toggleMultiSelection(item.id)"
            >
              <AppIcon name="check" :size="12" />
            </button>
            <button
              class="row-main"
              @click="onListRowClick(item.id)"
              @dblclick="
                canEdit &&
                openLabelEditor(item.id, $event.clientX, $event.clientY)
              "
              @contextmenu="openListMenu($event, item.id)"
            >
              <span class="element-kicker"
                ><b>{{ names.get(item.id) }}</b
                ><span>{{ item.label || "待分类" }}</span
                ><span v-if="roles.has(item.id)">{{
                  roles.get(item.id)
                }}</span></span
              >
              <span class="row-text">{{
                sourcePoints.slice(...item.span).join("")
              }}</span>
            </button>
            <button
              class="row-menu-btn icon-btn xs"
              aria-label="更多操作"
              title="更多操作"
              @click="openListMenu($event, item.id)"
            >
              <AppIcon name="more-horizontal" :size="14" />
            </button>
          </div>
        </template>
        <template v-else-if="view === 'relations'">
          <p v-if="!doc.relations.length" class="muted empty-message">
            从画布节点的连接点拖到另一对象，或点击“新建关系”。
          </p>
          <div
            v-for="item in doc.relations"
            :id="`element-${item.id}`"
            :key="item.id"
            class="element-row"
            :class="{
              active: multiSelected.includes(item.id),
              multi: multiSelected.includes(item.id) && selected !== item.id,
            }"
          >
            <button
              v-if="multiMode"
              class="row-multi-toggle"
              :class="{ selected: multiSelected.includes(item.id) }"
              :aria-pressed="multiSelected.includes(item.id)"
              :aria-label="`${names.get(item.id)} ${
                multiSelected.includes(item.id) ? '取消多选' : '加入多选'
              }`"
              :title="multiSelected.includes(item.id) ? '取消多选' : '加入多选'"
              @click.stop="toggleMultiSelection(item.id)"
            >
              <AppIcon name="check" :size="12" />
            </button>
            <button
              class="row-main"
              @click="onListRowClick(item.id)"
              @dblclick="
                canEdit &&
                openRelationEditor(item.id, $event.clientX, $event.clientY)
              "
              @contextmenu="openListMenu($event, item.id)"
            >
              <span class="element-kicker"
                ><b>{{ names.get(item.id) }}</b
                ><span>{{ doc.notation.relations[item.kind] }}</span></span
              >
              <code>{{ expression(doc, item.id, names) }}</code>
            </button>
            <button
              class="row-menu-btn icon-btn xs"
              aria-label="更多操作"
              title="更多操作"
              @click="openListMenu($event, item.id)"
            >
              <AppIcon name="more-horizontal" :size="14" />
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
            class="element-row diagnostic-row"
            @click="select(item.id, 'diagnostic')"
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
              :disabled="locked || !canEdit"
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
              :disabled="locked || !canEdit"
              :value="doc.metadata[key] || ''"
              @change="
                updateMetadata(key, ($event.target as HTMLInputElement).value)
              "
            />
          </label>
        </div>
        <div v-else class="inset notation-info">
          <p>
            适用规范
            <strong>{{ notationVersionLabel(doc.notation.version) }}</strong>
          </p>
          <p class="muted notation-note">
            {{
              notationLocked
                ? "该文书已开始标注，适用规范保持固定，以保证已有命题与关系的解释一致。"
                : "适用规范在文书创建时确定，之后不可切换。"
            }}
            如需使用其他规范，请基于原始原文创建一份新文书。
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
          <div v-if="canEdit && !locked" class="compact-actions">
            <button @click="openDerive">
              <AppIcon name="copy" :size="14" />基于原文新建文书…
            </button>
          </div>
          <p v-else-if="locked" class="muted notation-note">
            当前任务文书的原文与规范版本已锁定，不可更改。
          </p>
        </div>
      </div>
      <div
        v-if="
          (view === 'elements' || view === 'relations') && multiSelected.length
        "
        class="selection-inspector-wrap"
      >
        <div class="inset selection-inspector" aria-label="选中对象检查器">
          <template v-if="singleAnnotation">
            <label class="field"
              >命题标签
              <select
                :value="singleAnnotation.label || ''"
                :disabled="!canEdit"
                @change="handleLabelSelect"
              >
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
          <template
            v-else-if="
              selectedAnnotations.length >= 2 && !selectedRelations.length
            "
          >
            <div class="inspector-heading">
              <strong>已选 {{ selectedAnnotations.length }} 个命题</strong>
              <span class="muted">批量修改会作用于全部所选命题</span>
            </div>
            <label class="field"
              >批量修改命题标签
              <select
                :value="batchLabelValue"
                :disabled="!canEdit"
                @change="handleBatchLabelSelect"
              >
                <option
                  v-if="batchLabelValue === '__mixed'"
                  value="__mixed"
                  disabled
                >
                  多个标签
                </option>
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
          <template v-else-if="singleRelation">
            <div class="relation-inspector">
              <label class="field"
                >关系类型
                <select
                  :value="singleRelation.kind"
                  :disabled="!canEdit"
                  @change="handleKindChange(singleRelation.id, $event)"
                >
                  <option
                    v-for="[code, name] in relationKindOptions(singleRelation)"
                    :key="code"
                    :value="code"
                  >
                    {{ code }} · {{ name }}
                  </option>
                </select>
              </label>
              <label
                v-for="(arg, index) in singleRelation.args"
                :key="index"
                class="field"
                >{{ operandLabel(singleRelation, index) }}
                <div class="operand-row">
                  <select
                    :value="arg || ''"
                    :disabled="!canEdit"
                    @change="
                      handleOperandChange(singleRelation.id, index, $event)
                    "
                  >
                    <option value="">□ 等待连接</option>
                    <option
                      v-for="option in operandOptions(singleRelation, index)"
                      :key="option.id"
                      :value="option.id"
                    >
                      {{ option.label }}
                    </option>
                  </select>
                  <button
                    v-if="singleRelation.args.length > 2"
                    class="icon-btn xs"
                    title="移除此操作数"
                    aria-label="移除此操作数"
                    :disabled="!canEdit"
                    @click="removeRelationOperand(singleRelation.id, index)"
                  >
                    <AppIcon name="trash" :size="13" />
                  </button>
                </div>
              </label>
              <div class="compact-actions">
                <button
                  v-if="['J', 'I'].includes(singleRelation.kind)"
                  :disabled="!canEdit"
                  @click="addRelationOperand(singleRelation.id)"
                >
                  <AppIcon name="plus" :size="14" />添加操作数
                </button>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="inspector-heading">
              <strong>{{ selectionSummaryText }}</strong>
            </div>
            <div v-if="!multiMode" class="multi-chips">
              <span
                v-for="id in multiSelected"
                :key="id"
                class="multi-chip"
                :class="{
                  relation: relationIds.has(id),
                  [`tone-${toneFor(id)}`]: annotationIds.has(id),
                }"
                >{{ elementName(id) }}</span
              >
            </div>
            <div v-if="!multiMode" class="compact-actions">
              <button
                v-if="canEdit && multiSelected.length >= 2"
                class="primary btn-sm"
                @click="openCanvasCompose()"
              >
                创建关系
              </button>
              <button
                v-if="canEdit"
                class="quiet btn-sm danger"
                @click="deleteSelected"
              >
                删除选中
              </button>
              <button class="quiet btn-sm" @click="clearSelectionInMultiMode">
                清除选择
              </button>
            </div>
          </template>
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
        <div
          v-if="!editing"
          class="segmented"
          role="tablist"
          aria-label="阅读范围"
        >
          <button
            role="tab"
            :aria-selected="!fullText"
            :class="{ active: !fullText }"
            title="只看裁判理由 (⌘1 / Ctrl+1)"
            @click="setReadingMode(false)"
          >
            理由
          </button>
          <button
            role="tab"
            :aria-selected="fullText"
            :class="{ active: fullText }"
            title="查看全文 (⌘2 / Ctrl+2)"
            @click="setReadingMode(true)"
          >
            全文
          </button>
        </div>
        <span
          v-else
          class="mode-pill"
          role="status"
          title="应用后生成新版本，原版本保留"
          >正在修订原文</span
        >
      </div>
      <div class="source-toolbar">
        <template v-if="editing">
          <button class="primary" @click="applyText">
            <AppIcon name="check" :size="14" />应用修订
          </button>
          <button @click="cancelEdit">取消</button>
          <span class="edit-hint" :title="editImpactText">{{
            editImpactText
          }}</span>
          <span v-if="editConfirmCancel" class="edit-confirm" role="alert">
            有未应用的修改
            <button class="danger btn-sm" @click="discardEdit">放弃修改</button>
            <button class="btn-sm" @click="editConfirmCancel = false">
              继续编辑
            </button>
          </span>
        </template>
        <template v-else>
          <span
            v-if="selectionInfo.status !== 'none'"
            class="selection-status"
            :class="selectionInfo.status"
            >{{ selectionInfo.reason }}</span
          >
          <button
            v-if="!locked && canEdit"
            class="quiet"
            title="修订原文"
            @click="startEdit"
          >
            <AppIcon name="pen-line" :size="14" />修订原文
          </button>
          <button
            v-if="!locked && canEdit && fullText"
            :disabled="selectionInfo.status !== 'outside'"
            class="quiet"
            @pointerdown.prevent
            @click="setReasoning"
          >
            设为理由范围
          </button>
        </template>
      </div>
      <article
        ref="paper"
        class="document-paper pane-body"
        :class="{ editing }"
        @scroll.passive="onPaperScroll"
      >
        <h3>{{ title }}</h3>
        <div v-if="doc.metadata.caseNumber" class="case-number">
          {{ doc.metadata.caseNumber }}
        </div>
        <template v-if="fullText && contextPrefix">
          <div
            v-if="editing"
            ref="prefixEl"
            class="source-context source-context-editable"
            contenteditable="plaintext-only"
            role="textbox"
            aria-multiline="true"
            aria-label="修订理由前原文"
            spellcheck="false"
            :data-from="0"
            @input="onEditInput"
            @paste="pastePlain"
            @keydown="onEditKeydown"
            @drop.prevent
          ></div>
          <div
            v-else
            class="source-context"
            :data-from="0"
            aria-label="理由前原文"
            v-text="contextPrefix"
          ></div>
          <div
            v-if="hasReasoningRange"
            class="context-label context-label-reasoning"
            role="separator"
            aria-label="裁判理由开始"
          >
            裁判理由
          </div>
        </template>
        <div
          v-if="editing"
          ref="editingEl"
          class="source-text source-editable reasoning-block"
          contenteditable="plaintext-only"
          role="textbox"
          aria-multiline="true"
          aria-label="修订原文"
          spellcheck="false"
          :data-from="reasoningSpan[0]"
          @input="onEditInput"
          @paste="pastePlain"
          @keydown="onEditKeydown"
          @drop.prevent
        ></div>
        <div
          v-else
          ref="reading"
          class="source-text reasoning-block"
          tabindex="0"
          @pointerup="captureSelectionFromReading"
          @keyup="captureSelectionFromReading"
        >
          <span
            v-for="run in sourceRuns"
            :key="run.from"
            :data-marks="JSON.stringify(run.ids)"
            :data-number="
              run.starting.map((id) => names.get(id)).join(' · ') || undefined
            "
            :data-from="run.from"
            :class="[
              run.ids.length ? `tone-${toneFor(run.ids[0] ?? '')}` : '',
              {
                marked: run.ids.length,
                overlap: run.ids.length > 1,
                focused: run.ids.some((id) => activeMarkIds.has(id)),
              },
            ]"
            @click="chooseSourceMark(run.ids)"
            >{{ run.text }}</span
          >
        </div>
        <template v-if="fullText && contextSuffix">
          <div
            v-if="hasReasoningRange"
            class="context-label context-label-after"
            role="separator"
            aria-label="理由后原文区域"
          >
            理由后原文
          </div>
          <div
            v-if="editing"
            ref="suffixEl"
            class="source-context source-context-editable"
            contenteditable="plaintext-only"
            role="textbox"
            aria-multiline="true"
            aria-label="修订理由后原文"
            spellcheck="false"
            :data-from="reasoningSpan[1]"
            @input="onEditInput"
            @paste="pastePlain"
            @keydown="onEditKeydown"
            @drop.prevent
          ></div>
          <div
            v-else
            class="source-context"
            :data-from="reasoningSpan[1]"
            aria-label="理由后原文"
            v-text="contextSuffix"
          ></div>
        </template>
        <div
          v-if="!editing && overlapChoices.length"
          class="compact-actions overlap-choices"
          aria-label="重叠命题选择"
        >
          <span>选择重叠命题</span>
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
          :disabled="layoutBusy || !canEdit"
          @click="arrange"
        >
          <AppIcon name="sparkle" :size="14" />
          <span class="btn-text">{{
            layoutBusy ? "正在排版…" : "自动排版"
          }}</span>
        </button>
        <select
          :disabled="exportBusy || !canExport"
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
        :selected-ids="multiSelected"
        :readonly="!!readonly"
        @select="onCanvasSelect"
        @select-range="onCanvasSelectRange"
        @clear="onCanvasClear"
        @move="move"
        @connect="onCanvasConnect"
        @contextmenu="onCanvasContextMenu"
        @edit="onCanvasEdit"
        @mode-change="canvasMode = $event"
      />
      <div
        v-if="multiSelected.length < 2"
        class="canvas-tip"
        aria-hidden="true"
      >
        {{
          canvasMode === "pan"
            ? "平移模式 · 拖动空白处平移画布 · 节点仍可选择、拖动和连线"
            : "选择模式 · 拖空白框选 · ⌘/Ctrl 点击多选 · 按住空格平移"
        }}
      </div>
      <div
        v-if="multiSelected.length >= 2 && !readonly && !multiMode"
        class="canvas-multi-bar"
        role="toolbar"
        aria-label="画布多选操作"
      >
        <span>已选 {{ multiSelected.length }} 项</span>
        <button
          v-if="canEdit && multiSelected.length >= 2"
          class="btn-sm"
          @click="openCanvasCompose()"
        >
          创建关系
        </button>
        <button class="quiet btn-sm danger" @click="deleteSelected">
          删除选中
        </button>
        <button class="quiet btn-sm" @click="clearAllSelection">清除</button>
      </div>
    </section>
    <div
      v-if="
        !editing &&
        !readonly &&
        selection &&
        selectionRect &&
        selectionInfo.status !== 'none'
      "
      class="selection-toolbar"
      :style="selectionToolbarStyle"
      role="toolbar"
      aria-label="选区操作"
      @pointerdown.prevent
    >
      <span class="selection-count">
        <AppIcon name="pen-line" :size="13" />
        <span>{{ selectionInfo.reason }}</span>
      </span>
      <template v-if="selectionInfo.status === 'valid'">
        <span class="selection-sep"></span>
        <button class="primary btn-sm" @click="addAnnotation">
          <AppIcon name="plus" :size="14" />新建命题
        </button>
      </template>
      <template
        v-else-if="
          selectionInfo.status === 'outside' && selectionInfo.canSetReasoning
        "
      >
        <button class="btn-sm" @click="setReasoning">设为理由范围</button>
      </template>
    </div>
    <div
      v-if="menu"
      ref="menuEl"
      class="context-menu"
      role="menu"
      :style="menuStyle"
      @keydown="onMenuKeydown"
    >
      <template v-for="(item, index) in menuItems" :key="index">
        <div v-if="item.separator" class="menu-sep" role="separator"></div>
        <div v-else-if="item.children" class="menu-submenu-wrap">
          <button
            class="menu-item has-submenu"
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            :disabled="item.disabled"
            @click.stop
          >
            <AppIcon
              v-if="item.icon"
              :name="item.icon"
              :size="15"
              class="menu-icon"
            />
            <span class="menu-text">{{ item.label }}</span>
            <AppIcon name="chevron-right" :size="13" class="menu-chevron" />
          </button>
          <div class="menu-submenu" role="menu">
            <button
              v-for="(child, childIndex) in item.children"
              :key="childIndex"
              class="menu-item"
              type="button"
              role="menuitem"
              :disabled="child.disabled"
              @click.stop="runMenuItem(child)"
            >
              <AppIcon
                v-if="child.icon"
                :name="child.icon"
                :size="15"
                class="menu-icon"
              />
              <span class="menu-text">{{ child.label }}</span>
            </button>
          </div>
        </div>
        <button
          v-else
          class="menu-item"
          :class="{ danger: item.danger }"
          type="button"
          role="menuitem"
          :disabled="item.disabled"
          @click.stop="runMenuItem(item)"
        >
          <AppIcon
            v-if="item.icon"
            :name="item.icon"
            :size="15"
            class="menu-icon"
          />
          <span class="menu-text">{{ item.label }}</span>
        </button>
      </template>
    </div>
    <div
      v-if="quickEditor"
      ref="quickEditorEl"
      class="quick-editor"
      :style="quickEditorStyle"
      @pointerdown.stop
    >
      <template v-if="quickEditor.type === 'label'">
        <div class="quick-editor-head">
          <strong>选择标签</strong>
          <button
            class="icon-btn xs"
            aria-label="关闭"
            title="关闭"
            @click="closeQuickEditor"
          >
            <AppIcon name="x" :size="13" />
          </button>
        </div>
        <div class="label-options" role="listbox" aria-label="选择标签">
          <button
            class="label-option"
            :class="{ current: quickLabelAnnotation?.label == null }"
            @click="chooseLabel('')"
          >
            <span class="code-badge">—</span><span>待分类</span>
          </button>
          <button
            v-for="(name, code) in doc.notation.labels"
            :key="code"
            class="label-option"
            :class="{ current: quickLabelAnnotation?.label === code }"
            @click="chooseLabel(String(code))"
          >
            <span class="code-badge">{{ code }}</span><span>{{ name }}</span>
          </button>
        </div>
      </template>
      <template v-else-if="quickEditor.type === 'relation' && quickRelation">
        <div class="quick-editor-head">
          <strong>编辑关系</strong>
          <span class="quick-editor-id">{{
            elementName(quickRelation.id)
          }}</span>
          <button
            class="icon-btn xs"
            aria-label="关闭"
            title="关闭"
            @click="closeQuickEditor"
          >
            <AppIcon name="x" :size="13" />
          </button>
        </div>
        <form class="stack" @submit.prevent>
          <label class="field"
            >关系类型
            <select
              :value="quickRelation.kind"
              @change="handleKindChange(quickRelation.id, $event)"
            >
              <option
                v-for="[code, name] in relationKindOptions(quickRelation)"
                :key="code"
                :value="code"
              >
                {{ code }} · {{ name }}
              </option>
            </select>
          </label>
          <label
            v-for="(arg, index) in quickRelation.args"
            :key="index"
            class="field"
            >{{ operandLabel(quickRelation, index) }}
            <div class="operand-row">
              <select
                :value="arg || ''"
                @change="handleOperandChange(quickRelation.id, index, $event)"
              >
                <option value="">□ 等待连接</option>
                <option
                  v-for="option in operandOptions(quickRelation, index)"
                  :key="option.id"
                  :value="option.id"
                >
                  {{ option.label }}
                </option>
              </select>
              <button
                v-if="quickRelation.args.length > 2"
                class="icon-btn xs"
                type="button"
                title="移除此操作数"
                aria-label="移除此操作数"
                @click="removeRelationOperand(quickRelation.id, index)"
              >
                <AppIcon name="trash" :size="13" />
              </button>
            </div>
          </label>
          <div class="compact-actions">
            <button
              v-if="['J', 'I'].includes(quickRelation.kind)"
              type="button"
              class="btn-sm"
              @click="addRelationOperand(quickRelation.id)"
            >
              <AppIcon name="plus" :size="13" />添加操作数
            </button>
            <button
              type="button"
              class="btn-sm quiet"
              @click="closeQuickEditor"
            >
              完成
            </button>
          </div>
        </form>
      </template>
    </div>
    <div
      v-if="canvasRelationMenu"
      ref="relationMenuEl"
      class="context-menu relation-type-menu"
      role="menu"
      tabindex="-1"
      aria-label="选择关系类型"
      :style="canvasRelationStyle"
      @pointerdown.stop
      @keydown="onRelationMenuKeydown"
    >
      <div class="relation-menu-head">
        <div>
          <strong>选择关系类型</strong>
          <small>
            {{
              canvasRelationMenu.source === "connect"
                ? "在连线处创建关系"
                : "为所选对象创建关系"
            }}
          </small>
        </div>
        <button
          class="icon-btn xs"
          type="button"
          aria-label="取消创建关系"
          title="取消 (Esc)"
          @click="closeCanvasRelationMenu(true)"
        >
          <AppIcon name="x" :size="13" />
        </button>
      </div>
      <div class="relation-menu-operands" aria-label="操作数顺序">
        <span v-for="(id, index) in canvasRelationMenu.operands" :key="id">
          <i>{{ index + 1 }}</i>{{ elementName(id) }}
        </span>
      </div>
      <div class="relation-menu-items" role="group" aria-label="关系类型">
        <button
          v-for="choice in canvasRelationChoices"
          :key="choice.code"
          type="button"
          class="relation-menu-item"
          :class="{ invalid: !!choice.error }"
          role="menuitem"
          :disabled="!!choice.error"
          :aria-label="`${choice.code} · ${choice.name}，快捷键 ${choice.shortcut}${
            choice.error ? `，不可用：${choice.error}` : ''
          }`"
          :title="choice.error || choice.description"
          @click="chooseRelationType(choice.code)"
        >
          <kbd class="relation-shortcut">{{ choice.shortcut }}</kbd>
          <span class="relation-menu-main">
            <strong>{{ choice.code }} · {{ choice.name }}</strong>
            <small :class="{ error: !!choice.error }">{{
              choice.error || choice.description
            }}</small>
          </span>
          <AppIcon
            v-if="!choice.error"
            name="corner-down-right"
            :size="13"
            class="relation-menu-arrow"
          />
        </button>
      </div>
      <p v-if="relationMenuError" class="relation-menu-error" role="alert">
        {{ relationMenuError }}
      </p>
      <p v-else class="relation-menu-hint">点击或按对应字母键创建 · Esc 取消</p>
    </div>
    <section
      v-if="relationComposer"
      class="relation-composer stack"
      role="dialog"
      aria-modal="false"
      aria-label="新建关系"
      :style="relationComposerStyle"
      @pointerdown.stop
    >
      <header class="relation-composer-head">
        <div>
          <strong>新建关系</strong>
          <p class="muted small">
            列表操作数选择器：命题与关系可以混合组成操作数
          </p>
        </div>
        <button
          class="icon-btn xs"
          aria-label="关闭"
          title="关闭 (Esc)"
          @click="closeRelationComposer"
        >
          <AppIcon name="x" :size="14" />
        </button>
      </header>
      <label class="field"
        >关系类型
        <select v-model="relationComposer.kind">
          <option
            v-for="(name, code) in doc.notation.relations"
            :key="code"
            :value="code"
          >
            {{ code }} · {{ name }}
          </option>
        </select>
      </label>
      <div class="composer-preview">
        <span class="muted small">表达式预览</span>
        <code>{{ composerPreview }}</code>
      </div>
      <div class="composer-section">
        <div class="composer-section-head">
          <strong>操作数</strong>
          <span class="muted small"
            >{{ relationComposer.operands.length }} 个</span
          >
        </div>
        <p
          v-if="!relationComposer.operands.length"
          class="muted small composer-empty"
        >
          尚未添加操作数，至少添加两个后才能创建
        </p>
        <div
          v-for="(id, index) in relationComposer.operands"
          :key="id"
          class="composer-operand-row"
        >
          <span class="compose-index">{{ index + 1 }}</span>
          <span class="code-badge">{{ elementName(id) }}</span>
          <span class="composer-operand-detail">{{ operandDetail(id) }}</span>
          <button
            class="icon-btn xs"
            title="移除操作数"
            aria-label="移除操作数"
            @click="removeComposerOperand(index)"
          >
            <AppIcon name="trash" :size="13" />
          </button>
        </div>
      </div>
      <div class="composer-section">
        <div class="composer-section-head">
          <strong>添加操作数</strong>
        </div>
        <input
          v-model="relationComposer.query"
          type="search"
          class="composer-search"
          placeholder="搜索编号、标签、原文或关系表达式"
          aria-label="搜索可添加的操作数"
        />
        <div
          class="composer-options"
          role="listbox"
          aria-label="可添加的操作数"
        >
          <p v-if="!composerOptions.length" class="muted small">
            没有匹配的对象
          </p>
          <button
            v-for="option in composerOptions"
            :key="option.id"
            class="composer-option"
            :disabled="!!option.issue"
            :title="option.issue || `添加 ${option.name}`"
            @click="addComposerOperand(option.id)"
          >
            <span class="code-badge">{{ option.name }}</span>
            <span class="composer-option-main">
              <strong>{{ option.kindLabel }}</strong>
              <small>{{ option.issue || option.detail }}</small>
            </span>
          </button>
        </div>
        <p class="muted small">
          对象会按当前规范标注是否可加入，不可用的组合会说明原因。
        </p>
      </div>
      <p
        v-if="composerError && relationComposer.operands.length"
        class="form-error"
        role="alert"
      >
        {{ composerError }}
      </p>
      <footer class="relation-composer-actions">
        <button type="button" class="quiet" @click="closeRelationComposer">
          取消
        </button>
        <button
          type="button"
          class="primary"
          :disabled="!!composerError"
          @click="createFromComposer"
        >
          创建关系
        </button>
      </footer>
    </section>
    <div
      v-if="deriveOpen"
      class="dialog-backdrop composer-backdrop"
      @click.self="deriveOpen = false"
    >
      <section
        class="dialog derive-dialog stack"
        role="dialog"
        aria-modal="true"
        aria-label="基于原文新建文书"
      >
        <header class="dialog-head">
          <div>
            <h2>基于原文新建文书</h2>
            <p class="muted small">
              新文书复制当前原文与案例信息，不继承命题、关系和历史版本。
            </p>
          </div>
          <button
            class="icon-btn"
            aria-label="关闭"
            title="关闭"
            @click="deriveOpen = false"
          >
            <AppIcon name="x" :size="16" />
          </button>
        </header>
        <label class="field"
          >文书名称
          <input v-model="deriveTitle" @input="deriveTitleTouched = true" />
        </label>
        <label class="field"
          >适用规范
          <select v-model="deriveChoice">
            <option
              v-for="choice in notationChoices"
              :key="choice.id"
              :value="choice.id"
            >
              {{ choice.name }}
            </option>
            <option value="__custom__">新建自定义规范版本…</option>
          </select>
        </label>
        <label v-if="deriveChoice === '__custom__'" class="field"
          >新规范版本号
          <input v-model="deriveVersion" placeholder="例如 local-2026" />
        </label>
        <p v-if="deriveChoice === '__custom__'" class="muted small">
          将沿用内置规范的定义，以新的版本号绑定到新文书。
        </p>
        <p v-if="!deriveNotationSpec" class="form-error" role="alert">
          请填写规范版本号
        </p>
        <p v-else-if="deriveSameNotation" class="form-error" role="alert">
          与当前文书规范相同，请选择其他规范或新建自定义版本
        </p>
        <footer class="dialog-actions">
          <button type="button" @click="deriveOpen = false">取消</button>
          <button
            class="primary"
            :disabled="!deriveNotationSpec || deriveSameNotation"
            @click="confirmDerive"
          >
            创建文书
          </button>
        </footer>
      </section>
    </div>
  </div>
</template>
