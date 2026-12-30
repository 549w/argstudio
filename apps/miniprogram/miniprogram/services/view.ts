import { ApiError } from "./client";
import type {
  AcceptedParticipant,
  Assignment,
  Identity,
  Invitation,
  LibraryDocument,
  Notification,
  PendingInvitation,
  ShareableInvitation,
  TaskParticipation,
  TaskProgressItem,
  Workspace,
} from "./api";

export type Tone =
  "default" | "success" | "warning" | "danger" | "brand" | "muted";

export function describeError(error: unknown): string {
  const code = error instanceof ApiError ? error.code : "UNKNOWN";
  switch (code) {
    case "UNAUTHENTICATED":
      return "登录状态已失效，请重新登录。";
    case "FORBIDDEN":
      return "当前账号无权查看或操作这项内容。";
    case "UNAVAILABLE":
      return "这项内容已失效或不存在。";
    case "NOT_FOUND":
      return "没有找到这项内容，可能已被撤回。";
    case "CLOSED":
      return "任务已结束，当前无法继续操作。";
    case "VERSION_CONFLICT":
      return "内容已发生变化，请刷新后再试。";
    case "OPERATION_CONFLICT":
      return "操作状态有变化，请刷新后再试。";
    case "INVALID_REQUEST":
      return "操作未完成，请刷新后再试。";
    case "LIMIT_EXCEEDED":
      return "操作过于频繁，请稍后再试。";
    case "PROVIDER_UNAVAILABLE":
      return "微信服务暂时不可用，请稍后重试。";
    case "NETWORK":
      return "网络连接失败，请检查网络后重试。";
    default:
      return "暂时无法完成操作，请稍后重试。";
  }
}

export function describeLoginError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "FORBIDDEN") {
      return "当前微信身份暂时无法登录，请核对微信账号后再试。";
    }
    if (error.code === "PROVIDER_UNAVAILABLE") {
      return "微信登录暂时不可用，请稍后重试。";
    }
  }
  return describeError(error);
}

export function describeInvitationError(
  error: unknown,
  action: "load" | "accept" | "decline",
): string {
  const code = error instanceof ApiError ? error.code : "UNKNOWN";
  if (action === "load") {
    if (code === "UNAVAILABLE" || code === "NOT_FOUND") {
      return "这份邀请可能已过期、被撤回，或已经处理过。";
    }
    if (code === "FORBIDDEN") {
      return "这份邀请可能发给了其他微信账号，请核对当前登录的微信账号。";
    }
    if (code === "CLOSED") return "任务已结束，当前无法再接受这份邀请。";
  }
  if (action === "accept") {
    if (code === "UNAVAILABLE" || code === "NOT_FOUND") {
      return "这份邀请已失效，无法接受。";
    }
    if (code === "FORBIDDEN") {
      return "当前账号无法接受这份邀请，请核对微信账号，或回到微信聊天中从原邀请卡片打开。";
    }
    if (code === "CLOSED") return "任务已结束，当前无法接受邀请。";
    if (code === "PROVIDER_UNAVAILABLE") {
      return "身份核验暂时不可用，请稍后再试，邀请会保留。";
    }
  }
  if (action === "decline") {
    if (code === "VERSION_CONFLICT") {
      return "邀请状态已变化，请刷新后重试。";
    }
    if (code === "UNAVAILABLE" || code === "NOT_FOUND") {
      return "这份邀请已失效，无需再拒绝。";
    }
  }
  return describeError(error);
}

export function describeTaskError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "FORBIDDEN")
      return "当前账号无权查看这个任务，请核对微信账号后再试。";
    if (error.code === "UNAVAILABLE" || error.code === "NOT_FOUND") {
      return "没有找到这个任务，可能已被撤回，或当前账号没有访问权限。";
    }
  }
  return describeError(error);
}

export const ROLE_TEXT: Record<string, string> = {
  manager: "管理者",
  annotator: "标注者",
  reviewer: "裁定者",
};

export function roleText(role: string | undefined): string {
  return (role && ROLE_TEXT[role]) || "参与者";
}

const STAGE_TEXT: Record<string, string> = {
  cut: "切割",
  annotation: "标注",
  review: "复核",
  graph: "论证图",
  task: "整个任务",
};

export function stageText(stage: string | undefined): string {
  return (stage && STAGE_TEXT[stage]) || "任务";
}

export function stageStageText(stage: string | undefined): string {
  if (!stage || stage === "task") return "任务准备";
  return stageText(stage) + "阶段";
}

export function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间待确认";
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

