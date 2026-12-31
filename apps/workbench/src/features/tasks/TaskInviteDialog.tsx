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
    return "分享入口暂不可用，请稍后重试";
  }
  if (failure instanceof ApiError && failure.status === 409) {
    return "任务当前已结束或已关闭，无法继续生成分享入口";
  }
  if (failure instanceof ApiError && failure.status === 403) {
    return failure.issues?.includes("targeted")
      ? "针对性任务仅支持定向邀请成员，不提供微信分享"
      : "当前账号已无权管理这个任务的邀请";
  }
  return failure instanceof Error ? failure.message : "无法生成分享入口";
}

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (!copied) throw new Error("copy unavailable");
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
  const [copyStatus, setCopyStatus] = useState<
    "" | "copied" | "failed"
  >("");
  const [inviteError, setInviteError] = useState("");
  const [message, setMessage] = useState("");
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
  const invitingRef = useRef(false);
  invitingRef.current = inviting;

  const loadShare = useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setShareError("");
    setCopyStatus("");
    try {
      const result = await workbenchApi(tokenRef.current).taskShareCode(
        task.id,
        {},
      );
      if (requestId !== requestRef.current) return;
      setShare(result);
    } catch (failure) {
      if (requestId !== requestRef.current) return;
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current(failure);
        return;
      }
      setShare(null);
      setShareError(shareErrorMessage(failure));
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [task.id]);

  useEffect(() => {
    let cancelled = false;
    setShare(null);
    setShareError("");
    setCopyStatus("");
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

  async function copyLink() {
    const link = share?.link;
    if (!link) return;
    try {
      await copyText(link);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  function closeDialog() {
    if (inviting) return;
    onClose();
  }

  const hasQr = Boolean(share?.qrImage);
  const hasLink = Boolean(share?.link);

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
          <p className="muted small invite-loading">正在生成分享入口…</p>
        ) : shareError ? (
          <div className="invite-qr invite-link-only">
            <span className="invite-link-icon" aria-hidden="true">
              <Icon name="qr-code" size={22} />
            </span>
            <p className="invite-hint invite-error" role="status">
              {shareError}
            </p>
          </div>
        ) : share && hasQr ? (
          <div className="invite-qr">
            <img
              src={share.qrImage ?? ""}
              alt="ARG 小程序分享码"
              width={168}
              height={168}
            />
            <p className="invite-hint">
              微信扫码进入小程序分享页，在手机上发送私密任务卡片
            </p>
            {!hasLink ? (
              <p className="muted small invite-partial-note">
                分享入口链接暂不可用，请直接使用微信扫码。
              </p>
            ) : null}
          </div>
        ) : share && hasLink ? (
          <div className="invite-qr invite-link-only">
            <span className="invite-link-icon" aria-hidden="true">
              <Icon name="link" size={22} />
            </span>
            <p className="invite-hint">
              当前无法显示小程序码，可在微信中打开分享页发送私密任务卡片。
            </p>
          </div>
        ) : (
          <div className="invite-qr invite-link-only">
            <span className="invite-link-icon" aria-hidden="true">
              <Icon name="qr-code" size={22} />
            </span>
            <p className="invite-hint">当前任务暂未生成可分享的入口。</p>
          </div>
        )}

        {!loading && !shareError && share && (hasQr || hasLink) ? (
          <div className="invite-share-actions">
            {hasLink ? (
              <>
                <button
                  type="button"
                  className="invite-copy"
                  onClick={() => void copyLink()}
                >
                  <Icon name="copy" size={14} />
                  复制分享入口链接
                </button>
                <a
                  className="invite-copy"
                  href={share.link ?? undefined}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  在微信中打开分享页
                </a>
              </>
            ) : null}
            <button
              type="button"
              className="quiet btn-sm"
              disabled={loading}
              onClick={() => void loadShare()}
            >
              重试
            </button>
          </div>
        ) : null}

        {!loading && shareError ? (
          <div className="invite-share-actions">
            <button
              type="button"
              className="quiet btn-sm"
              disabled={loading}
              onClick={() => void loadShare()}
            >
              重试
            </button>
          </div>
        ) : null}

        {hasLink && !shareError ? (
          <p className="muted small invite-scope-note">
            分享入口链接供任务管理者本人打开小程序分享页；被邀请人需在你发送私密卡片后加入。
          </p>
        ) : null}
        {copyStatus ? (
          <p className="muted small" role="status">
            {copyStatus === "copied"
              ? "已复制分享入口链接"
              : "复制失败，请手动复制链接"}
          </p>
        ) : null}
        {!loading && !shareError && !hasQr && !hasLink ? (
          <div className="invite-share-actions">
            <button
              type="button"
              className="quiet btn-sm"
              disabled={loading}
              onClick={() => void loadShare()}
            >
              重试
            </button>
          </div>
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
