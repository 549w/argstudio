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

// Read-only macro task progress. Nodes are informational only; filtering lives
// in the document list so users never mistake progress nodes for buttons.
export function TaskProgress({
  phases,
  label = "任务阶段进度",
  className,
}: TaskProgressProps) {
  return (
    <nav
      className={className ? `arg-task-progress ${className}` : "arg-task-progress"}
      aria-label={label}
    >
      <ol className="arg-phase-steps">
        {phases.map((phase) => (
          <li
            key={phase.key}
            className={`arg-phase-step state-${phase.state}`}
            aria-current={phase.state === "active" ? "step" : undefined}
          >
            <span className="arg-phase-node" aria-hidden="true">
              {phase.state === "done" ? (
                <Icon name="check" size={12} />
              ) : (
                <i />
              )}
            </span>
            <span className="arg-phase-label">{phase.label}</span>
            {phase.count !== undefined ? (
              <span className="arg-phase-count">{phase.count}</span>
            ) : null}
            {phase.hint ? (
              <span className="arg-phase-hint">{phase.hint}</span>
            ) : null}
          </li>
        ))}
      </ol>
    </nav>
  );
}
