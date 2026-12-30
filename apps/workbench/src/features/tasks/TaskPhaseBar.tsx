import type { ResearchPhaseState } from "@arg/domain";
import "../../styles/components/TaskPhaseBar.css";

function stateText(state: ResearchPhaseState["state"]) {
  return state === "done" ? "已完成" : state === "active" ? "进行中" : "未开始";
}

type TaskPhaseBarProps = {
  phases: ResearchPhaseState[];
  activeKey?: string | null;
  empty?: boolean;
  label?: string;
};

export function TaskPhaseBar({
  phases,
  activeKey = null,
  empty = false,
  label = "任务阶段进度",
}: TaskPhaseBarProps) {
  return (
    <nav
      className={`phase-bar${empty ? " empty" : ""}${activeKey ? " filtered" : ""}`}
      aria-label={label}
    >
      <ol className="phase-steps">
        {phases.map((phase, index) => (
          <li
            key={phase.key}
            className={`phase-step is-${phase.state}${activeKey === phase.key ? " chosen" : ""}`}
          >
            {index ? (
              <span className="phase-link" aria-hidden="true"></span>
            ) : null}
            <div
              className="phase-item"
              aria-label={`${phase.label} · ${stateText(phase.state)} · ${phase.hint}`}
            >
              <span className="phase-marker" aria-hidden="true">
                {phase.state === "done" ? (
                  <svg viewBox="0 0 16 16">
                    <path d="m3.5 8.5 3 3 6-6.5" />
                  </svg>
                ) : (
                  <i></i>
                )}
              </span>
              <span className="phase-copy">
                <strong>{phase.label}</strong>
                <small>
                  <span className="phase-state">{stateText(phase.state)}</span>
                  {phase.hint && phase.hint !== "待开始"
                    ? ` · ${phase.hint}`
                    : ""}
                </small>
              </span>
            </div>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export default TaskPhaseBar;