export function formatDateTime(value: string, now = Date.now()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间待确认";
  const pad = (part: number) => String(part).padStart(2, "0");
  const current = new Date(now);
  const short =
    date.getFullYear() === current.getFullYear()
      ? date.getMonth() + 1 + "月" + date.getDate() + "日"
      : date.getFullYear() +
        "年" +
        (date.getMonth() + 1) +
        "月" +
        date.getDate() +
        "日";
  return short + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

export function formatNoticeTime(value: string, now = Date.now()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间待确认";
  const pad = (part: number) => String(part).padStart(2, "0");
  const time = pad(date.getHours()) + ":" + pad(date.getMinutes());
  const current = new Date(now);
  const today = new Date(
    current.getFullYear(),
    current.getMonth(),
    current.getDate(),
  ).getTime();
  const target = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
  const day = 24 * 60 * 60 * 1000;
  if (target === today) return "今天 " + time;
  if (target === today - day) return "昨天 " + time;
  const short =
    date.getFullYear() === current.getFullYear()
      ? date.getMonth() + 1 + "月" + date.getDate() + "日"
      : date.getFullYear() +
        "年" +
        (date.getMonth() + 1) +
        "月" +
        date.getDate() +
        "日";
  return short + " " + time;
}

export interface DeadlineView {
  text: string;
  relative: string;
  tone: Tone;
  overdue: boolean;
  ended: boolean;
}

export function deadlineView(
  deadline: string | null | undefined,
  now = Date.now(),
  closed = false,
): DeadlineView {
  if (closed) {
    return {
      text: deadline ? formatDateTime(deadline, now) : "未设截止时间",
      relative: "已结束",
      tone: "muted",
      overdue: false,
      ended: true,
    };
  }
  if (!deadline) {
    return {
      text: "未设截止时间",
      relative: "由创建者手动结束",
      tone: "muted",
      overdue: false,
      ended: false,
    };
  }
  const time = new Date(deadline).getTime();
  if (!Number.isFinite(time)) {
    return {
      text: "时间待确认",
      relative: "",
      tone: "muted",
      overdue: false,
      ended: false,
    };
  }
  const diff = time - now;
  const text = formatDateTime(deadline, now);
  if (diff <= 0) {
    return {
      text,
      relative: "已截止",
      tone: "danger",
      overdue: true,
      ended: false,
    };
  }
  const hour = 60 * 60 * 1000;
  const day = 24 * hour;
  if (diff <= hour) {
    return {
      text,
      relative: Math.max(1, Math.ceil(diff / 60000)) + " 分钟后截止",
      tone: "warning",
      overdue: false,
      ended: false,
    };
  }
  if (diff <= day) {
    return {
      text,
      relative: Math.ceil(diff / hour) + " 小时后截止",
      tone: "warning",
      overdue: false,
      ended: false,
    };
  }
  if (diff <= 2 * day) {
    return {
      text,
      relative: "明天截止",
      tone: "warning",
      overdue: false,
      ended: false,
    };
  }
  const days = Math.floor(diff / day);
  return {
    text,
    relative: days + " 天后截止",
    tone: days <= 7 ? "brand" : "default",
    overdue: false,
    ended: false,
  };
}

export interface TaskDeadlineSummary {
  text: string;
  relative: string;
  tone: Tone;
  ended: boolean;
}

export function summarizeDeadlines(
  cases: Array<{ deadline: string | null; closed: boolean }>,
  now = Date.now(),
): TaskDeadlineSummary {
  if (!cases.length) {
    return {
      text: "未设截止时间",
      relative: "由创建者手动结束",
      tone: "muted",
      ended: false,
    };
  }
  const open = cases.filter((item) => !item.closed);
  if (!open.length) {
    return {
      text: "已结束",
      relative: "提交已关闭",
      tone: "muted",
      ended: true,
    };
  }
  const timed = open
    .filter((item) => item.deadline !== null)
    .map((item) => new Date(item.deadline!).getTime())
    .filter((time) => Number.isFinite(time));
  if (!timed.length) {
    return {
      text: "未设截止时间",
      relative: "由创建者手动结束",
      tone: "muted",
      ended: false,
    };
  }
  const view = deadlineView(new Date(Math.min(...timed)).toISOString(), now);
  return {
    text: view.text,
    relative: view.relative,
    tone: view.tone,
    ended: false,
  };
}

export function initialOf(name: string): string {
  const text = name.trim();
  if (!text) return "·";
  return Array.from(text)[0]!.toUpperCase();
}

export function accountName(identity: Identity | null | undefined): string {
  const name = identity?.displayName?.trim();
  return name || "微信用户";
}

export interface SubmissionView {
  label: string;
  detail: string;
  tone: Tone;
  submitted: boolean;
}

type SubmissionSource = Pick<
  Assignment,
  "versionId" | "submittedVersionId" | "closed" | "role" | "actions"
>;

export function submissionView(assignment: SubmissionSource): SubmissionView {
  if (assignment.role === "reviewer") {
    return {
      label: assignment.actions.decide ? "可裁定" : "可比对",
      detail: "",
      tone: "brand",
      submitted: false,
    };
  }
  if (assignment.submittedVersionId) {
    const changed = assignment.versionId !== assignment.submittedVersionId;
    return {
      label: "已提交",
      detail: changed ? "提交后又有新修改" : "",
      tone: "success",
      submitted: true,
    };
  }
  if (assignment.closed) {
    return {
      label: "未提交",
      detail: "提交已截止",
      tone: "warning",
      submitted: false,
    };
  }
  return { label: "待提交", detail: "", tone: "default", submitted: false };
}

export function assignmentTitle(assignment: Assignment): string {
  return assignment.title || "任务";
}

export interface AssignmentChoiceView {
  id: string;
  label: string;
  statusText: string;
  statusDetail: string;
  statusTone: Tone;
  stage: string;
  deadline: DeadlineView;
}

export function describeAssignmentChoice(
  assignment: Assignment,
  ordinal: number,
  label?: string,
  now = Date.now(),
): AssignmentChoiceView {
  const status = submissionView(assignment);
  return {
    id: assignment.id,
    label: label || "任务文书 " + ordinal,
    statusText: status.label,
    statusDetail: status.detail,
    statusTone: status.tone,
    stage: stageText(assignment.stage),
    deadline: deadlineView(assignment.deadline, now, assignment.closed),
  };
}

export interface InvitationView {
  title: string;
  statusKind: "pending" | "accepted" | "waiting" | "closed";
  statusText: string;
  statusTone: Tone;
  inviter: string;
  creator: string;
  role: string;
  stage: string;
  scope: string;
  deadline: DeadlineView;
  restricted: boolean;
  canAccept: boolean;
  closed: boolean;
  accepted: boolean;
  waiting: boolean;
  assignments: AssignmentChoiceView[];
}

export function describeInvitation(
  info: Invitation,
  labels: Record<string, string> = {},
  now = Date.now(),
): InvitationView {
  const accepted = info.status === "accepted";
  const waiting = accepted && info.allocation === "waiting";
  const closed = Boolean(info.closed);
  const statusKind = waiting
    ? "waiting"
    : accepted
      ? "accepted"
      : closed && !info.canAccept
        ? "closed"
        : "pending";
  const statusText = waiting
    ? "已接受 · 待分派"
    : accepted
      ? "已接受"
      : statusKind === "closed"
        ? "已结束"
        : "待接受";
  const statusTone: Tone =
    statusKind === "waiting"
      ? "warning"
      : statusKind === "accepted"
        ? "success"
        : statusKind === "closed"
          ? "muted"
          : "brand";
  return {
    title: info.title || "任务邀请",
    statusKind,
    statusText,
    statusTone,
    inviter: info.inviter || "邀请方",
    creator: info.creator || "创建者",
    role: roleText(info.role),
    stage: stageText(info.stage),
    scope: info.item ? "指定文书" : "整个任务",
    deadline: deadlineView(info.deadline, now, closed),
    restricted: Boolean(info.restricted),
    canAccept: !accepted && info.canAccept,
    closed,
    accepted,
    waiting,
    assignments: info.assignments.map((item, index) =>
      describeAssignmentChoice(item, index + 1, labels[item.id], now),
    ),
  };
}

export function invitationHint(
  view: InvitationView,
  restrictedBlocked = false,
): string {
  if (view.waiting) {
    return "已接受，正在等待创建者分派文书。分派后，任务文书和截止时间会显示在这里。";
  }
  if (view.accepted) return "";
  if (view.statusKind === "closed") {
    return "任务已结束，当前无法再接受这份邀请。";
  }
  if (view.restricted && restrictedBlocked) {
    return "这是一份仅限指定成员接收的私密邀请。请回到收到邀请的微信聊天，点击原始邀请卡片完成确认。";
  }
  if (view.restricted) {
    return "这份邀请需要在微信内完成身份核验后才能接受。";
  }
  if (!view.canAccept) {
    return "当前账号暂时无法接受这份邀请，请核对微信账号后再试。";
  }
  return "";
}

export interface PendingInvitationCardView {
  id: string;
  title: string;
  meta: string;
  deadlineText: string;
  deadlineRelative: string;
  deadlineTone: Tone;
  restricted: boolean;
  restrictedLabel: string;
  failedText: string;
}

export function describePendingInvitation(
  entry: PendingInvitation,
  invitation: Invitation | null,
  now = Date.now(),
): PendingInvitationCardView {
  const role = roleText(invitation?.role ?? entry.role);
  const inviter = invitation?.inviter ?? entry.inviter ?? "邀请方";
  const restricted = Boolean(invitation?.restricted ?? entry.restricted);
  const deadline = deadlineView(
    invitation?.deadline ?? null,
    now,
    invitation?.closed ?? false,
  );
  return {
    id: entry.id,
    title: invitation?.title || entry.title || "任务邀请",
    meta: "邀请方 " + inviter + " · " + role,
    deadlineText: invitation ? deadline.text : "",
    deadlineRelative: invitation ? deadline.relative : "",
    deadlineTone: deadline.tone,
    restricted,
    restrictedLabel: restricted ? "需从聊天卡片打开" : "",
    failedText: invitation
      ? ""
      : "暂时无法读取这份邀请的详细信息，下拉可重试。",
  };
}

export interface DocumentBasicsField {
  label: string;
  value: string;
}

export interface DocumentInfoView {
  label: string;
  fields: DocumentBasicsField[];
  notation: string;
  contentSummary: string;
}

function textField(metadata: Record<string, unknown>, key: string): string {
  const value = metadata[key];
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean)
      .join("、");
  }
  return "";
}

