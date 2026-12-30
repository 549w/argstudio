import type { ChangeEvent } from "react";
import type {
  Annotation,
  ArgumentDocument,
  Relation,
} from "@arg/annotation-engine";
import { Icon } from "@arg/ui";
import {
  operandLabel,
  operandOptions,
  relationKindOptions,
} from "./helpers";

type Props = {
  doc: ArgumentDocument;
  names: ReadonlyMap<string, string>;
  annotationIds: ReadonlySet<string>;
  relationIds: ReadonlySet<string>;
  singleAnnotation?: Annotation;
  singleRelation?: Relation;
  selectedAnnotations: Annotation[];
  selectedRelations: Relation[];
  multiSelected: string[];
  batchLabelValue: string;
  selectionSummaryText: string;
  multiMode: boolean;
  canEdit: boolean;
  elementName: (id: string) => string;
  toneFor: (id: string) => number;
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
  onDeleteSelected: () => void;
  onClearSelectionInMultiMode: () => void;
};

export function SelectionInspector({
  doc,
  names,
  annotationIds,
  relationIds,
  singleAnnotation,
  singleRelation,
  selectedAnnotations,
  selectedRelations,
  multiSelected,
  batchLabelValue,
  selectionSummaryText,
  multiMode,
  canEdit,
  elementName,
  toneFor,
  onLabelSelect,
  onBatchLabelSelect,
  onKindChange,
  onOperandChange,
  onAddRelationOperand,
  onRemoveRelationOperand,
  onOpenCanvasCompose,
  onDeleteSelected,
  onClearSelectionInMultiMode,
}: Props) {
  return (
    <div className="selection-inspector-wrap">
      <div className="inset selection-inspector" aria-label="选中对象检查器">
        {singleAnnotation ? (
          <label className="field">
            命题标签
            <select
              value={singleAnnotation.label || ""}
              disabled={!canEdit}
              onChange={onLabelSelect}
            >
              <option value="">待分类</option>
              {Object.entries(doc.notation.labels).map(([code, name]) => (
                <option key={code} value={code}>
                  {code} · {name}
                </option>
              ))}
            </select>
          </label>
        ) : selectedAnnotations.length >= 2 && !selectedRelations.length ? (
          <>
            <div className="inspector-heading">
              <strong>已选 {selectedAnnotations.length} 个命题</strong>
              <span className="muted">批量修改会作用于全部所选命题</span>
            </div>
            <label className="field">
              批量修改命题标签
              <select
                value={batchLabelValue}
                disabled={!canEdit}
                onChange={onBatchLabelSelect}
              >
                {batchLabelValue === "__mixed" ? (
                  <option value="__mixed" disabled>
                    多个标签
                  </option>
                ) : null}
                <option value="">待分类</option>
                {Object.entries(doc.notation.labels).map(([code, name]) => (
                  <option key={code} value={code}>
                    {code} · {name}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : singleRelation ? (
          <div className="relation-inspector">
            <label className="field">
              关系类型
              <select
                value={singleRelation.kind}
                disabled={!canEdit}
                onChange={(event) =>
                  onKindChange(singleRelation.id, event)
                }
              >
                {relationKindOptions(singleRelation, doc).map(
                  ([code, name]) => (
                    <option key={code} value={code}>
                      {code} · {name}
                    </option>
                  ),
                )}
              </select>
            </label>
            {singleRelation.args.map((arg, index) => (
              <label key={index} className="field">
                {operandLabel(singleRelation, index)}
                <div className="operand-row">
                  <select
                    value={arg || ""}
                    disabled={!canEdit}
                    onChange={(event) =>
                      onOperandChange(singleRelation.id, index, event)
                    }
                  >
                    <option value="">□ 等待连接</option>
                    {operandOptions(
                      singleRelation,
                      index,
                      doc,
                      names,
                      annotationIds,
                      relationIds,
                    ).map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  {singleRelation.args.length > 2 ? (
                    <button
                      type="button"
                      className="icon-btn xs"
                      title="移除此操作数"
                      aria-label="移除此操作数"
                      disabled={!canEdit}
                      onClick={() =>
                        onRemoveRelationOperand(singleRelation.id, index)
                      }
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  ) : null}
                </div>
              </label>
            ))}
            <div className="compact-actions">
              {["J", "I"].includes(singleRelation.kind) ? (
                <button
                  type="button"
                  disabled={!canEdit}
                  onClick={() => onAddRelationOperand(singleRelation.id)}
                >
                  <Icon name="plus" size={14} />
                  添加操作数
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <>
            <div className="inspector-heading">
              <strong>{selectionSummaryText}</strong>
            </div>
            {!multiMode ? (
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
              </div>
            ) : null}
            {!multiMode ? (
              <div className="compact-actions">
                {canEdit && multiSelected.length >= 2 ? (
                  <button
                    type="button"
                    className="primary btn-sm"
                    onClick={onOpenCanvasCompose}
                  >
                    创建关系
                  </button>
                ) : null}
                {canEdit ? (
                  <button
                    type="button"
                    className="quiet btn-sm danger"
                    onClick={onDeleteSelected}
                  >
                    删除选中
                  </button>
                ) : null}
                <button
                  type="button"
                  className="quiet btn-sm"
                  onClick={onClearSelectionInMultiMode}
                >
                  清除选择
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
