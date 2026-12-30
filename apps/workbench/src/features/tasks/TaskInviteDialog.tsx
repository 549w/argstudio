import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon, Modal } from "@arg/ui";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
import type { TaskProgressItem } from "../../taskDisplay";
import { MemberPicker } from "./MemberPicker";
import { documentStatusBrief } from "./taskUi";
import type { RosterPerson } from "./TaskAssignDialog";
import "../../styles/components/TaskInviteDialog.css";

type ShareCode = ApiResult<"taskShareCode">;

type TaskInviteDialogProps = {
  token: string;
  task: { id: string; title: string; creatorId?: string };
  items: TaskProgressItem[];
  roster: RosterPerson[];
  onClose: () => void;
  onUnauthorized: (failure: ApiError) => void;
  onChanged?: () => void;
  onReadInvitations?: () => void;
};

function shareErrorMessage(failure: unknown, open: boolean) {
  if (failure instanceof ApiError && failure.status === 503) {
    return open
      ? "暂时无法生成邀请链接，请稍后重试"
      : "小程序分享码暂不可用，请稍后重试";
  }
  if (failure instanceof ApiError && failure.status === 409) {
    return "任务当前已结束或已关闭，无法继续生成分享邀请";
  }
  if (failure instanceof ApiError && failure.status === 403) {
    return "当前账号已无权管理这个任务的邀请";
  }
  return failure instanceof Error ? failure.message : "无法生成分享码";
}

