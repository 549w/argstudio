import type {
  ClipboardEvent as ReactClipboardEvent,
  KeyboardEvent as ReactKeyboardEvent,
  RefObject,
  UIEvent,
} from "react";
import type { ArgumentDocument, Span } from "@arg/annotation-engine";
import type { SourceRun } from "../../../annotationView";
import { Icon } from "@arg/ui";
import type { SelectionInfo } from "./types";

type Props = {
  title: string;
  doc: ArgumentDocument;
  fullText: boolean;
  editing: boolean;
  locked: boolean;
  canEdit: boolean;
  selectionInfo: SelectionInfo;
  reasoningSpan: Span;
  contextPrefix: string;
  contextSuffix: string;
  hasReasoningRange: boolean;
  sourceRuns: SourceRun[];
  names: ReadonlyMap<string, string>;
  activeMarkIds: ReadonlySet<string>;
  overlapChoices: string[];
  toneFor: (id: string) => number;
  editImpactText: string;
  editConfirmCancel: boolean;
  paperRef: RefObject<HTMLElement | null>;
  readingRef: RefObject<HTMLDivElement | null>;
  editingElRef: RefObject<HTMLDivElement | null>;
  prefixElRef: RefObject<HTMLDivElement | null>;
  suffixElRef: RefObject<HTMLDivElement | null>;
  onPaperScroll: (event: UIEvent<HTMLElement>) => void;
  onSetReadingMode: (next: boolean) => void;
  onStartEdit: () => void;
  onApplyText: () => void;
  onCancelEdit: () => void;
  onDiscardEdit: () => void;
  onContinueEdit: () => void;
  onSetReasoning: () => void;
  onCaptureSelection: () => void;
  onChooseSourceMark: (ids: string[]) => void;
  onSelectOverlap: (id: string) => void;
  onEditInput: () => void;
  onPaste: (event: ReactClipboardEvent<HTMLDivElement>) => void;
  onEditKeydown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
};