export function documentLabel(
  metadata: Record<string, unknown> | undefined,
  ordinal = 1,
): string {
  if (!metadata) return "任务文书 " + ordinal;
  const title = textField(metadata, "title");
  if (title) return title;
  const kind = textField(metadata, "kind");
  const caseNumber = textField(metadata, "caseNumber");
  if (kind && caseNumber) return kind + " · " + caseNumber;
  const cause = textField(metadata, "cause");
  if (kind && cause) return kind + " · " + cause;
  if (kind) return kind;
  return "任务文书 " + ordinal;
}

export function describeDocumentInfo(
  workspace: Workspace,
  ordinal = 1,
): DocumentInfoView {
  const metadata = workspace.document.metadata;
  const kind = textField(metadata, "kind");
  const caseNumber = textField(metadata, "caseNumber");
  const court = textField(metadata, "court");
  const cause = textField(metadata, "cause");
  const fields: DocumentBasicsField[] = [];
  if (kind) fields.push({ label: "文书类型", value: kind });
  if (caseNumber) fields.push({ label: "案号", value: caseNumber });
  if (court) fields.push({ label: "法院", value: court });
  if (cause) fields.push({ label: "案由", value: cause });
  const notation = workspace.document.notation.version;
  return {
    label: documentLabel(metadata, ordinal),
    fields,
    notation: notation ? "规范版本 " + notation : "",
    contentSummary:
      "命题 " +
      workspace.document.annotations.length +
      " 个 · 关系 " +
      workspace.document.relations.length +
      " 个",
  };
}

