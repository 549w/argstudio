import type { ApiResult } from "./api";
import {
  researchDocumentProgress,
  summarizeResearchProgress,
  teachingTeacherProgress,
  type ProgressStep,
  type ResearchDocumentInput,
  type ResearchDocumentProgress,
  type ResearchPhaseKey,
  type ResearchPhaseState,
  type StepState,
  type TeachingTaskProgress,
} from "@arg/domain";
import type { Assignment } from "./taskParticipation";

export type TaskProgressItem = ApiResult<"taskProgress">[number];
export type AcceptedParticipant = ApiResult<"participants">[number];
export type TaskListItem = ApiResult<"myTasks">[number];
export type Tone =
  "default" | "success" | "warning" | "danger" | "muted" | "brand";

function progressInput(
  item: TaskProgressItem,
): Omit<ResearchDocumentInput, "workflow"> {
  return {
    teaching: false,
    stage: item.stage,
    closed: Boolean(item.closed),
    final: item.final ?? null,
    assigned: item.assigned ?? 0,
    submitted: item.submitted ?? 0,
    effectiveSubmitted: item.effectiveSubmitted ?? item.submitted ?? 0,
    exported: Boolean(item.exported),
  };
}

export function documentProgress(
  item: TaskProgressItem,
  workflow: boolean,
): ResearchDocumentProgress {
  return researchDocumentProgress({
    ...progressInput(item),
    workflow,
  });
}

export function researchTaskPhases(
  workflow: boolean,
  rows: TaskProgressItem[],
) {
  return summarizeResearchProgress(
    workflow,
    rows.map((row) => progressInput(row)),
  );
}

export function teachingTaskPhases(
  rows: TaskProgressItem[],
): TeachingTaskProgress {
  return teachingTeacherProgress(
    rows.map((row) => ({
      assigned: row.assigned ?? 0,
      submitted: row.submitted ?? 0,
      feedback:
        row.lesson?.feedback === "live"
          ? ("live" as const)
          : row.lesson?.feedback === "manual"
            ? ("manual" as const)
            : ("submitted" as const),
      released: Boolean(row.lesson?.released),
      graded: row.lesson?.graded ?? 0,
    })),
  );
}

export function phaseStateLabel(state: StepState) {
  return state === "done" ? "已完成" : state === "active" ? "进行中" : "未开始";
}

export function phaseKeyLabel(key: string) {
  return (
    (
      {
        prepare: "任务准备",
        annotate: "独立标注",
        review: "审核裁定",
        output: "成果输出",
      } as Record<string, string>
    )[key] ?? key
  );
}

export function stageLabel(stage: string | undefined | null) {
  switch (stage) {
    case "cut":
      return "命题划分";
    case "annotation":
      return "标注";
    case "review":
      return "复核";
    case "graph":
      return "论证图";
    case "task":
      return "准备";
    default:
      return stage ? "当前阶段" : "未开始";
  }
}

export function roleLabel(role: string | undefined | null) {
  switch (role) {
    case "manager":
      return "管理者";
    case "reviewer":
      return "裁定者";

    case "annotator":
      return "标注者";
    default:
      return "参与者";
  }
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

export function formatDateTime(value: string | number | Date) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "时间待确认";
  const now = new Date();
  const options: Intl.DateTimeFormatOptions = {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  };
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return date.toLocaleString("zh-CN", options);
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
      text: deadline ? formatDateTime(deadline) : "未设截止时间",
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
  const text = formatDateTime(deadline);
  if (diff <= 0)
    return {
      text,
      relative: "已截止",
      tone: "danger",
      overdue: true,
      ended: false,
    };
  const hour = 60 * 60 * 1000;
  const day = 24 * hour;
  if (diff <= hour)
    return {
      text,
      relative: Math.max(1, Math.ceil(diff / 60000)) + " 分钟后截止",
      tone: "warning",
      overdue: false,
      ended: false,
    };
  if (diff <= day)
    return {
      text,
      relative: Math.ceil(diff / hour) + " 小时后截止",
      tone: "warning",
      overdue: false,
      ended: false,
    };
  if (diff <= 2 * day)
    return {
      text,
      relative: "明天截止",
      tone: "warning",
      overdue: false,
      ended: false,
    };
  const days = Math.floor(diff / day);
  return {
    text,
    relative: days + " 天后截止",
    tone: days <= 7 ? "brand" : "default",
    overdue: false,
    ended: false,
  };
}

export interface DeadlineSummary {
  text: string;
  relative: string;
  tone: Tone;
  ended: boolean;
}

