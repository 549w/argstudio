import type { components, operations } from "@arg/contracts";
import { readAssignment } from "./taskParticipation";

type Schema = components["schemas"];
export type ApiResult<K extends keyof operations> = operations[K] extends {
  responses: { 200: { content: { "application/json": infer T } } };
}
  ? T
  : never;
export type ApiBody<K extends keyof operations> = operations[K] extends {
  requestBody: { content: { "application/json": infer T } };
}
  ? T
  : never;
type Save =
  operations["saveVersion"]["requestBody"]["content"]["application/json"];
type Submit =
  operations["submitVersion"]["requestBody"]["content"]["application/json"];

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    options?: ErrorOptions,
  ) {
    super(
      {
        UNAUTHENTICATED: "登录已失效，请重新微信登录",
        FORBIDDEN: "当前用户无权操作，请刷新后重试",
        CLOSED: "当前阶段已关闭，请在开放后刷新分派再提交",
        NOT_FOUND: "目标文书或版本已不可用",
        UNAVAILABLE: "邀请已失效",
        VERSION_CONFLICT: "云端已有较新的版本，请刷新后重试",
        OPERATION_CONFLICT: "此操作编号已用于不同内容",
        INVALID_REQUEST: "请检查填写内容或所选对象后重试",
        INVALID_SYNTAX: "文书结构有误，请修复后再导出或定稿",
        PROVIDER_UNAVAILABLE: "服务暂时不可用，请稍后重试",
        LIMIT_EXCEEDED: "请求超出容量，请拆批后重试",
      }[code] ?? "服务请求失败，请稍后重试",
      options,
    );
  }
}

export function isDefiniteSubmissionRejection(failure: unknown) {
  return (
    failure instanceof ApiError &&
    failure.status >= 400 &&
    failure.status < 500 &&
    ![401, 408, 425, 429].includes(failure.status) &&
    failure.code !== "UNKNOWN"
  );
}

// Adapter types for the incremental contract in A_CONTRACT.md (0.20.0 draft).
// They are replaced by generated @arg/contracts types once A-line syncs.
export type TaskCapabilities = {
  isCreator: boolean;
  manage: boolean;
  manageManagers: boolean;
  invite: boolean;
  addDocuments: boolean;
  allocate: boolean;
  manageReviewers: boolean;
  manageSchedule: boolean;
  manageSubmissions: boolean;
  removeParticipants: boolean;
  review: boolean;
};

export type TaskSchedule = {
  taskId: string;
  deadline: string | null;
  submissionClosed: boolean;
  expired: boolean;
  open: boolean;
  epoch: number;
  counts?: {
    items: number;
    openItems: number;
    closedItems: number;
    finalizedItems: number;
    exportedItems: number;
  };
  capabilities?: TaskCapabilities;
};

export type TaskShareState = {
  taskId: string;
  title: string;
  creator: string;
  deadline: string | null;
  closed: boolean;
  targeted: boolean;
  openInvitation: { id: string; expiresAt: string } | null;
  shareActive: boolean;
};

export type Collaborator = {
  actor: string;
  display: string;
  avatar?: string | null;
  lastCollaboratedAt: string;
  sharedTaskCount: number;
};

export type CollaboratorPage = {
  people: Collaborator[];
  nextCursor: string | null;
};

export type BatchAllocationResult = {
  mode: "all" | "balanced";
  preview: boolean;
  created: { actor: string; item: string; copy: string }[];
  planned: { actor: string; item: string }[];
  skipped: { item: string; reason: "closed" | "finalized" | string }[];
  counts: { actor: string; before: number; added: number; total: number }[];
  totals: {
    items: number;
    slots: number;
    additions: number;
    skippedItems: number;
    preview: boolean;
  };
};

