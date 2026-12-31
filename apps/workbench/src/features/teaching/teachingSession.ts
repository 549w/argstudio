import type { StudentStatusFilter } from "./learningModel";

export type LearningViewState = {
  scopeItem: string;
  query: string;
  statusFilter: StudentStatusFilter;
  scrollTop: number;
};

const viewPrefix = "arg.teaching.view.";
const drafts = new Map<string, string>();

function viewKey(taskId: string) {
  return viewPrefix + taskId;
}

export function readLearningView(taskId: string): Partial<LearningViewState> {
  if (!taskId) return {};
  try {
    const raw = sessionStorage.getItem(viewKey(taskId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const state: Partial<LearningViewState> = {};
    if (typeof parsed.scopeItem === "string")
      state.scopeItem = parsed.scopeItem;
    if (typeof parsed.query === "string") state.query = parsed.query;
    if (
      parsed.statusFilter === "all" ||
      parsed.statusFilter === "unsubmitted" ||
      parsed.statusFilter === "pending" ||
      parsed.statusFilter === "graded" ||
      parsed.statusFilter === "missing-reference"
    )
      state.statusFilter = parsed.statusFilter;
    if (
      typeof parsed.scrollTop === "number" &&
      Number.isFinite(parsed.scrollTop) &&
      parsed.scrollTop >= 0
    )
      state.scrollTop = parsed.scrollTop;
    return state;
  } catch {
    return {};
  }
}

export function saveLearningView(
  taskId: string,
  patch: Partial<LearningViewState>,
) {
  if (!taskId) return;
  try {
    const next = { ...readLearningView(taskId), ...patch };
    sessionStorage.setItem(viewKey(taskId), JSON.stringify(next));
  } catch {
    /* Session storage may be unavailable; view memory is best-effort. */
  }
}

export function readPanelOpen(fallback: boolean) {
  try {
    const raw = sessionStorage.getItem("arg.teaching.panel.open");
    return raw === null ? fallback : raw === "true";
  } catch {
    return fallback;
  }
}

export function savePanelOpen(open: boolean) {
  try {
    sessionStorage.setItem("arg.teaching.panel.open", String(open));
  } catch {
    /* Best-effort layout preference only. */
  }
}

export function teacherDraft(submission: string) {
  return drafts.get(submission) ?? "";
}

export function setTeacherDraft(submission: string, value: string) {
  if (value.trim()) drafts.set(submission, value);
  else drafts.delete(submission);
}

export function clearTeacherDraft(submission: string) {
  drafts.delete(submission);
}