export interface MyAssignmentItemView {
  assignmentId: string;
  versionId: string;
  epoch: number;
  label: string;
  documentFields: DocumentBasicsField[];
  notation: string;
  contentSummary: string;
  documentError: string;
  role: string;
  stage: string;
  statusText: string;
  statusDetail: string;
  statusTone: Tone;
  deadline: DeadlineView;
  canPutLibrary: boolean;
  libraryState: "idle" | "adding" | "added" | "already" | "error";
  libraryHint: string;
  canRemind: boolean;
  reminderState: "idle" | "subscribing" | "subscribed" | "error";
  reminderHint: string;
}

export function describeMyAssignment(
  assignment: Assignment,
  workspace: Workspace | null,
  ordinal: number,
  now = Date.now(),
): MyAssignmentItemView {
  const info = workspace ? describeDocumentInfo(workspace, ordinal) : null;
  const status = submissionView(assignment);
  return {
    assignmentId: assignment.id,
    versionId: assignment.versionId,
    epoch: assignment.epoch,
    label: info?.label || "任务文书 " + ordinal,
    documentFields: info?.fields ?? [],
    notation: info?.notation ?? "",
    contentSummary: info?.contentSummary ?? "",
    documentError: info ? "" : "文书信息暂时无法读取，稍后刷新可重试。",
    role: roleText(assignment.role),
    stage: stageText(assignment.stage),
    statusText: status.label,
    statusDetail: status.detail,
    statusTone: status.tone,
    deadline: deadlineView(assignment.deadline, now, assignment.closed),
    canPutLibrary: true,
    libraryState: "idle",
    libraryHint: "",
    canRemind:
      Boolean(assignment.deadline) &&
      assignment.actions.submit &&
      assignment.submittedVersionId === null &&
      !assignment.closed,
    reminderState: "idle",
    reminderHint: "",
  };
}

export interface ParticipantStatusView {
  key: string;
  name: string;
  initial: string;
  role: string;
  statusText: string;
  statusDetail: string;
  statusTone: Tone;
}

export interface DocumentProgressView {
  key: string;
  label: string;
  stage: string;
  statusText: string;
  statusTone: Tone;
  deadline: DeadlineView;
  assignedCount: number;
  submittedCount: number;
  reviewersCount: number;
  finalText: string;
  finalTone: Tone;
  participants: ParticipantStatusView[];
}

export interface CreatorTaskView {
  id: string;
  title: string;
  managerLabel: string;
  statusText: string;
  statusTone: Tone;
  completionText: string;
  deadlineText: string;
  deadlineRelative: string;
  deadlineTone: Tone;
  participants: ParticipantStatusView[];
  participantsSummary: string;
  participantsError: string;
  progressState: "loading" | "ready" | "failed";
  progressError: string;
  documentCountLabel: string;
  documents: DocumentProgressView[];
}

function editorStatus(
  rows: Array<{ submittedVersionId: string | null; closed: boolean }>,
) {
  if (!rows.length) {
    return {
      statusText: "待分派",
      statusDetail: "",
      statusTone: "warning" as Tone,
    };
  }
  const submitted = rows.filter(
    (row) => row.submittedVersionId !== null,
  ).length;
  const closed = rows.every((row) => row.closed);
  if (submitted === rows.length) {
    return {
      statusText: "已提交",
      statusDetail:
        rows.length > 1 ? submitted + "/" + rows.length + " 份" : "",
      statusTone: "success" as Tone,
    };
  }
  if (submitted > 0) {
    return {
      statusText: "部分提交",
      statusDetail: submitted + "/" + rows.length + " 份",
      statusTone: "warning" as Tone,
    };
  }
  if (closed) {
    return {
      statusText: "未提交",
      statusDetail: rows.length > 1 ? "0/" + rows.length + " 份" : "提交已截止",
      statusTone: "warning" as Tone,
    };
  }
  return {
    statusText: "待提交",
    statusDetail: rows.length > 1 ? "0/" + rows.length + " 份" : "",
    statusTone: "default" as Tone,
  };
}

