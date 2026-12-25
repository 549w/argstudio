import { ApiError } from "./client";
import type {
  Assignment,
  Identity,
  Invitation,
  Notification,
  PendingInvitation,
  ShareableInvitation,
  TaskParticipation,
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
      return "该文书已关闭，当前无法接受邀请。";
    case "VERSION_CONFLICT":
      return "内容已被更新，请刷新后重试。";
    case "OPERATION_CONFLICT":
      return "操作与之前的请求不一致，请刷新后重试。";
    case "INVALID_REQUEST":
      return "请求内容无效，请刷新后重试。";
    case "LIMIT_EXCEEDED":
      return "操作过于频繁，请稍后再试。";
    case "PROVIDER_UNAVAILABLE":
      return "身份核验暂时不可用，请稍后重新核验，邀请入口会保留。";
    case "NETWORK":
      return "网络连接失败，请检查网络后重试。";
    default:
      return "服务暂时不可用，请稍后重试。";
  }
}

export function describeLoginError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "FORBIDDEN") {
      return "当前微信身份无法登录，请核对微信账号后再试。";
    }
    if (error.code === "PROVIDER_UNAVAILABLE") {
      return "微信身份暂时无法核验，请稍后重试，邀请入口会保留。";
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
  task: "任务级",
};

export function stageText(stage: string | undefined): string {
  return (stage && STAGE_TEXT[stage]) || stage || "未说明";
}

export function formatTime(value: string): string {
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
  const base =
    identity.displayName === identity.id
      ? identity.id
      : identity.displayName + "（" + identity.id + "）";
  return mock ? base + " · 本机模拟身份，不是正式登录" : base;
}

export interface TaskView {
  title: string;
  statusText: string;
  statusTheme: "default" | "success" | "warning";
  inviter: string;
  creator: string;
  role: string;
  stage: string;
  deadline: string;
  closed: boolean;
  waiting: boolean;
  canAccept: boolean;
  restricted: boolean;
}

type TaskInfo = Pick<
  Invitation,
  | "title"
  | "creator"
  | "inviter"
  | "role"
  | "stage"
  | "deadline"
  | "closed"
  | "status"
  | "allocation"
  | "canAccept"
  | "restricted"
>;

export function describeTask(info: TaskInfo): TaskView {
  const accepted = info.status === "accepted";
  const waiting = accepted && info.allocation === "waiting";
  const canAccept = !accepted && info.canAccept;
  const statusText = waiting
    ? "待分派"
    : accepted
      ? "已接受"
      : info.closed && !info.canAccept
        ? "已关闭"
        : "待确认";
  const statusTheme = waiting
    ? "warning"
    : accepted
      ? "success"
      : statusText === "已关闭"
        ? "warning"
        : "default";
  return {
    title: info.title,
    statusText,
    statusTheme,
    inviter: info.inviter ?? "未说明",
    creator: info.creator ?? "未说明",
    role: roleText(info.role),
    stage: stageText(info.stage),
    deadline: deadlineText(info.deadline),
    closed: Boolean(info.closed),
    waiting,
    canAccept,
    restricted: Boolean(info.restricted),
  };
}

export function invitationHint(view: TaskView): string {
  if (view.waiting) {
    return "已接受，当前待分派：等待发起人分派文书；分派后会出现在“我参与的任务”里。";
  }
  if (view.statusText === "已关闭") {
    return "该文书已关闭，当前无法接受邀请。";
  }
  if (view.statusText === "待确认" && view.restricted) {
    return view.canAccept
      ? "这份邀请需要先在微信内完成身份核验后才能接受；若核验不可用，请稍后重试。"
      : "这份邀请需要先在微信内完成身份核验后才能接受。";
  }
  if (view.statusText === "待确认" && !view.canAccept) {
    return "当前账号暂时无法接受这份邀请，请核对邀请入口。";
  }
  return "";
}

export interface AssignmentChoiceView {
  id: string;
  label: string;
}

export function describeAssignmentChoice(
  assignment: Assignment,
): AssignmentChoiceView {
  const suffix = assignment.closed ? " · 已结束" : "";
  return {
    id: assignment.id,
    label:
      "文书 " + assignment.taskDocumentId + " · 分派 " + assignment.id + suffix,
  };
}

