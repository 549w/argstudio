import {
  notationVersionLabel,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import type { ApiResult } from "../api";
import { originSummary } from "../cloudDocuments";
import type { LocalEntry } from "../library";
import { roleLabel } from "../taskDisplay";

export type TaskCreatePreset = {
  type?: "research" | "teaching";
  title?: string;
  learners?: string[];
  material?: string;
};

export type PendingTask =
  { mode: "task"; preset?: TaskCreatePreset } | { mode: "document" } | null;

export type WorkbenchDialog =
  | "new-document"
  | "paste"
  | "copy"
  | "login"
  | "submit"
  | "archive"
  | "metadata"
  | "mcp"
  | "logout-confirm"
  | null;

export type PreviewState = {
  document: ArgumentDocument;
  versionId: string;
  time: number;
  timeText?: string;
  tags: import("../versionHistory").VersionTag[];
};

export type NoticeAction = {
  text: string;
  label: string;
  run: () => void;
};

export type WorkflowBanner = {
  text: string;
  actionLabel: string;
  action: () => void;
};

export function formatStamp(value: number | string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const now = new Date();
  const options: Intl.DateTimeFormatOptions = {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  };
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return date.toLocaleString("zh-CN", options);
}

export function originText(
  entry: LocalEntry,
  cloudTasks: ApiResult<"myTasks">,
) {
  if (entry.assignment) {
    const parts = [`来源任务 ${entry.assignment.title}`];
    if (entry.assignment.inviter)
      parts.push(`分派者 ${entry.assignment.inviter}`);
    return parts.join(" · ");
  }
  if (!entry.cloud) return "";
  const summary = originSummary(entry.cloud.origin, cloudTasks);
  if (!summary) return "";
  const parts = [
    summary.taskTitle ? `${summary.label} ${summary.taskTitle}` : summary.label,
  ];
  if (summary.inviter) parts.push(`分派者 ${summary.inviter}`);
  return parts.join(" · ");
}

export function cloudCreatedAt(entry: LocalEntry) {
  const value = entry.cloud?.created ?? entry.cloud?.history[0]?.created;
  return value ? Date.parse(value) || entry.updated : entry.updated;
}

export function cloudUpdatedAt(entry: LocalEntry) {
  const value =
    entry.cloud?.updated ??
    entry.cloud?.history.at(-1)?.created ??
    new Date(entry.updated).toISOString();
  return value;
}

export function tabTooltip(entry: LocalEntry | undefined) {
  if (!entry) return "";
  if (entry.sample) return `${entry.title} · 体验案例`;
  if (entry.assignment)
    return `${entry.title} · ${entry.assignment.title} · ${roleLabel(entry.assignment.role)}`;
  return entry.title;
}

export function uniqueCopyTitle(base: string, existing: string[]) {
  const used = new Set(existing.map((name) => name.trim()).filter(Boolean));
  const stem = base.trim() || "未命名文书";
  if (!used.has(stem)) return stem;
  const numbered = /^(.*)（(\d+)）$/.exec(stem);
  const root = numbered ? numbered[1]! : stem;
  let next = numbered ? Number(numbered[2]) + 1 : 2;
  while (used.has(`${root}（${next}）`)) next++;
  return `${root}（${next}）`;
}

export function notationVersionOf(document: ArgumentDocument) {
  return notationVersionLabel(document.notation.version);
}

export function notificationFallbackTaskTitle() {
  return "任务通知";
}
