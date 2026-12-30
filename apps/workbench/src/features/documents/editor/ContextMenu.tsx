import {
  useEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { Icon } from "@arg/ui";
import type { MenuItem, MenuTarget } from "./types";

type Props = {
  menu: MenuTarget;
  items: MenuItem[];
  style: CSSProperties;
  onRun: (item: MenuItem) => void;
  onClose: (focusBack?: boolean) => void;
};

export function ContextMenu({ menu, items, style, onRun, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    menuRef.current
      ?.querySelector<HTMLButtonElement>(".menu-item:not(:disabled)")
      ?.focus({ preventScroll: true });
  }, [menu]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!menuRef.current) return;
    const entries = [
      ...menuRef.current.querySelectorAll<HTMLButtonElement>(
        ".menu-item:not(:disabled)",
      ),
    ].filter((item) => item.offsetParent !== null);
    if (!entries.length) return;
    const index = entries.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    if (event.key === "ArrowDown") {
      event.preventDefault();
      entries[(index + 1 + entries.length) % entries.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      entries[(index - 1 + entries.length) % entries.length]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }
  }

  return (
    <div
      ref={menuRef}
      className="context-menu"
      role="menu"
      style={style}
      onKeyDown={onKeyDown}
    >
      {items.map((item, index) =>
        item.separator ? (
          <div key={index} className="menu-sep" role="separator"></div>
        ) : item.children ? (
          <div key={index} className="menu-submenu-wrap">
            <button
              className="menu-item has-submenu"
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              disabled={item.disabled}
              onClick={(event) => event.stopPropagation()}
            >
              {item.icon ? (
                <Icon name={item.icon} size={15} className="menu-icon" />
              ) : null}
              <span className="menu-text">{item.label}</span>
              <Icon name="chevron-right" size={13} className="menu-chevron" />
            </button>
            <div className="menu-submenu" role="menu">
              {item.children.map((child, childIndex) => (
                <button
                  key={childIndex}
                  className="menu-item"
                  type="button"
                  role="menuitem"
                  disabled={child.disabled}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRun(child);
                  }}
                >
                  {child.icon ? (
                    <Icon
                      name={child.icon}
                      size={15}
                      className="menu-icon"
                    />
                  ) : null}
                  <span className="menu-text">{child.label}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <button
            key={index}
            className={`menu-item${item.danger ? " danger" : ""}`}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={(event) => {
              event.stopPropagation();
              onRun(item);
            }}
          >
            {item.icon ? (
              <Icon name={item.icon} size={15} className="menu-icon" />
            ) : null}
            <span className="menu-text">{item.label}</span>
          </button>
        ),
      )}
    </div>
  );
}