export interface InvitationItemView {
  id: string;
  title: string;
  description: string;
}

export function describeInvitationItem(
  entry: PendingInvitation,
  invitation: Invitation,
): InvitationItemView {
  const parts = [
    roleText(invitation.role ?? entry.role),
    stageText(invitation.stage),
    "邀请方 " + (invitation.inviter ?? entry.inviter ?? "未说明"),
  ];
  if (invitation.restricted || entry.restricted) parts.push("需身份核验");
  return {
    id: entry.id,
    title: invitation.title || entry.title || "任务 " + entry.task,
    description: parts.join(" · "),
  };
}

export function describeInvitationFailure(
  entry: PendingInvitation,
  error: unknown,
): InvitationItemView {
  const parts = [roleText(entry.role), "邀请方 " + (entry.inviter ?? "未说明")];
  if (entry.restricted) parts.push("需身份核验");
  parts.push("暂时无法读取这份邀请：" + describeError(error));
  return {
    id: entry.id,
    title: entry.title || "任务 " + entry.task,
    description: parts.join(" · "),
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
  ];
  if (assignment.creator && assignment.creator !== assignment.inviter) {
    parts.push("创建者 " + assignment.creator);
  }
  parts.push("分派 " + assignment.id);
  if (assignment.closed) parts.push("已结束");
  return {
    id: assignment.id,
    title: assignment.title,
    description: parts.join(" · "),
  };
}

export interface WaitingTaskView {
  id: string;
  title: string;
  description: string;
}

export function describeWaitingTask(task: TaskParticipation): WaitingTaskView {
  return {
    id: task.id,
    title: task.title,
    description: ["待分派", "创建者 " + task.creator, "任务 " + task.id].join(
      " · ",
    ),
  };
}

export function describeWaitingTasks(
  tasks: TaskParticipation[],
  assignments: Assignment[],
): WaitingTaskView[] {
  const assignedTasks = new Set(assignments.map((item) => item.taskId));
  return tasks
    .filter((task) => task.participating && !assignedTasks.has(task.id))
    .map(describeWaitingTask);
}

const ACTION_TEXT: Array<[keyof Assignment["actions"], string]> = [
  ["save", "保存"],
  ["submit", "提交"],
  ["compare", "比对"],
  ["decide", "裁定"],
];

export function actionsText(actions: Assignment["actions"]): string {
  const labels = ACTION_TEXT.filter(([key]) => actions[key]).map(
    ([, label]) => label,
  );
  return labels.length > 0 ? labels.join("、") : "无";
}

export interface ProgressView {
  title: string;
  inviter: string;
  creator: string;
  role: string;
  stage: string;
  deadline: string;
  closed: boolean;
  versionId: string;
  submission: string;
  assignmentId: string;
  taskDocumentId: string;
  actions: string;
  epoch: number;
  canSubscribeDeadline: boolean;
}

export function describeProgress(workspace: Workspace): ProgressView {
  const assignment = workspace.assignment;
  return {
    title: assignment.title,
    inviter: assignment.inviter ?? "未说明",
    creator: assignment.creator ?? "未说明",
    role: roleText(assignment.role),
    stage: stageText(assignment.stage),
    deadline: deadlineText(assignment.deadline),
    closed: Boolean(assignment.closed),
    versionId: assignment.versionId,
    submission: submissionText(assignment.submittedVersionId),
    assignmentId: assignment.id,
    taskDocumentId: assignment.taskDocumentId,
    actions: actionsText(assignment.actions),
    epoch: assignment.epoch,
    canSubscribeDeadline:
      assignment.deadline !== null &&
      assignment.actions.submit &&
      assignment.submittedVersionId === null,
  };
}

const NOTICE_KIND_TEXT: Record<string, string> = {
  accepted: "成员已接受",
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
  invitationId: string | null;
}

