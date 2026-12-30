import type { ChangeEvent, MouseEvent } from "react";
import type {
  Annotation,
  ArgumentDocument,
  Diagnostic,
  Relation,
} from "@arg/annotation-engine";
import { Icon } from "@arg/ui";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { MetadataPanel } from "./MetadataPanel";
import { NotationPanel } from "./NotationPanel";
import { PropositionList } from "./PropositionList";
import { RelationList } from "./RelationList";
import { SelectionInspector } from "./SelectionInspector";
import type { EditorView, SelectionInfo } from "./types";

type Props = {
  view: EditorView;
  doc: ArgumentDocument;
  annotations: Annotation[];
  diagnostics: Diagnostic[];
  sourcePoints: string[];
  names: ReadonlyMap<string, string>;
  roles: ReadonlyMap<string, string>;
  annotationIds: ReadonlySet<string>;
  relationIds: ReadonlySet<string>;
  fields: Record<string, string>;
  selectionInfo: SelectionInfo;
  selectionSummaryText: string;
  batchLabelValue: string;
  selectedAnnotations: Annotation[];
  selectedRelations: Relation[];
  singleAnnotation?: Annotation;
  singleRelation?: Relation;
  multiSelected: string[];
  selected: string | null;
  multiMode: boolean;
  canEdit: boolean;
  locked: boolean;
  elementName: (id: string) => string;
  toneFor: (id: string) => number;
  onSwitchView: (view: EditorView) => void;
  onStartListMulti: () => void;
  onExitListMulti: () => void;
  onToggleMulti: (id: string) => void;
  onListRowClick: (id: string) => void;
  onOpenLabel: (id: string, x: number, y: number) => void;
  onOpenRelation: (id: string, x: number, y: number) => void;
  onOpenListMenu: (event: MouseEvent<HTMLElement>, id: string) => void;
  onAddAnnotation: () => void;
  onOpenListCompose: (event: MouseEvent<HTMLButtonElement>) => void;
  onDeleteSelected: () => void;
  onClearSelectionInMultiMode: () => void;
  onOpenBlankRelation: (event: MouseEvent<HTMLButtonElement>) => void;
  onUpdateMetadata: (key: string, value: string) => void;
  onDiagnosticsSelect: (id: string) => void;
  onLabelSelect: (event: ChangeEvent<HTMLSelectElement>) => void;
  onBatchLabelSelect: (event: ChangeEvent<HTMLSelectElement>) => void;
  onKindChange: (id: string, event: ChangeEvent<HTMLSelectElement>) => void;
  onOperandChange: (
    id: string,
    index: number,
    event: ChangeEvent<HTMLSelectElement>,
  ) => void;
  onAddRelationOperand: (id: string) => void;
  onRemoveRelationOperand: (id: string, index: number) => void;
  onOpenCanvasCompose: () => void;
};

