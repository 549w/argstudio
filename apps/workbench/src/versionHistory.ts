import {
  notationVersionLabel,
  type ArgumentDocument,
} from "@arg/annotation-engine";

export type VersionTag =
  "current" | "initial" | "submitted" | "saved" | "agent" | "undone";

export type AgentBatch = {
  id: string;
  clientName: string;
  createdAt: string;
  previousVersion: string;
  resultVersion: string;
  undoneAt: string | null;
  undoVersion: string | null;
  summary: {
    annotations: { added: number; updated: number; removed: number };
    relations: { added: number; updated: number; removed: number };
    layoutChanged: boolean;
  };
  changes: string[];
};

export type VersionSubmission = {
  id: string;
  version: string;
  stage: string;
  created: string;
  operationId?: string | null;
};

export type ServerVersion = {
  id: string;
  parent: string | null;
  author: string;
  created: string;
};

export type UnifiedVersion = {
  versionId: string;
  time: number;
  timeText?: string;
  current: boolean;
  tags: VersionTag[];
  document?: ArgumentDocument;
  server: boolean;
  submissions: VersionSubmission[];
  savedVersion: boolean;
  batch?: AgentBatch;
  undoOf?: AgentBatch;
};

export const versionTagOrder: VersionTag[] = [
  "current",
  "initial",
  "submitted",
  "saved",
  "agent",
  "undone",
];

export const versionTagLabels: Record<VersionTag, string> = {
  current: "当前版本",
  initial: "初始版本",
  submitted: "已提交",
  saved: "保存版本",
  agent: "应用修改",
  undone: "已撤销应用修改",
};

export function versionName(version: UnifiedVersion) {
  if (version.current) return "当前版本";
  if (version.tags.includes("submitted")) return "已提交版本";
  if (version.tags.includes("initial")) return "初始版本";
  if (version.tags.includes("saved")) return "保存版本";
  return version.tags.includes("current") ? "当前版本" : "历史版本";
}

export function versionDescription(version: UnifiedVersion) {
  if (version.document) {
    return `${version.document.annotations.length} 个命题 · ${version.document.relations.length} 条关系 · 规范 ${notationVersionLabel(version.document.notation.version)}`;
  }
  if (version.submissions.length)
    return `提交 ${version.submissions.length} 次`;
  return "保存的版本";
}

export function buildVersionHistory(input: {
  current: ArgumentDocument;
  updated?: number;
  savedVersion?: string;
  dirty?: boolean;
  serverVersions?: ServerVersion[];
  submissions?: VersionSubmission[];
  batches?: AgentBatch[];
}): UnifiedVersion[] {
  const versions = new Map<string, UnifiedVersion>();
  const ensure = (versionId: string, time: number) => {
    let version = versions.get(versionId);
    if (!version) {
      version = {
        versionId,
        time,
        current: false,
        tags: [],
        server: false,
        submissions: [],
        savedVersion: false,
      };
      versions.set(versionId, version);
    }
    return version;
  };
  const addTag = (version: UnifiedVersion, tag: VersionTag) => {
    if (!version.tags.includes(tag)) version.tags.push(tag);
  };

  const serverVersions = input.serverVersions ?? [];
  for (const serverVersion of serverVersions) {
    const created = Date.parse(serverVersion.created);
    const version = ensure(
      serverVersion.id,
      Number.isFinite(created) ? created : 0,
    );
    version.server = true;
    if (Number.isFinite(created)) version.time = created;
    version.timeText = serverVersion.created;
    if (serverVersion.id === input.savedVersion) version.savedVersion = true;
  }
  for (const submission of input.submissions ?? []) {
    const created = Date.parse(submission.created);
    const version = ensure(
      submission.version,
      Number.isFinite(created) ? created : 0,
    );
    if (version.time === 0 && Number.isFinite(created)) version.time = created;
    version.submissions.push(submission);
    addTag(version, "submitted");
    if (submission.version === input.savedVersion) version.savedVersion = true;
  }

  const currentTime = input.updated ?? Date.now();
  const current = ensure(input.current.versionId, currentTime);
  current.current = true;
  current.document = input.current;
  addTag(current, "current");
  if (input.current.versionId === input.savedVersion)
    current.savedVersion = true;
  for (const version of versions.values()) {
    if (version !== current && version.savedVersion) addTag(version, "saved");
  }
  const root = serverVersions.find((version) => version.parent === null);
  if (root) addTag(ensure(root.id, 0), "initial");
  else if (serverVersions.length && !current.current)
    addTag(versions.get(serverVersions[0]!.id)!, "initial");
  for (const batch of input.batches ?? []) {
    const result = versions.get(batch.resultVersion);
    if (result) {
      result.batch = batch;
      addTag(result, "agent");
    }
    if (batch.undoVersion) {
      const undo = versions.get(batch.undoVersion);
      if (undo) {
        undo.undoOf = batch;
        addTag(undo, "undone");
      }
    }
  }

  return [...versions.values()]
    .map((version) => ({
      ...version,
      tags: [...version.tags].sort(
        (left, right) =>
          versionTagOrder.indexOf(left) - versionTagOrder.indexOf(right),
      ),
    }))
    .sort(
      (left, right) =>
        right.time - left.time || Number(right.current) - Number(left.current),
    );
}
