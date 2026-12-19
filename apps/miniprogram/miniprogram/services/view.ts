import { ApiError } from "./client";
import type {
  Assignment,
  Identity,
  Invitation,
  Notification,
  Workspace,
} from "./api";

export function describeError(error: unknown): string {
  const code = error instanceof ApiError ? error.code : "UNKNOWN";
  switch (code) {
    case "UNAUTHENTICATED":
      return "登录状态已失效，请重新登录后再试。";
    case "FORBIDDEN":
      return "当前账号无权查看或接受这份任务，请核对是否用了另一个账号。";
    case "UNAVAILABLE":
      return "这份邀请已失效，无法接受。";
    case "NOT_FOUND":
      return "没有找到这份任务，可能已被撤回。";
    case "CLOSED":
      return "任务已结束，无法继续操作。";
    case "NETWORK":
      return "网络连接失败，请检查网络后重试。";
    default:
      return "服务暂时不可用，请稍后重试。";
  }
}

export function describeLoginError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "FORBIDDEN") {
      return "当前微信账号尚未绑定 ARG 账号，请联系管理员绑定后再试。";
    }
    if (error.code === "PROVIDER_UNAVAILABLE") {
      return "服务端尚未开启微信登录，请联系管理员。";
    }
  }
  return describeError(error);
}

const ROLE_TEXT: Record<string, string> = {
  annotator: "标注者",
  reviewer: "复核者",
  student: "学生",
};

export function roleText(role: string | undefined): string {
  return (role && ROLE_TEXT[role]) || "未说明";
}

const STAGE_TEXT: Record<string, string> = {
  cut: "切割",
  annotation: "标注",
  review: "复核",
  graph: "论证图",
};

export function stageText(stage: string | undefined): string {
  return (stage && STAGE_TEXT[stage]) || stage || "未说明";
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (part: number) => String(part).padStart(2, "0");
  return (
    date.getFullYear() +
    "-" +
    pad(date.getMonth() + 1) +
    "-" +
    pad(date.getDate()) +
    " " +
    pad(date.getHours()) +
    ":" +
    pad(date.getMinutes())
  );
}

export function deadlineText(deadline: string | null | undefined): string {
  return deadline ? formatTime(deadline) : "未设置（由发起人手动结束）";
}

export function submissionText(
  submittedVersionId: string | null | undefined,
): string {
  return submittedVersionId
    ? "已提交（版本 " + submittedVersionId + "）"
    : "未提交";
}

export function identityText(identity: Identity, mock: boolean): string {
  const base = identity.displayName + "（" + identity.id + "）";
  return mock ? base + " · 本机模拟身份，不是正式登录" : base;
}

export interface TaskView {
  title: string;
  statusText: string;
  inviter: string;
  role: string;
  stage: string;
  deadline: string;
  closed: boolean;
}

type TaskInfo = Pick<
  Invitation,
  "title" | "inviter" | "role" | "stage" | "deadline" | "closed"
>;

export function describeTask(info: TaskInfo, accepted: boolean): TaskView {
  return {
    title: info.title,
    statusText: accepted ? "已接受" : "待确认",
    inviter: info.inviter ?? "未说明",
    role: roleText(info.role),
    stage: stageText(info.stage),
    deadline: deadlineText(info.deadline),
    closed: Boolean(info.closed),
  };
}

export interface InvitationItemView {
  id: string;
  title: string;
  description: string;
}

export function describeInvitationItem(
  id: string,
  invitation: Invitation,
): InvitationItemView {
  return {
    id,
    title: invitation.title,
    description: [
      roleText(invitation.role),
      stageText(invitation.stage),
      "邀请方 " + (invitation.inviter ?? "未说明"),
    ].join(" · "),
  };
}

export interface AssignmentItemView {
  id: string;
  title: string;
  description: string;
}

export function describeAssignmentItem(
  assignment: Assignment,
): AssignmentItemView {
  const parts = [
    roleText(assignment.role),
    stageText(assignment.stage),
    "邀请方 " + (assignment.inviter ?? "未说明"),
    "分派 " + assignment.id,
  ];
  if (assignment.closed) parts.push("已结束");
  return {
    id: assignment.id,
    title: assignment.title,
    description: parts.join(" · "),
  };
}

export interface ProgressView {
  title: string;
  inviter: string;
  role: string;
  stage: string;
  deadline: string;
  closed: boolean;
  versionId: string;
  submission: string;
}

export function describeProgress(workspace: Workspace): ProgressView {
  const assignment = workspace.assignment;
  return {
    title: assignment.title,
    inviter: assignment.inviter ?? "未说明",
    role: roleText(assignment.role),
    stage: stageText(assignment.stage),
    deadline: deadlineText(assignment.deadline),
    closed: Boolean(assignment.closed),
    versionId: assignment.versionId,
    submission: submissionText(assignment.submittedVersionId),
  };
}

const NOTICE_KIND_TEXT: Record<string, string> = {
  assigned: "新任务",
  submitted: "已提交",
  "review-ready": "可复核",
  due: "即将截止",
  closed: "已结束",
};

export function noticeKindText(kind: string): string {
  return NOTICE_KIND_TEXT[kind] ?? "任务更新";
}

export interface NoticeView {
  id: string;
  title: string;
  description: string;
  read: boolean;
  assignmentId: string | null;
}

export function describeNotice(notice: Notification): NoticeView {
  return {
    id: notice.id,
    title: noticeKindText(notice.kind),
    description: "任务 " + notice.taskId + " · " + formatTime(notice.createdAt),
    read: notice.read,
    assignmentId: notice.assignmentId ?? null,
  };
}

export function unreadCount(notices: Notification[]): number {
  return notices.filter((notice) => !notice.read).length;
}
