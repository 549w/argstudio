import type { ArgumentDocument } from "@arg/annotation-engine";
import { orderedAnnotations } from "@arg/annotation-engine";

export interface SourceRun {
  from: number;
  to: number;
  text: string;
  ids: string[];
  starting: string[];
}

export function buildSourceRuns(
  points: string[],
  range: readonly [number, number],
  annotations: readonly { id: string; span: readonly [number, number] }[],
): SourceRun[] {
  const length = points.length;
  const start = Math.min(Math.max(0, range[0]), length);
  const end = Math.min(Math.max(start, range[1]), length);
  const boundaries = new Set([start, end]);
  const starts = new Map<number, string[]>();
  const ends = new Map<number, string[]>();
  for (const {
    id,
    span: [from, to],
  } of annotations) {
    if (from < end && to > start) {
      const left = Math.max(start, from);
      const right = Math.min(end, to);
      starts.set(left, [...(starts.get(left) ?? []), id]);
      ends.set(right, [...(ends.get(right) ?? []), id]);
      boundaries.add(left);
      boundaries.add(right);
    }
  }
  const sorted = [...boundaries].sort((a, b) => a - b);
  const active = new Set<string>();
  return sorted.slice(0, -1).map((from, i) => {
    const to = sorted[i + 1]!;
    for (const id of ends.get(from) ?? []) active.delete(id);
    const starting = starts.get(from) ?? [];
    for (const id of starting) active.add(id);
    return {
      from,
      to,
      text: points.slice(from, to).join(""),
      ids: [...active],
      starting,
    };
  });
}

export function markTones(doc: ArgumentDocument) {
  const tones = new Map<string, number>();
  orderedAnnotations(doc).forEach((item, index) =>
    tones.set(item.id, index % 6),
  );
  return tones;
}

export function toneFor(
  tones: ReadonlyMap<string, number>,
  id: string | undefined,
) {
  return (id && tones.get(id)) || 0;
}
