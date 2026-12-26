import type { ArgumentDocument } from "@arg/annotation-engine";

const trialKey = "arg.trial.case";

function storage() {
  try {
    return typeof sessionStorage === "undefined" ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}

export function readTrialDocument(): ArgumentDocument | undefined {
  try {
    const raw = storage()?.getItem(trialKey);
    if (!raw) return undefined;
    const value = JSON.parse(raw) as Partial<ArgumentDocument>;
    if (
      !value ||
      typeof value !== "object" ||
      typeof value.documentId !== "string" ||
      typeof value.versionId !== "string" ||
      !value.source ||
      typeof value.source.text !== "string" ||
      !Array.isArray(value.annotations) ||
      !Array.isArray(value.relations)
    )
      return undefined;
    return value as ArgumentDocument;
  } catch {
    return undefined;
  }
}

export function writeTrialDocument(document: ArgumentDocument) {
  try {
    storage()?.setItem(trialKey, JSON.stringify(document));
  } catch {
    // Temporary trial state may be unavailable; in-memory state still works.
  }
}

export function clearTrialDocument() {
  try {
    storage()?.removeItem(trialKey);
  } catch {
    // Nothing else to clear.
  }
}

const legacyPrefix = "arg.legacy.migrated.";

export function isLegacyMigrated(owner: string, id: string) {
  try {
    return (
      typeof localStorage !== "undefined" &&
      localStorage.getItem(legacyPrefix + JSON.stringify([owner, id])) === "1"
    );
  } catch {
    return false;
  }
}

export function markLegacyMigrated(owner: string, id: string) {
  try {
    if (typeof localStorage !== "undefined")
      localStorage.setItem(legacyPrefix + JSON.stringify([owner, id]), "1");
  } catch {
    // The marker is best-effort only and never deletes legacy data.
  }
}