export function SourceReader({
  title,
  doc,
  fullText,
  editing,
  locked,
  canEdit,
  selectionInfo,
  reasoningSpan,
  contextPrefix,
  contextSuffix,
  hasReasoningRange,
  sourceRuns,
  names,
  activeMarkIds,
  overlapChoices,
  toneFor,
  editImpactText,
  editConfirmCancel,
  paperRef,
  readingRef,
  editingElRef,
  prefixElRef,
  suffixElRef,
  onPaperScroll,
  onSetReadingMode,
  onStartEdit,
  onApplyText,
  onCancelEdit,
  onDiscardEdit,
  onContinueEdit,
  onSetReasoning,
  onCaptureSelection,
  onChooseSourceMark,
  onSelectOverlap,
  onEditInput,
  onPaste,
  onEditKeydown,
}: Props) {
  const caseNumber = doc.metadata.caseNumber;
  return (
    <section className="pane source-pane" aria-label="裁判原文">
      <div className="pane-heading source-heading">
        <h2>裁判原文</h2>
        {!editing ? (
          <div className="segmented" role="tablist" aria-label="阅读范围">
            <button
              type="button"
              role="tab"
              aria-selected={!fullText}
              className={!fullText ? "active" : undefined}
              title="只看裁判理由 (⌘1 / Ctrl+1)"
              onClick={() => onSetReadingMode(false)}
            >
              理由
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={fullText}
              className={fullText ? "active" : undefined}
              title="查看全文 (⌘2 / Ctrl+2)"
              onClick={() => onSetReadingMode(true)}
            >
              全文
            </button>
          </div>
        ) : (
          <span
            className="mode-pill"
            role="status"
            title="应用后生成新版本，原版本保留"
          >
            正在修订原文
          </span>
        )}
      </div>
      <div className="source-toolbar">
        {editing ? (
          <>
            <button type="button" className="primary" onClick={onApplyText}>
              <Icon name="check" size={14} />
              应用修订
            </button>
            <button type="button" onClick={onCancelEdit}>
              取消
            </button>
            <span className="edit-hint" title={editImpactText}>
              {editImpactText}
            </span>
            {editConfirmCancel ? (
              <span className="edit-confirm" role="alert">
                有未应用的修改
                <button
                  type="button"
                  className="danger btn-sm"
                  onClick={onDiscardEdit}
                >
                  放弃修改
                </button>
                <button
                  type="button"
                  className="btn-sm"
                  onClick={onContinueEdit}
                >
                  继续编辑
                </button>
              </span>
            ) : null}
          </>
        ) : (
          <>
            {selectionInfo.status !== "none" ? (
              <span className={`selection-status ${selectionInfo.status}`}>
                {selectionInfo.reason}
              </span>
            ) : null}
            {!locked && canEdit ? (
              <button
                type="button"
                className="quiet"
                title="修订原文"
                onClick={onStartEdit}
              >
                <Icon name="pen-line" size={14} />
                修订原文
              </button>
            ) : null}
            {!locked && canEdit && fullText ? (
              <button
                type="button"
                disabled={selectionInfo.status !== "outside"}
                className="quiet"
                onPointerDown={(event) => event.preventDefault()}
                onClick={onSetReasoning}
              >
                设为理由范围
              </button>
            ) : null}
          </>
        )}
      </div>
      <article
        ref={paperRef}
        className={`document-paper pane-body${editing ? " editing" : ""}`}
        onScroll={onPaperScroll}
      >
        <h3>{title}</h3>
        {caseNumber && title !== caseNumber ? (
          <div className="case-number">{caseNumber}</div>
        ) : null}
        {fullText && contextPrefix ? (
          <>
            {editing ? (
              <div
                key="prefix-editing"
                ref={prefixElRef}
                className="source-context source-context-editable"
                contentEditable="plaintext-only"
                role="textbox"
                aria-multiline="true"
                aria-label="修订理由前原文"
                spellCheck={false}
                data-from={0}
                onInput={onEditInput}
                onPaste={onPaste}
                onKeyDown={onEditKeydown}
                onDrop={(event) => event.preventDefault()}
              />
            ) : (
              <div
                key="prefix-reading"
                className="source-context"
                data-from={0}
                aria-label="理由前原文"
              >
                {contextPrefix}
              </div>
            )}
            {hasReasoningRange ? (
              <div
                className="context-label context-label-reasoning"
                role="separator"
                aria-label="裁判理由开始"
              >
                裁判理由
              </div>
            ) : null}
          </>
        ) : null}
        {editing ? (
          <div
            key="reasoning-editing"
            ref={editingElRef}
            className="source-text source-editable reasoning-block"
            contentEditable="plaintext-only"
            role="textbox"
            aria-multiline="true"
            aria-label="修订原文"
            spellCheck={false}
            data-from={reasoningSpan[0]}
            onInput={onEditInput}
            onPaste={onPaste}
            onKeyDown={onEditKeydown}
            onDrop={(event) => event.preventDefault()}
          />
        ) : (
          <div
            key="reasoning-reading"
            ref={readingRef}
            className="source-text reasoning-block"
            tabIndex={0}
            onPointerUp={onCaptureSelection}
            onKeyUp={onCaptureSelection}
          >
            {sourceRuns.map((run) => (
              <span
                key={run.from}
                data-marks={JSON.stringify(run.ids)}
                data-number={
                  run.starting.map((id) => names.get(id)).join(" · ") ||
                  undefined
                }
                data-from={run.from}
                className={[
                  run.ids.length ? `tone-${toneFor(run.ids[0] ?? "")}` : "",
                  run.ids.length ? "marked" : "",
                  run.ids.length > 1 ? "overlap" : "",
                  run.ids.some((id) => activeMarkIds.has(id)) ? "focused" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onClick={() => onChooseSourceMark(run.ids)}
              >
                {run.text}
              </span>
            ))}
          </div>
        )}
        {fullText && contextSuffix ? (
          <>
            {hasReasoningRange ? (
              <div
                className="context-label context-label-after"
                role="separator"
                aria-label="理由后原文区域"
              >
                理由后原文
              </div>
            ) : null}
            {editing ? (
              <div
                key="suffix-editing"
                ref={suffixElRef}
                className="source-context source-context-editable"
                contentEditable="plaintext-only"
                role="textbox"
                aria-multiline="true"
                aria-label="修订理由后原文"
                spellCheck={false}
                data-from={reasoningSpan[1]}
                onInput={onEditInput}
                onPaste={onPaste}
                onKeyDown={onEditKeydown}
                onDrop={(event) => event.preventDefault()}
              />
            ) : (
              <div
                key="suffix-reading"
                className="source-context"
                data-from={reasoningSpan[1]}
                aria-label="理由后原文"
              >
                {contextSuffix}
              </div>
            )}
          </>
        ) : null}
        {!editing && overlapChoices.length ? (
          <div
            className="compact-actions overlap-choices"
            aria-label="重叠命题选择"
          >
            <span>选择重叠命题</span>
            {overlapChoices.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => onSelectOverlap(id)}
              >
                {names.get(id)}
              </button>
            ))}
          </div>
        ) : null}
      </article>
    </section>
  );
}