function kindLabels(cases: TaskProgressItem[]): string[] {
  const counts = new Map<string, number>();
  for (const item of cases) {
    const base = (item.kind || "任务文书").trim();
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return cases.map((item) => {
    const base = (item.kind || "任务文书").trim();
    const total = counts.get(base) ?? 1;
    if (total <= 1) return base;
    const next = (seen.get(base) ?? 0) + 1;
    seen.set(base, next);
    return base + " " + next;
  });
}

type ParticipantRoleFields = {
  role?: string | null;
  roles?: string[];
  taskReviewer?: boolean;
  reviewer?: boolean;
  annotator?: boolean;
  manager?: boolean;
  creator?: boolean;
};

export function participantRoleKind(person: ParticipantRoleFields) {
  const explicit =
    person.annotator !== undefined ||
    person.reviewer !== undefined ||
    person.taskReviewer !== undefined ||
    Array.isArray(person.roles);
  if (explicit) {
    if (person.annotator === true) return "annotator" as const;
    if (person.reviewer === true || person.taskReviewer === true)
      return "reviewer" as const;
    if (Array.isArray(person.roles)) {
      if (person.roles.includes("annotator")) return "annotator" as const;
      if (person.roles.includes("reviewer")) return "reviewer" as const;
      if (person.roles.includes("manager")) return "manager" as const;
    }
    if (person.manager || person.creator) return "manager" as const;
    return "participant" as const;
  }
  if (person.role === "reviewer") return "reviewer" as const;
  if (person.role === "annotator") return "annotator" as const;
  if (person.role === "manager") return "manager" as const;
  if (person.manager || person.creator) return "manager" as const;
  return "participant" as const;
}

// One accepted person may appear through several invitations; count each person once.
function uniqueParticipants(participants: AcceptedParticipant[]) {
  const byActor = new Map<string, AcceptedParticipant>();
  for (const person of participants) {
    const existing = byActor.get(person.actor);
    if (
      !existing ||
      (participantRoleKind(existing) === "reviewer" &&
        participantRoleKind(person) !== "reviewer")
    )
      byActor.set(person.actor, person);
  }
  return [...byActor.values()];
}

function participantStatuses(
  progress: TaskProgressItem[],
  participants: AcceptedParticipant[],
  documentIndex?: number,
): ParticipantStatusView[] {
  return uniqueParticipants(participants).flatMap((person) => {
    const rows = progress.flatMap((item) =>
      item.participants.filter(
        (entry) =>
          entry.actor === person.actor &&
          (documentIndex === undefined ||
            item.id === progress[documentIndex]?.id),
      ),
    );
    const role = participantRoleKind(person);
    let statusText: string;
    let statusDetail = "";
    let statusTone: Tone;
    if (role === "reviewer") {
      statusText = "裁定者";
      statusTone = "brand";
    } else if (role === "annotator") {
      const status = editorStatus(
        rows.filter((entry) => !entry.role || entry.role === "annotator"),
      );
      statusText = status.statusText;
      statusDetail = status.statusDetail;
      statusTone = status.statusTone;
    } else if (role === "manager") {
      statusText = person.creator ? "创建者" : "管理者";
      statusTone = "default";
    } else {
      statusText = "参与者";
      statusTone = "default";
    }
    return [
      {
        key: person.actor,
        name: person.display || "参与者",
        initial: initialOf(person.display || "参与者"),
        role: roleText(role),
        statusText,
        statusDetail,
        statusTone,
      },
    ];
  });
}

function summarizeTaskDeadline(
  task: TaskParticipation,
  now: number,
): TaskDeadlineSummary {
  if (task.submissionClosed || task.expired) {
    return {
      text: task.deadline ? formatDateTime(task.deadline, now) : "未设截止时间",
      relative: "已结束",
      tone: "muted",
      ended: true,
    };
  }
  if (task.deadline) {
    const view = deadlineView(task.deadline, now);
    return {
      text: view.text,
      relative: view.relative,
      tone: view.tone,
      ended: false,
    };
  }
  return {
    text: "未设截止时间",
    relative: "由创建者手动结束",
    tone: "muted",
    ended: false,
  };
}

export function describeCreatorTask(
  task: TaskParticipation,
  progress: TaskProgressItem[],
  participants: AcceptedParticipant[],
  now = Date.now(),
  participantsError = "",
): CreatorTaskView {
  const deadline = progress.length
    ? summarizeDeadlines(progress, now)
    : summarizeTaskDeadline(task, now);
  const allClosed =
    task.submissionClosed ||
    task.expired ||
    (progress.length > 0 && progress.every((item) => item.closed));
  const unique = uniqueParticipants(participants);
  const participantViews = participantStatuses(progress, unique);
  const editors = unique.filter((person) => {
    const kind = participantRoleKind(person);
    return kind === "annotator" || kind === "participant";
  });
  const editorRows = progress.flatMap((item) =>
    item.participants.filter((entry) => entry.role !== "reviewer"),
  );
  const submittedCount = editorRows.filter(
    (entry) => entry.submittedVersionId !== null,
  ).length;
  const assignedCount = editorRows.length;
  const perPerson = new Map<string, { assigned: number; submitted: number }>();
  for (const row of editorRows) {
    const current = perPerson.get(row.actor) ?? { assigned: 0, submitted: 0 };
    current.assigned += 1;
    if (row.submittedVersionId !== null) current.submitted += 1;
    perPerson.set(row.actor, current);
  }
  const completedPeople = editors.filter((person) => {
    const current = perPerson.get(person.actor);
    return Boolean(
      current && current.assigned > 0 && current.submitted === current.assigned,
    );
  }).length;
  const completionText = participantsError
    ? ""
    : !editors.length || !assignedCount
      ? "待分派"
      : "完成 " + completedPeople + "/" + editors.length + " 人";
  const summary = participantsError
    ? ""
    : !participants.length
      ? "还没有成员接受邀请"
      : !assignedCount && editors.length
        ? "参与者 " + participants.length + " 人 · 等待分派文书"
        : editorRows.length
          ? [
              "参与者 " + participants.length + " 人",
              "已提交 " + submittedCount + "/" + assignedCount + " 份",
            ].join(" · ")
          : "参与者 " + participants.length + " 人";
  const labels = kindLabels(progress);
  const documents: DocumentProgressView[] = progress.map((item, index) => ({
    key: item.id,
    label: labels[index]!,
    stage: stageText(item.stage),
    statusText:
      item.progress?.statusText || (item.closed ? "已结束" : "进行中"),
    statusTone: item.closed ? "muted" : "success",
    deadline: deadlineView(item.deadline, now, item.closed),
    assignedCount: item.assigned,
    submittedCount: item.submitted,
    reviewersCount: item.reviewers,
    finalText: item.final ? "已定稿" : "未定稿",
    finalTone: item.final ? "success" : "muted",
    participants: participantStatuses(progress, participants, index),
  }));
  return {
    id: task.id,
    title: task.title || "任务",
    managerLabel: task.created ? "创建者" : "管理者",
    statusText: allClosed ? "已结束" : "进行中",
    statusTone: allClosed ? "muted" : "success",
    completionText,
    deadlineText: deadline.text,
    deadlineRelative: deadline.relative,
    deadlineTone: deadline.tone,
    participants: participantViews,
    participantsSummary: summary,
    participantsError,
    progressState: "ready",
    progressError: "",
    documentCountLabel:
      progress.length > 0 ? progress.length + " 份文书" : "暂未添加文书",
    documents,
  };
}

export function loadingCreatorTask(task: TaskParticipation): CreatorTaskView {
  return {
    id: task.id,
    title: task.title || "任务",
    managerLabel: task.created ? "创建者" : "管理者",
    statusText: "读取中",
    statusTone: "muted",
    completionText: "",
    deadlineText: "",
    deadlineRelative: "",
    deadlineTone: "muted",
    participants: [],
    participantsSummary: "",
    participantsError: "",
    progressState: "loading",
    progressError: "",
    documentCountLabel: "",
    documents: [],
  };
}

export function failedCreatorTask(
  task: TaskParticipation,
  errorText: string,
): CreatorTaskView {
  return {
    id: task.id,
    title: task.title || "任务",
    managerLabel: task.created ? "创建者" : "管理者",
    statusText: "暂不可读",
    statusTone: "muted",
    completionText: "",
    deadlineText: "",
    deadlineRelative: "",
    deadlineTone: "muted",
    participants: [],
    participantsSummary: "",
    participantsError: "",
    progressState: "failed",
    progressError: errorText,
    documentCountLabel: "",
    documents: [],
  };
}

export interface TaskGroupRowView {
  key: string;
  label: string;
  statusText: string;
  statusDetail: string;
  statusTone: Tone;
  deadline: DeadlineView;
}

export interface TaskGroupView {
  taskId: string;
  title: string;
  creator: string;
  meta: string;
  statusText: string;
  statusTone: Tone;
  deadlineText: string;
  deadlineRelative: string;
  deadlineTone: Tone;
  waiting: boolean;
  ended: boolean;
  rows: TaskGroupRowView[];
}

export function groupParticipatingTasks(
  tasks: TaskParticipation[],
  assignments: Assignment[],
  now = Date.now(),
): { active: TaskGroupView[]; ended: TaskGroupView[] } {
  const byTask = new Map<string, Assignment[]>();
  for (const assignment of assignments) {
    const list = byTask.get(assignment.taskId) ?? [];
    list.push(assignment);
    byTask.set(assignment.taskId, list);
  }
  const groups: TaskGroupView[] = [];
  const seen = new Set<string>();
  const add = (
    taskId: string,
    title: string,
    creator: string,
    rows: Assignment[],
    participating: boolean,
  ) => {
    if (seen.has(taskId)) return;
    seen.add(taskId);
    if (!participating && !rows.length) return;
    const ended =
      rows.length > 0 && rows.every((assignment) => assignment.closed);
    const deadline = rows.length
      ? summarizeDeadlines(rows, now)
      : {
          text: "等待分派",
          relative: "创建者分派文书后显示截止时间",
          tone: "muted" as Tone,
          ended: false,
        };
    const role = rows[0] ? roleText(rows[0].role) : "";
    const rowViews = rows.map((assignment, index) => {
      const status = submissionView(assignment);
      return {
        key: assignment.id,
        label:
          rows.length > 1
            ? "文书 " + (index + 1) + " · " + stageText(assignment.stage)
            : stageStageText(assignment.stage),
        statusText: status.label,
        statusDetail: status.detail,
        statusTone: status.tone,
        deadline: deadlineView(assignment.deadline, now, assignment.closed),
      };
    });
    groups.push({
      taskId,
      title: title || "任务",
      creator: creator || "创建者",
      meta: role
        ? "创建者 " + creator + " · 我的职责 " + role
        : "创建者 " + creator,
      statusText: rows.length
        ? ended
          ? "已结束"
          : "进行中"
        : "已接受 · 待分派",
      statusTone: rows.length ? (ended ? "muted" : "success") : "warning",
      deadlineText: deadline.text,
      deadlineRelative: deadline.relative,
      deadlineTone: deadline.tone,
      waiting: rows.length === 0,
      ended,
      rows: rowViews,
    });
  };
  for (const task of tasks) {
    if (!task.participating) continue;
    add(task.id, task.title, task.creator, byTask.get(task.id) ?? [], true);
    byTask.delete(task.id);
  }
  for (const [taskId, rows] of byTask) {
    const sample = rows[0]!;
    add(taskId, sample.title, sample.creator, rows, true);
  }
  return {
    active: groups.filter((group) => !group.ended),
    ended: groups.filter((group) => group.ended),
  };
}

export const NOTICE_KIND_TEXT: Record<string, string> = {
  accepted: "成员加入",
  invited: "任务邀请",
  assigned: "文书已分派",
  submitted: "有新提交",
  "review-ready": "待裁定",
  due: "临近截止",
  closed: "提交已关闭",
  aligned: "统一切割已确认",
  finalized: "已定稿",
  released: "反馈已发布",
  close: "提交已关闭",
  reopen: "提交已重新开放",
  reschedule: "截止时间已调整",
  review: "反馈与意见",
};

export function noticeKindText(kind: string): string {
  return NOTICE_KIND_TEXT[kind] ?? "任务通知";
}

export interface NoticeView {
  id: string;
  kindLabel: string;
  detail: string;
  taskTitle: string;
  timeText: string;
  read: boolean;
  resolved: boolean;
  targetType: "assignment" | "invitation" | "task";
  targetId: string;
}

function noticeDetail(notice: Notification, now: number): string {
  const actor = notice.initiator?.displayName?.trim() || "";
  const count = Math.max(1, notice.count || 1);
  const deadline = notice.deadline ? formatDateTime(notice.deadline, now) : "";
  switch (notice.kind) {
    case "invited":
      return actor ? actor + "邀请你加入任务" : "收到一份任务邀请";
    case "assigned":
      return actor
        ? actor + "为你分配了 " + count + " 份工作"
        : "为你分配了 " + count + " 份工作";
    case "review-ready":
      return "有 " + count + " 份文书等待你裁定";
    case "aligned":
      return actor
        ? actor + "已确认统一切割，可以继续标注"
        : "统一切割已确认，可以继续标注";
    case "finalized":
      if (count > 1) return count + " 份文书已定稿";
      return actor ? actor + "已确认定稿" : "文书已定稿";
    case "due":
      return (
        count + " 份文书临近截止" + (deadline ? "（" + deadline + "）" : "")
      );
    case "reschedule":
      return actor
        ? actor + "将截止时间调整至" + (deadline || "不限期")
        : "截止时间已调整" + (deadline ? "至" + deadline : "");
    case "closed":
      return actor ? actor + "已结束任务提交" : "任务提交已结束";
    case "reopen":
      return actor ? actor + "已重新开放提交" : "提交已重新开放";
    case "released":
      return actor
        ? actor + "开放了 " + count + " 份练习反馈"
        : "练习反馈已开放";
    case "review":
      return actor ? actor + "留下了反馈或修改意见" : "收到反馈或修改意见";
    case "submitted":
      return count > 1 ? "有 " + count + " 份新提交" : "有新提交";
    case "accepted":
      return actor ? actor + "加入了任务" : "有成员加入任务";
    default:
      return noticeKindText(notice.kind);
  }
}

export function describeNotice(
  notice: Notification,
  taskTitles: Record<string, string> = {},
  now = Date.now(),
): NoticeView {
  const target =
    notice.target?.type === "invitation"
      ? { targetType: "invitation" as const, targetId: notice.target.id }
      : notice.target?.type === "assignment"
        ? { targetType: "assignment" as const, targetId: notice.target.id }
        : notice.target?.type === "task"
          ? { targetType: "task" as const, targetId: notice.target.id }
          : notice.invitationId
            ? {
                targetType: "invitation" as const,
                targetId: notice.invitationId,
              }
            : notice.assignmentId
              ? {
                  targetType: "assignment" as const,
                  targetId: notice.assignmentId,
                }
              : { targetType: "task" as const, targetId: notice.taskId };
  return {
    id: notice.id,
    kindLabel: noticeKindText(notice.kind),
    detail: noticeDetail(notice, now),
    taskTitle: notice.taskTitle || taskTitles[notice.taskId] || "任务通知",
    timeText: formatNoticeTime(notice.updatedAt || notice.createdAt, now),
    read: Boolean(notice.read) || Boolean(notice.resolved),
    resolved: Boolean(notice.resolved),
    ...target,
  };
}

export function buildNoticeItems(
  notices: Notification[],
  tasks: TaskParticipation[],
  pending: PendingInvitation[],
  now = Date.now(),
): NoticeView[] {
  const titles: Record<string, string> = {};
  for (const entry of pending) {
    if (entry.task && entry.title) titles[entry.task] = entry.title;
  }
  for (const task of tasks) {
    if (task.id && task.title) titles[task.id] = task.title;
  }
  return [...notices]
    .filter((notice) => !notice.resolved)
    .sort((a, b) => {
      const left = new Date(a.updatedAt || a.createdAt).getTime();
      const right = new Date(b.updatedAt || b.createdAt).getTime();
      if (Number.isFinite(left) && Number.isFinite(right) && left !== right)
        return right - left;
      return 0;
    })
    .map((notice) => describeNotice(notice, titles, now));
}

export function unreadCount(notices: Array<{ read: boolean }>): number {
  return notices.filter((notice) => !notice.read).length;
}

export function isNoticeGone(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === "NOT_FOUND" ||
      error.code === "FORBIDDEN" ||
      error.code === "UNAVAILABLE" ||
      error.code === "UNAUTHENTICATED")
  );
}

