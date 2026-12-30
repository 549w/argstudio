import { useState, type ReactNode } from "react";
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

  return (
    <section className="panel stack profile-page">
      <header className="profile-head">
        <div className="profile-avatar">
          {identity.avatar ? (
            <img
              src={identity.avatar}
              alt=""
              className="profile-avatar-img"
            />
          ) : (
            <Icon name="user" size={28} />
          )}
        </div>
        {draft !== undefined ? (
          <form
            className="compact-actions"
            onSubmit={(event) => {
              event.preventDefault();
              const next = draft.trim();
              if (!next) return;
              onRename(next);
              setDraft(undefined);
            }}
          >
            <input
              aria-label="昵称"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              maxLength={80}
              required
            />
            <button type="submit" disabled={busy || !draft.trim()}>
              保存
            </button>
            <button
              type="button"
              className="quiet"
              onClick={() => setDraft(undefined)}
            >
              取消
            </button>
          </form>
        ) : (
          <>
            <h1>
              <UserName>{identity.displayName}</UserName>
            </h1>
            <button
              type="button"
              className="quiet"
              onClick={() => setDraft(identity.displayName)}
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
