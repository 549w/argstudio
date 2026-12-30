import {
  useEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { Icon } from "@arg/ui";
import type { RelationTypeChoice } from "../../../relationMenu";
import type { CanvasRelationMenuState } from "./types";

type Props = {
  menu: CanvasRelationMenuState;
  choices: RelationTypeChoice[];
  error: string;
  elementName: (id: string) => string;
  style: CSSProperties;
  onChoose: (code: string) => void;
  onClose: (focusBack?: boolean) => void;
};

export function RelationTypeMenu({
  menu,
  choices,
  error,
  elementName,
  style,
  onChoose,
  onClose,
}: Props) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLButtonElement>(
      ".relation-menu-item:not(:disabled)",
    );
    if (first) first.focus({ preventScroll: true });
    else menuRef.current?.focus({ preventScroll: true });
  }, [menu]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!menuRef.current) return;
    const items = [
      ...menuRef.current.querySelectorAll<HTMLButtonElement>(
        ".relation-menu-item:not(:disabled)",
      ),
    ];
    const index = items.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      items[(index + 1 + items.length) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      items[(index - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }
  }

  return (
    <div
      ref={menuRef}
      className="context-menu relation-type-menu"
      role="menu"
      tabIndex={-1}
      aria-label="选择关系类型"
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <div className="relation-menu-head">
        <div>
          <strong>选择关系类型</strong>
          <small>
            {menu.source === "connect"
              ? "在连线处创建关系"
              : "为所选对象创建关系"}
          </small>
        </div>
        <button
          type="button"
          className="icon-btn xs"
          aria-label="取消创建关系"
          title="取消 (Esc)"
          onClick={() => onClose(true)}
        >
          <Icon name="x" size={13} />
        </button>
      </div>
      <div className="relation-menu-operands" aria-label="操作数顺序">
        {menu.operands.map((id, index) => (
          <span key={id}>
            <i>{index + 1}</i>
            {elementName(id)}
          </span>
        ))}
      </div>
      <div className="relation-menu-items" role="group" aria-label="关系类型">
        {choices.map((choice) => (
          <button
            key={choice.code}
            type="button"
            className={`relation-menu-item${choice.error ? " invalid" : ""}`}
            role="menuitem"
            disabled={Boolean(choice.error)}
            aria-label={`${choice.code} · ${choice.name}，快捷键 ${choice.shortcut}${
              choice.error ? `，不可用：${choice.error}` : ""
            }`}
            title={choice.error || choice.description}
            onClick={() => onChoose(choice.code)}
          >
            <kbd className="relation-shortcut">{choice.shortcut}</kbd>
            <span className="relation-menu-main">
              <strong>
                {choice.code} · {choice.name}
              </strong>
              <small className={choice.error ? "error" : undefined}>
                {choice.error || choice.description}
              </small>
            </span>
            {!choice.error ? (
              <Icon
                name="corner-down-right"
                size={13}
                className="relation-menu-arrow"
              />
            ) : null}
          </button>
        ))}
      </div>
      {error ? (
        <p className="relation-menu-error" role="alert">
          {error}
        </p>
      ) : (
        <p className="relation-menu-hint">
          点击或按对应字母键创建 · Esc 取消
        </p>
      )}
    </div>
  );
}
