export type SubmissionTone = "muted" | "warning" | "success";

export type SubmissionStatusView = {
  label: string;
  detail: string;
  tone: SubmissionTone;
};

export type SubmissionStateInput = {
  isAnnotator: boolean;
  pendingSubmission: boolean;
  latestSubmittedVersion: string | null;
  currentVersionId: string;
  dirty: boolean;
  pendingSave: boolean;
  conflict: boolean;
  saveFailed: boolean;
  closed: boolean;
  submitAllowed: boolean;
  number?: number;
  created?: string;
  baseSubmitLabel: string;
};

export type SubmissionStateView = {
  status: SubmissionStatusView | null;
  submitLabel: string;
  matchesCurrent: boolean;
  canResubmit: boolean;
};

function clockText(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

// Keeps saved state, submitted state and modifications after submission
// distinct; only a server-confirmed submitted version can render as 已提交.
export function describeSubmissionState(
  input: SubmissionStateInput,
): SubmissionStateView {
  const matchesCurrent = Boolean(
    input.latestSubmittedVersion &&
    input.currentVersionId === input.latestSubmittedVersion &&
    !input.dirty &&
    !input.pendingSave &&
    !input.conflict &&
    !input.saveFailed,
  );
  const submitLabel = input.pendingSubmission
    ? "重试原提交"
    : input.latestSubmittedVersion
      ? matchesCurrent
        ? "已提交"
        : "重新提交"
      : input.baseSubmitLabel;
  if (!input.isAnnotator)
    return {
      status: null,
      submitLabel,
      matchesCurrent,
      canResubmit: false,
    };
  if (input.pendingSubmission)
    return {
      status: {
        label: "提交确认中",
        detail: "正在确认提交结果",
        tone: "warning",
      },
      submitLabel,
      matchesCurrent: false,
      canResubmit: false,
    };
  if (!input.latestSubmittedVersion)
    return {
      status: {
        label: "未提交",
        detail: input.dirty
          ? "有未保存修改"
          : input.saveFailed
            ? "保存失败"
            : "已保存",
        tone: "muted",
      },
      submitLabel,
      matchesCurrent: false,
      canResubmit: false,
    };
  if (matchesCurrent)
    return {
      status: {
        label: "已提交",
        detail: [
          input.number ? `第 ${input.number} 次` : "",
          clockText(input.created),
          "当前版本已提交",
        ]
          .filter(Boolean)
          .join(" · "),
        tone: "success",
      },
      submitLabel,
      matchesCurrent: true,
      canResubmit: false,
    };
  return {
    status: {
      label: "提交后有新修改",
      detail:
        input.closed || !input.submitAllowed ? "提交已结束" : "可重新提交",
      tone: "warning",
    },
    submitLabel,
    matchesCurrent: false,
    canResubmit: Boolean(!input.closed && input.submitAllowed),
  };
}
