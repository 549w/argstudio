import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  diagnose,
  displayNames,
  orderedAnnotations,
  propositionRoles,
  reachableAnnotations,
  textAt,
  validateRelationChange,
  type Span,
} from "@arg/annotation-engine";
import {
  buildSourceRuns,
  markTones as buildMarkTones,
  toneFor as toneForMark,
} from "../../annotationView";
import { metadataFields } from "../../files";
import {
  applyReadingAnchor,
  captureReadingAnchor,
  selectSourceRange,
  type ReadingAnchor,
} from "../../readingAnchor";
import { matchRelationShortcut, relationTypeChoices } from "../../relationMenu";
import type {
  ArgumentCanvasHandle,
  CanvasEditTarget,
  CanvasMenuTarget,
} from "./ArgumentCanvas";
import { ContextMenu } from "./editor/ContextMenu";
import { DiagramPane } from "./editor/DiagramPane";
import { ElementPane } from "./editor/ElementPane";
import {
  buildComposerOptions,
  elementNameOf,
  operandDetail,
} from "./editor/helpers";
import { buildMenuItems } from "./editor/menuItems";
import {
  canvasRelationStyle,
  menuStyle,
  quickEditorStyle,
  relationComposerStyle,
  selectionToolbarStyle,
} from "./editor/overlayStyles";
import { QuickEditor } from "./editor/QuickEditor";
import { RelationComposer } from "./editor/RelationComposer";
import { RelationTypeMenu } from "./editor/RelationTypeMenu";
import { SelectionToolbar } from "./editor/SelectionToolbar";
import { SourceReader } from "./editor/SourceReader";
import type {
  CanvasRelationMenuState,
  DocumentEditorProps,
  EditorView,
  MenuItem,
  MenuTarget,
  QuickEditorState,
  RelationComposerState,
  SelectionInfo,
} from "./editor/types";
import { useDocumentCommands } from "./editor/useDocumentCommands";
import { useSourceEditing } from "./editor/useSourceEditing";
import { useSourceSelection } from "./editor/useSourceSelection";

export type { DocumentEditorProps, NotationChoice } from "./editor/types";

type GlobalHandlers = {
  pointerDown: (event: PointerEvent) => void;
  keyDown: (event: KeyboardEvent) => void;
  resize: () => void;
  scroll: (event: Event) => void;
};

