import type { ArgumentDocument } from "@arg/annotation-engine";
import { expression, textAt } from "@arg/annotation-engine";
type Row = { body: ArgumentDocument };
export function compareMarks(rows: Row[], cut: boolean) {
  const all = new Map<
    string,
    { start: number; text: string; values: string[][]; relation: boolean }
  >();
  rows.forEach(({ body: d }, i) => {
    const marks = new Map(d.annotations.map((a) => [a.id, a]));
    function add(
      key: string,
      start: number,
      text: string,
      value: string,
      relation = false,
    ) {
      let entry = all.get(key);
      if (!entry) {
        entry = { start, text, values: rows.map(() => []), relation };
        all.set(key, entry);
      }
      entry.values[i]!.push(value);
    }
    for (const a of d.annotations)
      add(
        a.span.join(":"),
        a.span[0],
        textAt(d.source.text, a.span),
        cut
          ? "已切割"
          : a.label
            ? (d.notation.labels[a.label] ?? a.label)
            : "待分类",
      );
    if (cut) return;
    const edges = new Map(d.relations.map((e) => [e.id, e]));
    const seen = new Set<string>(),
      cache = new Map<string, string>();
    function key(id: string | null): string {
      if (!id) return "?";
      const a = marks.get(id);
      if (a) return a.span.join(":");
      const edge = edges.get(id);
      if (!edge || seen.has(id)) return "?";
      if (cache.has(id)) return cache.get(id)!;
      seen.add(id);
      const value = edge.kind + "(" + edge.args.map(key).join(",") + ")";
      seen.delete(id);
      cache.set(id, value);
      return value;
    }
    for (const e of d.relations)
      add(key(e.id), Infinity, expression(d, e.id), "已标注", true);
  });
  return [...all.values()]
    .sort((a, b) => a.start - b.start)
    .map((entry) => {
      const values = entry.values.map(
        (v) =>
          v.sort().join("、") ||
          (entry.relation ? "无此关系" : cut ? "未切割" : "未标注"),
      );
      return { ...entry, values, different: new Set(values).size > 1 };
    });
}
