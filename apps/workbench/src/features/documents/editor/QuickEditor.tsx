import {
  useEffect,
  useRef,
  type ChangeEvent,
  type CSSProperties,
} from "react";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { Icon } from "@arg/ui";
import {
  operandLabel,
  operandOptions,
  relationKindOptions,
} from "./helpers";
import type { QuickEditorState } from "./types";

type Props = {
  editor: QuickEditorState;
  doc: ArgumentDocument;
  names: ReadonlyMap<string, string>;
  annotationIds: ReadonlySet<string>;
  relationIds: ReadonlySet<string>;
  elementName: (id: string) => string;
  style: CSSProperties;
  onClose: () => void;
  onChooseLabel: (value: string) => void;
  onKindChange: (id: string, event: ChangeEvent<HTMLSelectElement>) => void;
  onOperandChange: (
    id: string,
    index: number,
    event: ChangeEvent<HTMLSelectElement>,
  ) => void;
  onAddRelationOperand: (id: string) => void;
  onRemoveRelationOperand: (id: string, index: number) => void;
};

export function QuickEditor({
  editor,
  doc,
  names,
  annotationIds,
  relationIds,
  elementName,
  style,
  onClose,
  onChooseLabel,
  onKindChange,
  onOperandChange,
  onAddRelationOperand,
  onRemoveRelationOperand,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const quickLabelAnnotation =
    editor.type === "label"
      ? doc.annotations.find((item) => item.id === editor.id)
      : undefined;
  const quickRelation =
    editor.type === "relation"
      ? doc.relations.find((item) => item.id === editor.id)
      : undefined;

  useEffect(() => {
    const target = rootRef.current?.querySelector<HTMLElement>(
      editor.type === "label" ? ".label-option" : "select, button:not(:disabled)",
    );
    target?.focus({ preventScroll: true });
  }, [editor]);

  return (
    <div
      ref={rootRef}
      className="quick-editor"
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {editor.type === "label" ? (
        <>
          <div className="quick-editor-head">
            <strong>选择标签</strong>
            <button
              type="button"
              className="icon-btn xs"
              aria-label="关闭"
              title="关闭"
              onClick={onClose}
            >
              <Icon name="x" size={13} />
            </button>
          </div>
          <div className="label-options" role="listbox" aria-label="选择标签">
            <button
              type="button"
              className={`label-option${
                quickLabelAnnotation?.label == null ? " current" : ""
              }`}
              onClick={() => onChooseLabel("")}
            >
              <span className="code-badge">—</span>
              <span>待分类</span>
            </button>
            {Object.entries(doc.notation.labels).map(([code, name]) => (
              <button
                key={code}
                type="button"
                className={`label-option${
                  quickLabelAnnotation?.label === code ? " current" : ""
                }`}
                onClick={() => onChooseLabel(String(code))}
              >
                <span className="code-badge">{code}</span>
                <span>{name}</span>
              </button>
            ))}
          </div>
        </>
      ) : quickRelation ? (
        <>
          <div className="quick-editor-head">
            <strong>编辑关系</strong>
            <span className="quick-editor-id">
              {elementName(quickRelation.id)}
            </span>
            <button
              type="button"
              className="icon-btn xs"
              aria-label="关闭"
              title="关闭"
              onClick={onClose}
            >
              <Icon name="x" size={13} />
            </button>
          </div>
          <form className="stack" onSubmit={(event) => event.preventDefault()}>
            <label className="field">
              关系类型
              <select
                value={quickRelation.kind}
                onChange={(event) =>
                  onKindChange(quickRelation.id, event)
                }
              >
                {relationKindOptions(quickRelation, doc).map(
                  ([code, name]) => (
                    <option key={code} value={code}>
                      {code} · {name}
                    </option>
                  ),
                )}
              </select>
            </label>
            {quickRelation.args.map((arg, index) => (
              <label key={index} className="field">
                {operandLabel(quickRelation, index)}
                <div className="operand-row">
                  <select
                    value={arg || ""}
                    onChange={(event) =>
                      onOperandChange(quickRelation.id, index, event)
                    }
                  >
                    <option value="">□ 等待连接</option>
                    {operandOptions(
                      quickRelation,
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
                  {quickRelation.args.length > 2 ? (
                    <button
                      type="button"
                      className="icon-btn xs"
                      title="移除此操作数"
                      aria-label="移除此操作数"
                      onClick={() =>
                        onRemoveRelationOperand(quickRelation.id, index)
                      }
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  ) : null}
                </div>
              </label>
            ))}
            <div className="compact-actions">
              {["J", "I"].includes(quickRelation.kind) ? (
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => onAddRelationOperand(quickRelation.id)}
                >
                  <Icon name="plus" size={13} />
                  添加操作数
                </button>
              ) : null}
              <button
                type="button"
                className="btn-sm quiet"
                onClick={onClose}
              >
                完成
              </button>
            </div>
          </form>
        </>
      ) : null}
    </div>
  );
}
