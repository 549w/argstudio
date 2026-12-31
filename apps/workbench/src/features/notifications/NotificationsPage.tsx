import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
import type { Assignment } from "../../taskParticipation";
import { Icon, UserName } from "@arg/ui";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import { ActionInbox, type ActionInboxHandle } from "./ActionInbox";
import "../../styles/components/NotificationsPage.css";

type BaseNotification = ApiResult<"listNotifications">[number];
type NotificationActor = {
  id?: string;
  displayName?: string;
  avatar?: string | null;
};
type NotificationView = BaseNotification & {
  actor?: NotificationActor | null;
  initiator?: NotificationActor | null;
  category?: "research" | "teaching";
  taskTitle?: string;
  assignmentTitle?: string;
  count?: number;
  updatedAt?: string;
  deadline?: string | null;
  resolved?: boolean;
  target?: { type: "task" | "assignment" | "invitation"; id: string };
};

type NotificationsPageProps = {
  token: string;
  tasks: ApiResult<"myTasks">;
  assignments: Assignment[];
  onOpenAssignment: (assignment: Assignment) => void;
  onOpenTeachingFeedback?: (assignmentId: string) => void;
  onOpenManagedTask: (task: ApiResult<"myTasks">[number]) => void;
  onGoTasks: () => void;
  onRefreshTasks: () => Promise<void>;
  onAuthorizedError: (failure: unknown) => void;
  onNoticeMessage?: (text: string) => void;
};

function preferredTaskAssignment(
  kind: string,
  rows: Assignment[],
): Assignment | undefined {
  switch (kind) {
    case "review-ready":
      return (
        rows.find(
          (item) =>
            item.role === "reviewer" &&
            !item.finalized &&
            (item.reviewReady ?? !item.closed),
        ) ??
        rows.find((item) => item.role === "reviewer" && !item.finalized) ??
        rows.find((item) => item.role === "reviewer")
      );
    case "assigned":
    case "due":
      return (
        rows.find(
          (item) =>
            item.role === "annotator" &&
            !item.closed &&
            !item.submittedVersionId,
        ) ?? rows.find((item) => item.role === "annotator")
      );
    case "aligned":
      return (
        rows.find(
          (item) =>
            item.role === "annotator" &&
            !item.finalized &&
            !item.submittedVersionId,
        ) ??
        rows.find((item) => item.role === "annotator" && !item.finalized) ??
        rows.find((item) => item.role === "annotator")
      );
    case "finalized":
    case "released":
    case "review":
    case "submitted":
      return (
        rows.find((item) => item.role === "annotator") ??
        rows.find((item) => item.role === "reviewer")
      );
    default:
      return (
        rows.find(
          (item) =>
            !item.finalized && (item.reviewReady || !item.submittedVersionId),
        ) ?? rows[0]
      );
  }
}

