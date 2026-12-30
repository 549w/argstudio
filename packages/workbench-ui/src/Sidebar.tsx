import { useEffect, useRef, useState } from "react";
import { BrandMark, BrandWordmark, Icon, Avatar } from "@arg/ui";

export type SidebarPage =
  | "welcome"
  | "library"
  | "tasks"
  | "notifications"
  | "me";

export type SidebarUser = {
  displayName?: string | null;
  avatar?: string | null;
};

export type SidebarProps = {
  collapsed: boolean;
  active: SidebarPage | null;
  user: SidebarUser | null;
  tasksActive?: boolean;
  createDisabled?: boolean;
  busy?: boolean;
  onBrand: () => void;
  onNavigate: (page: SidebarPage) => void;
  onCreateDocument: () => void;
  onCreateTask: () => void;
  onProfile: () => void;
  onLogin: () => void;
};

const navItems: {
  page: SidebarPage;
  label: string;
  icon: string;
  aria: string;
}[] = [
  { page: "welcome", label: "概览", icon: "home", aria: "概览" },
  { page: "library", label: "我的文书", icon: "folder", aria: "我的文书" },
  { page: "tasks", label: "我的任务", icon: "layers", aria: "我的任务" },
  { page: "notifications", label: "通知", icon: "bell", aria: "通知" },
];

export function Sidebar({
  collapsed,
  active,
  user,
  tasksActive = false,
  createDisabled = false,
  busy = false,
  onBrand,
  onNavigate,
  onCreateDocument,
  onCreateTask,
  onProfile,
  onLogin,
}: SidebarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const fabRef = useRef<HTMLButtonElement>(null);

  function closeMenu() {
    setMenuOpen(false);
  }

  useEffect(() => {
    if (!menuOpen) return;
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (event.key === "Escape") {
        setMenuOpen(false);
        fabRef.current?.focus();
      }
    }
    function onPointer(event: PointerEvent) {
      if (
        wrapRef.current &&
        !wrapRef.current.contains(event.target as Node)
      )
        setMenuOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [menuOpen]);

  return (
    <aside className="sidebar" aria-label="全局导航">
      <div className="sidebar-head">
        <button
          type="button"
          className="brand brand-button"
          aria-label="ARG 首页"
          title="ARG · 法律论证工作台"
          onClick={onBrand}
        >
          {collapsed ? <BrandMark size={26} /> : <BrandWordmark />}
        </button>
      </div>
      <div
        ref={wrapRef}
        className={menuOpen ? "fab-wrap open" : "fab-wrap"}
        onBlur={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            closeMenu();
        }}
      >
        <button
          ref={fabRef}
          type="button"
          className={menuOpen ? "fab active" : "fab"}
          aria-label="新建"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="新建文书或任务"
          disabled={createDisabled}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <Icon name="plus" size={18} />
          <span className="side-label">新建</span>
        </button>
        {menuOpen ? (
          <div
            className="context-menu create-menu fab-menu"
            role="menu"
            aria-label="新建"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="create-menu-item"
              role="menuitem"
              onClick={() => {
                closeMenu();
                onCreateDocument();
              }}
            >
              <span className="create-menu-icon">
                <Icon name="file-text" size={17} />
              </span>
              <span className="create-menu-copy">
                <strong>新建文书</strong>
              </span>
              <Icon name="chevron-right" size={14} className="menu-chevron" />
            </button>
            <button
              type="button"
              className="create-menu-item"
              role="menuitem"
              onClick={() => {
                closeMenu();
                onCreateTask();
              }}
            >
              <span className="create-menu-icon">
                <Icon name="layers" size={17} />
              </span>
              <span className="create-menu-copy">
                <strong>新建任务</strong>
              </span>
              <Icon name="chevron-right" size={14} className="menu-chevron" />
            </button>
          </div>
        ) : null}
      </div>
      <nav className="side-nav" aria-label="主导航">
        {navItems.map((item) => {
          const isActive =
            item.page === "tasks" ? tasksActive : active === item.page;
          return (
            <button
              key={item.page}
              type="button"
              className={isActive ? "side-nav-item active" : "side-nav-item"}
              aria-current={isActive ? "page" : undefined}
              aria-label={item.aria}
              title={item.aria}
              onClick={() => onNavigate(item.page)}
            >
              <Icon name={item.icon} size={16} />
              <span className="side-label">{item.label}</span>
            </button>
          );
        })}
      </nav>
      <div className="sidebar-spacer" />
      <div className="sidebar-foot">
        {user ? (
          <button
            type="button"
            className="side-profile"
            aria-label={`我的 · ${user.displayName || "微信用户"}`}
            title={user.displayName || "微信用户"}
            onClick={onProfile}
          >
            <Avatar
              person={{ display: user.displayName ?? "", avatar: user.avatar }}
              size={28}
              className="side-avatar"
            />
            <span className="side-label side-profile-name">
              {user.displayName || "微信用户"}
            </span>
          </button>
        ) : (
          <button
            type="button"
            className="side-login"
            aria-label="微信登录"
            title="微信登录"
            disabled={busy}
            onClick={onLogin}
          >
            <Icon name="log-in" size={15} />
            <span className="side-label">微信登录</span>
          </button>
        )}
      </div>
    </aside>
  );
}
