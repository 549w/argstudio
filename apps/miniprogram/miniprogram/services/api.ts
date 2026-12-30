import type { components, operations } from "@arg/contracts";
import { ApiError, type Client, callApi } from "./client";

type Model = components["schemas"];

export type Invitation = Model["Invitation"];
export type Assignment = Model["Assignment"];
export type Workspace = Model["Workspace"];
export type Identity = Model["Identity"];
export type Notification = Model["Notification"];
export type TaskParticipation =
  operations["myTasks"]["responses"][200]["content"]["application/json"][number];
export type LoginSession =
  operations["wechatLogin"]["responses"][200]["content"]["application/json"];
export type PendingInvitation =
  operations["pendingInvitations"]["responses"][200]["content"]["application/json"][number];
export type Subscription =
  operations["readSubscription"]["responses"][200]["content"]["application/json"];
export type SubscriptionConfig =
  operations["subscriptionConfig"]["responses"][200]["content"]["application/json"];
export type SubscriptionRequest =
  operations["subscription"]["requestBody"]["content"]["application/json"];
export type DeadlineSubscription = NonNullable<SubscriptionRequest["deadline"]>;
export type DeviceLoginRequest =
  operations["inspectDeviceLogin"]["responses"][200]["content"]["application/json"];
export type DeviceDecision = "approve" | "reject";
export type ShareableInvitation =
  operations["shareableInvitations"]["responses"][200]["content"]["application/json"][number];
export type TaskShare =
  operations["readTaskShare"]["responses"][200]["content"]["application/json"];
export type PrivateActivity =
  operations["privateActivity"]["responses"][200]["content"]["application/json"];
export type TaskProgressItem =
  operations["taskProgress"]["responses"][200]["content"]["application/json"][number];
export type AcceptedParticipant = Model["AcceptedParticipant"];
export type Participant = Model["Participant"];
export type LibraryDocument =
  operations["listDocuments"]["responses"][200]["content"]["application/json"][number];

const resource = (path: string, id: string) =>
  path + "/" + encodeURIComponent(id);

export function currentUser(client: Client) {
  return callApi<Identity>(client, "GET", "/me");
}

export function updateProfile(
  client: Client,
  body: { displayName?: string; avatar?: string | null },
) {
  return callApi<Identity>(client, "POST", "/me/profile", body);
}

export function resolveShare(client: Client, scene: string) {
  return callApi<{
    task: string;
    title: string;
    creator: string;
    inviter: string;
    deadline: string | null;
    closed: boolean;
    targeted: boolean;
    invitation: string | null;
    expiresAt: string;
  }>(client, "GET", resource("/shares", scene));
}

export function readTaskShare(client: Client, task: string) {
  return callApi<TaskShare>(client, "GET", resource("/tasks", task) + "/share");
}