export function describeNoticeError(error: unknown): string {
  if (
    error instanceof ApiError &&
    (error.code === "NOT_FOUND" ||
      error.code === "FORBIDDEN" ||
      error.code === "UNAVAILABLE")
  ) {
    return "这条通知已失效，或当前账号已无权查看。";
  }
  return describeError(error);
}

export interface ShareableInvitationView {
  id: string;
  title: string;
  description: string;
  restricted: boolean;
  restrictedNote: string;
  expiresAt: string;
  expiresText: string;
  expired: boolean;
}

export function describeShareableInvitation(
  invitation: ShareableInvitation,
  progress: TaskProgressItem[] = [],
  now = Date.now(),
): ShareableInvitationView {
  let scope = "整个任务";
  if (invitation.item) {
    const index = progress.findIndex((item) => item.id === invitation.item);
    const labels = kindLabels(progress);
    scope = index >= 0 ? "文书 · " + labels[index] : "指定文书";
  }
  const audience = invitation.restricted
    ? invitation.actor
      ? "指定成员"
      : "仅限私密转发"
    : invitation.actor
      ? "指定成员"
      : "可转发给多人";
  const restrictedNote = invitation.restricted
    ? "仅可私发给指定好友，不可二次转发"
    : "可在微信内转发";
  const expired = isExpiredAt(invitation.expiresAt, now);
  const expiresText = formatDateTime(invitation.expiresAt, now);
  return {
    id: invitation.id,
    title: roleText(invitation.role) + " · " + scope,
    description:
      audience + " · " + restrictedNote + " · 有效期至 " + expiresText,
    restricted: Boolean(invitation.restricted),
    restrictedNote,
    expiresAt: invitation.expiresAt,
    expiresText,
    expired,
  };
}

