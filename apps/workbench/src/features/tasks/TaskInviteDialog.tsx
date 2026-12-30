import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon, Modal } from "@arg/ui";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
import type { TaskProgressItem } from "../../taskDisplay";
import { MemberPicker } from "./MemberPicker";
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

function shareErrorMessage(failure: unknown) {
  if (failure instanceof ApiError && failure.status === 503) {
    return "小程序分享码暂不可用，请稍后重试";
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
  roster,
  onClose,
  onUnauthorized,
  onChanged,
  onReadInvitations,
}: TaskInviteDialogProps) {
  const [share, setShare] = useState<ShareCode | null>(null);
  const [loading, setLoading] = useState(true);
  const [shareError, setShareError] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [message, setMessage] = useState("");
  const [copyFailed, setCopyFailed] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);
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
  const invitingRef = useRef(false);
  invitingRef.current = inviting;

  const loadShare = useCallback(
    async (open = false) => {
      const requestId = ++requestRef.current;
      setLoading(true);
      setShareError("");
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
        setShareError(shareErrorMessage(failure));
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
    setShareError("");
    setInviteError("");
    setMessage("");
    setPicked([]);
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
        setShareError(shareErrorMessage(failure));
      })
      .finally(() => {
        if (!cancelled && requestId === requestRef.current) setLoading(false);
      });
    return () => {
      cancelled = true;
      requestRef.current += 1;
    };
  }, [token, task.id]);

  const excludedActors = useMemo(
    () => roster.map((person) => person.actor),
    [roster],
  );

  async function copyLink() {
    let link = share?.link ?? null;
    if (!link && !loading) {
      const result = await loadShare(true);
      link = result?.link ?? null;
      if (result && !result.link) {
        setShareError("暂时无法生成邀请链接，请稍后重试");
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

  async function sendInvites() {
    if (invitingRef.current || !picked.length) return;
    invitingRef.current = true;
    setInviting(true);
    setInviteError("");
    setMessage("");
    const api = workbenchApi(token);
    const actorChunks: string[][] = [];
    for (let index = 0; index < picked.length; index += 100) {
      actorChunks.push(picked.slice(index, index + 100));
    }
    try {
      for (const actors of actorChunks) {
        await api.allocateInvitations(task.id, {
          items: [],
          targets: actors.map((actor) => ({
            actor,
            duty: "annotator" as const,
          })),
        });
      }
      const count = picked.length;
      setPicked([]);
      setMessage(`已向 ${count} 位成员发送邀请。`);
      readInvitationsRef.current?.();
      changedRef.current?.();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current(failure);
      } else if (failure instanceof ApiError && failure.status === 409) {
        setInviteError("任务当前已结束或已关闭，无法继续发送邀请");
      } else if (failure instanceof ApiError && failure.status === 403) {
        setInviteError("当前账号已无权管理这个任务的邀请");
      } else {
        setInviteError(
          failure instanceof Error ? failure.message : "邀请发送失败，请重试",
        );
      }
    } finally {
      invitingRef.current = false;
      setInviting(false);
    }
  }

  function closeDialog() {
    if (inviting) return;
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
          disabled={inviting}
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
        ) : shareError ? (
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
          {shareError || (!loading && !share) ? (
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
        {shareError ? (
          <p className="form-error invite-error" role="status">
            {shareError}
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

      <section className="invite-recent" aria-label="邀请成员">
        <MemberPicker
          token={token}
          value={picked}
          onChange={setPicked}
          exclude={excludedActors}
          onUnauthorized={onUnauthorized}
        />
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
        {inviteError ? (
          <p className="form-error invite-error" role="status">
            {inviteError}
          </p>
        ) : null}
        {message ? (
          <div className="invite-success" role="status">
            <Icon name="check-circle" size={16} />
            <p>{message}</p>
          </div>
        ) : null}
      </section>
    </Modal>
  );
}

export default TaskInviteDialog;
