import { Select, Icon, Modal } from "@arg/ui";
import { demoEnabled, type ApiResult } from "../api";
import { DeviceLogin } from "../features/settings/DeviceLogin";

export function LoginDialog({
  desktop,
  busy,
  demoIdentity,
  onDemoIdentityChange,
  onStartDemo,
  onDeviceSession,
  onCancel,
}: {
  desktop: boolean;
  busy: boolean;
  demoIdentity: string;
  onDemoIdentityChange: (value: string) => void;
  onStartDemo: () => void;
  onDeviceSession: (
    session: Pick<ApiResult<"wechatLogin">, "id" | "token">,
  ) => Promise<boolean>;
  onCancel: () => void;
}) {
  return (
    <Modal
      className="stack login-sheet"
      label="微信登录"
      onClose={() => {
        if (!busy) onCancel();
      }}
      closeOnBackdrop
    >
      <DeviceLogin
        client={desktop ? "electron" : "web"}
        busy={busy}
        connect={onDeviceSession}
      />
      {demoEnabled ? (
        <p className="muted small">
          开发环境可使用隔离的测试身份进行本地联调，不代表真实微信登录。
        </p>
      ) : null}
      {demoEnabled ? (
        <details className="dev-login">
          <summary>本地联调测试身份（仅开发环境）</summary>
          <label>
            测试身份
            <Select
              value={demoIdentity}
              onChange={(event) => onDemoIdentityChange(event.target.value)}
            >
              <option value="demo-student">学生（联调身份）</option>
              <option value="other">另一参与者</option>
              <option value="reviewer">裁定者</option>
              <option value="teacher">教师</option>
            </Select>
          </label>
          <button type="button" disabled={busy} onClick={onStartDemo}>
            使用测试身份
          </button>
        </details>
      ) : null}
      <div className="dialog-actions">
        <button
          type="button"
          className="icon-btn login-close"
          aria-label="取消"
          onClick={onCancel}
        >
          <Icon name="x" size={18} />
        </button>
      </div>
    </Modal>
  );
}
