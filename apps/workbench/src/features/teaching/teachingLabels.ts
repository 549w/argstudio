export function feedbackModeLabel(value: string | undefined) {
  return value === "live"
    ? "实时反馈"
    : value === "manual"
      ? "教师手动发布反馈"
      : "提交后立即反馈";
}

export function feedbackStateLabel(
  feedback: string | undefined,
  released: boolean,
) {
  return `${feedbackModeLabel(feedback)}${
    feedback === "manual" ? (released ? "（已发布）" : "（未发布）") : ""
  }`;
}

export function submissionStageLabel(stage: string) {
  switch (stage) {
    case "annotation":
      return "标注";
    case "graph":
      return "论证图";
    case "review":
      return "批阅";
    default:
      return "练习";
  }
}