export function describeNotice(notice: Notification): NoticeView {
  return {
    id: notice.id,
    title: noticeKindText(notice.kind),
    description: "任务 " + notice.taskId + " · " + formatTime(notice.createdAt),
    read: notice.read,
    assignmentId: notice.assignmentId ?? null,
    invitationId: notice.invitationId ?? null,
  };
}

export function unreadCount(notices: Notification[]): number {
  return notices.filter((notice) => !notice.read).length;
}

export function isNoticeGone(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === "NOT_FOUND" ||
      error.code === "FORBIDDEN" ||
      error.code === "UNAVAILABLE")
  );
}

export function describeNoticeError(error: unknown): string {
  if (isNoticeGone(error)) {
    return "这条提醒已失效或不属于当前账号，请在“我参与的任务”中查看最新进度。";
  }
  return describeError(error);
}

export interface ManagedTaskView {
  id: string;
  title: string;
  description: string;
}

export function describeManagedTasks(
  tasks: TaskParticipation[],
): ManagedTaskView[] {
  return tasks
    .filter((task) => task.canManage)
    .map((task) => ({
      id: task.id,
      title: task.title,
      description: [
        "管理邀请",
        "创建者 " + task.creator,
        "任务 " + task.id,
      ].join(" · "),
    }));
}

export interface ShareableInvitationView {
  id: string;
  title: string;
  description: string;
  restricted: boolean;
  expiresAt: string;
}

export function describeShareableInvitation(
  invitation: ShareableInvitation,
): ShareableInvitationView {
  const scope = invitation.item ? "文书 " + invitation.item : "任务级";
  const audience = invitation.actor
    ? "定向 " + invitation.actor
    : "群邀请（可复用）";
  return {
    id: invitation.id,
    title: roleText(invitation.role) + " · " + scope,
    description: [
      audience,
      invitation.restricted ? "受限邀请（需私密分享）" : "普通邀请",
      "到期 " + formatTime(invitation.expiresAt),
    ].join(" · "),
    restricted: invitation.restricted,
    expiresAt: invitation.expiresAt,
  };
}

export function isExpiredAt(expiresAt: string, now = Date.now()): boolean {
  const time = new Date(expiresAt).getTime();
  return !Number.isFinite(time) || time <= now;
}

export function deviceClientText(client: string): string {
  if (client === "web") return "网页端（web）";
  if (client === "electron") return "桌面端（electron）";
  return "未知设备（" + client + "）";
}

export function describeDeviceError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "FORBIDDEN") {
      return "当前登录方式无权确认这次电脑登录，请在电脑上重新发起并用本人微信确认。";
    }
    if (error.code === "UNAVAILABLE") {
      return "这次电脑登录请求已失效（可能已拒绝、取消、过期或已使用），请在电脑上重新发起。";
    }
    if (error.code === "PROVIDER_UNAVAILABLE") {
      return "电脑登录确认暂时不可用，请在电脑上稍后重新发起；当前不会切换到演示账号。";
    }
  }
  return describeError(error);
}

export function describeShareListError(error: unknown): string {
  if (error instanceof ApiError && error.code === "FORBIDDEN") {
    return "当前账号已无权管理该任务的邀请，旧列表已清除。";
  }
  if (error instanceof ApiError && error.code === "UNAVAILABLE") {
    return "该任务已不可用，无法列出可分享的邀请。";
  }
  return describeError(error);
}

export function describePrivateShareCleanupError(): string {
  return "私密分享配置清理失败，暂时无法转发邀请，请稍后重试；不会改为公开分享。";
}

export function describePrivateShareError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "FORBIDDEN") {
      return "当前账号无权准备这份受限邀请的分享，邀请已保留；不会改为公开分享。";
    }
    if (error.code === "INVALID_REQUEST") {
      return "这份邀请不是受限邀请，无法准备私密分享。";
    }
    if (error.code === "UNAVAILABLE" || error.code === "NOT_FOUND") {
      return "这份邀请已失效或已撤回，无法准备分享。";
    }
    if (error.code === "PROVIDER_UNAVAILABLE") {
      return "私密分享暂时不可用，请稍后重试；邀请已保留，不会改为公开分享。";
    }
  }
  return "私密分享准备失败，请稍后重试；邀请已保留，不会改为公开分享。";
}
