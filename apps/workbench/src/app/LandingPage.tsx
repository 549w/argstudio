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
        <button type="button" className="primary" onClick={onLogin}>
          微信登录
        </button>
      </header>
      <main className="landing-main">
        <section className="hero landing-hero">
          <div className="hero-copy">
            <span className="hero-label">ARGUMENT STUDIO</span>
            <h1>法律论证工作台</h1>
            <p>
              从裁判原文标出命题、构造关系，并以论证图检视说理结构。正式工作台需要微信扫码登录。
            </p>
          </div>
          <div className="hero-graph" aria-hidden="true">
            <span className="hg-one">P4</span>
            <span className="hg-two">P5</span>
            <span className="hg-three">J</span>
            <span className="hg-four">M</span>
            <span className="hg-five">P6</span>
            <i />
            <i />
            <i />
            <i />
          </div>
        </section>
        <section className="landing-actions">
          <button
            type="button"
            className="primary landing-login"
            onClick={onLogin}
          >
            <Icon name="log-in" size={17} />
            微信扫码登录
          </button>
          <button
            type="button"
            className="landing-try"
            onClick={onOpenTrial}
          >
            <Icon name="bookmark" size={17} />
            体验内置劳务合同纠纷案例
          </button>
        </section>
        <section className="landing-case">
          <h2>内置体验案例</h2>
          <p>
            劳务合同纠纷案 ·
            裁判理由含命题标注与嵌套论证关系。可在体验模式中编辑命题、建立与修改关系、操作论证图。
          </p>
          <button type="button" className="link-action" onClick={onOpenTrial}>
            打开体验案例
            <Icon name="arrow-right" size={14} />
          </button>
        </section>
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
      </main>
      <Statusbar saveStatus="" leading="ARG · Argument Studio" />
      <Toast text={notice} action={noticeAction} onClose={onCloseNotice} />
    </div>
  );
}
