import { ApiError } from "./client";
import type { Invitation, Workspace } from "./api";

export function describeError(error: unknown): string {
  const code = error instanceof ApiError ? error.code : "UNKNOWN";
  switch (code) {
    case "UNAUTHENTICATED":
      return "登录状态已失效，请重新登录后再试。";
    case "FORBIDDEN":
      return "当前账号无权查看或接受这份任务，请核对是否用了另一个账号。";
    case "UNAVAILABLE":
      return "这份邀请已失效，无法接受。";
    case "NETWORK":
      return "网络连接失败，请检查网络后重试。";
    default:
      return "服务暂时不可用，请稍后重试。";
  }
}

export interface ProgressView {
  title: string;
  space: string;
  versionId: string;
  documentId: string;
}

export function describeProgress(workspace: Workspace): ProgressView {
  return {
    title: workspace.assignment.title,
    space: workspace.assignment.space,
    versionId: workspace.assignment.versionId,
    documentId: workspace.assignment.documentId,
  };
}

export function invitationText(invitation: Invitation): string {
  return invitation.status === "accepted" ? "已接受" : "待确认";
}
