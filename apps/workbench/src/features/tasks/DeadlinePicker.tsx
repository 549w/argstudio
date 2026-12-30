import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Select, Icon } from "@arg/ui";
import { isoFromLocalInput } from "./taskUi";
import "../../styles/components/DeadlinePicker.css";

type DeadlinePickerProps = {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
};

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function dateKey(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function localKey(date: Date) {
  return `${dateKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isValidLocal(local: string) {
  return isoFromLocalInput(local) !== null;
}

function validationMessage(local: string, now: number) {
  if (!isValidLocal(local)) return "请选择有效的截止时间";
  const iso = isoFromLocalInput(local);
  if (!iso || new Date(iso).getTime() <= now) return "截止时间需晚于当前时间";
  return "";
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

export function DeadlinePicker({
  value,
  onChange,
  disabled = false,
}: DeadlinePickerProps) {
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(
    () => new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  );
  const [draft, setDraft] = useState("");
  const [position, setPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const [focusDate, setFocusDate] = useState<string | null>(null);
  const rootRef = useRef<HTMLFieldSetElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const openRef = useRef(open);
  openRef.current = open;

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    setPosition(null);
    setFocusDate(null);
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  function openCalendar() {
    if (disabled) return;
    const now = new Date();
    const initial = value || localKey(new Date(now.getTime()));
    setDraft(initial);
    if (value && isValidLocal(value)) {
      const parsed = new Date(value);
      setViewMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
      setFocusDate(value.slice(0, 10));
    } else {
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      setViewMonth(new Date(today.getFullYear(), today.getMonth(), 1));
      setFocusDate(dateKey(today));
    }
    setOpen(true);
  }

  useEffect(() => {
    if (disabled && open) close(false);
  }, [disabled, open, close]);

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
    const height = popover?.offsetHeight || 400;
    const margin = 12;
    const left = Math.min(
      Math.max(margin, rect.left),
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
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const target = focusDate
      ? popoverRef.current?.querySelector<HTMLButtonElement>(
          `button[data-date="${focusDate}"]:not(:disabled)`,
        )
      : null;
    target?.focus({ preventScroll: true });
  }, [open, focusDate]);

  const now = Date.now();
  const today = new Date();
  const todayKey = dateKey(today);
  const year = viewMonth.getFullYear();
  const month = viewMonth.getMonth();
  const selectedDateKey = isValidLocal(draft) ? draft.slice(0, 10) : "";
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const dayCount = new Date(year, month + 1, 0).getDate();
  const cells: Array<Date | null> = [];
  for (let index = 0; index < offset; index += 1) cells.push(null);
  for (let day = 1; day <= dayCount; day += 1) {
    cells.push(new Date(year, month, day));
  }
  const error = validationMessage(draft, now);
  const canSubmit = !error;

  function moveMonth(delta: number) {
    setViewMonth(new Date(year, month + delta, 1));
  }

  function chooseDay(date: Date) {
    const key = dateKey(date);
    if (key < todayKey) return;
    const time = isValidLocal(draft) ? draft.slice(11) : "23:59";
    setDraft(`${key}T${time}`);
    setFocusDate(key);
  }

  function chooseQuick(days: number) {
    const next = new Date();
    next.setDate(next.getDate() + days);
    const date = new Date(next.getFullYear(), next.getMonth(), next.getDate());
    const time = isValidLocal(draft) ? draft.slice(11) : "23:59";
    setDraft(`${dateKey(date)}T${time}`);
    setViewMonth(new Date(date.getFullYear(), date.getMonth(), 1));
    setFocusDate(dateKey(date));
  }

  function setTime(part: "hour" | "minute", next: string) {
    const date = selectedDateKey || todayKey;
    const base = isValidLocal(draft) ? draft : `${date}T23:59`;
    setDraft(
      part === "hour"
        ? `${base.slice(0, 11)}${next}:${base.slice(14)}`
        : `${base.slice(0, 14)}${next}`,
    );
  }

  function onDayKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
    date: Date,
  ) {
    let delta: number | null = null;
    if (event.key === "ArrowLeft") delta = -1;
    else if (event.key === "ArrowRight") delta = 1;
    else if (event.key === "ArrowUp") delta = -7;
    else if (event.key === "ArrowDown") delta = 7;
    else if (event.key === "PageUp") {
      event.preventDefault();
      moveMonth(-1);
      return;
    } else if (event.key === "PageDown") {
      event.preventDefault();
      moveMonth(1);
      return;
    }
    if (delta === null) return;
    event.preventDefault();
    const target = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate() + delta,
    );
    const key = dateKey(target);
    if (key < todayKey) return;
    setViewMonth(new Date(target.getFullYear(), target.getMonth(), 1));
    setFocusDate(key);
  }

  function confirm() {
    if (!canSubmit) return;
    if (draft !== value) changeRef.current(draft);
    close(true);
  }

  function clear() {
    if (value !== "") changeRef.current("");
    close(true);
  }

  const display =
    value && isValidLocal(value) ? value.replace("T", " ") : value;

  return (
    <fieldset
      ref={rootRef}
      className="deadline-picker"
      disabled={disabled}
      aria-busy={disabled || undefined}
    >
      <legend>截止时间</legend>
      <div className="options">
        <button
          ref={triggerRef}
          type="button"
          className={`deadline-trigger${value ? " active" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          onClick={() => (open ? close(true) : openCalendar())}
        >
          <Icon name="calendar" size={14} />
          <span className="deadline-value">{display || "不限期"}</span>
        </button>
        {value ? (
          <button
            type="button"
            className="quiet deadline-clear-inline"
            onClick={() => changeRef.current("")}
            disabled={disabled}
          >
            清除
          </button>
        ) : null}
      </div>
      {open
        ? createPortal(
            <div
              ref={popoverRef}
              id={popoverId}
              className="calendar"
              role="dialog"
              aria-label="选择截止时间"
              tabIndex={-1}
              style={
                position
                  ? { left: position.left, top: position.top }
                  : { visibility: "hidden" }
              }
            >
              <div className="calendar-head">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="上个月"
                  onClick={() => moveMonth(-1)}
                >
                  <Icon name="chevron-left" size={16} />
                </button>
                <strong>
                  {year} 年 {month + 1} 月
                </strong>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="下个月"
                  onClick={() => moveMonth(1)}
                >
                  <Icon name="chevron-right" size={16} />
                </button>
              </div>
              <div className="calendar-quick">
                <button type="button" onClick={() => chooseQuick(0)}>
                  今天
                </button>
                <button type="button" onClick={() => chooseQuick(1)}>
                  明天
                </button>
                <button type="button" onClick={() => chooseQuick(7)}>
                  下周
                </button>
              </div>
              <div
                className="grid"
                role="grid"
                aria-label={`${year} 年 ${month + 1} 月`}
              >
                {WEEKDAYS.map((name) => (
                  <small key={name} aria-hidden="true">
                    {name}
                  </small>
                ))}
                {cells.map((day, index) => {
                  if (!day) return <span key={`blank-${index}`}></span>;
                  const key = dateKey(day);
                  const selected = key === selectedDateKey;
                  const isToday = key === todayKey;
                  const past = key < todayKey;
                  return (
                    <button
                      key={key}
                      type="button"
                      data-date={key}
                      className={`${selected ? "active" : ""}${isToday ? " today" : ""}`}
                      aria-pressed={selected}
                      aria-label={key}
                      aria-current={isToday ? "date" : undefined}
                      disabled={past}
                      onClick={() => chooseDay(day)}
                      onKeyDown={(event) => onDayKeyDown(event, day)}
                    >
                      {day.getDate()}
                    </button>
                  );
                })}
              </div>
              <div className="calendar-time">
                <span className="calendar-time-label">
                  <Icon name="clock" size={14} />
                  时间
                </span>
                <Select
                  aria-label="截止小时"
                  value={isValidLocal(draft) ? draft.slice(11, 13) : "23"}
                  onChange={(event) => setTime("hour", event.target.value)}
                >
                  {Array.from({ length: 24 }, (_, hour) => (
                    <option key={hour} value={pad(hour)}>
                      {pad(hour)}
                    </option>
                  ))}
                </Select>
                <span>:</span>
                <Select
                  aria-label="截止分钟"
                  value={isValidLocal(draft) ? draft.slice(14) : "59"}
                  onChange={(event) => setTime("minute", event.target.value)}
                >
                  {Array.from({ length: 60 }, (_, minute) => (
                    <option key={minute} value={pad(minute)}>
                      {pad(minute)}
                    </option>
                  ))}
                </Select>
              </div>
              {error ? (
                <p className="form-error" role="alert">
                  {error}
                </p>
              ) : null}
              <div className="calendar-actions">
                <button type="button" className="quiet" onClick={clear}>
                  不限期
                </button>
                <span className="calendar-spacer"></span>
                <button type="button" onClick={() => close(true)}>
                  取消
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!canSubmit}
                  onClick={confirm}
                >
                  完成
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
      {value && isValidLocal(value) ? null : value ? (
        <span className="deadline-invalid-hint">时间需重新选择</span>
      ) : null}
    </fieldset>
  );
}

export default DeadlinePicker;