export function stopTaskShare(client: Client, task: string) {
  return callApi<{ ok: boolean; revoked: number }>(
    client,
    "POST",
    resource("/tasks", task) + "/share/stop",
    {},
  );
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

export function openNotice(client: Client, id: string) {
  return callApi<Notification>(client, "GET", resource("/notifications", id));
}

export function markNoticeRead(client: Client, id: string) {
  return callApi<{ ok: boolean }>(
    client,
    "POST",
    resource("/notifications", id) + "/read",
  );
}

export function markAllNotificationsRead(client: Client) {
  return callApi<{ ok: boolean; count: number }>(
    client,
    "POST",
    "/notifications/read-all",
    {},
  );
}

export function readSubscription(client: Client) {
  return callApi<Subscription>(client, "GET", "/subscriptions");
}

export function readSubscriptionConfig(client: Client) {
  return callApi<SubscriptionConfig>(client, "GET", "/subscriptions/config");
}

export function updateSubscription(
  client: Client,
  allowed: boolean,
  deadline?: DeadlineSubscription,
) {
  return callApi<Subscription>(
    client,
    "POST",
    "/subscriptions",
    deadline ? { allowed, deadline } : { allowed },
  );
}

export function inspectDeviceLogin(client: Client, id: string) {
  return callApi<DeviceLoginRequest>(
    client,
    "GET",
    resource("/sessions/device", id),
  );
}

export function decideDeviceLogin(
  client: Client,
  id: string,
  decision: DeviceDecision,
) {
  return callApi<{ ok: boolean }>(
    client,
    "POST",
    resource("/sessions/device", id) + "/decision",
    { decision },
  );
}

export function listShareableInvitations(client: Client, task: string) {
  return callApi<ShareableInvitation[]>(
    client,
    "GET",
    resource("/tasks", task) + "/invitations",
  );
}

export function createOpenInvitation(
  client: Client,
  task: string,
  rotate = false,
) {
  return callApi<ShareableInvitation>(
    client,
    "POST",
    resource("/tasks", task) + "/open-invitation",
    rotate ? { rotate: true } : {},
  );
}

export function createPrivateShare(
  client: Client,
  task: string,
  rotate = false,
) {
  return callApi<ShareableInvitation>(
    client,
    "POST",
    resource("/tasks", task) + "/private-share",
    rotate ? { rotate: true } : {},
  );
}

export function createPrivateActivity(client: Client, id: string) {
  return callApi<PrivateActivity>(
    client,
    "POST",
    resource("/invitations", id) + "/private-activity",
    {},
  );
}

export function listPendingInvitations(client: Client) {
  return callApi<PendingInvitation[]>(client, "GET", "/invitations");
}

export function previewInvitation(client: Client, id: string) {
  return callApi<Invitation>(client, "GET", resource("/invitations", id));
}

export function acceptInvitation(client: Client, id: string, proof?: string) {
  return callApi<Invitation>(
    client,
    "POST",
    resource("/invitations", id) + "/accept",
    proof === undefined ? undefined : { proof },
  );
}

export function listAssignments(client: Client) {
  return callApi<Assignment[]>(client, "GET", "/assignments");
}

export function listMyTasks(client: Client) {
  return callApi<TaskParticipation[]>(client, "GET", "/tasks");
}

export function listTaskProgress(client: Client, task: string) {
  return callApi<TaskProgressItem[]>(
    client,
    "GET",
    resource("/tasks", task) + "/progress",
  );
}

export function listTaskParticipants(client: Client, task: string) {
  return callApi<AcceptedParticipant[]>(
    client,
    "GET",
    resource("/tasks", task) + "/participants",
  );
}

export function listDocuments(client: Client) {
  return callApi<LibraryDocument[]>(client, "GET", "/documents");
}

export function retainCopy(
  client: Client,
  assignment: string,
  version: string,
) {
  return callApi<Workspace["document"]>(
    client,
    "POST",
    resource("/assignments", assignment) + "/save-as",
    { version },
  );
}

export function declineInvitation(client: Client, id: string) {
  return callApi<{ ok: boolean }>(
    client,
    "POST",
    resource("/invitations", id) + "/decline",
  );
}

export function openAssignment(client: Client, id: string) {
  return callApi<Workspace>(client, "GET", resource("/assignments", id));
}

export type AcceptResult =
  | { kind: "accepted"; invitation: Invitation; recovered: boolean }
  | { kind: "rejected"; error: ApiError };

function checkIdentity(client: Client, token: string | null) {
  if (client.getToken() !== token) throw new ApiError("UNAUTHENTICATED");
}

function parseAccepted(invitation: Invitation): Invitation {
  if (
    invitation.status !== "accepted" ||
    invitation.allocation === "pending" ||
    (invitation.allocation === "assigned" &&
      invitation.assignments.length === 0)
  ) {
    throw new ApiError("UNKNOWN");
  }
  return invitation;
}

export async function acceptWithRecheck(
  client: Client,
  id: string,
  onRecheck: () => void = () => {},
  isCurrent: () => boolean = () => true,
  getProof?: () => Promise<string | undefined>,
): Promise<AcceptResult> {
  const token = client.getToken();
  try {
    const proof = getProof ? await getProof() : undefined;
    checkIdentity(client, token);
    if (!isCurrent())
      return { kind: "rejected", error: new ApiError("UNKNOWN") };
    const response = await acceptInvitation(client, id, proof);
    checkIdentity(client, token);
    if (!isCurrent())
      return { kind: "rejected", error: new ApiError("UNKNOWN") };
    return {
      kind: "accepted",
      invitation: parseAccepted(response),
      recovered: false,
    };
  } catch (error) {
    const first = asApiError(error);
    if (!isTransient(first)) return { kind: "rejected", error: first };
    onRecheck();
    return recheck(client, id, first, token, isCurrent);
  }
}

async function recheck(
  client: Client,
  id: string,
  first: ApiError,
  token: string | null,
  isCurrent: () => boolean,
): Promise<AcceptResult> {
  try {
    const invitation = await previewInvitation(client, id);
    checkIdentity(client, token);
    if (!isCurrent())
      return { kind: "rejected", error: new ApiError("UNKNOWN") };
    if (
      invitation.status !== "accepted" ||
      invitation.allocation === "pending"
    ) {
      return { kind: "rejected", error: first };
    }
    return {
      kind: "accepted",
      invitation: parseAccepted(invitation),
      recovered: true,
    };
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
