import { Icon } from "@arg/ui";

function clockLabel(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function SubmitSuccessToast({
  title,
  number,
  created,
  allDone,
  teaching,
  hasNext,
  onNext,
  onFeedback,
  onBack,
  onDismiss,
}: {
  title: string;
  number?: number;
  created?: string;
  allDone: boolean;
  teaching: boolean;
  hasNext: boolean;
  onNext?: () => void;
  onFeedback?: () => void;
  onBack: () => void;
  onDismiss: () => void;
}) {
  const time = clockLabel(created);
  const meta = [
    number ? `第 ${number} 次提交` : "",
    time,
    allDone ? (teaching ? "全部练习已提交" : "本任务已全部提交") : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="submit-success" role="status" aria-live="polite">
      <span className="submit-success-icon" aria-hidden="true">
        <Icon name="check-circle" size={20} />
      </span>
      <div className="submit-success-copy">
        <strong>{title}</strong>
        {meta ? <small>{meta}</small> : null}
      </div>
      <div className="submit-success-actions">
        {teaching && onFeedback ? (
          <button type="button" className="primary btn-sm" onClick={onFeedback}>
            查看反馈
          </button>
        ) : null}
        {hasNext && onNext ? (
          <button
            type="button"
            className={
              teaching && onFeedback ? "quiet btn-sm" : "primary btn-sm"
            }
            onClick={onNext}
          >
            下一份
          </button>
        ) : null}
        <button type="button" className="quiet btn-sm" onClick={onBack}>
          返回任务
        </button>
      </div>
      <button
        type="button"
        className="quiet icon-btn submit-success-close"
        aria-label="关闭提交成功提示"
        title="关闭"
        onClick={onDismiss}
      >
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

export default SubmitSuccessToast;
