import type { components } from "@arg/contracts";
import { ApiError, type Client, callApi } from "./client";

type Model = components["schemas"];

export type Invitation = Model["Invitation"];
export type Assignment = Model["Assignment"];
export type Workspace = Model["Workspace"];

const resource = (path: string, id: string) =>
  path + "/" + encodeURIComponent(id);

export function previewInvitation(client: Client, id: string) {
  return callApi<Invitation>(client, "GET", resource("/invitations", id));
}

export function acceptInvitation(client: Client, id: string) {
  return callApi<Assignment>(
    client,
    "POST",
    resource("/invitations", id) + "/accept",
  );
}

export function listAssignments(client: Client) {
  return callApi<Assignment[]>(client, "GET", "/assignments");
}

export function openAssignment(client: Client, id: string) {
  return callApi<Workspace>(client, "GET", resource("/assignments", id));
}

export type AcceptResult =
  | { kind: "accepted"; assignment: Assignment; recovered: boolean }
  | { kind: "rejected"; error: ApiError };

export async function acceptWithRecheck(
  client: Client,
  id: string,
  onRecheck: () => void = () => {},
): Promise<AcceptResult> {
  try {
    const assignment = await acceptInvitation(client, id);
    return { kind: "accepted", assignment, recovered: false };
  } catch (error) {
    const first = asApiError(error);
    if (!isTransient(first)) return { kind: "rejected", error: first };
    onRecheck();
    return recheck(client, id, first);
  }
}

async function recheck(
  client: Client,
  id: string,
  first: ApiError,
): Promise<AcceptResult> {
  try {
    const invitation = await previewInvitation(client, id);
    const assignment =
      invitation.status === "accepted"
        ? // 契约尚未提供按邀请查分派的接口，暂按 taskId 对应，待后端确认
          (await listAssignments(client)).find(
            (item) => item.taskId === invitation.taskId,
          )
        : undefined;
    return assignment
      ? { kind: "accepted", assignment, recovered: true }
      : { kind: "rejected", error: first };
  } catch (error) {
    return { kind: "rejected", error: asApiError(error) };
  }
}

function isTransient(error: ApiError): boolean {
  return (
    error.code === "NETWORK" ||
    (error.status !== undefined && error.status >= 500)
  );
}

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError("UNKNOWN");
}