export function TaskInviteDialog({
  token,
  task,
  items,
  roster,
  onClose,
  onUnauthorized,
  onChanged,
  onReadInvitations,
}: TaskInviteDialogProps) {
  const [share, setShare] = useState<ShareCode | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [copyFailed, setCopyFailed] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [restricted, setRestricted] = useState(false);
  const [pickedItems, setPickedItems] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    "stop" | "rotate" | null
  >(null);
  const [menuBusy, setMenuBusy] = useState(false);
  const [menuMessage, setMenuMessage] = useState("");
  const requestRef = useRef(0);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const readInvitationsRef = useRef(onReadInvitations);
  readInvitationsRef.current = onReadInvitations;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const shareRef = useRef(share);
  shareRef.current = share;
  const menuRef = useRef<HTMLDivElement>(null);
  const invitingRef = useRef(false);
  invitingRef.current = inviting;

  const loadShare = useCallback(
    async (open = false) => {
      const requestId = ++requestRef.current;
      setLoading(true);
      setError("");
      try {
        const result = await workbenchApi(tokenRef.current).taskShareCode(
          task.id,
          { open },
        );
        if (requestId !== requestRef.current) return null;
        const next = { ...result };
        if (!next.qrImage && shareRef.current?.qrImage) {
          next.qrImage = shareRef.current.qrImage;
        }
        setShare(next);
        return next;
      } catch (failure) {
        if (requestId !== requestRef.current) return null;
        if (failure instanceof ApiError && failure.status === 401) {
          unauthorizedRef.current(failure);
          return null;
        }
        setError(shareErrorMessage(failure, open));
        return null;
      } finally {
        if (requestId === requestRef.current) setLoading(false);
      }
    },
    [task.id],
  );

  useEffect(() => {
    let cancelled = false;
    setShare(null);
    setError("");
    setMessage("");
    setRecentOpen(false);
    setPicked([]);
    setPickedItems([]);
    setRestricted(false);
    setMenuOpen(false);
    setConfirmAction(null);
    setMenuMessage("");
    const requestId = ++requestRef.current;
    setLoading(true);
    void workbenchApi(token)
      .taskShareCode(task.id, {})
      .then((result) => {
        if (cancelled || requestId !== requestRef.current) return;
        setShare(result);
      })
      .catch((failure) => {
        if (cancelled || requestId !== requestRef.current) return;
        if (failure instanceof ApiError && failure.status === 401) {
          unauthorizedRef.current(failure);
          return;
        }
        setError(shareErrorMessage(failure, false));
      })
      .finally(() => {
        if (!cancelled && requestId === requestRef.current) setLoading(false);
      });
    return () => {
      cancelled = true;
      requestRef.current += 1;
    };
  }, [token, task.id]);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!menuRef.current?.contains(event.target as Node | null)) {
        setMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  const excludedActors = useMemo(
    () => roster.map((person) => person.actor),
    [roster],
  );

  const selectableItems = useMemo(() => items.slice(0, 100), [items]);

  async function copyLink() {
    let link = share?.link ?? null;
    if (!link && !loading) {
      const result = await loadShare(true);
      link = result?.link ?? null;
      if (result && !result.link) {
        setError("暂时无法生成邀请链接，请稍后重试");
      }
    }
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopyFailed(false);
      setMessage("已复制邀请链接");
    } catch {
      setCopyFailed(true);
      setMessage("无法自动复制，请手动复制链接");
    }
  }

  function toggleItem(id: string) {
    setPickedItems((current) =>
      current.includes(id)
        ? current.filter((entry) => entry !== id)
        : current.length >= 100
          ? current
          : [...current, id],
    );
  }

  async function sendInvites() {
    if (invitingRef.current || !picked.length) return;
    invitingRef.current = true;
    setInviting(true);
    setError("");
    setMessage("");
    const api = workbenchApi(token);
    const actorChunks: string[][] = [];
    for (let index = 0; index < picked.length; index += 100) {
      actorChunks.push(picked.slice(index, index + 100));
    }
    try {
      for (const actors of actorChunks) {
        await api.allocateInvitations(task.id, {
          ...(pickedItems.length ? { items: pickedItems } : {}),
          targets: actors.map((actor) => ({
            actor,
            duty: "annotator" as const,
            ...(restricted ? { restricted: true } : {}),
          })),
        });
      }
      const count = picked.length;
      setPicked([]);
      setPickedItems([]);
      setMessage(
        `已向 ${count} 位成员发送邀请。请继续通过微信扫码或复制邀请链接转发给好友或群聊；对方打开后可加入任务。`,
      );
      readInvitationsRef.current?.();
      changedRef.current?.();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current(failure);
      } else if (failure instanceof ApiError && failure.status === 409) {
        setError("任务当前已结束或已关闭，无法继续发送邀请");
      } else if (failure instanceof ApiError && failure.status === 403) {
        setError("当前账号已无权管理这个任务的邀请");
      } else {
        setError(
          failure instanceof Error ? failure.message : "邀请发送失败，请重试",
        );
      }
    } finally {
      invitingRef.current = false;
      setInviting(false);
    }
  }

  async function runMenuAction(action: "stop" | "rotate") {
    if (menuBusy) return;
    setMenuBusy(true);
    setMenuMessage("");
    setError("");
    const api = workbenchApi(token);
    try {
      if (action === "stop") {
        await api.stopTaskShare(task.id);
        setMenuMessage("已停止当前分享，原分享码和链接将不再生效。");
      } else {
        await api.changeOpenInvitation(task.id, { rotate: true });
        setMenuMessage("已重新生成邀请，旧分享码和链接将不再生效。");
      }
      setConfirmAction(null);
      setMenuOpen(false);
      await loadShare(false);
      changedRef.current?.();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current(failure);
      } else if (failure instanceof ApiError && failure.status === 403) {
        setMenuMessage("当前账号已无权管理这个任务的邀请");
      } else if (failure instanceof ApiError && failure.status === 409) {
        setMenuMessage("任务当前已结束或已关闭，无法调整分享");
      } else {
        setMenuMessage(
          failure instanceof Error ? failure.message : "操作未能完成，请重试",
        );
      }
    } finally {
      setMenuBusy(false);
    }
  }

  function closeDialog() {
    if (inviting || menuBusy) return;
    onClose();
  }

  return (
    <Modal
      className="team-dialog task-invite-dialog"
      label="邀请成员"
      onClose={closeDialog}
    >
      <header className="invite-head">
        <h2>邀请成员</h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭"
          title="关闭"
          disabled={inviting || menuBusy}
          onClick={closeDialog}
        >
          <Icon name="x" size={16} />
        </button>
      </header>
      <p className="invite-task-title">{task.title}</p>

      <section className="invite-share" aria-label="微信分享邀请">
        {loading ? (
          <p className="muted small invite-loading">正在生成分享码…</p>
        ) : share?.qrImage ? (
          <div className="invite-qr">
            <img
              src={share.qrImage}
              alt="ARG 小程序分享码"
              width={168}
              height={168}
            />
            <p className="invite-hint">微信扫码，转发给好友或群聊</p>
          </div>
        ) : share?.link ? (
          <div className="invite-qr invite-link-only">
            <span className="invite-link-icon" aria-hidden="true">
              <Icon name="link" size={22} />
            </span>
            <p className="invite-hint">
              小程序分享码暂不可用，可复制邀请链接发送给好友。
            </p>
          </div>
        ) : error ? (
          <div className="invite-qr invite-link-only">
            <span className="invite-link-icon" aria-hidden="true">
              <Icon name="qr-code" size={22} />
            </span>
            <p className="invite-hint">暂时无法获取分享码，请稍后重试。</p>
          </div>
        ) : (
          <div className="invite-qr invite-link-only">
            <span className="invite-link-icon" aria-hidden="true">
              <Icon name="qr-code" size={22} />
            </span>
            <p className="invite-hint">当前任务暂未生成可分享的二维码。</p>
          </div>
        )}
        <div className="invite-share-actions">
          <button
            type="button"
            className="invite-copy"
            disabled={loading || inviting}
            onClick={() => void copyLink()}
          >
            <Icon name="copy" size={14} />
            复制邀请链接
          </button>
          {error || (!loading && !share) ? (
            <button
              type="button"
              className="quiet btn-sm"
              disabled={loading}
              onClick={() => void loadShare(false)}
            >
              重试
            </button>
          ) : null}
        </div>
        {error ? (
          <p className="form-error invite-error" role="status">
            {error}
          </p>
        ) : null}
        {copyFailed && share?.link ? (
          <p className="share-link-text" role="status">
            <input
              readOnly
              value={share.link}
              aria-label="邀请链接"
              onFocus={(event) => event.currentTarget.select()}
            />
          </p>
        ) : null}
      </section>

      <div className="invite-divider" aria-hidden="true"></div>

      <button
        type="button"
        className="invite-recent-toggle"
        aria-expanded={recentOpen}
        onClick={() => setRecentOpen((current) => !current)}
      >
        <span>邀请最近合作的人</span>
        <Icon
          name={recentOpen ? "chevron-down" : "chevron-right"}
          size={15}
        />
      </button>

      {recentOpen ? (
        <section className="invite-recent" aria-label="邀请最近合作的人">
          <MemberPicker
            token={token}
            value={picked}
            onChange={setPicked}
            exclude={excludedActors}
            onUnauthorized={onUnauthorized}
          />
          <details className="invite-details">
            <summary>分享限制与分派范围</summary>
            <label className="check invite-restricted">
              <input
                type="checkbox"
                checked={restricted}
                onChange={(event) => setRestricted(event.target.checked)}
              />
              仅通过微信私密卡片加入
            </label>
            <p className="muted small">
              可随邀请分派文书（最多 100 份）；不选择时按任务级邀请，加入后再分配文书。
            </p>
            {selectableItems.length ? (
              <div className="invite-item-list">
                {selectableItems.map((item, index) => {
                  const brief = documentStatusBrief(item, false);
                  const meta = item.metadata ?? {};
                  const title =
                    typeof meta.title === "string" && meta.title.trim()
                      ? meta.title.trim()
                      : typeof meta.cause === "string" && meta.cause.trim()
                        ? meta.cause.trim()
                        : item.kind || `文书 ${index + 1}`;
                  return (
                    <label key={item.id} className="check invite-item">
                      <input
                        type="checkbox"
                        checked={pickedItems.includes(item.id)}
                        disabled={inviting}
                        onChange={() => toggleItem(item.id)}
                      />
                      <span>{title}</span>
                      <small className="muted">{brief.text}</small>
                    </label>
                  );
                })}
              </div>
            ) : (
              <p className="muted small">
                暂未添加文书，加入后按任务级邀请处理。
              </p>
            )}
          </details>
          <div className="invite-send-row">
            <span className="muted small">
              {picked.length ? `已选 ${picked.length} 位` : "选择要邀请的人"}
            </span>
            <button
              type="button"
              className="primary"
              disabled={!picked.length || inviting}
              onClick={() => void sendInvites()}
            >
              {inviting
                ? "正在发送…"
                : `发送邀请${picked.length ? `（${picked.length}）` : ""}`}
            </button>
          </div>
        </section>
      ) : null}

      {message ? (
        <div className="invite-success" role="status">
          <Icon name="check-circle" size={16} />
          <p>{message}</p>
        </div>
      ) : null}

      <footer className="invite-footer">
        <div className="invite-menu" ref={menuRef}>
          <button
            type="button"
            className="icon-btn invite-menu-trigger"
            aria-label="分享设置"
            title="分享设置"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            disabled={inviting || menuBusy}
            onClick={() => {
              setMenuOpen((current) => !current);
              setConfirmAction(null);
              setMenuMessage("");
            }}
          >
            <Icon name="more-horizontal" size={16} />
          </button>
          {menuOpen ? (
            <div className="invite-menu-list" role="menu" aria-label="分享设置">
              {confirmAction ? (
                <div className="invite-menu-confirm">
                  <p>
                    {confirmAction === "stop"
                      ? "停止后，当前分享码和邀请链接将立即失效。"
                      : "重新生成后，旧分享码和邀请链接将立即失效。"}
                  </p>
                  <div className="compact-actions">
                    <button
                      type="button"
                      className="quiet btn-sm"
                      disabled={menuBusy}
                      onClick={() => setConfirmAction(null)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="primary btn-sm"
                      disabled={menuBusy}
                      onClick={() => void runMenuAction(confirmAction)}
                    >
                      {menuBusy ? "处理中…" : "确认"}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setConfirmAction("rotate")}
                  >
                    重新生成邀请
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="danger-text"
                    onClick={() => setConfirmAction("stop")}
                  >
                    停止当前分享
                  </button>
                </>
              )}
              {menuMessage ? (
                <p className="muted small invite-menu-message" role="status">
                  {menuMessage}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          disabled={inviting || menuBusy}
          onClick={closeDialog}
        >
          完成
        </button>
      </footer>
    </Modal>
  );
}

export default TaskInviteDialog;
