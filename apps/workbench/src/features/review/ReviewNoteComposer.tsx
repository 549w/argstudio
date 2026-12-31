import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Select } from "@arg/ui";
import "../../styles/components/ReviewWorkspace.css";

export type NoteTargetOption = { value: string; label: string };

export type ReviewNoteComposerProps = {
  title: string;
  quote?: string;
  context?: string;
  allowFeedback: boolean;
  feedbackLabel?: string;
  submitLabel?: string;
  busy?: boolean;
  error?: string;
  floating?: boolean;
  style?: CSSProperties;
  targets?: NoteTargetOption[];
  target?: string;
  onTargetChange?: (value: string) => void;
  showOutcome?: boolean;
  outcome?: "comment" | "disputed" | "resolved";
  onSubmit: (reason: string, feedback: string) => void;
  onCancel: () => void;
};

export function ReviewNoteComposer({
  title,
  quote,
  context,
  allowFeedback,
  feedbackLabel = "同时发送给所选提交者",
  submitLabel = "添加批注",
  busy = false,
  error,
  floating = false,
  style,
  targets,
  target,
  onTargetChange,
  showOutcome = false,
  outcome = "comment",
  onSubmit,
  onCancel,
}: ReviewNoteComposerProps) {
  const [reason, setReason] = useState("");
  const [feedbackOn, setFeedbackOn] = useState(false);
  const [feedback, setFeedback] = useState("");
  const rootRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!floating || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    if (!rect || rect.height === 0) return;
    const maxTop = Math.max(8, window.innerHeight - rect.height - 12);
    if (rect.top > maxTop) {
      rootRef.current.style.top = `${maxTop}px`;
    }
    if (rect.left < 8) rootRef.current.style.left = "8px";
  }, [floating]);

  function submit() {
    const next = reason.trim();
    if (!next || busy) return;
    onSubmit(next, feedbackOn && allowFeedback ? feedback.trim() : "");
  }

  return (
    <form
      ref={rootRef}
      className={
        floating
          ? "note-composer note-composer-floating"
          : "note-composer stack"
      }
      style={style}
      aria-label={title}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        } else if (
          (event.metaKey || event.ctrlKey) &&
          event.key === "Enter" &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          submit();
        }
      }}
    >
      <div className="note-composer-head">
        <strong>{title}</strong>
        <button
          type="button"
          className="quiet btn-sm"
          aria-label="关闭批注输入"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </button>
      </div>
      {quote ? (
        <blockquote className="note-composer-quote">{quote}</blockquote>
      ) : null}
      {context ? <small className="muted">{context}</small> : null}
      {targets && target && onTargetChange ? (
        <label className="compact-field">
          <span>对象</span>
          <Select
            value={target}
            aria-label="批注对象"
            disabled={busy}
            onChange={(event) => onTargetChange(event.target.value)}
          >
            {targets.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </label>
      ) : null}
      {showOutcome ? (
        <span className="note-outcome-tag">
          {outcome === "disputed" ? "标记为争议" : "解决争议"}
        </span>
      ) : null}
      <textarea
        ref={inputRef}
        value={reason}
        rows={floating ? 2 : 3}
        maxLength={4000}
        required
        aria-label="批注内容"
        placeholder="输入批注内容"
        disabled={busy}
        onChange={(event) => setReason(event.target.value)}
        onInput={(event) => setReason(event.currentTarget.value)}
      />
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {allowFeedback ? (
        <div className="note-feedback-toggle">
          <label className="check">
            <input
              type="checkbox"
              checked={feedbackOn}
              disabled={busy}
              onChange={(event) => setFeedbackOn(event.target.checked)}
            />
            {feedbackLabel}
          </label>
          {feedbackOn ? (
            <>
              <textarea
                value={feedback}
                rows={2}
                maxLength={4000}
                aria-label="发给提交者的反馈"
                placeholder="写给提交者的反馈（仅提交者可查看）"
                disabled={busy}
                onChange={(event) => setFeedback(event.target.value)}
                onInput={(event) => setFeedback(event.currentTarget.value)}
              />
              <small className="muted">
                勾选后会将反馈内容发送给该提交者；未填写时仅保存内部批注。
              </small>
            </>
          ) : (
            <small className="muted">
              默认仅作为内部裁定记录，不会发送给提交者。
            </small>
          )}
        </div>
      ) : null}
      <div className="compact-actions note-composer-actions">
        <span className="note-composer-hint muted small">
          Ctrl / ⌘ + Enter 提交
        </span>
        <button
          type="button"
          className="quiet btn-sm"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </button>
        <button
          type="submit"
          className="primary btn-sm"
          disabled={busy || !reason.trim()}
        >
          {busy ? "正在提交…" : submitLabel}
        </button>
      </div>
    </form>
  );
}

export default ReviewNoteComposer;