export function summarizeDeadlines(
  cases: Array<{ deadline: string | null; closed: boolean }>,
  now = Date.now(),
): DeadlineSummary {
  if (!cases.length)
    return {
      text: "未设截止时间",
      relative: "由创建者手动结束",
      tone: "muted",
      ended: false,
    };
  const open = cases.filter((item) => !item.closed);
  if (!open.length)
    return {
      text: "已结束",
      relative: "提交已关闭",
      tone: "muted",
      ended: true,
    };
  const timed = open
    .filter((item) => item.deadline !== null)
    .map((item) => new Date(item.deadline!).getTime())
    .filter((time) => Number.isFinite(time));
  if (!timed.length)
    return {
      text: "未设截止时间",
      relative: "由创建者手动结束",
      tone: "muted",
      ended: false,
    };
  const view = deadlineView(new Date(Math.min(...timed)).toISOString(), now);
  return {
    text: view.text,
    relative: view.relative,
    tone: view.tone,
    ended: false,
  };
}

function editorStatus(
  rows: Array<{ submittedVersionId: string | null; closed: boolean }>,
) {
  if (!rows.length)
    return {
      statusText: "待分派",
      statusDetail: "",
      statusTone: "warning" as Tone,
    };
  const submitted = rows.filter(
    (row) => row.submittedVersionId !== null,
  ).length;
  const closed = rows.every((row) => row.closed);
  if (submitted === rows.length)
    return {
      statusText: "已提交",
      statusDetail:
        rows.length > 1 ? submitted + "/" + rows.length + " 份" : "",
      statusTone: "success" as Tone,
    };
  if (submitted > 0)
    return {
      statusText: "部分提交",
      statusDetail: submitted + "/" + rows.length + " 份",
      statusTone: "warning" as Tone,
    };
  if (closed)
    return {
      statusText: "未提交",
      statusDetail: rows.length > 1 ? "0/" + rows.length + " 份" : "提交已截止",
      statusTone: "warning" as Tone,
    };
  return {
    statusText: "待提交",
    statusDetail: rows.length > 1 ? "0/" + rows.length + " 份" : "",
    statusTone: "default" as Tone,
  };
}

export function kindLabels(cases: TaskProgressItem[]) {
  const counts = new Map<string, number>();
  for (const item of cases) {
    const base = (
      item.kind ||
      (typeof item.metadata?.kind === "string" ? item.metadata.kind : "") ||
      "任务文书"
    ).trim();
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return cases.map((item) => {
    const base = (
      item.kind ||
      (typeof item.metadata?.kind === "string" ? item.metadata.kind : "") ||
      "任务文书"
    ).trim();
    const total = counts.get(base) ?? 1;
    if (total <= 1) return base;
    const next = (seen.get(base) ?? 0) + 1;
    seen.set(base, next);
    return base + " " + next;
  });
}

export interface ParticipantStatusView {
  key: string;
  name: string;
  role: string;
  statusText: string;
  statusDetail: string;
  statusTone: Tone;
}

export function participantStatuses(
  progress: TaskProgressItem[],
  participants: AcceptedParticipant[],
  documentIndex?: number,
): ParticipantStatusView[] {
  return participants.flatMap((person) => {
    const rows = progress.flatMap((item) =>
      item.participants.filter(
        (entry) =>
          entry.actor === person.actor &&
          (documentIndex === undefined ||
            item.id === progress[documentIndex]?.id),
      ),
    );
    let statusText: string;
    let statusDetail = "";
    let statusTone: Tone;
    const kind = participantRoleKind(person);
    if (kind === "reviewer") {
      statusText = "裁定者";
      statusTone = "brand";
    } else if (kind === "annotator") {
      const status = editorStatus(
        rows.filter((entry) => !entry.role || entry.role === "annotator"),
      );
      statusText = status.statusText;
      statusDetail = status.statusDetail;
      statusTone = status.statusTone;
    } else if (kind === "manager") {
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
        role: roleLabel(kind),
        statusText,
        statusDetail,
        statusTone,
      },
    ];
  });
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
  effectiveSubmittedCount: number;
  reviewersCount: number;
  finalText: string;
  finalTone: Tone;
  exported: boolean;
  phase: ResearchPhaseKey | "teaching";
  detailLabel: string;
  detailStatus: string;
  steps: ProgressStep[];
  participants: ParticipantStatusView[];
}

export interface CreatorTaskView {
  key: string;
  title: string;
  managerLabel: string;
  typeLabel: string;
  statusText: string;
  statusTone: Tone;
  deadlineText: string;
  deadlineRelative: string;
  deadlineTone: Tone;
  participants: ParticipantStatusView[];
  participantsSummary: string;
  participantsError: string;
  documentCountLabel: string;
  phases: ResearchPhaseState[];
  documents: DocumentProgressView[];
}

