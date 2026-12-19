import type { components, operations } from "@arg/contracts";
import { ApiError, type Client, callApi } from "./client";

type Model = components["schemas"];

export type Invitation = Model["Invitation"];
export type Assignment = Model["Assignment"];
export type Workspace = Model["Workspace"];
export type Identity = Model["Identity"];
export type Notification = Model["Notification"];
export type LoginSession =
  operations["wechatLogin"]["responses"][200]["content"]["application/json"];
export type PendingInvitation =
  operations["pendingInvitations"]["responses"][200]["content"]["application/json"][number];

const resource = (path: string, id: string) =>
  path + "/" + encodeURIComponent(id);

export function currentUser(client: Client) {
  return callApi<Identity>(client, "GET", "/me");
}

export function wechatLogin(client: Client, code: string) {
  return callApi<LoginSession>(client, "POST", "/sessions/wechat", { code });
}

export function logoutSession(client: Client) {
  return callApi<{ ok: boolean }>(client, "POST", "/sessions/logout");
}

export function listNotifications(client: Client) {
  return callApi<Notification[]>(client, "GET", "/notifications");
}

export function markNoticeRead(client: Client, id: string) {
  return callApi<{ ok: boolean }>(
    client,
    "POST",
    resource("/notifications", id) + "/read",
  );
}

export function listPendingInvitations(client: Client) {
  return callApi<PendingInvitation[]>(client, "GET", "/invitations");
}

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
    if (invitation.status !== "accepted") {
      return { kind: "rejected", error: first };
    }
    // 接受按邀请与账号去重：邀请已接受时再调一次以拿回本人在该邀请下的分派
    const assignment = await acceptInvitation(client, id);
    return { kind: "accepted", assignment, recovered: true };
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
