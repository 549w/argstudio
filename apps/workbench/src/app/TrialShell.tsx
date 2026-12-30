import type { ArgumentDocument } from "@arg/annotation-engine";
import { BrandWordmark, Icon } from "@arg/ui";
import { DocumentEditor } from "../features/documents/DocumentEditor";
import type { LocalEntry } from "../library";
import { Statusbar } from "./Statusbar";
import { Toast } from "./Toast";
import type { NoticeAction } from "./display";
import type { CopyNotationChoice } from "./notationChoices";

export function TrialShell({
  active,
  loggedIn,
  notations,
  saveStatus,
  notice,
  noticeAction,
  onCloseNotice,
  onLeave,
  onReset,
  onLogin,
  onEdit,
  onNotice,
  onUndoNotice,
  onEditing,
}: {
  active: LocalEntry;
  loggedIn: boolean;
  notations: CopyNotationChoice[];
  saveStatus: string;
  notice: string;
  noticeAction: NoticeAction | null;
  onCloseNotice: () => void;
  onLeave: () => void;
  onReset: () => void;
  onLogin: () => void;
  onEdit: (doc: ArgumentDocument, command?: string) => void;
  onNotice: (text: string) => void;
  onUndoNotice: (text: string) => void;
  onEditing: (key: string, value: boolean) => void;
}) {
  return (
    <div className="trial-shell">
      <header className="trial-bar">
        <span className="brand trial-brand">
          <button
            type="button"
            className="brand-button"
            aria-label="ARG 体验案例"
            onClick={onLeave}
          >
            <BrandWordmark />
          </button>
        </span>
        <nav className="breadcrumbs" aria-label="体验路径">
          <button type="button" className="crumb-link" onClick={onLeave}>
            {loggedIn ? "返回工作台" : "返回首页"}
          </button>
          <Icon name="chevron-right" size={13} className="crumb-sep" />
          <span className="crumb-current">{active.title}</span>
        </nav>
        <div className="trial-actions">
          <button type="button" className="quiet btn-sm" onClick={onReset}>
            重置体验
          </button>
          {!loggedIn ? (
            <button
              type="button"
              className="wechat-login btn-sm"
              onClick={onLogin}
            >
              微信登录
            </button>
          ) : null}
        </div>
      </header>
      <div className="sample-banner trial-banner" role="status">
        <Icon name="lock" size={15} />
        <div className="sample-banner-copy">
          <strong>体验模式 · {active.title}</strong>
          <span>体验模式 · 修改仅保留在当前会话，不会写入任何账号。</span>
        </div>
      </div>
      <div className="trial-editor">
        <DocumentEditor
          key={active.id}
          docKey={active.id}
          doc={active.document}
          title={active.title}
          locked
          disableExport
          notations={notations}
          onEdit={onEdit}
          onNotice={onNotice}
          onUndoNotice={onUndoNotice}
          onEditing={onEditing}
        />
      </div>
      <Statusbar saveStatus={saveStatus} />
      <Toast text={notice} action={noticeAction} onClose={onCloseNotice} />
    </div>
  );
}
