import type { Doc } from "./db.ts";
// Match only unique identical anchors automatically. Ambiguous alternatives need review.
export function compare(answer: Doc, work: Doc) {
  const bySpan = (d: Doc) => {
    const result = new Map<string, Doc["annotations"]>();
    for (const a of d.annotations) {
      const key = a.span.join(":");
      result.set(key, [...(result.get(key) ?? []), a]);
    }
    return result;
  };
  const left = bySpan(answer),
    right = bySpan(work);
  const matched: { answer: string; work: string; label: boolean }[] = [];
  const missing: string[] = [],
    review: string[] = [];
  const used = new Set<string>(),
    map = new Map<string, string>();
  for (const x of answer.annotations) {
    const key = x.span.join(":"),
      options = right.get(key) ?? [];
    const y = options[0];
    if (y && options.length === 1 && left.get(key)?.length === 1) {
      used.add(y.id);
      map.set(y.id, x.id);
      matched.push({ answer: x.id, work: y.id, label: x.label === y.label });
    } else if (
      work.annotations.some(
        (a) => a.span[0] < x.span[1] && a.span[1] > x.span[0],
      )
    )
      review.push(x.id);
    else missing.push(x.id);
  }
  const relationKey = (kind: string, ids: string[]) =>
    JSON.stringify([
      kind,
      ...(["I", "J"].includes(kind) ? [...ids].sort() : ids),
    ]);
  const pool = new Map<string, string[]>();
  for (const r of answer.relations) {
    if (r.args.includes(null)) continue;
    const key = relationKey(r.kind, r.args as string[]);
    pool.set(key, [...(pool.get(key) ?? []), r.id]);
  }
  const pairs: { answer: string; work: string }[] = [],
    unmatched: string[] = [];
  let todo = work.relations;
  while (todo.length) {
    const pending: typeof todo = [];
    for (const r of todo) {
      const args = r.args.map((k) => k && map.get(k));
      if (!args.every(Boolean)) {
        pending.push(r);
        continue;
      }
      const found = pool.get(relationKey(r.kind, args as string[]))?.shift();
      if (found) {
        map.set(r.id, found);
        pairs.push({ answer: found, work: r.id });
      } else unmatched.push(r.id);
    }
    if (pending.length === todo.length) break;
    todo = pending;
  }
  return {
    boundaries: {
      matched,
      missing,
      review,
      extra: work.annotations.filter((x) => !used.has(x.id)).map((x) => x.id),
    },
    labels: {
      matched: matched.filter((x) => x.label).length,
      different: matched.filter((x) => !x.label),
    },
    relations: {
      matched: pairs,
      missing: [...pool.values()].flat(),
      extra: unmatched,
      unresolved: todo.map((x) => x.id),
    },
  };
}
