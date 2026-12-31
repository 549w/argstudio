export type ResearchPhaseKey = "prepare" | "annotate" | "review" | "output";

export type ResearchDetail =
  | "unassigned"
  | "cutting"
  | "unifying"
  | "annotating"
  | "reviewing"
  | "finalized"
  | "exported";

export type StepState = "done" | "active" | "pending";

export interface ProgressStep {
  key: string;
  label: string;
  state: StepState;
}

export interface ReviewReadinessInput {
  teaching: boolean;
  stage: string;
  final: string | null;
  closed: boolean;
  assigned: number;
  submitted: number;
  effectiveSubmitted: number;
}

// Unified readiness rule shared by server decisions/queue and client
// progress. Cutting needs at least two independent effective submissions;
// final annotation accepts one or more. Teaching tasks never become
// research-review-ready. Finalized documents are not in the pending queue
// unless a caller explicitly asks about revision confirmation.
export function minimumSubmissionCount(
  stage: string,
  teaching = false,
): number {
  return !teaching && stage === "cut" ? 2 : 1;
}

export function reviewReadiness(
  input: ReviewReadinessInput,
  allowFinalized = false,
): boolean {
  if (input.teaching) return false;
  if (input.final && !allowFinalized) return false;
  const assigned = Math.max(0, Math.trunc(input.assigned) || 0);
  const submitted = Math.max(0, Math.trunc(input.submitted) || 0);
  const effective = Math.max(0, Math.trunc(input.effectiveSubmitted) || 0);
  const minimum = minimumSubmissionCount(input.stage, input.teaching);
  const effectiveCount = Math.min(effective, submitted);
  if (input.closed) return effectiveCount >= minimum;
  return assigned > 0 && submitted >= assigned && effectiveCount >= minimum;
}

export interface ResearchDocumentInput {
  teaching: boolean;
  workflow: boolean;
  stage: string;
  closed: boolean;
  final: string | null;
  assigned: number;
  submitted: number;
  effectiveSubmitted: number;
  exported: boolean;
}

export interface ResearchDocumentProgress {
  phase: ResearchPhaseKey;
  detail: ResearchDetail;
  detailLabel: string;
  statusText: string;
  steps: ProgressStep[];
  activeStep: number | null;
}

export interface ResearchPhaseCounts {
  prepare: number;
  annotate: number;
  review: number;
  output: number;
  finalized: number;
  exported: number;
}

export interface ResearchPhaseState {
  key: string;
  label: string;
  count: number;
  state: StepState;
  hint: string;
}

export interface ResearchTaskProgress {
  empty: boolean;
  counts: ResearchPhaseCounts;
  phases: ResearchPhaseState[];
}

const PHASE_LABELS: Record<ResearchPhaseKey, string> = {
  prepare: "任务准备",
  annotate: "独立标注",
  review: "审核裁定",
  output: "成果输出",
};

function safeCount(value: number, max: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(Math.trunc(value), Math.max(0, Math.trunc(max))));
}

