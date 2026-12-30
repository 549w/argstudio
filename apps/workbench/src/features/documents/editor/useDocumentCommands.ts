import {
  useRef,
  type ChangeEvent,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  removeElements,
  validateRelationChange,
  type ArgumentDocument,
  type Diagnostic,
  type Span,
} from "@arg/annotation-engine";
import type { ArgumentCanvasHandle } from "../ArgumentCanvas";
import type { SelectionRect } from "../../../readingAnchor";
import { automaticLayout, placeRelationNode } from "../../../diagram";
import { download, exportSpreadsheet } from "../../../files";
import { relationTypeChoices } from "../../../relationMenu";
import {
  anchorPoint,
  composerOperandIssue,
  elementNameOf,
  relationChangeCommand,
  relationExpressionLabel,
  type AnchorEvent,
} from "./helpers";
import type {
  CanvasRelationMenuState,
  EditorView,
  QuickEditorState,
  RelationComposerState,
  SelectionInfo,
} from "./types";

type Options = {
  doc: ArgumentDocument;
  title: string;
  canEdit: boolean;
  canExport: boolean;
  names: ReadonlyMap<string, string>;
  annotationIds: ReadonlySet<string>;
  relationIds: ReadonlySet<string>;
  fields: Record<string, string>;
  diagnostics: Diagnostic[];
  selection: Span | null;
  selectionRect: SelectionRect | null;
  selectionStatus: SelectionInfo["status"];
  selected: string | null;
  multiSelected: string[];
  quickEditor: QuickEditorState | null;
  relationComposer: RelationComposerState | null;
  canvasRelationMenu: CanvasRelationMenuState | null;
  autoPlacedRelations: { current: Set<string> };
  relationMenuReturnFocus: { current: HTMLElement | null };
  graphRef: { current: ArgumentCanvasHandle | null };
  setSelected: Dispatch<SetStateAction<string | null>>;
  setMultiSelected: Dispatch<SetStateAction<string[]>>;
  setView: Dispatch<SetStateAction<EditorView>>;
  setMultiMode: Dispatch<SetStateAction<boolean>>;
  setSelection: Dispatch<SetStateAction<Span | null>>;
  setSelectionRect: Dispatch<SetStateAction<SelectionRect | null>>;
  setOverlapChoices: Dispatch<SetStateAction<string[]>>;
  setRelationComposer: Dispatch<SetStateAction<RelationComposerState | null>>;
  setCanvasRelationMenu: Dispatch<
    SetStateAction<CanvasRelationMenuState | null>
  >;
  setRelationMenuError: Dispatch<SetStateAction<string>>;
  setLayoutBusy: Dispatch<SetStateAction<boolean>>;
  setExportBusy: Dispatch<SetStateAction<boolean>>;
  focusRow: (id: string) => void;
  openLabelEditor: (id: string, x: number, y: number) => void;
  openRelationEditor: (id: string, x: number, y: number) => void;
  selectForEdit: (id: string) => void;
  closeMenu: () => void;
  closeQuickEditor: () => void;
  closeCanvasRelationMenu: (focusBack?: boolean) => void;
  closeSelectionOverlays: () => void;
  clearObjectSelection: () => void;
  onEdit: (doc: ArgumentDocument, command?: string) => void;
  onNotice: (text: string) => void;
  onUndoNotice: (text: string) => void;
  report: (error: unknown) => void;
};