export function DocumentEditor({
  doc,
  title,
  locked,
  cutting = false,
  readonly = false,
  readonlyHint,
  allowReadonlyExport = false,
  disableExport = false,
  docKey,
  focusTarget,
  onEdit,
  onNotice,
  onUndoNotice,
  onEditing,
}: DocumentEditorProps) {
  const [view, setView] = useState<EditorView>("elements");
  const [selected, setSelected] = useState<string | null>(null);
  const [multiSelected, setMultiSelected] = useState<string[]>([]);
  const [multiMode, setMultiMode] = useState(false);
  const [canvasMode, setCanvasMode] = useState<"select" | "pan">("select");
  const [fullText, setFullText] = useState(false);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [quickEditor, setQuickEditor] = useState<QuickEditorState | null>(null);
  const [canvasRelationMenu, setCanvasRelationMenu] =
    useState<CanvasRelationMenuState | null>(null);
  const [relationMenuError, setRelationMenuError] = useState("");
  const [relationComposer, setRelationComposer] =
    useState<RelationComposerState | null>(null);
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [firstWidth, setFirstWidth] = useState(27);
  const [secondWidth, setSecondWidth] = useState(39);

  const paperRef = useRef<HTMLElement>(null);
  const readingRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<ArgumentCanvasHandle>(null);
  const autoPlacedRelations = useRef(new Set<string>());
  const menuReturnFocus = useRef<HTMLElement | null>(null);
  const relationMenuReturnFocus = useRef<HTMLElement | null>(null);
  const firstWidthRef = useRef(firstWidth);
  firstWidthRef.current = firstWidth;
  const secondWidthRef = useRef(secondWidth);
  secondWidthRef.current = secondWidth;
  const rowFocusFrame = useRef(0);
  const scrollMarksFrame = useRef(0);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const pendingReasoningRestoreRef = useRef<{
    span: Span;
    scrollTop: number;
  } | null>(null);
  const pendingReadingAnchorRef = useRef<ReadingAnchor | null | undefined>(
    undefined,
  );
  const handlersRef = useRef<GlobalHandlers | null>(null);
  const closeActionsRef = useRef<{
    closeQuickEditor: () => void;
    closeCanvasRelationMenu: (focusBack?: boolean) => void;
    closeSelectionOverlays: () => void;
  } | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const docKeyRef = useRef(docKey);
  docKeyRef.current = docKey;
  const callbacksRef = useRef({ onEditing });
  callbacksRef.current = { onEditing };
  const previousEditingRef = useRef(editing);
  const previousReadonlyRef = useRef(readonly);

  const {
    selection,
    setSelection,
    selectionRect,
    setSelectionRect,
    overlapChoices,
    setOverlapChoices,
    clearSourceSelection,
    syncSelectionFromDOM,
    scheduleSelectionSync,
    updateSelectionRect,
    onPaperScroll,
  } = useSourceSelection({ paperRef, editing, readonly });

  const canEdit = !readonly;
  const canExport = !disableExport && (canEdit || Boolean(allowReadonlyExport));
  const names = useMemo(() => displayNames(doc), [doc]);
  const annotations = useMemo(() => orderedAnnotations(doc), [doc]);
  const sourcePoints = useMemo(
    () => Array.from(doc.source.text),
    [doc.source.text],
  );
  const roles = useMemo(() => propositionRoles(doc), [doc]);
  const diagnostics = useMemo(() => diagnose(doc), [doc]);
  const annotationIds = useMemo(
    () => new Set(doc.annotations.map(({ id }) => id)),
    [doc.annotations],
  );
  const relationIds = useMemo(
    () => new Set(doc.relations.map(({ id }) => id)),
    [doc.relations],
  );
  const reasoningSpan = useMemo<Span>(() => {
    const length = sourcePoints.length;
    const [rawStart, rawEnd] = doc.source.reasoningSpan;
    const start = Math.min(Math.max(0, rawStart), length);
    const end = Math.min(Math.max(start, rawEnd), length);
    return [start, end];
  }, [doc.source.reasoningSpan, sourcePoints]);
  const contextPrefix = useMemo(
    () => sourcePoints.slice(0, reasoningSpan[0]).join(""),
    [sourcePoints, reasoningSpan],
  );
  const contextSuffix = useMemo(
    () => sourcePoints.slice(reasoningSpan[1]).join(""),
    [sourcePoints, reasoningSpan],
  );
  const hasReasoningRange = reasoningSpan[1] > reasoningSpan[0];
  const sourceRuns = useMemo(
    () => buildSourceRuns(sourcePoints, reasoningSpan, annotations),
    [sourcePoints, reasoningSpan, annotations],
  );
  const activeMarkIds = useMemo(() => {
    const roots = multiSelected.length
      ? multiSelected
      : selected
        ? [selected]
        : [];
    const result = new Set<string>();
    for (const root of roots)
      for (const item of reachableAnnotations(doc, root)) result.add(item.id);
    return result;
  }, [doc, multiSelected, selected]);
  const activeMarkIdsRef = useRef(activeMarkIds);
  activeMarkIdsRef.current = activeMarkIds;
  const selectedAnnotations = useMemo(
    () =>
      multiSelected.flatMap((id) => {
        const annotation = doc.annotations.find((item) => item.id === id);
        return annotation ? [annotation] : [];
      }),
    [doc.annotations, multiSelected],
  );
  const selectedRelations = useMemo(
    () =>
      multiSelected.flatMap((id) => {
        const relation = doc.relations.find((item) => item.id === id);
        return relation ? [relation] : [];
      }),
    [doc.relations, multiSelected],
  );
  const singleAnnotation =
    multiSelected.length === 1 ? selectedAnnotations[0] : undefined;
  const singleRelation =
    multiSelected.length === 1 ? selectedRelations[0] : undefined;
  const batchLabelValue = useMemo(() => {
    const labels = selectedAnnotations.map((item) => item.label ?? "");
    const first = labels[0] ?? "";
    return labels.every((label) => label === first) ? first : "__mixed";
  }, [selectedAnnotations]);
  const summaryParts: string[] = [];
  if (selectedAnnotations.length)
    summaryParts.push(`${selectedAnnotations.length} 个命题`);
  if (selectedRelations.length)
    summaryParts.push(`${selectedRelations.length} 个关系`);
  const selectionSummaryText = `已选 ${multiSelected.length} 项${
    summaryParts.length ? `：${summaryParts.join(" · ")}` : ""
  }`;
  const fields = metadataFields[doc.metadata.kind] ?? {};
  const markTones = useMemo(() => buildMarkTones(doc), [doc]);

  let selectionInfo: SelectionInfo;
  if (editing)
    selectionInfo = {
      status: "unavailable",
      reason: "修订原文时不可新建命题",
      canSetReasoning: false,
    };
  else if (readonly)
    selectionInfo = {
      status: "unavailable",
      reason: readonlyHint ?? "只读预览不可新建命题",
      canSetReasoning: false,
    };
  else if (!selection)
    selectionInfo = {
      status: "none",
      reason: "在原文中选中文字后新建命题",
      canSetReasoning: false,
    };
  else {
    const [start, end] = selection;
    const content = textAt(doc.source.text, selection);
    if (!content.trim())
      selectionInfo = {
        status: "empty",
        reason: "请选择包含文字的片段",
        canSetReasoning: false,
      };
    else {
      const [reasonStart, reasonEnd] = reasoningSpan;
      if (start < reasonStart || end > reasonEnd)
        selectionInfo = {
          status: "outside",
          reason: "选区在裁判理由范围外",
          canSetReasoning: !locked && fullText,
        };
      else
        selectionInfo = {
          status: "valid",
          reason: `已选 ${Array.from(content).length} 字`,
          canSetReasoning: false,
        };
    }
  }

  function toneFor(id: string) {
    return toneForMark(markTones, id);
  }

  function elementName(id: string) {
    return elementNameOf(id, names, annotationIds, relationIds);
  }

  function report(error: unknown) {
    onNotice(error instanceof Error ? error.message : "操作失败，请重试");
  }

  function closeMenu(focusBack = false) {
    setMenu(null);
    if (focusBack && menuReturnFocus.current?.isConnected)
      menuReturnFocus.current.focus({ preventScroll: true });
    menuReturnFocus.current = null;
  }

  function closeQuickEditor() {
    setQuickEditor(null);
  }

  function closeCanvasRelationMenu(focusBack = false) {
    setCanvasRelationMenu(null);
    setRelationMenuError("");
    if (focusBack && relationMenuReturnFocus.current?.isConnected)
      relationMenuReturnFocus.current.focus({ preventScroll: true });
    relationMenuReturnFocus.current = null;
  }

  function closeSelectionOverlays() {
    closeMenu();
    closeQuickEditor();
    closeCanvasRelationMenu();
  }

  closeActionsRef.current = {
    closeQuickEditor,
    closeCanvasRelationMenu,
    closeSelectionOverlays,
  };

  function clearObjectSelection() {
    setSelected(null);
    setMultiSelected([]);
    setOverlapChoices([]);
  }

  function clearAllSelection() {
    clearObjectSelection();
    clearSourceSelection();
    setMultiMode(false);
    closeMenu();
    closeQuickEditor();
    closeCanvasRelationMenu();
  }

  function scrollSourceMarksNow() {
    const paper = paperRef.current;
    if (!paper) return;
    const marks = paper.querySelectorAll<HTMLElement>(
      ".reasoning-block [data-marks]",
    );
    for (const item of marks) {
      const ids = JSON.parse(item.dataset.marks ?? "[]") as string[];
      if (ids.some((id) => activeMarkIdsRef.current.has(id))) {
        item.scrollIntoView({ block: "nearest" });
        break;
      }
    }
  }

  function scheduleScrollSourceMarks() {
    window.cancelAnimationFrame(scrollMarksFrame.current);
    scrollMarksFrame.current =
      window.requestAnimationFrame(scrollSourceMarksNow);
  }

  function focusRow(id: string) {
    if (id === "") return;
    window.cancelAnimationFrame(rowFocusFrame.current);
    rowFocusFrame.current = window.requestAnimationFrame(() => {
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
    if (from !== "list" && multiMode) setMultiMode(false);
    setOverlapChoices([]);
    setSelected(id);
    setMultiSelected([id]);
    closeSelectionOverlays();
    if (from !== "list") {
      setView(relationIds.has(id) ? "relations" : "elements");
      focusRow(id);
    }
    if (from !== "graph") graphRef.current?.center(id);
    if (from !== "source" && from !== "list") scheduleScrollSourceMarks();
    if (from === "list") scheduleScrollSourceMarks();
  }

  function switchView(next: EditorView) {
    setView(next);
  }

  function startListMulti() {
    if (!canEdit) return;
    if (view !== "elements" && view !== "relations") return;
    setMultiMode(true);
    let nextMulti = multiSelected;
    if (!multiSelected.length && selected) nextMulti = [selected];
    setMultiSelected(nextMulti);
    setSelected(nextMulti.at(-1) ?? null);
    closeSelectionOverlays();
  }

  function exitListMulti() {
    if (!multiMode) return;
    setMultiMode(false);
    const primary =
      selected && multiSelected.includes(selected)
        ? selected
        : (multiSelected.at(-1) ?? null);
    setSelected(primary);
    setMultiSelected(primary ? [primary] : []);
  }

  function onListRowClick(id: string) {
    if (multiMode) {
      toggleMultiSelection(id);
      return;
    }
    select(id, "list");
  }

  function clearSelectionInMultiMode() {
    setSelected(null);
    setMultiSelected([]);
    setOverlapChoices([]);
    closeSelectionOverlays();
  }

  function toggleMultiSelection(id: string) {
    closeSelectionOverlays();
    setOverlapChoices([]);
    const index = multiSelected.indexOf(id);
    if (index >= 0) {
      const next = multiSelected.filter((_, i) => i !== index);
      setMultiSelected(next);
      if (selected === id) setSelected(next.at(-1) ?? null);
    } else {
      const next = [...multiSelected, id];
      setMultiSelected(next);
      setSelected(id);
    }
  }

  function selectForEdit(id: string) {
    setOverlapChoices([]);
    setSelected(id);
    if (!multiSelected.includes(id)) setMultiSelected([id]);
  }

  function revealInSource(id: string) {
    selectForEdit(id);
    closeMenu();
    scheduleScrollSourceMarks();
  }

  function revealInGraph(id: string) {
    selectForEdit(id);
    closeMenu();
    window.requestAnimationFrame(() => graphRef.current?.center(id));
  }

  function revealInList(id: string) {
    selectForEdit(id);
    setView(relationIds.has(id) ? "relations" : "elements");
    closeMenu();
    focusRow(id);
  }

  function revealElement(id: string) {
    selectForEdit(id);
    setView(relationIds.has(id) ? "relations" : "elements");
    closeMenu();
    focusRow(id);
    window.requestAnimationFrame(() => {
      scrollSourceMarksNow();
      graphRef.current?.center(id);
    });
  }

  function focusRelationArgument(id: string) {
    selectForEdit(id);
    closeMenu();
    window.requestAnimationFrame(() => {
      graphRef.current?.center(id);
      graphRef.current?.focusArgument();
    });
  }

  function chooseSourceMark(ids: string[]) {
    if (selection || !ids.length) {
      setOverlapChoices([]);
      return;
    }
    if (ids.length > 1) setOverlapChoices(ids);
    else select(ids[0]!, "source");
  }

  function openMenuAt(target: MenuTarget) {
    closeQuickEditor();
    menuReturnFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setMenu(target);
  }

  function runMenuItem(item: MenuItem) {
    if (item.disabled || !item.action) return;
    closeMenu();
    item.action();
  }

  function openListMenu(event: ReactMouseEvent<HTMLElement>, id: string) {
    event.preventDefault();
    event.stopPropagation();
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    const x = event.clientX || rect.right - 8;
    const y = event.clientY || rect.bottom;
    if (multiMode) {
      if (!multiSelected.includes(id)) toggleMultiSelection(id);
      else if (selected !== id) setSelected(id);
    } else if (!multiSelected.includes(id)) {
      setSelected(id);
      setMultiSelected([id]);
      setOverlapChoices([]);
    } else if (selected !== id) {
      setSelected(id);
    }
    openMenuAt({
      kind: relationIds.has(id) ? "relation" : "element",
      id,
      source: "list",
      x,
      y,
    });
  }

  function openLabelEditor(id: string, x: number, y: number) {
    if (!canEdit) return;
    closeMenu();
    selectForEdit(id);
    setView("elements");
    setMultiMode(false);
    setSelection(null);
    setSelectionRect(null);
    setQuickEditor({ type: "label", id, x, y });
  }

  function openRelationEditor(id: string, x: number, y: number) {
    if (!canEdit) return;
    closeMenu();
    selectForEdit(id);
    setView("relations");
    setMultiMode(false);
    setSelection(null);
    setSelectionRect(null);
    setQuickEditor({ type: "relation", id, x, y });
  }

  function onCanvasSelect(id: string, additive: boolean) {
    select(id, "graph", additive);
  }

  function onCanvasSelectRange(ids: string[], additive: boolean) {
    setMultiMode(false);
    closeSelectionOverlays();
    setOverlapChoices([]);
    if (!ids.length) {
      if (!additive) clearObjectSelection();
      return;
    }
    const next = additive ? [...new Set([...multiSelected, ...ids])] : ids;
    setMultiSelected(next);
    setSelected(ids.at(-1) ?? next.at(-1) ?? null);
    scheduleScrollSourceMarks();
  }

  function onCanvasClear() {
    setMultiMode(false);
    clearObjectSelection();
    closeSelectionOverlays();
  }

  function onCanvasContextMenu(target: CanvasMenuTarget) {
    if (multiMode) setMultiMode(false);
    if (target.target === "blank") {
      openMenuAt({
        kind: "blank",
        source: "canvas",
        x: target.x,
        y: target.y,
      });
      return;
    }
    const id = target.id;
    if (!multiSelected.includes(id)) {
      setSelected(id);
      setMultiSelected([id]);
      setOverlapChoices([]);
    } else if (selected !== id) {
      setSelected(id);
    }
    openMenuAt({
      kind: relationIds.has(id) ? "relation" : "element",
      id,
      source: "canvas",
      x: target.x,
      y: target.y,
    });
  }

  function onCanvasEdit(target: CanvasEditTarget) {
    if (!canEdit) return;
    if (target.target === "edge" || relationIds.has(target.id))
      openRelationEditor(target.id, target.x, target.y);
    else openLabelEditor(target.id, target.x, target.y);
  }

  function resizePanel(
    event: ReactPointerEvent<HTMLButtonElement>,
    panel: "first" | "second",
  ) {
    const grip = event.currentTarget;
    const width = grip.parentElement?.clientWidth ?? 1;
    const start = event.clientX;
    const initial =
      panel === "first" ? firstWidthRef.current : secondWidthRef.current;
    grip.setPointerCapture(event.pointerId);
    const resize = (moveEvent: PointerEvent) => {
      const other =
        panel === "first" ? secondWidthRef.current : firstWidthRef.current;
      const next = Math.min(
        78 - other,
        Math.max(17, initial + ((moveEvent.clientX - start) / width) * 100),
      );
      if (panel === "first") setFirstWidth(next);
      else setSecondWidth(next);
    };
    const cleanup = () => {
      grip.removeEventListener("pointermove", resize);
      if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null;
    };
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = cleanup;
    grip.addEventListener("pointermove", resize);
    grip.addEventListener("lostpointercapture", cleanup, { once: true });
  }

  const sourceEditing = useSourceEditing({
    doc,
    locked,
    canEdit,
    fullText,
    editing,
    setEditing,
    sourcePoints,
    reasoningSpan,
    contextPrefix,
    contextSuffix,
    paperRef,
    readingRef,
    clearAllSelection,
    onEdit,
    onUndoNotice,
    report,
  });

  const commands = useDocumentCommands({
    doc,
    title,
    canEdit,
    canExport,
    names,
    annotationIds,
    relationIds,
    fields,
    diagnostics,
    selection,
    selectionRect,
    selectionStatus: selectionInfo.status,
    selected,
    multiSelected,
    quickEditor,
    relationComposer,
    canvasRelationMenu,
    autoPlacedRelations,
    relationMenuReturnFocus,
    graphRef,
    setSelected,
    setMultiSelected,
    setView,
    setMultiMode,
    setSelection,
    setSelectionRect,
    setOverlapChoices,
    setRelationComposer,
    setCanvasRelationMenu,
    setRelationMenuError,
    setLayoutBusy,
    setExportBusy,
    focusRow,
    openLabelEditor,
    openRelationEditor,
    selectForEdit,
    closeMenu,
    closeQuickEditor,
    closeCanvasRelationMenu,
    closeSelectionOverlays,
    clearObjectSelection,
    onEdit,
    onNotice,
    onUndoNotice,
    report,
  });

  function setReadingMode(next: boolean) {
    if (editing || next === fullText) return;
    const paper = paperRef.current;
    const anchor = paper ? captureReadingAnchor(paper) : null;
    const [reasonStart, reasonEnd] = reasoningSpan;
    let target = anchor;
    if (!next && anchor) {
      if (anchor.offset < reasonStart)
        target = { offset: reasonStart, screenY: 8 };
      else if (anchor.offset > reasonEnd)
        target = { offset: reasonEnd, screenY: 8 };
    }
    setFullText(next);
    clearSourceSelection();
    closeSelectionOverlays();
    pendingReadingAnchorRef.current = target;
  }

  function setReasoning() {
    if (!selection || locked || !canEdit) return;
    const span: Span = [selection[0], selection[1]];
    if (span[0] === reasoningSpan[0] && span[1] === reasoningSpan[1]) return;
    const scrollTop = paperRef.current?.scrollTop ?? 0;
    pendingReasoningRestoreRef.current = { span, scrollTop };
    onEdit(
      { ...doc, source: { ...doc.source, reasoningSpan: span } },
      "调整理由范围",
    );
    onNotice("已更新理由范围");
  }

  function onCanvasConnect(
    source: string,
    target: string,
    point: { x: number; y: number },
  ) {
    if (!canEdit) return;
    commands.openCanvasRelationMenu(
      [source, target],
      point.x,
      point.y,
      "connect",
    );
  }

  function onGlobalPointerDown(event: PointerEvent) {
    const target = event.target;
    if (!(target instanceof Element)) return;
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
    if (relationComposer) commands.closeRelationComposer();
    if (!target.closest(".document-paper") && selection) clearSourceSelection();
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
    if (menu) closeMenu();
    if (quickEditor) closeQuickEditor();
    if (canvasRelationMenu) closeCanvasRelationMenu();
  }

  function onWindowKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    const mod = event.metaKey || event.ctrlKey;
    const target = event.target as HTMLElement | null;
    const typing = Boolean(
      target?.closest(
        "input, textarea, select, [contenteditable], [contenteditable='true'], [contenteditable='plaintext-only']",
      ),
    );
    if (canvasRelationMenu) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeCanvasRelationMenu(true);
        return;
      }
      if (!mod && !event.altKey && !typing) {
        const choice = matchRelationShortcut(
          relationTypeChoices(doc, canvasRelationMenu.operands),
          event.key,
        );
        if (choice) {
          event.preventDefault();
          event.stopPropagation();
          commands.chooseRelationType(choice.code);
          return;
        }
      }
    }
    if (event.key === "Escape") {
      if (relationComposer) {
        event.preventDefault();
        commands.closeRelationComposer();
        return;
      }
      if (menu) {
        event.preventDefault();
        closeMenu(true);
        return;
      }
      if (quickEditor) {
        event.preventDefault();
        closeQuickEditor();
        return;
      }
    }
    if (typing) return;
    if (event.key === "Escape") {
      if (readonly) return;
      if (selected || multiSelected.length || selection) {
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
      graphRef.current?.fit();
      return;
    }
    if (
      !mod &&
      (event.key === "Delete" || event.key === "Backspace") &&
      !readonly
    ) {
      if (selected || multiSelected.length) {
        event.preventDefault();
        commands.deleteSelected();
      }
    }
  }

  handlersRef.current = {
    pointerDown: onGlobalPointerDown,
    keyDown: onWindowKeyDown,
    resize: onWindowResize,
    scroll: onWindowScroll,
  };

  useEffect(() => {
    const pointerDown = (event: PointerEvent) =>
      handlersRef.current?.pointerDown(event);
    const keyDown = (event: KeyboardEvent) =>
      handlersRef.current?.keyDown(event);
    const resize = () => handlersRef.current?.resize();
    const scroll = (event: Event) => handlersRef.current?.scroll(event);
    window.addEventListener("pointerdown", pointerDown, true);
    window.addEventListener("keydown", keyDown);
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("pointerdown", pointerDown, true);
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", scroll, true);
    };
  }, []);

  useEffect(() => {
    if (canvasRelationMenu) closeActionsRef.current?.closeCanvasRelationMenu();
    const ids = new Set<string>([
      ...doc.annotations.map(({ id }) => id),
      ...doc.relations.map(({ id }) => id),
    ]);
    const nextMulti = multiSelected.filter((id) => ids.has(id));
    const validSelected = selected && ids.has(selected) ? selected : null;
    const finalSelected = validSelected ?? nextMulti.at(-1) ?? null;
    if (finalSelected !== selected) setSelected(finalSelected);
    if (nextMulti.length !== multiSelected.length) setMultiSelected(nextMulti);
    if (quickEditor && !ids.has(quickEditor.id))
      closeActionsRef.current?.closeQuickEditor();
  }, [doc, canvasRelationMenu, multiSelected, quickEditor, selected]);

  useEffect(() => {
    if (!focusTarget) return;
    if (annotationIds.has(focusTarget.id) || relationIds.has(focusTarget.id))
      select(focusTarget.id, "diagnostic");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTarget?.token]);

  useEffect(() => {
    const previous = previousReadonlyRef.current;
    previousReadonlyRef.current = readonly;
    if (previous === readonly || !readonly) return;
    closeActionsRef.current?.closeSelectionOverlays();
    if (relationComposer) commands.closeRelationComposer();
    clearSourceSelection();
    if (editing) sourceEditing.exitEdit();
  }, [
    readonly,
    clearSourceSelection,
    commands,
    editing,
    relationComposer,
    sourceEditing,
  ]);

  useEffect(() => {
    const previous = previousEditingRef.current;
    previousEditingRef.current = editing;
    if (previous === editing) return;
    callbacksRef.current.onEditing(docKeyRef.current, editing);
  }, [editing]);

  useEffect(() => {
    return () => {
      window.cancelAnimationFrame(rowFocusFrame.current);
      window.cancelAnimationFrame(scrollMarksFrame.current);
      resizeCleanupRef.current?.();
      if (editingRef.current)
        callbacksRef.current.onEditing(docKeyRef.current, false);
    };
  }, []);

  useEffect(() => {
    const pending = pendingReasoningRestoreRef.current;
    if (!pending) return;
    if (
      doc.source.reasoningSpan[0] !== pending.span[0] ||
      doc.source.reasoningSpan[1] !== pending.span[1]
    ) {
      pendingReasoningRestoreRef.current = null;
      return;
    }
    pendingReasoningRestoreRef.current = null;
    const paper = paperRef.current;
    if (!paper) return;
    paper.scrollTop = pending.scrollTop;
    if (selectSourceRange(paper, pending.span)) syncSelectionFromDOM();
    else clearSourceSelection();
  }, [doc, syncSelectionFromDOM, clearSourceSelection]);

  useEffect(() => {
    const target = pendingReadingAnchorRef.current;
    if (target === undefined) return;
    pendingReadingAnchorRef.current = undefined;
    if (!target) return;
    const frame = window.requestAnimationFrame(() => {
      const paper = paperRef.current;
      if (paper) applyReadingAnchor(paper, target);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [fullText]);

  const menuItems = menu
    ? buildMenuItems({
        doc,
        menu,
        readonly,
        selected,
        multiSelected,
        relationIds,
        layoutBusy,
        elementName,
        arrange: () => {
          void commands.arrange();
        },
        fitGraph: () => graphRef.current?.fit(),
        resetZoom: () => graphRef.current?.resetZoom(),
        clearAllSelection,
        revealInGraph,
        revealInSource,
        revealInList,
        revealElement,
        openLabelEditor,
        openRelationComposer: (kind, operands, point) =>
          commands.openRelationComposer(kind, operands, point),
        deleteElements: commands.deleteElements,
        selectForEdit,
        openRelationEditor,
        focusRelationArgument,
      })
    : [];

  const canvasRelationChoices = canvasRelationMenu
    ? relationTypeChoices(doc, canvasRelationMenu.operands)
    : [];
  const composerOptions = relationComposer
    ? buildComposerOptions(doc, names, relationComposer, relationIds)
    : [];
  const composerError = relationComposer
    ? validateRelationChange(
        doc,
        relationComposer.kind,
        relationComposer.operands,
      )
    : null;
  const composerPreview = relationComposer
    ? `${relationComposer.kind}(${relationComposer.operands
        .map((id) => elementName(id))
        .join(", ")})`
    : "";
  const selectionToolbarVisible =
    !editing &&
    !readonly &&
    selection !== null &&
    selectionRect !== null &&
    selectionInfo.status !== "none";
  const gridStyle = {
    "--left-width": `${firstWidth}%`,
    "--source-width": `${secondWidth}%`,
  } as CSSProperties;

  return (
    <div
      className={`editor-grid${cutting && !doc.relations.length ? " cutting" : ""}`}
      style={gridStyle}
    >
      <ElementPane
        view={view}
        doc={doc}
        annotations={annotations}
        diagnostics={diagnostics}
        sourcePoints={sourcePoints}
        names={names}
        roles={roles}
        annotationIds={annotationIds}
        relationIds={relationIds}
        fields={fields}
        selectionInfo={selectionInfo}
        selectionSummaryText={selectionSummaryText}
        batchLabelValue={batchLabelValue}
        selectedAnnotations={selectedAnnotations}
        selectedRelations={selectedRelations}
        singleAnnotation={singleAnnotation}
        singleRelation={singleRelation}
        multiSelected={multiSelected}
        selected={selected}
        multiMode={multiMode}
        canEdit={canEdit}
        locked={locked}
        elementName={elementName}
        toneFor={toneFor}
        onSwitchView={switchView}
        onStartListMulti={startListMulti}
        onExitListMulti={exitListMulti}
        onToggleMulti={toggleMultiSelection}
        onListRowClick={onListRowClick}
        onOpenLabel={openLabelEditor}
        onOpenRelation={openRelationEditor}
        onOpenListMenu={openListMenu}
        onAddAnnotation={commands.addAnnotation}
        onOpenListCompose={(event) => commands.openListCompose(event)}
        onDeleteSelected={commands.deleteSelected}
        onClearSelectionInMultiMode={clearSelectionInMultiMode}
        onOpenBlankRelation={(event) => commands.openBlankRelation(event)}
        onUpdateMetadata={commands.updateMetadata}
        onDiagnosticsSelect={(id) => select(id, "diagnostic")}
        onLabelSelect={commands.handleLabelSelect}
        onBatchLabelSelect={commands.handleBatchLabelSelect}
        onKindChange={commands.handleKindChange}
        onOperandChange={commands.handleOperandChange}
        onAddRelationOperand={commands.addRelationOperand}
        onRemoveRelationOperand={commands.removeRelationOperand}
        onOpenCanvasCompose={commands.openCanvasCompose}
      />
      <button
        className="resize-grip"
        aria-label="调整标注栏宽度"
        onPointerDown={(event) => resizePanel(event, "first")}
      ></button>
      <SourceReader
        title={title}
        doc={doc}
        fullText={fullText}
        editing={editing}
        locked={locked}
        canEdit={canEdit}
        selectionInfo={selectionInfo}
        reasoningSpan={reasoningSpan}
        contextPrefix={contextPrefix}
        contextSuffix={contextSuffix}
        hasReasoningRange={hasReasoningRange}
        sourceRuns={sourceRuns}
        names={names}
        activeMarkIds={activeMarkIds}
        overlapChoices={overlapChoices}
        toneFor={toneFor}
        editImpactText={sourceEditing.editImpactText}
        editConfirmCancel={sourceEditing.editConfirmCancel}
        paperRef={paperRef}
        readingRef={readingRef}
        editingElRef={sourceEditing.editingElRef}
        prefixElRef={sourceEditing.prefixElRef}
        suffixElRef={sourceEditing.suffixElRef}
        onPaperScroll={onPaperScroll}
        onSetReadingMode={setReadingMode}
        onStartEdit={sourceEditing.startEdit}
        onApplyText={sourceEditing.applyText}
        onCancelEdit={sourceEditing.cancelEdit}
        onDiscardEdit={sourceEditing.discardEdit}
        onContinueEdit={() => sourceEditing.setEditConfirmCancel(false)}
        onSetReasoning={setReasoning}
        onCaptureSelection={scheduleSelectionSync}
        onChooseSourceMark={chooseSourceMark}
        onSelectOverlap={(id) => select(id, "source")}
        onEditInput={sourceEditing.onEditInput}
        onPaste={sourceEditing.pastePlain}
        onEditKeydown={sourceEditing.onEditKeydown}
      />
      {!cutting || doc.relations.length ? (
        <>
          <button
            className="resize-grip"
            aria-label="调整原文栏宽度"
            onPointerDown={(event) => resizePanel(event, "second")}
          ></button>
          <DiagramPane
            doc={doc}
            cutting={cutting}
            readonly={readonly}
            canEdit={canEdit}
            canExport={canExport}
            layoutBusy={layoutBusy}
            exportBusy={exportBusy}
            selected={selected}
            multiSelected={multiSelected}
            multiMode={multiMode}
            canvasMode={canvasMode}
            graphRef={graphRef}
            onSetCanvasMode={setCanvasMode}
            onArrange={() => {
              void commands.arrange();
            }}
            onExport={commands.exportFile}
            onCanvasSelect={onCanvasSelect}
            onCanvasSelectRange={onCanvasSelectRange}
            onCanvasClear={onCanvasClear}
            onMove={commands.move}
            onCanvasConnect={onCanvasConnect}
            onCanvasContextMenu={onCanvasContextMenu}
            onCanvasEdit={onCanvasEdit}
            onOpenCanvasCompose={commands.openCanvasCompose}
            onDeleteSelected={commands.deleteSelected}
            onClearAllSelection={clearAllSelection}
          />
        </>
      ) : null}
      {selectionToolbarVisible && selectionRect ? (
        <SelectionToolbar
          info={selectionInfo}
          style={selectionToolbarStyle(selectionRect)}
          onAddAnnotation={commands.addAnnotation}
          onSetReasoning={setReasoning}
        />
      ) : null}
      {menu ? (
        <ContextMenu
          menu={menu}
          items={menuItems}
          style={menuStyle(menu)}
          onRun={runMenuItem}
          onClose={closeMenu}
        />
      ) : null}
      {quickEditor ? (
        <QuickEditor
          editor={quickEditor}
          doc={doc}
          names={names}
          annotationIds={annotationIds}
          relationIds={relationIds}
          elementName={elementName}
          style={quickEditorStyle(quickEditor)}
          onClose={closeQuickEditor}
          onChooseLabel={commands.chooseLabel}
          onKindChange={commands.handleKindChange}
          onOperandChange={commands.handleOperandChange}
          onAddRelationOperand={commands.addRelationOperand}
          onRemoveRelationOperand={commands.removeRelationOperand}
        />
      ) : null}
      {canvasRelationMenu ? (
        <RelationTypeMenu
          menu={canvasRelationMenu}
          choices={canvasRelationChoices}
          error={relationMenuError}
          elementName={elementName}
          style={canvasRelationStyle(canvasRelationMenu)}
          onChoose={commands.chooseRelationType}
          onClose={closeCanvasRelationMenu}
        />
      ) : null}
      {relationComposer ? (
        <RelationComposer
          composer={relationComposer}
          doc={doc}
          elementName={elementName}
          operandDetail={(id) =>
            operandDetail(doc, id, names, annotationIds, relationIds)
          }
          options={composerOptions}
          error={composerError}
          preview={composerPreview}
          style={relationComposerStyle(relationComposer)}
          onChangeKind={commands.setComposerKind}
          onChangeQuery={commands.setComposerQuery}
          onClose={commands.closeRelationComposer}
          onAddOperand={commands.addComposerOperand}
          onRemoveOperand={commands.removeComposerOperand}
          onCreate={commands.createFromComposer}
        />
      ) : null}
    </div>
  );
}

export default DocumentEditor;