export function workbenchApi(token: string) {
  const rawBase = import.meta.env.VITE_ARG_API_BASE_URL || "/api";
  const base = rawBase.replace(/\/$/, "");
  async function request<T>(
    path: string,
    body?: object,
    method = body ? "POST" : "GET",
  ): Promise<T> {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(
        path.startsWith("/exports") || path === "/imports" ? 45_000 : 15_000,
      ),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as Partial<
        Schema["Error"]
      >;
      throw new ApiError(
        response.status === 401
          ? "UNAUTHENTICATED"
          : response.status === 413
            ? "LIMIT_EXCEEDED"
            : (error.code ?? "UNKNOWN"),
        response.status,
      );
    }
    return response.json() as Promise<T>;
  }
  const segment = encodeURIComponent;
  const route = (id: string) => `/assignments/${segment(id)}`;
  async function workspace(path: string, body?: Save) {
    const result = await request<Schema["Workspace"]>(path, body);
    return {
      assignment: readAssignment(result.assignment),
      document: result.document,
    };
  }
  return {
    list: async () =>
      (await request<Schema["Assignment"][]>("/assignments")).map(
        readAssignment,
      ),
    open: (id: string) => workspace(route(id)),
    save: (id: string, body: Save) => workspace(`${route(id)}/versions`, body),
    submit: (id: string, body: Submit) =>
      request<Schema["Submission"]>(`${route(id)}/submissions`, body),
    tasks: () => request<ApiResult<"myTasks">>("/tasks"),
    myIdentity: () => request<ApiResult<"currentUser">>("/me"),
    updateProfile: (body: ApiBody<"updateProfile">) =>
      request<ApiResult<"updateProfile">>("/me/profile", body),
    connectedApps: () => request<ApiResult<"connectedApps">>("/me/connections"),
    revokeConnection: (id: string) =>
      request<ApiResult<"revokeConnection">>(
        `/me/connections/${segment(id)}/revoke`,
        {},
      ),
    pendingConfirmations: () =>
      request<ApiResult<"pendingConfirmations">>("/me/confirmations"),
    decideConfirmation: (id: string, body: ApiBody<"decideConfirmation">) =>
      request<ApiResult<"decideConfirmation">>(
        `/me/confirmations/${segment(id)}`,
        body,
      ),
    historyMembers: () =>
      request<ApiResult<"historyMembers">>("/history-members"),
    logout: () => request<ApiResult<"logout">>("/sessions/logout", {}),
    startDeviceLogin: (client: ApiBody<"startDeviceLogin">["client"]) =>
      request<ApiResult<"startDeviceLogin">>("/sessions/device", { client }),
    pollDeviceLogin: (body: ApiBody<"pollDeviceLogin">) =>
      request<ApiResult<"pollDeviceLogin">>("/sessions/device/poll", body),
    cancelDeviceLogin: (body: ApiBody<"cancelDeviceLogin">) =>
      request<ApiResult<"cancelDeviceLogin">>("/sessions/device/cancel", body),
    shareableInvitations: (task: string) =>
      request<ApiResult<"shareableInvitations">>(
        `/tasks/${segment(task)}/invitations`,
      ),
    renameTask: (task: string, body: ApiBody<"renameTask">) =>
      request<ApiResult<"renameTask">>(`/tasks/${segment(task)}/rename`, body),
    taskShareCode: (task: string, body: ApiBody<"taskShareCode"> = {}) =>
      request<ApiResult<"taskShareCode">>(
        `/tasks/${segment(task)}/share-code`,
        body,
      ),
    taskShare: (task: string) =>
      request<TaskShareState>(`/tasks/${segment(task)}/share`),
    changeOpenInvitation: (task: string, body: { rotate?: boolean } = {}) =>
      request<ApiResult<"shareableInvitations">>(
        `/tasks/${segment(task)}/open-invitation`,
        body,
      ),
    stopTaskShare: (task: string) =>
      request<{ ok: boolean; revoked: number }>(
        `/tasks/${segment(task)}/share/stop`,
        {},
      ),
    taskSchedule: (task: string) =>
      request<TaskSchedule>(`/tasks/${segment(task)}/schedule`),
    changeTaskSchedule: (
      task: string,
      body: {
        expectedEpoch: number;
        action: "reschedule" | "close" | "reopen";
        deadline?: string | null;
      },
    ) => request<TaskSchedule>(`/tasks/${segment(task)}/schedule`, body),
    collaborators: (
      query: {
        q?: string;
        limit?: number;
        cursor?: string;
        task?: string;
      } = {},
    ) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== "") params.set(key, String(value));
      }
      const suffix = params.toString();
      return request<CollaboratorPage>(
        `/collaborators${suffix ? "?" + suffix : ""}`,
      );
    },
    resolveShare: (scene: string) =>
      request<ApiResult<"resolveShare">>(`/shares/${segment(scene)}`),
    allocateInvitations: (task: string, body: ApiBody<"allocate">) =>
      request<ApiResult<"allocate">>(
        `/tasks/${segment(task)}/invitations`,
        body,
      ),
    withdrawInvitation: (id: string) =>
      request<ApiResult<"withdrawInvitation">>(
        `/invitations/${segment(id)}/revoke`,
        {},
      ),
    assignAnnotators: (task: string, body: ApiBody<"assignAnnotators">) =>
      request<ApiResult<"assignAnnotators">>(
        "/tasks/" + segment(task) + "/annotators",
        body,
      ),
    balancedAllocation: (task: string, body: ApiBody<"balancedAllocation">) =>
      request<ApiResult<"balancedAllocation">>(
        "/tasks/" + segment(task) + "/allocations/balanced",
        body,
      ),
    assignMemberRole: (task: string, body: ApiBody<"assignMemberRole">) =>
      request<ApiResult<"assignMemberRole">>(
        "/tasks/" + segment(task) + "/roles",
        body,
      ),
    listManagers: (task: string) =>
      request<ApiResult<"listManagers">>(
        "/tasks/" + segment(task) + "/managers",
      ),
    setManager: (task: string, body: ApiBody<"setManager">) =>
      request<ApiResult<"setManager">>(
        "/tasks/" + segment(task) + "/managers",
        body,
      ),
    addTaskItem: (task: string, body: ApiBody<"addTaskItem">) =>
      request<ApiResult<"addTaskItem">>(
        "/tasks/" + segment(task) + "/items",
        body,
      ),
    participants: (task: string) =>
      request<ApiResult<"participants">>(
        `/tasks/${segment(task)}/participants`,
      ),
    removeParticipant: (task: string, actor: string) =>
      request<ApiResult<"removeParticipant">>(
        `/tasks/${segment(task)}/participants/${segment(actor)}/revoke`,
        {},
      ),
    batchAllocate: (task: string, body: ApiBody<"batchAllocate">) =>
      request<ApiResult<"batchAllocate">>(
        `/tasks/${segment(task)}/allocations`,
        body,
      ),
    batchAllocations: (
      task: string,
      body: {
        mode: "all" | "balanced";
        items: string[];
        actors: string[];
        perItem?: number;
        preview?: boolean;
      },
    ) =>
      request<BatchAllocationResult>(
        `/tasks/${segment(task)}/allocations/batch`,
        body,
      ),
    progress: (task: string) =>
      request<ApiResult<"taskProgress">>(`/tasks/${segment(task)}/progress`),
    schedule: (item: string, body: ApiBody<"changeSchedule">) =>
      request<ApiResult<"changeSchedule">>(
        `/items/${segment(item)}/schedule`,
        body,
      ),
    decide: (id: string, body: ApiBody<"decideCase">) =>
      request<ApiResult<"decideCase">>(route(id) + "/decisions", body),
    async submissionReceipt(
      assignmentId: string,
      row: ApiResult<"assignmentHistory">["submissions"][number],
    ) {
      if (!row.operationId) return;
      const result = await request<ApiResult<"receipt">>(
        `/operations/${segment(row.operationId)}`,
      );
      if (
        !("assignmentId" in result) ||
        result.assignmentId !== assignmentId ||
        result.id !== row.id ||
        result.versionId !== row.version
      )
        throw new Error("回执与历史提交不匹配，请刷新后核对。");
      return result;
    },
    teachingSubmission: (item: string, submission: string) =>
      request<ApiResult<"teachingSubmission">>(
        `/items/${segment(item)}/submissions/${segment(submission)}`,
      ),
    grade: (item: string, body: ApiBody<"gradeSubmission">) =>
      request<ApiResult<"gradeSubmission">>(
        `/items/${segment(item)}/grade`,
        body,
      ),
    gradeHistory: (item: string, submission: string) =>
      request<ApiResult<"gradeHistory">>(
        `/items/${segment(item)}/grades/${segment(submission)}`,
      ),
    releaseLesson: (item: string) =>
      request<ApiResult<"releaseLesson">>(
        `/items/${segment(item)}/release`,
        {},
      ),
    lessonPolicy: (id: string) =>
      request<ApiResult<"readPolicy">>(route(id) + "/policy"),
    itemPolicy: (item: string) =>
      request<ApiResult<"readItemPolicy">>(`/items/${segment(item)}/policy`),
    configureLesson: (item: string, body: ApiBody<"configureLesson">) =>
      request<ApiResult<"configureLesson">>(
        `/items/${segment(item)}/policy`,
        body,
      ),
    lessonFeedback: (id: string, body: ApiBody<"feedback">) =>
      request<ApiResult<"feedback">>(route(id) + "/feedback", body),
    assignmentEvents: (id: string) =>
      request<ApiResult<"readEvents">>(route(id) + "/events"),
    captureEvents: (id: string, body: ApiBody<"captureEvents">) =>
      request<ApiResult<"captureEvents">>(route(id) + "/events", body),
    lessonReplay: (item: string, assignment: string) =>
      request<ApiResult<"replay">>(
        `/items/${segment(item)}/replay/${segment(assignment)}`,
      ),
    notifications: () =>
      request<ApiResult<"listNotifications">>("/notifications"),
    readAllNotifications: () =>
      request<{ ok: boolean; count: number }>("/notifications/read-all", {}),
    notification: (id: string) =>
      request<Schema["Notification"]>(`/notifications/${segment(id)}`),
    markNotificationRead: (id: string) =>
      request<ApiResult<"markRead">>(`/notifications/${segment(id)}/read`, {}),
    workflow: (id: string) =>
      request<ApiResult<"assignmentWorkflow">>(route(id) + "/workflow"),
    final: (id: string) =>
      request<ApiResult<"readFinal">>(route(id) + "/final"),
    itemFinal: (item: string) =>
      request<{
        itemId: string;
        taskId: string;
        stage: string;
        final: {
          id: string;
          method: "manual" | "automatic";
          reviewer: string;
          reason: string;
          created: string;
        } | null;
        result: import("@arg/annotation-engine").ArgumentDocument;
        exported: boolean;
        exportedFinal: string | null;
      }>(`/items/${segment(item)}/final`),
    comparison: (id: string) =>
      request<ApiResult<"compareSubmissions">>(route(id) + "/comparison"),
    reviewSource: (id: string, submission: string) =>
      request<ApiResult<"reviewSource">>(
        route(id) + "/review-sources/" + segment(submission),
      ),
    review: (id: string, body: ApiBody<"recordReview">) =>
      request<ApiResult<"recordReview">>(route(id) + "/reviews", body),
    documents: () => request<ApiResult<"listDocuments">>("/documents"),
    createDocument: (body: ApiBody<"createDocument">) =>
      request<ApiResult<"createDocument">>("/documents", body),
    document: (id: string) =>
      request<ApiResult<"readDocument">>(`/documents/${segment(id)}`),
    revision: (id: string, version: string) =>
      request<ApiResult<"readRevision">>(
        `/documents/${segment(id)}/versions/${segment(version)}`,
      ),
    saveDocument: (id: string, body: ApiBody<"saveDocument">) =>
      request<ApiResult<"saveDocument">>(
        `/documents/${segment(id)}/versions`,
        body,
      ),
    renameDocument: (id: string, body: ApiBody<"renameDocument">) =>
      request<ApiResult<"renameDocument">>(
        `/documents/${segment(id)}/rename`,
        body,
      ),
    copyDocument: (id: string, body: ApiBody<"copyDocument">) =>
      request<ApiResult<"copyDocument">>(
        `/documents/${segment(id)}/copy`,
        body,
      ),
    deleteDocument: (id: string) =>
      request<ApiResult<"deleteDocument">>(
        `/documents/${segment(id)}`,
        undefined,
        "DELETE",
      ),
    documentReceipt: (id: string, operation: string) =>
      request<ApiResult<"documentReceipt">>(
        `/documents/${segment(id)}/operations/${segment(operation)}`,
      ),
    documentAgentBatches: (id: string) =>
      request<ApiResult<"documentAgentBatches">>(
        `/documents/${segment(id)}/agent-batches`,
      ),
    assignmentAgentBatches: (id: string) =>
      request<ApiResult<"assignmentAgentBatches">>(
        route(id) + "/agent-batches",
      ),
    undoAgentBatch: (id: string) =>
      request<ApiResult<"undoAgentBatch">>(
        `/agent-batches/${segment(id)}/undo`,
        {},
      ),
    retainCopy: (id: string, body: ApiBody<"retainCopy">) =>
      request<ApiResult<"retainCopy">>(
        `/assignments/${segment(id)}/save-as`,
        body,
      ),
    pendingInvitations: () =>
      request<ApiResult<"pendingInvitations">>("/invitations"),
    assignmentHistory: (id: string) =>
      request<ApiResult<"assignmentHistory">>(route(id) + "/history"),
    assignmentVersion: (id: string, version: string) =>
      request<ApiResult<"assignmentVersion">>(
        route(id) + "/versions/" + segment(version),
      ),
    createExport: (body: ApiBody<"requestExport">) =>
      request<ApiResult<"requestExport">>("/exports", body),
    buildExport: (id: string) =>
      request<ApiResult<"buildExport">>(
        `/exports/${segment(id)}/build`,
        undefined,
        "POST",
      ),
    exportStatus: (id: string) =>
      request<ApiResult<"exportStatus">>(`/exports/${segment(id)}`),
    downloadExport: (id: string) =>
      request<ApiResult<"downloadExport">>(
        `/exports/${segment(id)}/download`,
        undefined,
        "POST",
      ),
    importResults: (body: ApiBody<"importResults">) =>
      request<ApiResult<"importResults">>("/imports", body),
    listExports: () =>
      request<
        {
          id: string;
          format: string;
          state: string;
          failureCode: string | null;
          createdAt: string;
          entries: { name: string; source: string }[];
          downloads: { actor: string; created: string }[];
        }[]
      >("/exports"),
    learning: (task: string, filter: ApiBody<"filterLearning">) =>
      request<ApiResult<"filterLearning">>(
        `/tasks/${segment(task)}/learning/query`,
        filter,
      ),
    answer: (item: string) =>
      request<ApiResult<"currentAnswer">>(`/items/${segment(item)}/answer`),
    replaceAnswer: (item: string, body: ApiBody<"replaceAnswer">) =>
      request<ApiResult<"replaceAnswer">>(
        `/items/${segment(item)}/answer`,
        body,
      ),
    publishTask: (body: ApiBody<"publishTask">) =>
      request<ApiResult<"publishTask">>("/tasks", body),
  };
}

export const assignmentApi = workbenchApi;

export const demoEnabled =
  import.meta.env.DEV || import.meta.env.MODE === "arg-demo";
