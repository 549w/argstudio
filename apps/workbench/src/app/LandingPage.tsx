import { BrandWordmark, Icon } from "@arg/ui";
import { Statusbar } from "./Statusbar";
import { Toast } from "./Toast";
import type { NoticeAction } from "./display";

export function LandingPage({
  restoreFailed,
  notice,
  noticeAction,
  onCloseNotice,
  onLogin,
  onOpenTrial,
  onRetryRestore,
}: {
  restoreFailed: boolean;
  notice: string;
  noticeAction: NoticeAction | null;
  onCloseNotice: () => void;
  onLogin: () => void;
  onOpenTrial: () => void;
  onRetryRestore: () => void;
}) {
  return (
    <div className="landing-shell">
      <header className="landing-top">
        <div className="brand landing-brand">
          <BrandWordmark />
        </div>
        <button type="button" className="wechat-login" onClick={onLogin}>
          微信登录
        </button>
      </header>
      <main className="landing-main">
        <div className="landing-panel">
          <span className="landing-kicker">Argument Studio</span>
          <h1>法律论证工作台</h1>
          <div className="landing-actions">
            <button
              type="button"
              className="wechat-login landing-login"
              onClick={onLogin}
            >
              <Icon name="log-in" size={17} />
              微信扫码登录
            </button>
            <button type="button" className="landing-try" onClick={onOpenTrial}>
              <Icon name="bookmark" size={17} />
              体验内置劳务合同纠纷案例
            </button>
          </div>
          {restoreFailed ? (
            <p className="muted landing-retry">
              无法连接服务，请检查网络后重试。
              <button
                type="button"
                className="quiet btn-sm"
                onClick={onRetryRestore}
              >
                重试连接
              </button>
            </p>
          ) : null}
        </div>
      </main>
      <Statusbar saveStatus="" leading="ARG · Argument Studio" />
      <Toast text={notice} action={noticeAction} onClose={onCloseNotice} />
    </div>
  );
}
