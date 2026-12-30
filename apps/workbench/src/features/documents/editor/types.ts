import type { ArgumentDocument } from "@arg/annotation-engine";

export type NotationChoice = {
  id: string;
  name: string;
  notation: ArgumentDocument["notation"];
};

export type DocumentEditorProps = {
  doc: ArgumentDocument;
  title: string;
  locked: boolean;
  cutting?: boolean;
  readonly?: boolean;
  readonlyHint?: string;
  allowReadonlyExport?: boolean;
  disableExport?: boolean;
  docKey: string;
  focusTarget?: { id: string; token: number } | null;
  notations?: NotationChoice[];
  onEdit: (doc: ArgumentDocument, command?: string) => void;
  onNotice: (text: string) => void;
  onUndoNotice: (text: string) => void;
  onEditing: (key: string, value: boolean) => void;
};

export type EditorView =
  "elements" | "relations" | "diagnostics" | "metadata" | "notation";

export type MenuTarget = {
  kind: "element" | "relation" | "blank";
  id?: string;
  source: "list" | "canvas";
  x: number;
  y: number;
};

export type MenuItem = {
  label?: string;
  icon?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  action?: () => void;
  children?: MenuItem[];
};

export type QuickEditorState = {
  type: "label" | "relation";
  id: string;
  x: number;
  y: number;
};

export type CanvasRelationMenuState = {
  operands: string[];
  x: number;
  y: number;
  source: "connect" | "selection";
};

export type RelationComposerState = {
  kind: string;
  operands: string[];
  query: string;
  x: number;
  y: number;
};

export type SelectionInfo = {
  status: "none" | "valid" | "empty" | "outside" | "unavailable";
  reason: string;
  canSetReasoning: boolean;
};
