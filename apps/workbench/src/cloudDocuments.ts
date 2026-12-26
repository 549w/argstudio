import type { ArgumentDocument } from "@arg/annotation-engine";
import type { ApiResult } from "./api";
import type { CloudRevision, LocalEntry } from "./library";

export type DocumentListRow = ApiResult<"listDocuments">[number];

export type OriginSummary = {
  taskTitle?: string;
  inviter?: string;
  copied: boolean;
  label: string;
};

export function cloneDocument(document: ArgumentDocument) {
  return JSON.parse(JSON.stringify(document)) as ArgumentDocument;
}

export function documentTitle(
  document: ArgumentDocument,
  metadata?: Record<string, unknown> | null,
) {
  const value = document.metadata.title ?? metadata?.title;
  if (typeof value === "string" && value.trim()) return value.trim();
  const caseName = document.metadata.caseName;
  if (typeof caseName === "string" && caseName.trim()) return caseName.trim();
  return "未命名文书";
}

export function withDocumentTitle(document: ArgumentDocument, title: string) {
  return {
    ...document,
    metadata: { ...document.metadata, title },
  } satisfies ArgumentDocument;
}

export function makeCloudEntry(
  row: { id: string; head: string; origin?: unknown; metadata?: unknown },
  document: ArgumentDocument,
  history: CloudRevision[],
): LocalEntry {
  const metadata =
    row.metadata && typeof row.metadata === "object"
      ? (row.metadata as Record<string, unknown>)
      : {};
  const origin =
    row.origin && typeof row.origin === "object"
      ? (row.origin as Record<string, unknown>)
      : null;
  const title = documentTitle(document, metadata);
  const created = history[0]?.created;
  const updated = history.at(-1)?.created;
  const updatedMs = updated ? Date.parse(updated) : Date.now();
  return {
    id: row.id,
    title,
    document: { ...document, metadata: { ...document.metadata, title } },
    updated: Number.isFinite(updatedMs) ? updatedMs : Date.now(),
    savedVersion: row.head,
    dirty: false,
    sync: "saved",
    cloud: {
      id: row.id,
      head: row.head,
      origin,
      metadata,
      history: history.map((item) => ({ ...item })),
      created,
      updated,
    },
  };
}

export function originSummary(
  origin: Record<string, unknown> | null | undefined,
  tasks: ApiResult<"myTasks">,
): OriginSummary | undefined {
  if (!origin || typeof origin !== "object") return undefined;
  const taskId = typeof origin.task === "string" ? origin.task : undefined;
  const inviter =
    typeof origin.inviter === "string" && origin.inviter.trim()
      ? origin.inviter.trim()
      : undefined;
  if (taskId) {
    const taskTitle = tasks.find((task) => task.id === taskId)?.title;
    return {
      taskTitle,
      inviter,
      copied: false,
      label: taskTitle ? "来源任务" : "来自任务",
    };
  }
  if (typeof origin.copy === "string") {
    return { copied: true, label: "复制自已有文书" };
  }
  return undefined;
}

export function sameDocumentContent(
  left: ArgumentDocument,
  right: ArgumentDocument,
) {
  const strip = (document: ArgumentDocument) =>
    JSON.stringify({ ...document, documentId: "", versionId: "" });
  return strip(left) === strip(right);
}

export function isNetworkFailure(failure: unknown) {
  return (
    (typeof navigator !== "undefined" && navigator.onLine === false) ||
    failure instanceof TypeError ||
    (failure instanceof Error &&
      (failure.name === "TimeoutError" || failure.name === "AbortError"))
  );
}
