import { Icon } from "@arg/ui";

export type PhaseState = "done" | "active" | "pending";

export type PhaseStep = {
  key: string;
  label: string;
  count?: number;
  state: PhaseState;
  hint?: string;
};

export type TaskProgressProps = {
  phases: PhaseStep[];
  label?: string;
  className?: string;
};

const phaseIcons: Record<string, string> = {
  prepare: "file-text",
  annotate: "pen-line",
  review: "check-circle",
  output: "download",
  publish: "file-text",
  answer: "pen-line",
  feedback: "check-circle",
  analytics: "list-checks",
};

const stateLabels: Record<PhaseState, string> = {
  done: "已完成",
  active: "进行中",
  pending: "未开始",
};

// Read-only macro task progress. Nodes are informational only; multiple
// phases can be active at once when documents or students progress in parallel.
export function TaskProgress({
  phases,
  label = "任务阶段进度",
  className,
}: TaskProgressProps) {
  const activeCount = phases.filter((phase) => phase.state === "active").length;
  return (
    <nav
      className={
        className ? `arg-task-progress ${className}` : "arg-task-progress"
      }
      aria-label={label}
    >
      <ol className="arg-phase-steps">
        {phases.map((phase) => (
          <li
            key={phase.key}
            className={`arg-phase-step state-${phase.state}`}
            data-phase={phase.key}
            aria-current={
              phase.state === "active" && activeCount === 1 ? "step" : undefined
            }
          >
            <span className="arg-phase-node" aria-hidden="true">
              <Icon
                name={
                  phase.state === "done"
                    ? "check"
                    : (phaseIcons[phase.key] ?? "circle-dot")
                }
                size={14}
              />
            </span>
            <span className="arg-phase-copy">
              <span className="arg-phase-label-row">
                <span className="arg-phase-label">{phase.label}</span>
                {phase.count !== undefined && phase.count > 0 ? (
                  <span className="arg-phase-count">{phase.count}</span>
                ) : null}
              </span>
              <span className="arg-phase-hint">
                {phase.hint || stateLabels[phase.state]}
              </span>
              <span className="arg-sr-only">{stateLabels[phase.state]}</span>
            </span>
          </li>
        ))}
      </ol>
    </nav>
  );
}
