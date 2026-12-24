import {
  notationVersionLabel,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import type { CheckpointTag, LocalEntry } from "./library";

export function versionName(version: UnifiedVersion) {
  const tags: VersionTag[] = [
    "submitted",
    "manual",
    "auto",
    "initial",
    "conflict",
    "draft",
    "saved",
  ];
  const primary = tags.find((tag) => version.tags.includes(tag));
  if (primary) {
    if (primary === "submitted") return "已提交版本";
    if (primary === "manual") return "手动保存版本";
    if (primary === "auto") return "自动保存版本";
    if (primary === "initial") return "初始版本";
    if (primary === "conflict") return "冲突版本";
    if (primary === "draft") return "本机草稿";
    return "保存版本";
  }
  return version.current ? "当前版本" : "历史版本";
}

export function versionDescription(version: UnifiedVersion) {
  if (version.document) {
    return `${version.document.annotations.length} 个命题 · ${version.document.relations.length} 条关系 · 规范 ${notationVersionLabel(version.document.notation.version)}`;
  }
  if (version.author) return `由 ${version.author} 保存`;
  return "云端保存的版本";
}

export type VersionTag = CheckpointTag | "current" | "submitted" | "saved";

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
  author?: string;
  savedVersion: boolean;
};

export const versionTagOrder: VersionTag[] = [
  "current",
  "initial",
  "auto",
  "manual",
  "submitted",
  "conflict",
  "draft",
  "saved",
];

export const versionTagLabels: Record<VersionTag, string> = {
  current: "当前版本",
  initial: "初始版本",
  auto: "自动保存",
  manual: "手动保存",
  submitted: "已提交",
  conflict: "冲突版本",
  draft: "本机草稿",
  saved: "已保存",
};

const specificTags: VersionTag[] = [
  "initial",
  "auto",
  "manual",
  "conflict",
  "draft",
];

export function buildVersionHistory(input: {
  current: ArgumentDocument;
  updated?: number;
  checkpoints?: LocalEntry["checkpoints"];
  assignment?: boolean;
  savedVersion?: string;
  dirty?: boolean;
  conflict?: ArgumentDocument;
  serverVersions?: ServerVersion[];
  submissions?: VersionSubmission[];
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
  const currentTime = input.updated ?? Date.now();
  const current = ensure(input.current.versionId, currentTime);
  current.current = true;
  current.document = input.current;
  addTag(current, "current");
  if (input.current.versionId === input.savedVersion)
    current.savedVersion = true;

  for (const checkpoint of input.checkpoints ?? []) {
    const version = ensure(checkpoint.document.versionId, checkpoint.time);
    if (!version.current) version.document = checkpoint.document;
    if (checkpoint.time > version.time) version.time = checkpoint.time;
    const tags = checkpoint.tags?.length
      ? checkpoint.tags
      : [input.assignment ? ("draft" as const) : ("manual" as const)];
    for (const tag of tags)
      addTag(version, input.assignment && tag === "manual" ? "draft" : tag);
  }
  if (input.conflict) {
    const version = ensure(
      input.conflict.versionId,
      input.updated ?? Date.now(),
    );
    version.document ??= input.conflict;
    addTag(version, "conflict");
  }
  for (const serverVersion of input.serverVersions ?? []) {
    const created = Date.parse(serverVersion.created);
    const version = ensure(
      serverVersion.id,
      Number.isFinite(created) ? created : 0,
    );
    version.server = true;
    if (Number.isFinite(created)) version.time = created;
    version.timeText = serverVersion.created;
    version.author = serverVersion.author;
    if (serverVersion.id === input.savedVersion) version.savedVersion = true;
    if (
      !version.current &&
      !version.tags.some(
        (tag) => specificTags.includes(tag) || tag === "current",
      )
    )
      addTag(version, "saved");
  }
  for (const submission of input.submissions ?? []) {
    const created = Date.parse(submission.created);
    const version = ensure(
      submission.version,
      Number.isFinite(created) ? created : 0,
    );
    if (!version.time && Number.isFinite(created)) version.time = created;
    version.submissions.push(submission);
    addTag(version, "submitted");
    if (submission.version === input.savedVersion) version.savedVersion = true;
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
