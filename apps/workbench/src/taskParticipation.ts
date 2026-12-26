import type { components } from "@arg/contracts";

type ContractAssignment = components["schemas"]["Assignment"];
export type Assignment = Pick<
  ContractAssignment,
  "id" | "taskId" | "title" | "documentId" | "versionId"
> &
  Partial<
    Pick<
      ContractAssignment,
      | "closed"
      | "stage"
      | "actions"
      | "role"
      | "taskDocumentId"
      | "submittedVersionId"
      | "inviter"
      | "deadline"
      | "creator"
      | "creatorId"
      | "epoch"
    >
  >;

export function readAssignment({
  id,
  taskId,
  title,
  documentId,
  versionId,
  closed,
  stage,
  actions,
  role,
  taskDocumentId,
  submittedVersionId,
  inviter,
  deadline,
  creator,
  creatorId,
  epoch,
}: Assignment): Assignment {
  return {
    id,
    taskId,
    title,
    documentId,
    versionId,
    ...(typeof closed === "boolean" ? { closed } : {}),
    ...(typeof stage === "string" ? { stage } : {}),
    ...(deadline !== undefined ? { deadline } : {}),
    ...(typeof creator === "string" ? { creator } : {}),
    ...(typeof creatorId === "string" ? { creatorId } : {}),
    ...(typeof epoch === "number" ? { epoch } : {}),
    actions,
    role,
    taskDocumentId,
    submittedVersionId,
    inviter,
  };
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
