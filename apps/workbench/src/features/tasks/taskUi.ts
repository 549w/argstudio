import { researchDocumentProgress } from "@arg/domain";

export function chunks<T>(items: T[], size: number): T[][] {
  const limit = Math.max(1, Math.trunc(size));
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += limit) {
    result.push(items.slice(index, index + limit));
  }
  return result;
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

export function localInputValue(iso: string | null | undefined) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function isoFromLocalInput(local: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (hour > 23 || minute > 59 || month < 1 || month > 12) return null;
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  return date.toISOString();
}

export function validFutureLocal(local: string, now = Date.now()) {
  const iso = isoFromLocalInput(local);
  if (!iso) return null;
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time) || time <= now) return null;
  return iso;
}

export type BriefTone = "muted" | "active" | "warn" | "ok";

export type DocumentBrief = {
  text: string;
  detail: string;
  tone: BriefTone;
};

export type DocumentBriefInput = {
  stage?: string | null;
  closed?: boolean | null;
  final?: string | null;
  finalized?: boolean | null;
  assigned?: number | null;
  assignedCount?: number | null;
  submitted?: number | null;
  submittedCount?: number | null;
  effectiveSubmitted?: number | null;
  effectiveSubmittedCount?: number | null;
  exported?: boolean | null;
};

export function documentStatusBrief(
  doc: DocumentBriefInput,
  workflow: boolean,
  teaching = false,
): DocumentBrief {
  const progress = researchDocumentProgress({
    teaching,
    workflow,
    stage: doc.stage ?? "annotation",
    closed: Boolean(doc.closed),
    final: doc.final ?? (doc.finalized ? "final" : null),
    assigned: doc.assigned ?? doc.assignedCount ?? 0,
    submitted: doc.submitted ?? doc.submittedCount ?? 0,
    effectiveSubmitted:
      doc.effectiveSubmitted ?? doc.effectiveSubmittedCount ?? 0,
    exported: Boolean(doc.exported),
  });
  const assigned = doc.assigned ?? doc.assignedCount ?? 0;
  const submitted = doc.submitted ?? doc.submittedCount ?? 0;
  if (teaching && progress.detail === "unassigned") {
    return { text: "尚未分配", detail: progress.statusText, tone: "muted" };
  }
  switch (progress.detail) {
    case "unassigned":
      return { text: "尚未分配", detail: progress.statusText, tone: "muted" };
    case "cutting":
      return {
        text: `命题划分 · ${submitted}/${assigned}`,
        detail: progress.statusText,
        tone: "active",
      };
    case "unifying":
      return {
        text: "待确认命题划分",
        detail: progress.statusText,
        tone: "warn",
      };
    case "annotating":
      return {
        text: `结构化标注 · ${submitted}/${assigned}`,
        detail: progress.statusText,
        tone: "active",
      };
    case "reviewing":
      return { text: "待定稿", detail: progress.statusText, tone: "warn" };
    case "finalized":
      return { text: "已定稿", detail: progress.statusText, tone: "ok" };
    case "exported":
      return { text: "已导出", detail: progress.statusText, tone: "ok" };
  }
}