export function isExpiredAt(expiresAt: string, now = Date.now()): boolean {
  const time = new Date(expiresAt).getTime();
  return !Number.isFinite(time) || time <= now;
}

export function deviceClientText(client: string): string {
  if (client === "web") return "网页端";
  if (client === "electron") return "桌面端";
  return "未知设备";
}

export function describeDeviceError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "FORBIDDEN") {
      return "当前登录方式无法确认这次电脑登录，请在电脑上重新发起并用本人微信确认。";
    }
    if (error.code === "UNAVAILABLE") {
      return "这次电脑登录请求已失效，请在电脑上重新发起。";
    }
    if (error.code === "PROVIDER_UNAVAILABLE") {
      return "电脑登录确认暂时不可用，请在电脑上稍后重新发起。";
    }
  }
  return describeError(error);
}

export function describeShareListError(error: unknown): string {
  if (error instanceof ApiError && error.code === "FORBIDDEN") {
    return "当前账号已无权管理这个任务的邀请。";
  }
  if (error instanceof ApiError && error.code === "UNAVAILABLE") {
    return "这个任务已不可用，无法查看可分享的邀请。";
  }
  return describeError(error);
}

export function describePrivateShareCleanupError(): string {
  return "私密分享状态尚未清理完成，请稍后重试；清理完成前不会按普通方式转发。";
}