export function useDocumentCommands({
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
  selectionStatus,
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
}: Options) {
  const docRef = useRef(doc);
  docRef.current = doc;
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  const reportRef = useRef(report);
  reportRef.current = report;

  function elementName(id: string) {
    return elementNameOf(id, names, annotationIds, relationIds);
  }

  function updateLabel(id: string, value: string | null) {
    if (!canEdit) return;
    const annotation = doc.annotations.find((item) => item.id === id);
    if (!annotation || (annotation.label ?? null) === (value || null)) return;
    onEdit(
      {
        ...doc,
        annotations: doc.annotations.map((item) =>
          item.id === id ? { ...item, label: value || null } : item,
        ),
      },
      `修改命题标签 ${names.get(id) ?? ""}`.trim(),
    );
  }

  function handleLabelSelect(event: ChangeEvent<HTMLSelectElement>) {
    if (multiSelected.length !== 1) return;
    const id = multiSelected[0];
    if (!id) return;
    const annotation = doc.annotations.find((item) => item.id === id);
    if (!annotation) return;
    updateLabel(annotation.id, event.currentTarget.value || null);
  }

  function handleBatchLabelSelect(event: ChangeEvent<HTMLSelectElement>) {
    if (!canEdit) return;
    const value = event.currentTarget.value;
    if (value === "__mixed") return;
    const items = multiSelected.flatMap((id) => {
      const annotation = doc.annotations.find((item) => item.id === id);
      return annotation ? [annotation] : [];
    });
    if (!items.length) return;
    const label = value || null;
    if (items.every((item) => (item.label ?? null) === label)) return;
    if (items.length === 1) {
      updateLabel(items[0]!.id, label);
      return;
    }
    const ids = new Set(items.map(({ id }) => id));
    onEdit(
      {
        ...doc,
        annotations: doc.annotations.map((item) =>
          ids.has(item.id) ? { ...item, label } : item,
        ),
      },
      `修改 ${items.length} 个命题标签`,
    );
  }

  function chooseLabel(value: string) {
    const editor = quickEditor;
    if (editor?.type !== "label") return;
    updateLabel(editor.id, value || null);
    closeQuickEditor();
  }

  function addAnnotation() {
    if (!canEdit || selectionStatus !== "valid") return;
    if (!selection) return;
    const rect = selectionRect;
    const id = crypto.randomUUID();
    const next: ArgumentDocument = {
      ...doc,
      annotations: [...doc.annotations, { id, span: selection, label: null }],
    };
    onEdit(next, `新建命题 ${names.get(id) ?? ""}`.trim());
    setSelected(id);
    setMultiSelected([id]);
    setView("elements");
    focusRow(id);
    setSelection(null);
    setSelectionRect(null);
    window.getSelection()?.removeAllRanges();
    const point = rect
      ? { x: rect.left + rect.width / 2, y: rect.bottom + 8 }
      : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    openLabelEditor(id, point.x, point.y);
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
    if (!canEdit) return null;
    const error = validateRelationChange(doc, kind, args);
    if (error) {
      report(new Error(error));
      return null;
    }
    const id = crypto.randomUUID();
    const position = placeRelationNode(doc, kind, args);
    const next: ArgumentDocument = {
      ...doc,
      relations: [...doc.relations, { id, kind, args: [...args] }],
      layout: { ...doc.layout, [id]: position },
    };
    autoPlacedRelations.current.add(id);
    const expressionLabel = relationExpressionLabel(kind, args, elementName);
    onEdit(next, `新建关系 ${expressionLabel}`);
    setSelected(id);
    setMultiSelected([id]);
    setView("relations");
    setMultiMode(false);
    setOverlapChoices([]);
    onUndoNotice(options.notice ?? `已新建关系 ${expressionLabel}`);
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
    if (!canEdit) return;
    closeMenu();
    closeQuickEditor();
    closeCanvasRelationMenu();
    setSelection(null);
    setSelectionRect(null);
    setRelationComposer({
      kind,
      operands: [...new Set(operands)],
      query,
      x: point.x,
      y: point.y,
    });
  }

  function closeRelationComposer() {
    setRelationComposer(null);
  }

  function setComposerKind(kind: string) {
    setRelationComposer((editor) =>
      editor ? { ...editor, kind } : editor,
    );
  }

  function setComposerQuery(query: string) {
    setRelationComposer((editor) =>
      editor ? { ...editor, query } : editor,
    );
  }

  function addComposerOperand(id: string) {
    if (!relationComposer) return;
    if (composerOperandIssue(id, relationComposer, relationIds)) return;
    setRelationComposer({
      ...relationComposer,
      operands: [...relationComposer.operands, id],
      query: "",
    });
  }

  function removeComposerOperand(index: number) {
    if (!relationComposer) return;
    setRelationComposer({
      ...relationComposer,
      operands: relationComposer.operands.filter((_, i) => i !== index),
    });
  }

  function createFromComposer() {
    const editor = relationComposer;
    if (!editor) return;
    if (validateRelationChange(doc, editor.kind, editor.operands)) return;
    const id = createRelation(editor.kind, [...editor.operands]);
    if (id) closeRelationComposer();
  }

  function openBlankRelation(event?: AnchorEvent) {
    openRelationComposer("S", [], anchorPoint(event));
  }

  function openListCompose(event?: AnchorEvent) {
    if (!canEdit || multiSelected.length < 2) return;
    const choices = relationTypeChoices(doc, multiSelected);
    const kind =
      choices.find(({ code, error }) => code === "J" && !error)?.code ??
      choices.find(({ error }) => !error)?.code ??
      Object.keys(doc.notation.relations)[0] ??
      "S";
    openRelationComposer(kind, [...multiSelected], anchorPoint(event));
  }

  function openCanvasRelationMenu(
    operands: string[],
    x: number,
    y: number,
    source: CanvasRelationMenuState["source"],
  ) {
    if (!canEdit || operands.length < 2) return;
    closeMenu();
    closeQuickEditor();
    if (relationComposer) closeRelationComposer();
    setSelection(null);
    setSelectionRect(null);
    relationMenuReturnFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setRelationMenuError("");
    setCanvasRelationMenu({
      operands: [...new Set(operands)],
      x,
      y,
      source,
    });
  }

  function openCanvasCompose() {
    if (!canEdit || multiSelected.length < 2) return;
    const anchor = graphRef.current?.selectionAnchor(multiSelected) ?? {
      x: window.innerWidth / 2,
      y: window.innerHeight / 2,
    };
    openCanvasRelationMenu(
      [...multiSelected],
      anchor.x,
      anchor.y,
      "selection",
    );
  }

  function chooseRelationType(code: string) {
    const menu = canvasRelationMenu;
    if (!menu) return;
    const choice = relationTypeChoices(doc, menu.operands).find(
      (item) => item.code === code,
    );
    if (!choice) return;
    if (choice.error) {
      setRelationMenuError(`${choice.code} · ${choice.error}`);
      return;
    }
    const id = createRelation(choice.code, [...menu.operands], {
      notice: `已创建 ${choice.code} · ${choice.name}`,
    });
    if (id) closeCanvasRelationMenu();
  }

  function updateRelation(
    id: string,
    kind: string,
    args: (string | null)[],
  ) {
    if (!canEdit) return false;
    const relation = doc.relations.find((item) => item.id === id);
    if (!relation) return false;
    if (
      relation.kind === kind &&
      relation.args.length === args.length &&
      relation.args.every((arg, index) => arg === args[index])
    )
      return true;
    const error = validateRelationChange(doc, kind, args, { id });
    if (error) {
      onNotice(error);
      return false;
    }
    const layout = autoPlacedRelations.current.has(id)
      ? {
          ...doc.layout,
          [id]: placeRelationNode(doc, kind, args, id),
        }
      : doc.layout;
    onEdit(
      {
        ...doc,
        relations: doc.relations.map((item) =>
          item.id === id ? { ...item, kind, args } : item,
        ),
        layout,
      },
      relationChangeCommand(relation, kind, args, names),
    );
    return true;
  }

  function handleKindChange(id: string, event: ChangeEvent<HTMLSelectElement>) {
    const relation = doc.relations.find((item) => item.id === id);
    if (!relation) return;
    const select = event.currentTarget;
    if (!updateRelation(id, select.value, relation.args))
      select.value = relation.kind;
  }

  function handleOperandChange(
    id: string,
    index: number,
    event: ChangeEvent<HTMLSelectElement>,
  ) {
    const relation = doc.relations.find((item) => item.id === id);
    if (!relation) return;
    const select = event.currentTarget;
    const nextArgs = [...relation.args];
    nextArgs[index] = select.value || null;
    if (!updateRelation(id, relation.kind, nextArgs))
      select.value = relation.args[index] ?? "";
  }

  function addRelationOperand(id: string) {
    const relation = doc.relations.find((item) => item.id === id);
    if (!relation || !["J", "I"].includes(relation.kind)) return;
    updateRelation(id, relation.kind, [...relation.args, null]);
  }

  function removeRelationOperand(id: string, index: number) {
    const relation = doc.relations.find((item) => item.id === id);
    if (!relation || relation.args.length <= 2) return;
    const nextArgs = [...relation.args];
    nextArgs.splice(index, 1);
    updateRelation(id, relation.kind, nextArgs);
  }

  function deleteElements(ids: string[]) {
    if (!canEdit || !ids.length) return;
    const unique = [...new Set(ids)];
    const command =
      unique.length === 1
        ? `${annotationIds.has(unique[0]!) ? "删除命题" : "删除关系"} ${elementName(unique[0]!)}`
        : `删除 ${unique.length} 个对象`;
    for (const id of unique) autoPlacedRelations.current.delete(id);
    onEdit(removeElements(doc, new Set(unique)), command);
    onUndoNotice(command.replace(/^删除/, "已删除"));
    clearObjectSelection();
    closeSelectionOverlays();
  }

  function deleteSelected() {
    const ids = multiSelected.length
      ? multiSelected
      : selected
        ? [selected]
        : [];
    deleteElements(ids);
  }

  function move(id: string, x: number, y: number) {
    if (!canEdit) return;
    const previous = doc.layout[id];
    if (previous?.[0] === x && previous?.[1] === y) return;
    autoPlacedRelations.current.delete(id);
    const position: [number, number] = [x, y];
    onEdit(
      { ...doc, layout: { ...doc.layout, [id]: position } },
      `移动节点 ${names.get(id) ?? ""}`.trim(),
    );
  }

  async function arrange() {
    if (!canEdit) return;
    const current = doc;
    setLayoutBusy(true);
    try {
      const layout = await automaticLayout(current);
      if (docRef.current === current) {
        autoPlacedRelations.current.clear();
        onEditRef.current({ ...current, layout }, "自动排版");
      }
    } catch (error) {
      reportRef.current(error);
    } finally {
      setLayoutBusy(false);
    }
  }

  function updateMetadata(key: string, value: string) {
    if (!canEdit) return;
    onEdit(
      {
        ...doc,
        metadata: { ...doc.metadata, [key]: value },
      },
      `修改${fields[key] ?? "案例信息"}`,
    );
  }

  async function exportFile(event: ChangeEvent<HTMLSelectElement>) {
    const select = event.currentTarget;
    const format = select.value;
    select.value = "";
    if (!format || !canExport) return;
    if (diagnostics.some(({ level }) => level === "error")) {
      setView("diagnostics");
      onNotice("请修复结构错误，再导出成果");
      return;
    }
    setExportBusy(true);
    try {
      let blob: Blob | undefined;
      if (format === "json")
        blob = new Blob([JSON.stringify(doc, null, 2)], {
          type: "application/json",
        });
      if (format === "xlsx") blob = await exportSpreadsheet(doc);
      if (format === "svg" || format === "png" || format === "jpg")
        blob = await graphRef.current?.saveImage(format);
      if (blob) download(blob, `${title}.${format}`);
    } catch (error) {
      report(error);
    } finally {
      setExportBusy(false);
    }
  }

  return {
    updateLabel,
    handleLabelSelect,
    handleBatchLabelSelect,
    chooseLabel,
    addAnnotation,
    openRelationComposer,
    closeRelationComposer,
    setComposerKind,
    setComposerQuery,
    addComposerOperand,
    removeComposerOperand,
    createFromComposer,
    openBlankRelation,
    openListCompose,
    openCanvasRelationMenu,
    openCanvasCompose,
    chooseRelationType,
    updateRelation,
    handleKindChange,
    handleOperandChange,
    addRelationOperand,
    removeRelationOperand,
    deleteElements,
    deleteSelected,
    move,
    arrange,
    updateMetadata,
    exportFile,
  };
}
