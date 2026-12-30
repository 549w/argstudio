import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { Icon } from "@arg/ui";
import { clearSearch } from "../../../searchKeys";
import type { ComposerOption } from "./helpers";
import type { RelationComposerState } from "./types";

type Props = {
  composer: RelationComposerState;
  doc: ArgumentDocument;
  elementName: (id: string) => string;
  operandDetail: (id: string | null) => string;
  options: ComposerOption[];
  error: string | null;
  preview: string;
  style: CSSProperties;
  onChangeKind: (kind: string) => void;
  onChangeQuery: (query: string) => void;
  onClose: () => void;
  onAddOperand: (id: string) => void;
  onRemoveOperand: (index: number) => void;
  onCreate: () => void;
};

export function RelationComposer({
  composer,
  doc,
  elementName,
  operandDetail,
  options,
  error,
  preview,
  style,
  onChangeKind,
  onChangeQuery,
  onClose,
  onAddOperand,
  onRemoveOperand,
  onCreate,
}: Props) {
  function onSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    clearSearch(event as unknown as KeyboardEvent);
  }

  return (
    <section
      className="relation-composer stack"
      role="dialog"
      aria-modal="false"
      aria-label="新建关系"
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <header className="relation-composer-head">
        <div>
          <strong>新建关系</strong>
          <p className="muted small">
            列表操作数选择器：命题与关系可以混合组成操作数
          </p>
        </div>
        <button
          type="button"
          className="icon-btn xs"
          aria-label="关闭"
          title="关闭 (Esc)"
          onClick={onClose}
        >
          <Icon name="x" size={14} />
        </button>
      </header>
      <label className="field">
        关系类型
        <select
          value={composer.kind}
          onChange={(event) => onChangeKind(event.currentTarget.value)}
        >
          {Object.entries(doc.notation.relations).map(([code, name]) => (
            <option key={code} value={code}>
              {code} · {name}
            </option>
          ))}
        </select>
      </label>
      <div className="composer-preview">
        <span className="muted small">表达式预览</span>
        <code>{preview}</code>
      </div>
      <div className="composer-section">
        <div className="composer-section-head">
          <strong>操作数</strong>
          <span className="muted small">{composer.operands.length} 个</span>
        </div>
        {!composer.operands.length ? (
          <p className="muted small composer-empty">
            尚未添加操作数，至少添加两个后才能创建
          </p>
        ) : null}
        {composer.operands.map((id, index) => (
          <div key={id} className="composer-operand-row">
            <span className="compose-index">{index + 1}</span>
            <span className="code-badge">{elementName(id)}</span>
            <span className="composer-operand-detail">
              {operandDetail(id)}
            </span>
            <button
              type="button"
              className="icon-btn xs"
              title="移除操作数"
              aria-label="移除操作数"
              onClick={() => onRemoveOperand(index)}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
        ))}
      </div>
      <div className="composer-section">
        <div className="composer-section-head">
          <strong>添加操作数</strong>
        </div>
        <input
          value={composer.query}
          type="search"
          onChange={(event) => onChangeQuery(event.currentTarget.value)}
          onKeyDown={onSearchKeyDown}
          className="composer-search"
          placeholder="搜索编号、标签、原文或关系表达式"
          aria-label="搜索可添加的操作数"
        />
        <div
          className="composer-options"
          role="listbox"
          aria-label="可添加的操作数"
        >
          {!options.length ? (
            <p className="muted small">没有匹配的对象</p>
          ) : null}
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              className="composer-option"
              disabled={Boolean(option.issue)}
              title={option.issue || `添加 ${option.name}`}
              onClick={() => onAddOperand(option.id)}
            >
              <span className="code-badge">{option.name}</span>
              <span className="composer-option-main">
                <strong>{option.kindLabel}</strong>
                <small>{option.issue || option.detail}</small>
              </span>
            </button>
          ))}
        </div>
        <p className="muted small">
          对象会按当前规范标注是否可加入，不可用的组合会说明原因。
        </p>
      </div>
      {error && composer.operands.length ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <footer className="relation-composer-actions">
        <button type="button" className="quiet" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="primary"
          disabled={Boolean(error)}
          onClick={onCreate}
        >
          创建关系
        </button>
      </footer>
    </section>
  );
}
