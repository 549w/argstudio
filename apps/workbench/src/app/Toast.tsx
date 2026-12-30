import { Icon } from "@arg/ui";
import type { NoticeAction } from "./display";

export function Toast({
  text,
  action,
  onClose,
}: {
  text: string;
  action: NoticeAction | null;
  onClose: () => void;
}) {
  if (!text) return null;
  return (
    <div className="toast" role="status">
      <Icon name="info" size={15} className="toast-icon" />
      <span>{text}</span>
      {action && action.text === text ? (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            action.run();
          }}
        >
          {action.label}
        </button>
      ) : null}
      <button
        type="button"
        className="quiet"
        aria-label="关闭提示"
        onClick={onClose}
      >
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}