function dayStart(date: Date) {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

function groupLabel(createdAt: string, now = new Date()) {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "更早";
  const diff = Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
  if (diff <= 0) return "今天";
  if (diff === 1) return "昨天";
  return "更早";
}

function naturalTime(createdAt: string, now = new Date()) {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "";
  const label = groupLabel(createdAt, now);
  if (label === "今天" || label === "昨天") {
    return date.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  const options: Intl.DateTimeFormatOptions = {
    month: "numeric",
    day: "numeric",
  };
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return date.toLocaleDateString("zh-CN", options);
}

function NoticeSentence({
  item,
  teaching,
  fallbackTaskTitle,
}: {
  item: NotificationView;
  teaching: boolean;
  fallbackTaskTitle: string;
}): ReactNode {
  const actor = (
    item.initiator?.displayName ??
    item.actor?.displayName ??
    ""
  ).trim();
  const actorNode = actor ? <UserName>{actor}</UserName> : null;
  const title = item.taskTitle?.trim() || fallbackTaskTitle;
  switch (item.kind) {
    case "invited":
      return actorNode ? (
        <>
          {actorNode}邀请你加入「{title}」
        </>
      ) : (
        <>你收到任务邀请「{title}」</>
      );
    case "accepted":
      return actorNode ? (
        <>{actorNode}接受并加入了任务</>
      ) : (
        <>有成员接受了任务邀请</>
      );
    case "assigned":
      return actorNode ? (
        <>
          {actorNode}为你分配了{item.count ? `${item.count}份` : ""}文书
        </>
      ) : (
        <>有新的文书分派给你</>
      );
    case "submitted":
      return actorNode ? (
        <>
          {actorNode}提交了
          {item.assignmentTitle ? `「${item.assignmentTitle}」` : "文书"}
        </>
      ) : (
        <>有新的提交</>
      );
    case "review-ready":
      return item.count && item.count > 1
        ? `有${item.count}份文书等待你${teaching ? "批阅" : "裁定"}`
        : `有文书等待你${teaching ? "批阅" : "裁定"}`;
    case "due":
      return teaching ? "练习临近截止时间" : "任务临近截止时间";
    case "closed":
    case "close":
      return teaching ? "练习已结束" : "提交已关闭";
    case "reopen":
      return teaching ? "练习重新开放" : "提交已重新开放";
    case "reschedule":
      return "截止时间已调整";
    case "aligned":
      return actorNode ? (
        <>{actorNode}已确认命题划分，你可以继续标注</>
      ) : (
        <>命题划分已确认，你可以继续标注</>
      );
    case "finalized":
      return teaching ? "练习已批阅完成" : "文书已定稿";
    case "released":
      return "反馈已发布";
    default:
      return teaching ? "你的练习有新动态" : "任务有新动态";
  }
}

const groupOrder = ["今天", "昨天", "更早"] as const;

export function NotificationsPage({
  token,
  tasks,
  assignments,
  onOpenAssignment,
  onOpenTeachingFeedback,
  onOpenManagedTask,
  onGoTasks,
  onRefreshTasks,
  onAuthorizedError,
  onNoticeMessage,
}: NotificationsPageProps) {
  const [notifications, setNotifications] = useState<NotificationView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [opening, setOpening] = useState("");
  const [markingAll, setMarkingAll] = useState(false);
  const [markAllError, setMarkAllError] = useState("");
  const inbox = useRef<ActionInboxHandle>(null);
  const requestRef = useRef(0);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const assignmentsRef = useRef(assignments);
  assignmentsRef.current = assignments;
  const tokenRef = useRef(token);
  const errorRef = useRef(onAuthorizedError);
  errorRef.current = onAuthorizedError;
  const showLoading = useDelayedFlag(loading && !notifications.length, 280);

  useEffect(() => {
    let cancelled = false;
    const accountChanged = tokenRef.current !== token;
    tokenRef.current = token;
    if (accountChanged) {
      setNotifications([]);
      setLoaded(false);
    }
    setLoading(true);
    setLoadError("");
    const api = workbenchApi(token);
    void api
      .notifications()
      .then((rows) => {
        if (cancelled) return;
        setNotifications(rows as NotificationView[]);
        setLoaded(true);
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setLoading(false);
        if (failure instanceof ApiError && failure.status === 401) {
          errorRef.current(failure);
          return;
        }
        setLoadError(
          failure instanceof Error
            ? failure.message
            : "通知暂时无法读取，请重试",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [token, reloadKey]);

  async function markAllRead() {
    const unread = notifications.filter((item) => !item.read);
    if (!unread.length || markingAll) return;
    setMarkingAll(true);
    setMarkAllError("");
    const api = workbenchApi(token);
    try {
      await api.readAllNotifications();
      setNotifications((list) => list.map((row) => ({ ...row, read: true })));
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        onAuthorizedError(failure);
        setMarkingAll(false);
        return;
      }
      if (!(failure instanceof ApiError && failure.status === 404)) {
        onAuthorizedError(failure);
        setMarkingAll(false);
        return;
      }
      const failed: string[] = [];
      for (const item of unread) {
        try {
          await api.markNotificationRead(item.id);
          setNotifications((list) =>
            list.map((row) =>
              row.id === item.id ? { ...row, read: true } : row,
            ),
          );
        } catch (itemFailure) {
          if (itemFailure instanceof ApiError && itemFailure.status === 401) {
            onAuthorizedError(itemFailure);
            break;
          }
          failed.push(item.id);
        }
      }
      if (failed.length)
        setMarkAllError("部分通知未能标记为已读，请稍后重试。");
    }
    setMarkingAll(false);
  }

  async function openNotification(id: string) {
    if (opening) return;
    const request = ++requestRef.current;
    setOpening(id);
    let loadedDetail = false;
    try {
      const api = workbenchApi(token);
      const notice = (await api.notification(id)) as NotificationView;
      if (request !== requestRef.current) return;
      loadedDetail = true;
      if (!notice.read) {
        void api
          .markNotificationRead(id)
          .then(() => {
            setNotifications((list) =>
              list.map((row) => (row.id === id ? { ...row, read: true } : row)),
            );
          })
          .catch(() => {
            /* Keep the unread marker until the server confirms. */
          });
      }
      if (notice.taskId && notice.taskId !== "0") {
        await onRefreshTasks();
      }
      if (request !== requestRef.current) return;
      const [freshAssignments, freshTasks, pendingInvites] = await Promise.all([
        api.list().catch(() => null),
        api.tasks().catch(() => null),
        api.pendingInvitations().catch(() => []),
      ]);
      if (request !== requestRef.current) return;
      const mine = freshAssignments ? freshAssignments : assignmentsRef.current;
      const fresh = freshTasks ? freshTasks : tasksRef.current;
      const target = notice.target;
      const task = fresh.find((item) => item.id === notice.taskId);
      const taskAssignments = mine.filter(
        (item) => item.taskId === notice.taskId,
      );
      if (notice.kind === "invited" && pendingInvites.length) {
        const inviteId =
          target?.type === "invitation" ? target.id : notice.invitationId;
        const pending = inviteId
          ? pendingInvites.find((item) => item.id === inviteId)
          : undefined;
        if (pending) {
          onNoticeMessage?.("请先在「我的任务」中接受邀请，再进入任务。");
          onGoTasks();
          return;
        }
      }
      const openAssignment = (assignment: Assignment) => {
        const teaching = Boolean(
          fresh.find((item) => item.id === assignment.taskId)?.teaching ??
          task?.teaching,
        );
        if (
          onOpenTeachingFeedback &&
          teaching &&
          assignment.role === "annotator" &&
          (notice.kind === "review" || notice.kind === "released")
        )
          onOpenTeachingFeedback(assignment.id);
        else onOpenAssignment(assignment);
      };
      if (target?.type === "assignment") {
        const assignment = mine.find((item) => item.id === target.id);
        if (assignment) {
          openAssignment(assignment);
          return;
        }
      }
      const assignment =
        (notice.kind === "invited" || notice.kind === "accepted"
          ? undefined
          : taskAssignments.find((item) => item.id === notice.assignmentId)) ??
        (target?.type === "invitation"
          ? undefined
          : preferredTaskAssignment(notice.kind, taskAssignments));
      if (assignment) {
        openAssignment(assignment);
        return;
      }
      if (task?.canManage) {
        onOpenManagedTask(task);
        return;
      }
      if (notice.kind === "invited") {
        onNoticeMessage?.("该邀请已失效或被撤回。");
      } else if (notice.taskId && notice.taskId !== "0") {
        onNoticeMessage?.("该通知对应的任务内容已不可访问或分派已撤回。");
      }
      onGoTasks();
    } catch (failure) {
      if (request !== requestRef.current) return;
      if (
        !loadedDetail &&
        failure instanceof ApiError &&
        [403, 404, 410].includes(failure.status)
      ) {
        setNotifications((list) => list.filter((item) => item.id !== id));
      }
      onAuthorizedError(failure);
    } finally {
      if (request === requestRef.current) setOpening("");
    }
  }

  const now = new Date();
  const groups = groupOrder
    .map((label) => ({
      label,
      items: notifications
        .filter((item) => {
          try {
            return groupLabel(item.updatedAt ?? item.createdAt, now) === label;
          } catch {
            return false;
          }
        })
        .sort((left, right) =>
          (right.updatedAt ?? right.createdAt).localeCompare(
            left.updatedAt ?? left.createdAt,
          ),
        ),
    }))
    .filter((group) => group.items.length);
  const unreadCount = notifications.filter((item) => !item.read).length;

  return (
    <div className="notifications-page">
      <header className="notifications-head">
        <h1>通知</h1>
        {unreadCount > 0 ? (
          <button
            type="button"
            className="link-action"
            disabled={markingAll}
            onClick={() => void markAllRead()}
          >
            {markingAll ? "正在处理…" : "全部已读"}
          </button>
        ) : null}
      </header>
      <ActionInbox
        ref={inbox}
        token={token}
        onUnauthorized={onAuthorizedError}
      />
      {markAllError ? (
        <p className="form-error" role="alert">
          {markAllError}
        </p>
      ) : null}
      {loadError && !notifications.length ? (
        <div className="empty-message notice-load-error">
          <p className="form-error" role="status">
            {loadError}
          </p>
          <button
            type="button"
            className="quiet btn-sm"
            onClick={() => setReloadKey((value) => value + 1)}
          >
            重试
          </button>
        </div>
      ) : loading && !loaded && !notifications.length ? (
        showLoading ? (
          <p className="empty-message">正在加载通知…</p>
        ) : null
      ) : !notifications.length ? (
        <p className="empty-message">暂无消息</p>
      ) : (
        <div className="notice-groups">
          {groups.map((group) => (
            <section key={group.label} className="notice-group">
              <h2 className="notice-group-title">{group.label}</h2>
              <ul className="notice-list">
                {group.items.map((item) => {
                  const task = tasks.find((entry) => entry.id === item.taskId);
                  const teaching =
                    item.category === "teaching" ||
                    (!item.category && Boolean(task?.teaching));
                  const taskTitle = item.taskTitle?.trim() || task?.title || "";
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={
                          item.read ? "notice-item" : "notice-item unread"
                        }
                        aria-busy={opening === item.id}
                        aria-disabled={Boolean(opening)}
                        onClick={() => void openNotification(item.id)}
                      >
                        <span className="notice-dot-wrap" aria-hidden="true">
                          {!item.read ? <i className="notice-dot" /> : null}
                        </span>
                        <span className="notice-copy">
                          <strong>
                            <NoticeSentence
                              item={item}
                              teaching={teaching}
                              fallbackTaskTitle={taskTitle || "任务通知"}
                            />
                          </strong>
                          {taskTitle ? (
                            <small>
                              {taskTitle}
                              {teaching ? " · 教学" : ""}
                            </small>
                          ) : null}
                        </span>
                        <span className="notice-time">
                          {opening === item.id
                            ? "正在打开…"
                            : naturalTime(
                                item.updatedAt ?? item.createdAt,
                                now,
                              )}
                        </span>
                        <Icon
                          name="chevron-right"
                          size={14}
                          className="notice-chevron"
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
