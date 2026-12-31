import { researchDocumentProgress } from "@arg/domain";
import { DocumentProgress } from "@arg/workbench-ui";
import type { Assignment } from "../../taskParticipation";

function conciseStatus(assignment: Assignment) {
  const assigned = assignment.assignedCount ?? 0;
  const submitted = assignment.submittedCount ?? 0;
  const effective = assignment.effectiveSubmittedCount ?? submitted;
  if (assignment.finalized) return assignment.exported ? "已导出" : "已定稿";
  if (!assigned) return "未分配";
  if (assignment.reviewReady) return "等待裁定";
  if (assignment.stage === "cut") {
    if (assignment.closed) return "等待确认命题划分";
  } else if (assignment.closed) {
    return effective > 0 ? "等待裁定" : "提交已结束";
  }
  return submitted >= assigned
    ? `${submitted}/${assigned} 已提交`
    : `提交开放中 · ${submitted}/${assigned} 已提交`;
}

export function DocumentPhaseBar({ assignment }: { assignment: Assignment }) {
  const progress = researchDocumentProgress({
    teaching: false,
    workflow: Boolean(assignment.workflow),
    stage: assignment.stage ?? "annotation",
    closed: Boolean(assignment.closed),
    final: assignment.finalized ? "final" : null,
    assigned: assignment.assignedCount ?? 0,
    submitted: assignment.submittedCount ?? 0,
    effectiveSubmitted: assignment.effectiveSubmittedCount ?? 0,
    exported: Boolean(assignment.exported),
  });

  return (
    <DocumentProgress
      steps={progress.steps}
      statusText={conciseStatus(assignment)}
    />
  );
}

export default DocumentPhaseBar;
