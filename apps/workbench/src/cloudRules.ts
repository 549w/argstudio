export function pendingDisputes<
  T extends {
    id: string;
    current: boolean;
    outcome: string;
    resolves: string | null;
  },
>(notes: T[]) {
  const resolved = new Set(notes.map((note) => note.resolves));
  return notes.filter(
    (note) =>
      note.current && note.outcome === "disputed" && !resolved.has(note.id),
  );
}
export function exportName(title: string) {
  return (
    Array.from(title.trim().replace(/[^\p{L}\p{N}_-]+/gu, "_"))
      .slice(0, 80)
      .join("") || "成果"
  );
}
export function agreementText(pair: { ratio: number | null; warn: boolean }) {
  const value =
    pair.ratio === null
      ? "暂无可比较区间"
      : (100 * pair.ratio).toFixed(1) + "%";
  return pair.warn ? value + " · 请复核，仍可确认" : value;
}
