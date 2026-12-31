import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "@arg/ui";
import { DeadlineCalendar, deadlineDisplay } from "./DeadlinePicker";
import "../../styles/components/DeadlinePicker.css";

export type TaskDeadlineControlProps = {
  value: string;
  closed: boolean;
  hint?: { text: string; tone: string } | null;
  canManage: boolean;
  canEdit: boolean;
  hasScheduleTarget: boolean;
  busy?: boolean;
  locked?: boolean;
  onChange: (next: string) => void;
  onClose: () => void;
  onReopen: () => void;
};

export function TaskDeadlineControl({
  value,
  closed,
  hint,
  canManage,
  canEdit,
  hasScheduleTarget,
  busy = false,
  locked = false,
  onChange,
  onClose,
  onReopen,
}: TaskDeadlineControlProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"menu" | "calendar">("menu");
  const [position, setPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const interactive = canManage && hasScheduleTarget && !busy;

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    setView("menu");
    setPosition(null);
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  useEffect(() => {
    if (!interactive && open) close(false);
  }, [interactive, open, close]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      close(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, close]);

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = popover?.offsetWidth || 336;
    const height = popover?.offsetHeight || 240;
    const margin = 12;
    const left = Math.min(
      Math.max(margin, rect.right - width),
      Math.max(margin, window.innerWidth - width - margin),
    );
    const below = rect.bottom + 8;
    const above = rect.top - height - 8;
    const top =
      below + height <= window.innerHeight - margin || above < margin
        ? Math.min(
            below,
            Math.max(margin, window.innerHeight - height - margin),
          )
        : above;
    setPosition({ left, top });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, view, place]);

  const label = closed
    ? "提交已结束"
    : value
      ? `${deadlineDisplay(value)} 截止`
      : "不限期";
  const canEditDeadline = canEdit && !closed && !busy;
  const canCloseNow = canManage && hasScheduleTarget && !closed && !busy;
  const canReopenNow = canManage && hasScheduleTarget && closed && !busy;
  const hasAction = canEditDeadline || canCloseNow || canReopenNow;

  function trigger() {
    if (!open) {
      setView("menu");
      setOpen(true);
    } else {
      close(true);
    }
  }

  return (
    <div ref={rootRef} className="task-deadline-control">
      <button
        ref={triggerRef}
        type="button"
        className={`deadline-pill${open ? " active" : ""}${closed ? " closed" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        disabled={!interactive}
        title={
          !canManage
            ? "只有管理者可以调整提交时间"
            : !hasScheduleTarget
              ? "当前任务暂无可调整的提交"
              : locked
                ? "请先核对任务状态后再调整提交设置"
                : undefined
        }
        onClick={trigger}
      >
        <Icon name="calendar" size={14} />
        <span className="deadline-pill-text">{label}</span>
        {hint && !closed ? (
          <span className={`deadline-pill-hint tone-${hint.tone}`}>
            {hint.text}
          </span>
        ) : null}
        {canManage && hasScheduleTarget ? (
          <Icon name="chevron-down" size={12} />
        ) : null}
      </button>
      {open
        ? createPortal(
            <div
              ref={popoverRef}
              id={popoverId}
              className="calendar task-deadline-popover"
              role="dialog"
              aria-label="提交与截止时间"
              tabIndex={-1}
              style={
                position
                  ? { left: position.left, top: position.top }
                  : { visibility: "hidden" }
              }
            >
              {view === "menu" ? (
                <div className="deadline-menu">
                  <div className="deadline-menu-head">
                    <strong>提交与截止</strong>
                    <span className="muted small">
                      {closed
                        ? "提交已结束"
                        : value
                          ? `${deadlineDisplay(value)} 截止`
                          : "不限期"}
                    </span>
                  </div>
                  <div className="deadline-menu-actions">
                    {canEditDeadline ? (
                      <button type="button" onClick={() => setView("calendar")}>
                        <Icon name="calendar" size={15} />
                        {value ? "修改截止时间" : "设置截止时间"}
                      </button>
                    ) : null}
                    {canEditDeadline && value ? (
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() => {
                          close(false);
                          onChange("");
                        }}
                      >
                        <Icon name="clock" size={15} />
                        取消限期
                      </button>
                    ) : null}
                    {canCloseNow ? (
                      <button
                        type="button"
                        className="danger-text"
                        disabled={locked}
                        onClick={() => {
                          close(false);
                          onClose();
                        }}
                      >
                        <Icon name="lock" size={15} />
                        提前截止
                      </button>
                    ) : null}
                    {canReopenNow ? (
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() => {
                          close(false);
                          onReopen();
                        }}
                      >
                        <Icon name="refresh" size={15} />
                        重新开放提交
                      </button>
                    ) : null}
                    {locked ? (
                      <p className="muted small">
                        请先核对任务状态后再调整提交设置
                      </p>
                    ) : !hasAction ? (
                      <p className="muted small">当前没有可调整的提交操作</p>
                    ) : null}
                  </div>
                </div>
              ) : (
                <DeadlineCalendar
                  initial={value}
                  onCancel={() => setView("menu")}
                  onCommit={(next) => {
                    close(false);
                    onChange(next);
                  }}
                  onClear={
                    value
                      ? () => {
                          close(false);
                          onChange("");
                        }
                      : undefined
                  }
                  clearLabel="取消限期"
                />
              )}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

export default TaskDeadlineControl;