export function describeOpenShareError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "FORBIDDEN") {
      return "当前账号已无权管理这个任务的邀请。";
    }
    if (error.code === "CLOSED") {
      return "任务已结束或已关闭，无法继续开放分享。";
    }
    if (error.code === "UNAVAILABLE" || error.code === "NOT_FOUND") {
      return "这个任务已不可用，无法继续分享。";
    }
    if (error.code === "PROVIDER_UNAVAILABLE") {
      return "暂时无法准备分享，请稍后重试。";
    }
  }
  return describeError(error);
}

export function describePrivateShareError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "FORBIDDEN") {
      return "当前账号无权准备这份私密邀请的分享，邀请已保留，请核对微信账号。";
    }
    if (error.code === "INVALID_REQUEST") {
      return "这份邀请不需要私密分享，请刷新后重试。";
    }
    if (error.code === "UNAVAILABLE" || error.code === "NOT_FOUND") {
      return "这份邀请已失效或已撤回，无法继续分享。";
    }
    if (error.code === "PROVIDER_UNAVAILABLE") {
      return "私密分享暂时不可用，请稍后重试，邀请已保留。";
    }
  }
  return "私密分享准备失败，请稍后重试，邀请已保留。";
}

export function describeLibraryError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "FORBIDDEN" || error.code === "NOT_FOUND") {
      return "当前账号已无法访问这份任务文书，请刷新任务后重试。";
    }
    if (error.code === "UNAVAILABLE") {
      return "这份任务文书已不可用，无法放入我的文书库。";
    }
  }
  return "暂时无法放入我的文书库，请稍后重试。";
}

export function libraryAssignmentIds(
  documents: LibraryDocument[],
): Set<string> {
  const result = new Set<string>();
  for (const row of documents) {
    const origin = row.origin;
    if (origin && typeof origin === "object") {
      const assignment = (origin as Record<string, unknown>).assignment;
      if (typeof assignment === "string" && assignment) result.add(assignment);
    }
  }
  return result;
}
