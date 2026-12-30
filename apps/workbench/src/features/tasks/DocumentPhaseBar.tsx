import { researchDocumentProgress } from "@arg/domain";
import type { Assignment } from "../../taskParticipation";
import "../../styles/components/DocumentPhaseBar.css";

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
  const assigned = assignment.assignedCount ?? 0;
  const countsText = !assigned
    ? "尚未分配标注人员"
    : `应提交 ${assigned} 人 · 已提交 ${
        assignment.submittedCount ?? 0
      } 人 · 有效提交 ${assignment.effectiveSubmittedCount ?? 0} 人`;

  return (
    <section className="doc-phase-bar" aria-label="文书阶段进度">
      <ol className="doc-phase-steps">
        {progress.steps.map((step, index) => (
          <li
            key={step.key}
            className={`doc-phase-step is-${step.state}${
              index === progress.activeStep ? " current" : ""
            }`}
          >
            <span className="doc-phase-marker" aria-hidden="true">
              {step.state === "done" ? (
                <svg viewBox="0 0 16 16">
                  <path d="m3.5 8.5 3 3 6-6.5" />
                </svg>
              ) : (
                <i></i>
              )}
            </span>
            <span className="doc-phase-name">{step.label}</span>
            {index ? (
              <span className="doc-phase-link" aria-hidden="true"></span>
            ) : null}
          </li>
        ))}
      </ol>
      <div className="doc-phase-meta">
        <strong>{progress.statusText}</strong>
        <small>{countsText}</small>
      </div>
    </section>
  );
}

export default DocumentPhaseBar;
