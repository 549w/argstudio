import type { ChangeEvent, RefObject } from "react";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { Select, Icon } from "@arg/ui";
import {
  ArgumentCanvas,
  type ArgumentCanvasHandle,
  type CanvasEditTarget,
  type CanvasMenuTarget,
} from "../ArgumentCanvas";

type Props = {
  doc: ArgumentDocument;
  cutting: boolean;
  readonly: boolean;
  canEdit: boolean;
  canExport: boolean;
  layoutBusy: boolean;
  exportBusy: boolean;
  selected: string | null;
  multiSelected: string[];
  multiMode: boolean;
  canvasMode: "select" | "pan";
  graphRef: RefObject<ArgumentCanvasHandle | null>;
  onSetCanvasMode: (mode: "select" | "pan") => void;
  onArrange: () => void;
  onExport: (event: ChangeEvent<HTMLSelectElement>) => void;
  onCanvasSelect: (id: string, additive: boolean) => void;
  onCanvasSelectRange: (ids: string[], additive: boolean) => void;
  onCanvasClear: () => void;
  onMove: (id: string, x: number, y: number) => void;
  onCanvasConnect: (
    source: string,
    target: string,
    point: { x: number; y: number },
  ) => void;
  onCanvasContextMenu: (target: CanvasMenuTarget) => void;
  onCanvasEdit: (target: CanvasEditTarget) => void;
  onOpenCanvasCompose: () => void;
  onDeleteSelected: () => void;
  onClearAllSelection: () => void;
};

const FORMATS = ["svg", "png", "jpg", "xlsx", "json"];

export function DiagramPane({
  doc,
  cutting,
  readonly,
  canEdit,
  canExport,
  layoutBusy,
  exportBusy,
  selected,
  multiSelected,
  multiMode,
  canvasMode,
  graphRef,
  onSetCanvasMode,
  onArrange,
  onExport,
  onCanvasSelect,
  onCanvasSelectRange,
  onCanvasClear,
  onMove,
  onCanvasConnect,
  onCanvasContextMenu,
  onCanvasEdit,
  onOpenCanvasCompose,
  onDeleteSelected,
  onClearAllSelection,
}: Props) {
  if (cutting && !doc.relations.length) return null;
  return (
    <section className="pane diagram-pane" aria-label="论证图">
      <div className="pane-heading">
        <h2>论证图</h2>
        <button
          type="button"
          className="quiet"
          title="自动排版"
          disabled={layoutBusy || !canEdit}
          onClick={onArrange}
        >
          <Icon name="sparkle" size={14} />
          <span className="btn-text">
            {layoutBusy ? "正在排版…" : "自动排版"}
          </span>
        </button>
        <Select
          disabled={exportBusy || !canExport}
          aria-label="导出"
          value=""
          onChange={onExport}
        >
          <option value="">{exportBusy ? "生成中…" : "导出"}</option>
          {FORMATS.map((format) => (
            <option key={format} value={format}>
              {format.toUpperCase()}
            </option>
          ))}
        </Select>
      </div>
      <ArgumentCanvas
        ref={graphRef}
        doc={doc}
        selected={selected}
        selectedIds={multiSelected}
        readonly={readonly}
        onSelect={onCanvasSelect}
        onSelectRange={onCanvasSelectRange}
        onClear={onCanvasClear}
        onMove={onMove}
        onConnect={onCanvasConnect}
        onContextmenu={onCanvasContextMenu}
        onEdit={onCanvasEdit}
        onModeChange={onSetCanvasMode}
      />
      {multiSelected.length < 2 ? (
        <div className="canvas-tip" aria-hidden="true">
          {canvasMode === "pan"
            ? "平移模式 · 拖动空白处平移画布 · 节点仍可选择、拖动和连线"
            : "选择模式 · 拖空白框选 · ⌘/Ctrl 点击多选 · 按住空格平移"}
        </div>
      ) : null}
      {multiSelected.length >= 2 && !readonly && !multiMode ? (
        <div
          className="canvas-multi-bar"
          role="toolbar"
          aria-label="画布多选操作"
        >
          <span>已选 {multiSelected.length} 项</span>
          {canEdit && multiSelected.length >= 2 ? (
            <button
              type="button"
              className="btn-sm"
              onClick={onOpenCanvasCompose}
            >
              创建关系
            </button>
          ) : null}
          <button
            type="button"
            className="quiet btn-sm danger"
            onClick={onDeleteSelected}
          >
            删除选中
          </button>
          <button
            type="button"
            className="quiet btn-sm"
            onClick={onClearAllSelection}
          >
            清除
          </button>
        </div>
      ) : null}
    </section>
  );
}