export function ElementPane({
  view,
  doc,
  annotations,
  diagnostics,
  sourcePoints,
  names,
  roles,
  annotationIds,
  relationIds,
  fields,
  selectionInfo,
  selectionSummaryText,
  batchLabelValue,
  selectedAnnotations,
  selectedRelations,
  singleAnnotation,
  singleRelation,
  multiSelected,
  selected,
  multiMode,
  canEdit,
  locked,
  elementName,
  toneFor,
  onSwitchView,
  onStartListMulti,
  onExitListMulti,
  onToggleMulti,
  onListRowClick,
  onOpenLabel,
  onOpenRelation,
  onOpenListMenu,
  onAddAnnotation,
  onOpenListCompose,
  onDeleteSelected,
  onClearSelectionInMultiMode,
  onOpenBlankRelation,
  onUpdateMetadata,
  onDiagnosticsSelect,
  onLabelSelect,
  onBatchLabelSelect,
  onKindChange,
  onOperandChange,
  onAddRelationOperand,
  onRemoveRelationOperand,
  onOpenCanvasCompose,
}: Props) {
  return (
    <section className="pane element-pane" aria-label="命题与关系">
      <div className="pane-heading">
        <h2>命题与关系</h2>
        {canEdit &&
        (view === "elements" || view === "relations") &&
        !multiMode ? (
          <button
            type="button"
            className="quiet btn-sm multi-entry"
            title="进入多选模式，可跨命题与关系选择"
            onClick={onStartListMulti}
          >
            <Icon name="list-checks" size={14} />
            <span className="btn-text">多选</span>
          </button>
        ) : multiMode ? (
          <button
            type="button"
            className="btn-sm multi-entry active"
            title="完成多选"
            aria-pressed={true}
            onClick={onExitListMulti}
          >
            <Icon name="check" size={13} />
            完成
          </button>
        ) : null}
      </div>
      <nav className="editor-tabs" aria-label="编辑面板">
        <button
          type="button"
          className={view === "elements" ? "chosen" : undefined}
          onClick={() => onSwitchView("elements")}
        >
          命题 <small>{annotations.length}</small>
        </button>
        <button
          type="button"
          className={view === "relations" ? "chosen" : undefined}
          onClick={() => onSwitchView("relations")}
        >
          关系 <small>{doc.relations.length}</small>
        </button>
        <button
          type="button"
          className={view === "diagnostics" ? "chosen" : undefined}
          onClick={() => onSwitchView("diagnostics")}
        >
          诊断 <small>{diagnostics.length}</small>
        </button>
        <button
          type="button"
          className={view === "metadata" ? "chosen" : undefined}
          onClick={() => onSwitchView("metadata")}
        >
          案例
        </button>
        <button
          type="button"
          className={view === "notation" ? "chosen" : undefined}
          onClick={() => onSwitchView("notation")}
        >
          规范
        </button>
      </nav>
      {multiMode && (view === "elements" || view === "relations") ? (
        <div className="multi-bar" aria-label="多选操作">
          <div className="multi-summary" aria-live="polite">
            <span className="multi-count">{selectionSummaryText}</span>
            <div className="multi-chips">
              {multiSelected.map((id) => (
                <span
                  key={id}
                  className={`multi-chip${relationIds.has(id) ? " relation" : ""}${
                    annotationIds.has(id) ? ` tone-${toneFor(id)}` : ""
                  }`}
                >
                  {elementName(id)}
                </span>
              ))}
              {!multiSelected.length ? (
                <span className="multi-hint">
                  点击列表行或复选框选择命题与关系，可跨标签页保留
                </span>
              ) : (
                <span className="multi-hint">切换标签页保留所选</span>
              )}
            </div>
          </div>
          <div className="compact-actions">
            <button
              type="button"
              className="primary btn-sm"
              disabled={!canEdit || multiSelected.length < 2}
              onClick={onOpenListCompose}
            >
              <Icon name="plus" size={13} />
              创建关系…
            </button>
            <button
              type="button"
              className="quiet btn-sm danger"
              disabled={!canEdit || !multiSelected.length}
              onClick={onDeleteSelected}
            >
              删除选中
            </button>
            <button
              type="button"
              className="quiet btn-sm"
              disabled={!multiSelected.length}
              onClick={onClearSelectionInMultiMode}
            >
              清除选择
            </button>
          </div>
        </div>
      ) : view === "elements" && !multiMode ? (
        <div className="list-action-bar">
          <button
            type="button"
            className="primary btn-sm"
            disabled={selectionInfo.status !== "valid"}
            title={selectionInfo.reason}
            onPointerDown={(event) => event.preventDefault()}
            onClick={onAddAnnotation}
          >
            <Icon name="plus" size={14} />
            新建命题
          </button>
          <span className="list-hint inline">{selectionInfo.reason}</span>
        </div>
      ) : view === "relations" && !multiMode ? (
        <div className="list-action-bar">
          <button
            type="button"
            className="primary btn-sm"
            disabled={!canEdit}
            onClick={onOpenBlankRelation}
          >
            <Icon name="plus" size={14} />
            新建关系
          </button>
          <span className="list-hint inline">
            在列表中选择操作数创建；画布中可直接拖线或框选创建
          </span>
        </div>
      ) : null}
      <div className="pane-body">
        {view === "elements" ? (
          <PropositionList
            annotations={annotations}
            selectedIds={multiSelected}
            primary={selected}
            names={names}
            roles={roles}
            sourcePoints={sourcePoints}
            toneFor={toneFor}
            multiMode={multiMode}
            canEdit={canEdit}
            onToggleMulti={onToggleMulti}
            onRowClick={onListRowClick}
            onOpenLabel={onOpenLabel}
            onOpenMenu={onOpenListMenu}
          />
        ) : view === "relations" ? (
          <RelationList
            doc={doc}
            names={names}
            selectedIds={multiSelected}
            primary={selected}
            multiMode={multiMode}
            canEdit={canEdit}
            toneFor={toneFor}
            annotationIds={annotationIds}
            onToggleMulti={onToggleMulti}
            onRowClick={onListRowClick}
            onOpenRelation={onOpenRelation}
            onOpenMenu={onOpenListMenu}
          />
        ) : view === "diagnostics" ? (
          <DiagnosticsPanel
            diagnostics={diagnostics}
            names={names}
            onSelect={onDiagnosticsSelect}
          />
        ) : view === "metadata" ? (
          <MetadataPanel
            doc={doc}
            fields={fields}
            locked={locked}
            canEdit={canEdit}
            onUpdate={onUpdateMetadata}
          />
        ) : (
          <NotationPanel doc={doc} locked={locked} />
        )}
      </div>
      {(view === "elements" || view === "relations") && multiSelected.length ? (
        <SelectionInspector
          doc={doc}
          names={names}
          annotationIds={annotationIds}
          relationIds={relationIds}
          singleAnnotation={singleAnnotation}
          singleRelation={singleRelation}
          selectedAnnotations={selectedAnnotations}
          selectedRelations={selectedRelations}
          multiSelected={multiSelected}
          batchLabelValue={batchLabelValue}
          selectionSummaryText={selectionSummaryText}
          multiMode={multiMode}
          canEdit={canEdit}
          elementName={elementName}
          toneFor={toneFor}
          onLabelSelect={onLabelSelect}
          onBatchLabelSelect={onBatchLabelSelect}
          onKindChange={onKindChange}
          onOperandChange={onOperandChange}
          onAddRelationOperand={onAddRelationOperand}
          onRemoveRelationOperand={onRemoveRelationOperand}
          onOpenCanvasCompose={onOpenCanvasCompose}
          onDeleteSelected={onDeleteSelected}
          onClearSelectionInMultiMode={onClearSelectionInMultiMode}
        />
      ) : null}
    </section>
  );
}
