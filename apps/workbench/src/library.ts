import type { ArgumentDocument } from "@arg/annotation-engine";
import type { components } from "@arg/contracts";
import { readAssignment, type Assignment } from "./taskParticipation";

export type TaskOrigin = {
  taskId: string;
  taskTitle: string;
  assignmentId: string;
};

export type LocalEntry = {
  id: string;
  title: string;
  document: ArgumentDocument;
  updated: number;
  assignment?: Assignment;
  origin?: TaskOrigin;
  savedVersion?: string;
  dirty?: boolean;
  submission?: components["schemas"]["Submission"];
  pendingSave?: { operationId: string; document: ArgumentDocument };
  pendingSubmission?: { operationId: string; versionId: string };
  conflict?: ArgumentDocument;
  checkpoints?: { time: number; document: ArgumentDocument }[];
};

export type DesktopHost = {
  readLibrary(owner: string): Promise<string | null>;
  writeLibrary(owner: string, content: string): Promise<void>;
};

declare global {
  interface Window {
    argDesktop?: DesktopHost;
  }
}

export async function loadLibrary(owner: string): Promise<LocalEntry[]> {
  const stored = window.argDesktop
    ? await window.argDesktop.readLibrary(owner)
    : localStorage.getItem(`arg.library.${owner}`);
  if (!stored) return [];
  return (JSON.parse(stored) as LocalEntry[]).map((entry) =>
    entry.assignment
      ? { ...entry, assignment: readAssignment(entry.assignment) }
      : entry,
  );
}

export async function persistLibrary(owner: string, entries: LocalEntry[]) {
  const content = JSON.stringify(entries);
  if (window.argDesktop) await window.argDesktop.writeLibrary(owner, content);
  else localStorage.setItem(`arg.library.${owner}`, content);
}

export function localCopy(document: ArgumentDocument): ArgumentDocument {
  return {
    ...(JSON.parse(JSON.stringify(document)) as ArgumentDocument),
    documentId: crypto.randomUUID(),
    versionId: crypto.randomUUID(),
  };
}