// A document belongs to one primary phase for filtering and counting. The
// intermediate unified-cut confirmation is a hand-off inside independent
// annotation, not a separate macro phase.
export function researchDocumentProgress(
  input: ResearchDocumentInput,
): ResearchDocumentProgress {
  const assigned = Math.max(0, Math.trunc(input.assigned) || 0);
  const submitted = safeCount(input.submitted, assigned);
  const effective = safeCount(input.effectiveSubmitted, submitted);
  const workflow = Boolean(input.workflow);
  const labels = workflow
    ? ["命题划分", "确认命题划分", "结构化标注", "审核定稿", "成果输出"]
    : ["结构化标注", "审核定稿", "成果输出"];
  const keys = workflow
    ? ["cut", "unified-cut", "annotate", "review", "output"]
    : ["annotate", "review", "output"];
  function build(
    phase: ResearchPhaseKey,
    detail: ResearchDetail,
    detailLabel: string,
    statusText: string,
    states: StepState[],
    activeStep: number | null,
  ): ResearchDocumentProgress {
    return {
      phase,
      detail,
      detailLabel,
      statusText,
      activeStep,
      steps: labels.map((label, index) => ({
        key: keys[index]!,
        label,
        state: states[index] ?? "pending",
      })),
    };
  }
  const base = labels.map(() => "pending" as StepState);
  if (input.teaching) {
    // Teaching tasks use their own progress model; keep a neutral fallback.
    return build(
      "prepare",
      "unassigned",
      "练习",
      statusTextOf(input, 0, 0),
      base,
      null,
    );
  }
  if (input.final) {
    const states = [...base];
    for (let i = 0; i < labels.length - 1; i += 1) states[i] = "done";
    if (input.exported) {
      states[labels.length - 1] = "done";
      return build(
        "output",
        "exported",
        "成果输出",
        "已导出",
        states,
        labels.length - 1,
      );
    }
    states[labels.length - 1] = "active";
    return build(
      "output",
      "finalized",
      "成果输出",
      "已定稿 · 待导出",
      states,
      labels.length - 1,
    );
  }
  if (!assigned) {
    return build("prepare", "unassigned", "尚未分配", "尚未分配", base, null);
  }
  const workflowOffset = workflow ? 2 : 0;
  const readiness = {
    teaching: false,
    stage: input.stage,
    final: null,
    closed: input.closed,
    assigned,
    submitted,
    effectiveSubmitted: effective,
  };
  const ready = reviewReadiness(readiness);
  if (workflow && input.stage === "cut") {
    if (!ready) {
      const states = [...base];
      states[0] = submitted >= assigned ? "done" : "active";
      return build(
        "annotate",
        "cutting",
        "命题划分",
        input.closed
          ? `命题划分 ${submitted}/${assigned} · 提交已结束，有效提交不足`
          : `命题划分 ${submitted}/${assigned}`,
        states,
        0,
      );
    }
    const states = [...base];
    states[0] = "done";
    states[1] = "active";
    return build(
      "annotate",
      "unifying",
      "确认命题划分",
      `待确认命题划分 · ${effective} 份有效提交`,
      states,
      1,
    );
  }
  if (ready && effective >= minimumSubmissionCount(input.stage)) {
    const states = [...base];
    for (let i = 0; i < workflowOffset + 1; i += 1) states[i] = "done";
    states[workflowOffset + 1] = "active";
    return build(
      "review",
      "reviewing",
      "审核定稿",
      "待审核定稿",
      states,
      workflowOffset + 1,
    );
  }
  const states = [...base];
  for (let i = 0; i < workflowOffset; i += 1) states[i] = "done";
  states[workflowOffset] = "active";
  return build(
    "annotate",
    "annotating",
    "结构化标注",
    input.closed
      ? `结构化标注 ${submitted}/${assigned} · 提交已结束`
      : `结构化标注 ${submitted}/${assigned}`,
    states,
    workflowOffset,
  );
}

function statusTextOf(
  input: ResearchDocumentInput,
  submitted: number,
  assigned: number,
) {
  return `${input.final ? "已定稿" : submitted >= assigned && assigned > 0 ? "已提交" : "进行中"}`;
}

