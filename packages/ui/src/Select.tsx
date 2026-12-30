import {
  Children,
  isValidElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

export type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

export type SelectProps = {
  value?: string | number;
  onChange?: (event: ChangeEvent<HTMLSelectElement>) => void;
  disabled?: boolean;
  className?: string;
  title?: string;
  id?: string;
  name?: string;
  required?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  children?: ReactNode;
};

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean")
    return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return textOf(node.props.children);
  return "";
}

function extractOptions(children: ReactNode): SelectOption[] {
  const options: SelectOption[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    if (child.type === "option") {
      const props = child.props as {
        value?: string | number;
        disabled?: boolean;
        children?: ReactNode;
      };
      const label = textOf(props.children);
      options.push({
        value: props.value !== undefined ? String(props.value) : label.trim(),
        label: label.trim() || String(props.value ?? ""),
        disabled: Boolean(props.disabled),
      });
    } else if (child.type === "optgroup") {
      options.push(
        ...extractOptions((child.props as { children?: ReactNode }).children),
      );
    }
  });
  return options;
}

// Unified select control: custom styled listbox with keyboard, focus,
// viewport-bound positioning and disabled-option handling. Replaces native
// option menus that break visual consistency.
export function Select({
  value,
  onChange,
  disabled = false,
  className,
  title,
  id,
  name,
  required,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  children,
}: SelectProps) {
  const options = useMemo(() => extractOptions(children), [children]);
  const currentValue = value === undefined ? "" : String(value);
  const selectedIndex = options.findIndex(
    (item) => item.value === currentValue,
  );
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(
    selectedIndex >= 0 ? selectedIndex : 0,
  );
  const [position, setPosition] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    width: number;
    maxHeight: number;
  }>({ left: 0, top: 0, width: 0, maxHeight: 240 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const typeaheadRef = useRef({ text: "", at: 0 });
  const listId = useId();
  const generatedId = useId();
  const baseId = id ?? generatedId;

  function openAtCurrent() {
    if (disabled || !options.length) return;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }

  function close() {
    setOpen(false);
  }

  function choose(index: number) {
    const option = options[index];
    if (!option || option.disabled) return;
    if (option.value !== currentValue) {
      onChange?.({
        target: { value: option.value },
      } as unknown as ChangeEvent<HTMLSelectElement>);
    }
    close();
  }

  function moveActive(delta: number) {
    if (!options.length) return;
    let next = activeIndex;
    for (let step = 0; step < options.length; step++) {
      next = (next + delta + options.length) % options.length;
      if (!options[next]?.disabled) break;
    }
    setActiveIndex(next);
  }

  function updatePosition() {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth || 1024;
    const viewportH = window.innerHeight || 768;
    const margin = 8;
    const rowHeight = 32;
    const estimated = Math.min(280, options.length * rowHeight + 8);
    const belowSpace = viewportH - rect.bottom - margin;
    const aboveSpace = rect.top - margin;
    const openAbove = belowSpace < estimated && aboveSpace > belowSpace;
    const width = Math.min(
      Math.max(rect.width, 120),
      Math.max(120, viewportW - margin * 2),
    );
    const left = Math.min(
      Math.max(margin, rect.left),
      Math.max(margin, viewportW - width - margin),
    );
    setPosition(
      openAbove
        ? {
            left,
            bottom: viewportH - rect.top + 4,
            width,
            maxHeight: Math.max(120, Math.min(280, aboveSpace - 4)),
          }
        : {
            left,
            top: rect.bottom + 4,
            width,
            maxHeight: Math.max(120, Math.min(280, belowSpace - 4)),
          },
    );
  }

  useEffect(() => {
    if (!open) return;
    updatePosition();
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        triggerRef.current?.contains(target) ||
        listRef.current?.contains(target)
      )
        return;
      close();
    }
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
        triggerRef.current?.focus({ preventScroll: true });
      }
    }
    function onScroll() {
      updatePosition();
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("scroll", onScroll, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, options.length]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const active = listRef.current.querySelector<HTMLElement>(
      `[data-index="${activeIndex}"]`,
    );
    active?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex]);

  useEffect(() => {
    if (selectedIndex >= 0) setActiveIndex(selectedIndex);
  }, [selectedIndex]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (!open) {
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Enter" ||
        event.key === " "
      ) {
        event.preventDefault();
        openAtCurrent();
      }
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        moveActive(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        moveActive(-1);
        break;
      case "Home":
        event.preventDefault();
        setActiveIndex(0);
        break;
      case "End":
        event.preventDefault();
        setActiveIndex(options.length - 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        choose(activeIndex);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close();
        break;
      case "Tab":
        close();
        break;
      default:
        if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
          const now = Date.now();
          const previous = typeaheadRef.current;
          typeaheadRef.current = {
            text: (now - previous.at < 600 ? previous.text : "") + event.key,
            at: now,
          };
          const query = typeaheadRef.current.text.toLocaleLowerCase();
          const start = activeIndex;
          for (let offset = 0; offset < options.length; offset++) {
            const index = (start + offset) % options.length;
            const option = options[index];
            if (
              option &&
              !option.disabled &&
              option.label.toLocaleLowerCase().startsWith(query)
            ) {
              setActiveIndex(index);
              break;
            }
          }
        }
    }
  }

  return (
    <span
      className={["arg-select", disabled ? "is-disabled" : "", className ?? ""]
        .filter(Boolean)
        .join(" ")}
    >
      <button
        ref={triggerRef}
        id={baseId}
        name={name}
        data-value={currentValue}
        type="button"
        className="arg-select-trigger"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-activedescendant={
          open ? `${listId}-option-${activeIndex}` : undefined
        }
        aria-disabled={disabled || undefined}
        aria-required={required || undefined}
        title={title}
        disabled={disabled}
        onClick={() => (open ? close() : openAtCurrent())}
        onKeyDown={onKeyDown}
      >
        <span className="arg-select-value">{selected?.label ?? ""}</span>
        <svg
          className="arg-select-caret"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open ? (
        <ul
          ref={listRef}
          id={listId}
          className="arg-select-menu"
          role="listbox"
          aria-label={ariaLabel}
          style={{
            left: position.left,
            ...(position.top !== undefined
              ? { top: position.top }
              : { bottom: position.bottom }),
            width: position.width,
            maxHeight: position.maxHeight,
          }}
        >
          {options.map((option, index) => (
            <li
              key={`${option.value}:${index}`}
              id={`${listId}-option-${index}`}
              data-index={index}
              role="option"
              aria-selected={option.value === currentValue}
              aria-disabled={option.disabled || undefined}
              className={[
                "arg-select-option",
                option.value === currentValue ? "selected" : "",
                index === activeIndex ? "active" : "",
                option.disabled ? "disabled" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onMouseEnter={() => {
                if (!option.disabled) setActiveIndex(index);
              }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              {option.label}
            </li>
          ))}
        </ul>
      ) : null}
    </span>
  );
}

export default Select;