export function describeCreatorTask(
  task: TaskListItem,
  progress: TaskProgressItem[],
  participants: AcceptedParticipant[],
  now = Date.now(),
  participantsError = "",
): CreatorTaskView {
  const deadline = summarizeDeadlines(progress, now);
  const allClosed =
    progress.length > 0 && progress.every((item) => item.closed);
  const participantViews = participantStatuses(progress, participants);
  const editors = participants.filter((person) => {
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
  const headcount = new Set(participants.map((p) => p.actor)).size;
  const summary = participantsError
    ? ""
    : !participants.length
      ? "还没有成员接受邀请"
      : !assignedCount && editors.length
        ? "参与者 " + headcount + " 人 · 等待分派文书"
        : editorRows.length
          ? [
              "参与者 " + headcount + " 人",
              "已提交 " + submittedCount + "/" + assignedCount + " 份",
            ].join(" · ")
          : "参与者 " + headcount + " 人";
  const labels = kindLabels(progress);
  const workflow = Boolean(task.workflow);
  const documents: DocumentProgressView[] = progress.map((item, index) => {
    const view = task.teaching ? undefined : documentProgress(item, workflow);
    return {
      key: item.id,
      label: labels[index]!,
      stage: stageLabel(item.stage),
      statusText: item.closed ? "已结束" : "进行中",
      statusTone: item.closed ? "muted" : "success",
      deadline: deadlineView(item.deadline, now, item.closed),
      assignedCount: item.assigned,
      submittedCount: item.submitted,
      effectiveSubmittedCount: item.effectiveSubmitted ?? item.submitted,
      reviewersCount: item.reviewers,
      finalText: item.final ? "已定稿" : "未定稿",
      finalTone: item.final ? "success" : "muted",
      exported: Boolean(item.exported),
      phase: view ? view.phase : "teaching",
      detailLabel: view ? view.detailLabel : "练习",
      detailStatus: view ? view.statusText : item.closed ? "已结束" : "进行中",
      steps: view ? view.steps : [],
      participants: participantStatuses(progress, participants, index),
    };
  });
  const phases = task.teaching
    ? teachingTaskPhases(progress).phases
    : researchTaskPhases(workflow, progress).phases;
  return {
    key: task.id,
    title: task.title || "任务",
    managerLabel: task.created ? "创建者" : "管理者",
    typeLabel: task.teaching ? "教学任务" : "科研任务",
    statusText: allClosed ? "已结束" : "进行中",
    statusTone: allClosed ? "muted" : "success",
    deadlineText: deadline.text,
    deadlineRelative: deadline.relative,
    deadlineTone: deadline.tone,
    participants: participantViews,
    participantsSummary: summary,
    participantsError,
    documentCountLabel:
      progress.length > 0 ? progress.length + " 份文书" : "暂未添加文书",
    phases,
    documents,
  };
}

export interface ParticipatingDocumentView {
  key: string;
  label: string;
  role: string;
  stage: string;
  statusText: string;
  statusTone: Tone;
  deadlineText: string;
  deadlineRelative: string;
  deadlineTone: Tone;
  assignment: Assignment;
}

export interface ParticipatingRoleProgress {
  assigned: number;
  completed: number;
  remaining: number;
  continueAssignment?: Assignment;
  closed: boolean;
}

export interface ParticipatingTaskView {
  key: string;
  title: string;
  creator: string;
  creatorAvatar?: string | null;
  invitationLabel: string;
  statusText: string;
  statusTone: Tone;
  deadlineText: string;
  deadlineRelative: string;
  deadlineTone: Tone;
  documents: ParticipatingDocumentView[];
  annotator?: ParticipatingRoleProgress;
  reviewer?: ParticipatingRoleProgress;
  continueLabel: string;
  continueHint: string;
  continueAssignment?: Assignment;
}

export function describeParticipatingTask(
  task: TaskListItem,
  assignments: Assignment[],
  now = Date.now(),
): ParticipatingTaskView {
  const deadline = summarizeDeadlines(
    assignments.map((assignment) => ({
      deadline: assignment.deadline ?? null,
      closed: Boolean(assignment.closed),
    })),
    now,
  );
  const submitted = assignments.filter(
    (assignment) => assignment.submittedVersionId,
  ).length;
  const allClosed =
    assignments.length > 0 &&
    assignments.every((assignment) => assignment.closed);
  const allSubmitted =
    assignments.length > 0 && submitted === assignments.length;
  const reviewerPendingCount = assignments.filter(
    (assignment) =>
      assignment.role === "reviewer" &&
      (assignment.reviewReady ??
        Boolean(
          assignment.closed &&
          assignment.actions?.decide &&
          !assignment.finalized &&
          !task.teaching,
        )),
  ).length;
  const statusText = !assignments.length
    ? "待分派"
    : reviewerPendingCount > 0
      ? "待裁定"
      : allClosed
        ? "已结束"
        : allSubmitted
          ? "已全部提交"
          : submitted > 0
            ? "部分已提交"
            : "进行中";
  const statusTone: Tone = !assignments.length
    ? "warning"
    : reviewerPendingCount > 0
      ? "brand"
      : allClosed
        ? "muted"
        : allSubmitted
          ? "success"
          : submitted > 0
            ? "warning"
            : "success";
  const documents = assignments.map(
    (assignment, index): ParticipatingDocumentView => {
      const view = deadlineView(
        assignment.deadline ?? null,
        now,
        Boolean(assignment.closed),
      );
      const reviewer = assignment.role === "reviewer";
      const statusTone: Tone = reviewer
        ? "brand"
        : assignment.submittedVersionId
          ? "success"
          : assignment.closed
            ? "muted"
            : "default";
      return {
        key: assignment.id,
        label: assignments.length > 1 ? "文书 " + (index + 1) : "当前文书",
        role: roleLabel(assignment.role),
        stage: stageLabel(assignment.stage),
        statusText: reviewer
          ? assignment.reviewReady ||
            (!task.teaching && assignment.closed && !assignment.finalized)
            ? "可裁定"
            : assignment.finalized
              ? "已定稿"
              : "查看进度"
          : assignment.submittedVersionId
            ? "已提交"
            : assignment.closed
              ? "提交已结束"
              : "待处理",
        statusTone,
        deadlineText: view.text,
        deadlineRelative: view.relative,
        deadlineTone: view.tone,
        assignment,
      };
    },
  );
  const annotatorRows = assignments.filter(
    (assignment) => assignment.role === "annotator",
  );
  const reviewerRows = assignments.filter(
    (assignment) => assignment.role === "reviewer",
  );
  const annotatorPending = annotatorRows.filter(
    (assignment) =>
      !assignment.closed &&
      !assignment.submittedVersionId &&
      assignment.actions?.submit !== false,
  );
  const reviewerPending = reviewerRows.filter(
    (assignment) =>
      assignment.reviewReady ??
      Boolean(
        assignment.closed &&
        assignment.actions?.decide &&
        !assignment.finalized &&
        !task.teaching,
      ),
  );
  const annotator = annotatorRows.length
    ? {
        assigned: annotatorRows.length,
        completed: annotatorRows.filter((assignment) =>
          Boolean(assignment.submittedVersionId),
        ).length,
        remaining: annotatorPending.length,
        continueAssignment: annotatorPending[0],
        closed: annotatorRows.every((assignment) => Boolean(assignment.closed)),
      }
    : undefined;
  const reviewer = reviewerRows.length
    ? {
        assigned: reviewerRows.length,
        completed: reviewerRows.filter(
          (assignment) => assignment.finalized === true,
        ).length,
        remaining: reviewerPending.length,
        continueAssignment: reviewerPending[0],
        closed: false,
      }
    : undefined;
  const continueAssignment =
    annotatorPending[0] ?? reviewerPending[0] ?? undefined;
  const continueLabel = annotatorPending.length
    ? task.teaching
      ? "继续练习"
      : "继续标注"
    : reviewerPending.length
      ? task.teaching
        ? "继续批阅"
        : "继续裁定"
      : "";
  const continueHint = annotatorPending.length
    ? `待完成 ${annotatorPending.length} 份${
        annotator
          ? ` · 已完成 ${annotator.completed}/${annotator.assigned}`
          : ""
      }`
    : reviewerPending.length
      ? `待裁定 ${reviewerPending.length} 份${
          reviewer ? ` · 已定稿 ${reviewer.completed}/${reviewer.assigned}` : ""
        }`
      : annotator
        ? annotator.closed
          ? "本阶段提交已结束"
          : annotator.completed >= annotator.assigned
            ? "你负责的文书已提交，等待后续处理"
            : "当前没有待完成的文书"
        : reviewer
          ? reviewer.completed >= reviewer.assigned
            ? "已定稿的文书可查看最终版本"
            : "暂无可处理的待裁定文书"
          : task.canManage
            ? "前往管理任务添加文书或参与者"
            : "已加入任务，等待分派文书";
  return {
    key: task.id,
    title: task.title || "任务",
    creator: task.creator || "创建者",
    creatorAvatar: task.creatorAvatar,
    invitationLabel: "已接受",
    statusText,
    statusTone,
    deadlineText: deadline.text,
    deadlineRelative: deadline.relative,
    deadlineTone: deadline.tone,
    documents,
    annotator,
    reviewer,
    continueLabel,
    continueHint,
    continueAssignment,
  };
}
