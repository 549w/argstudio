import { useRef, useState, type ReactNode } from "react";
import { Icon, UserName } from "@arg/ui";
import type { ApiError, ApiResult } from "../../api";
import { ConnectedApps } from "./ConnectedApps";

export type ProfilePageProps = {
  token: string;
  identity: ApiResult<"currentUser">;
  busy: boolean;
  onUnauthorized: (failure: ApiError) => void;
  onRename: (name: string) => void;
  onLogout: () => void;
};

export function ProfilePage({
  token,
  identity,
  busy,
  onUnauthorized,
  onRename,
  onLogout,
}: ProfilePageProps): ReactNode {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [nameError, setNameError] = useState("");
  const nameRef = useRef<HTMLInputElement | null>(null);

  function submitName() {
    const next = (draft ?? "").trim();
    if (!next) {
      setNameError("请填写显示名称");
      nameRef.current?.focus();
      return;
    }
    setNameError("");
    onRename(next);
    setDraft(undefined);
  }

  return (
    <section className="panel stack profile-page">
      <header className="profile-head">
        <div className="profile-avatar">
          {identity.avatar ? (
            <img src={identity.avatar} alt="" className="profile-avatar-img" />
          ) : (
            <Icon name="user" size={28} />
          )}
        </div>
        {draft !== undefined ? (
          <form
            className="compact-actions profile-name-form"
            onSubmit={(event) => {
              event.preventDefault();
              submitName();
            }}
          >
            <input
              ref={nameRef}
              aria-label="昵称"
              aria-invalid={Boolean(nameError)}
              aria-describedby={nameError ? "profile-name-error" : undefined}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                if (nameError && event.target.value.trim()) setNameError("");
              }}
              maxLength={80}
            />
            <button type="submit" disabled={busy}>
              保存
            </button>
            <button
              type="button"
              className="quiet"
              onClick={() => {
                setDraft(undefined);
                setNameError("");
              }}
            >
              取消
            </button>
            {nameError ? (
              <span
                id="profile-name-error"
                className="field-error profile-name-error"
                role="alert"
              >
                {nameError}
              </span>
            ) : null}
          </form>
        ) : (
          <>
            <h1>
              <UserName>{identity.displayName}</UserName>
            </h1>
            <button
              type="button"
              className="quiet"
              onClick={() => {
                setDraft(identity.displayName);
                setNameError("");
              }}
            >
              修改昵称
            </button>
          </>
        )}
        <button
          type="button"
          className="quiet text-danger"
          disabled={busy}
          onClick={onLogout}
        >
          退出登录
        </button>
      </header>
      <ConnectedApps token={token} onUnauthorized={onUnauthorized} />
    </section>
  );
}
