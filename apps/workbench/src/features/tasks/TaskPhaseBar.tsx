import type { ResearchPhaseState } from "@arg/domain";
import { TaskProgress } from "@arg/workbench-ui";

type TaskPhaseBarProps = {
  phases: ResearchPhaseState[];
  activeKey?: string | null;
  empty?: boolean;
  label?: string;
};

export function TaskPhaseBar({
  phases,
  empty = false,
  label = "任务阶段进度",
}: TaskPhaseBarProps) {
  return (
    <TaskProgress
      label={empty ? `${label}（尚未添加文书）` : label}
      phases={phases.map((phase) => ({
        key: phase.key,
        label: phase.label,
        count: phase.count,
        state: phase.state,
        hint: phase.hint,
      }))}
    />
  );
}

export default TaskPhaseBar;
