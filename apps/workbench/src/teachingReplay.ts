import {
  displayNames,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import type { ApiResult } from "./api";

export type ReplayEvent = {
  at: number;
  description: string;
  fragments: string[];
  document?: ArgumentDocument;
  changedIds: string[];
  versionId?: string;
};
export type Replay = {
  events: ReplayEvent[];
  gap: boolean;
  missing?: string;
  paused?: { from: number; to: number }[];
};

function changedElementIds(
  previous: ArgumentDocument | undefined,
  current: ArgumentDocument,
) {
  if (!previous)
    return [...current.annotations, ...current.relations].map(
      (item) => item.id,
    );
  const changed: string[] = [];
  const oldAnnotations = new Map(
    previous.annotations.map((item) => [item.id, item]),
  );
  for (const item of current.annotations) {
    const old = oldAnnotations.get(item.id);
    oldAnnotations.delete(item.id);
    if (
      !old ||
      old.label !== item.label ||
      old.span[0] !== item.span[0] ||
      old.span[1] !== item.span[1]
    )
      changed.push(item.id);
  }
  const oldRelations = new Map(
    previous.relations.map((item) => [item.id, item]),
  );
  for (const item of current.relations) {
    const old = oldRelations.get(item.id);
    oldRelations.delete(item.id);
    if (!old || JSON.stringify(old) !== JSON.stringify(item))
      changed.push(item.id);
  }
  return changed;
}

export function replayDocumentAt(
  replay: Replay | null | undefined,
  index: number,
  fallback?: ArgumentDocument,
) {
  if (!replay?.events.length) return fallback;
  for (let i = Math.min(index, replay.events.length - 1); i >= 0; i -= 1) {
    const document = replay.events[i]?.document;
    if (document) return document;
  }
  return fallback;
}

export function cloudReplay(result: ApiResult<"replay">): Replay {
  const versions = new Map(
    result.versions.map((document) => [document.versionId, document]),
  );
  const paused = (result.paused ?? [])
    .filter(
      (span) =>
        typeof span?.from === "number" &&
        typeof span?.to === "number" &&
        span.to > span.from,
    )
    .map((span) => ({ from: span.from, to: span.to }));
  const events = result.events.flatMap(({ seq, atMs, action }) => {
    if (
      typeof seq !== "number" ||
      typeof atMs !== "number" ||
      !action ||
      typeof action !== "object"
    )
      return [];
    const { kind, version } = action as Record<string, unknown>;
    const changes =
      "changes" in action &&
      action.changes &&
      typeof action.changes === "object"
        ? (action.changes as Record<string, unknown>)
        : {};
    const element =
      typeof changes.element === "string" ? changes.element : undefined;
    if (typeof kind !== "string" || typeof version !== "string") return [];
    const document = versions.get(version);
    const mark = document?.annotations.find(({ id }) => id === element);
    const elementName =
      typeof element === "string" && document
        ? (displayNames(document).get(element) ?? (mark ? "命题" : "标注对象"))
        : "";
    const kindLabels: Record<string, string> = {
      mark: "命题操作",
      link: "关系操作",
      delete: "删除",
      undo: "撤销",
      redo: "重做",
      checkpoint: "保存版本",
      move: "移动",
      edit: "编辑",
      agent: "应用修改",
    };
    return [
      {
        at: atMs,
        description: `${seq} · ${kindLabels[kind] ?? "编辑"}${elementName ? " · " + elementName : ""}`,
        fragments:
          document && mark ? [textAt(document.source.text, mark.span)] : [],
        document,
        changedIds: [] as string[],
        versionId: document?.versionId,
      },
    ];
  });
  let previous: ArgumentDocument | undefined;
  for (const entry of events) {
    if (!entry.document) continue;
    entry.changedIds = changedElementIds(previous, entry.document);
    if (!entry.description.includes("项变更")) {
      entry.description += ` · ${entry.changedIds.length || 0} 项变更`;
    }
    previous = entry.document;
  }
  return {
    events,
    gap: Boolean(
      result.gaps.length ||
      events.length !== result.events.length ||
      paused.length,
    ),
    missing: result.gaps
      .map(([from, to]) => (from === to ? String(from) : `${from}–${to}`))
      .join("、"),
    paused,
  };
}

function key(owner: string, id: string) {
  return `arg.exercise-replay.${owner}.${id}`;
}

export function readReplay(owner: string, id: string): Replay {
  const raw = localStorage.getItem(key(owner, id));
  return raw ? (JSON.parse(raw) as Replay) : { events: [], gap: false };
}

export function exercisePolicy(owner: string, id: string) {
  type ExerciseSettings = {
    teaching: boolean;
    recording: boolean;
    exerciseIds?: string[];
  };
  const tasks = JSON.parse(
    localStorage.getItem(`arg.local-workflows.${owner}`) ?? "[]",
  ) as ExerciseSettings[];
  return tasks.find((task) => task.teaching && task.exerciseIds?.includes(id));
}

export function recordExerciseEdit(
  owner: string,
  before: ArgumentDocument,
  after: ArgumentDocument,
  command?: string,
) {
  if (!exercisePolicy(owner, after.documentId)?.recording) return;
  const beforeNames = displayNames(before);
  const afterNames = displayNames(after);
  const descriptions: string[] = [];
  const fragments: string[] = [];
  const oldMarks = new Map(before.annotations.map((item) => [item.id, item]));
  for (const item of after.annotations) {
    const previous = oldMarks.get(item.id);
    oldMarks.delete(item.id);
    if (
      previous?.label === item.label &&
      previous.span[0] === item.span[0] &&
      previous.span[1] === item.span[1]
    )
      continue;
    const id = afterNames.get(item.id);
    descriptions.push(previous ? `修改 ${id}` : `新建 ${id}`);
    fragments.push(textAt(after.source.text, item.span));
  }
  for (const { id, span } of oldMarks.values()) {
    descriptions.push(`删除 ${beforeNames.get(id)}`);
    fragments.push(textAt(before.source.text, span));
  }
  const oldRelations = new Map(before.relations.map((item) => [item.id, item]));
  for (const relation of after.relations) {
    const previous = oldRelations.get(relation.id);
    oldRelations.delete(relation.id);
    if (JSON.stringify(previous) !== JSON.stringify(relation)) {
      descriptions.push(
        `${previous ? "修改" : "新建"} ${afterNames.get(relation.id)} · ${relation.kind}`,
      );
    }
  }
  for (const id of oldRelations.keys())
    descriptions.push(`删除 ${beforeNames.get(id)}`);
  if (JSON.stringify(before.metadata) !== JSON.stringify(after.metadata))
    descriptions.push("修改案例信息");
  if (!descriptions.length && !command) return;
  const replay = readReplay(owner, after.documentId);
  replay.events.push({
    at: Date.now(),
    description: [...(command ? [command] : []), ...descriptions].join(" · "),
    fragments,
    changedIds: [],
  });
  if (replay.events.length > 500) {
    replay.events.shift();
    replay.gap = true;
  }
  localStorage.setItem(key(owner, after.documentId), JSON.stringify(replay));
}
