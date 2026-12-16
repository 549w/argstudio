import type { components } from "@arg/contracts";

type ContractAssignment = components["schemas"]["Assignment"];
export type Assignment = Pick<
  ContractAssignment,
  "id" | "taskId" | "title" | "documentId" | "versionId"
>;

export function readAssignment({
  id,
  taskId,
  title,
  documentId,
  versionId,
}: Assignment): Assignment {
  return { id, taskId, title, documentId, versionId };
}

export type AcceptedTask = { id: string; title: string };

export function groupParticipatingTasks(
  assignments: readonly Assignment[],
  acceptedTasks: readonly AcceptedTask[] = [],
) {
  const groups = new Map<
    string,
    AcceptedTask & { assignments: Assignment[] }
  >();
  for (const task of acceptedTasks) {
    groups.set(task.id, { ...task, assignments: [] });
  }
  const seen = new Set<string>();
  for (const assignment of assignments) {
    if (seen.has(assignment.id)) continue;
    seen.add(assignment.id);
    const { taskId: id, title } = assignment;
    const group = groups.get(id) ?? { id, title, assignments: [] };
    group.assignments.push(assignment);
    groups.set(id, group);
  }
  return [...groups.values()];
}

// Optional workbench-only input for the state the current API cannot return.
export const waitingTaskFixture: AcceptedTask = {
  id: "local-demo-waiting",
  title: "待分派验收样例",
};