export function summarizeResearchProgress(
  workflow: boolean,
  rows: Omit<ResearchDocumentInput, "workflow">[],
): ResearchTaskProgress {
  const counts: ResearchPhaseCounts = {
    prepare: 0,
    annotate: 0,
    review: 0,
    output: 0,
    finalized: 0,
    exported: 0,
  };
  for (const row of rows) {
    const progress = researchDocumentProgress({ ...row, workflow });
    counts[progress.phase] += 1;
    if (progress.detail === "finalized") counts.finalized += 1;
    if (progress.detail === "exported") counts.exported += 1;
  }
  const total = rows.length;
  const empty = total === 0;
  const prepareState: StepState =
    empty || counts.prepare > 0 ? "active" : "done";
  const annotateState: StepState =
    counts.annotate > 0
      ? "active"
      : total > 0 && counts.prepare === 0 && counts.review + counts.output > 0
        ? "done"
        : "pending";
  const reviewState: StepState =
    counts.review > 0
      ? "active"
      : counts.prepare === 0 && counts.annotate === 0 && counts.output > 0
        ? "done"
        : "pending";
  const outputState: StepState =
    counts.output > 0
      ? counts.finalized > 0 || counts.annotate > 0 || counts.review > 0
        ? "active"
        : counts.exported >= counts.output && counts.finalized === 0
          ? "done"
          : "active"
      : "pending";
  const phases: ResearchPhaseState[] = [
    {
      key: "prepare",
      label: PHASE_LABELS.prepare,
      count: counts.prepare,
      state: prepareState,
      hint: empty ? "尚未添加文书" : counts.prepare > 0 ? "待分配" : "已完成",
    },
    {
      key: "annotate",
      label: PHASE_LABELS.annotate,
      count: counts.annotate,
      state: annotateState,
      hint: counts.annotate > 0 ? "进行中" : "待开始",
    },
    {
      key: "review",
      label: PHASE_LABELS.review,
      count: counts.review,
      state: reviewState,
      hint: counts.review > 0 ? "待定稿" : "待开始",
    },
    {
      key: "output",
      label: PHASE_LABELS.output,
      count: counts.output,
      state: outputState,
      hint:
        counts.output > 0
          ? [
              counts.finalized > 0 ? `待导出 ${counts.finalized}` : "",
              counts.exported > 0 ? `已导出 ${counts.exported}` : "",
            ]
              .filter(Boolean)
              .join(" · ") || "已完成"
          : "待开始",
    },
  ];
  return { empty, counts, phases };
}

export interface TeachingLessonProgress {
  assigned: number;
  submitted: number;
  feedback: "live" | "submitted" | "manual";
  released: boolean;
  graded: number;
}

export interface TeachingTaskProgress {
  empty: boolean;
  phases: ResearchPhaseState[];
  totals: {
    exercises: number;
    assigned: number;
    submitted: number;
    graded: number;
    released: boolean;
    feedbackOpen: boolean;
  };
}

export function teachingTeacherProgress(
  rows: TeachingLessonProgress[],
): TeachingTaskProgress {
  const exercises = rows.length;
  let assigned = 0;
  let submitted = 0;
  let graded = 0;
  let feedbackOpen = exercises > 0;
  for (const row of rows) {
    assigned += Math.max(0, row.assigned);
    submitted += Math.min(
      Math.max(0, row.submitted),
      Math.max(0, row.assigned),
    );
    graded += Math.min(
      Math.max(0, row.graded),
      Math.min(Math.max(0, row.submitted), Math.max(0, row.assigned)),
    );
    if (row.feedback === "manual" && !row.released && row.submitted > 0)
      feedbackOpen = false;
  }
  const released =
    exercises === 0 ||
    rows.every(
      (row) => row.feedback !== "manual" || row.released || row.submitted === 0,
    );
  const answerDone = assigned > 0 && submitted >= assigned;
  const feedbackDone =
    submitted > 0 &&
    graded >= submitted &&
    rows.every(
      (row) => row.submitted === 0 || row.feedback !== "manual" || row.released,
    );
  const phases: ResearchPhaseState[] = [
    {
      key: "publish",
      label: "发布练习",
      count: exercises,
      state: exercises > 0 ? "done" : "active",
      hint: exercises > 0 ? "已发布" : "尚未添加练习",
    },
    {
      key: "answer",
      label: "学生作答",
      count: submitted,
      state: exercises === 0 ? "pending" : answerDone ? "done" : "active",
      hint:
        exercises === 0
          ? "待开始"
          : assigned === 0
            ? "待分配"
            : answerDone
              ? "已交齐"
              : `共 ${assigned} 份`,
    },
    {
      key: "feedback",
      label: "批阅反馈",
      count: graded,
      state: submitted === 0 ? "pending" : feedbackDone ? "done" : "active",
      hint:
        submitted === 0
          ? "待开始"
          : !feedbackOpen
            ? "待发布反馈"
            : feedbackDone
              ? "已完成"
              : "待批阅",
    },
    {
      key: "analytics",
      label: "学情分析",
      count: 0,
      state: submitted === 0 ? "pending" : "active",
      hint:
        submitted === 0
          ? "待开始"
          : feedbackOpen
            ? "可查看统计"
            : "反馈开放后查看",
    },
  ];
  return {
    empty: exercises === 0,
    phases,
    totals: { exercises, assigned, submitted, graded, released, feedbackOpen },
  };
}

export { PHASE_LABELS };
