export type BalancedAllocationIssue =
  "NO_ACTORS" | "INVALID_COUNT" | "NO_ITEMS" | "INSUFFICIENT_ACTORS";

export class BalancedAllocationError extends Error {
  issue: BalancedAllocationIssue;
  item?: string;
  required?: number;
  available?: number;
  constructor(
    issue: BalancedAllocationIssue,
    message: string,
    detail: { item?: string; required?: number; available?: number } = {},
  ) {
    super(message);
    this.name = "BalancedAllocationError";
    this.issue = issue;
    this.item = detail.item;
    this.required = detail.required;
    this.available = detail.available;
  }
}

export interface BalancedAllocationInput {
  actors: string[];
  items: { id: string; annotators: string[] }[];
  perItem: number;
  // Existing workload for selected actors, e.g. across the whole task. When
  // omitted, membership in the supplied items is counted instead.
  loads?: Record<string, number>;
}

export interface BalancedAllocationPlan {
  additions: { actor: string; item: string }[];
  // Items that already have at least the requested number of annotators.
  skipped: string[];
  counts: { actor: string; before: number; added: number; total: number }[];
  totals: { items: number; slots: number; additions: number };
}

function uniqueStrings(values: string[]) {
  return [
    ...new Set(values.filter((value) => typeof value === "string" && value)),
  ];
}

// Deterministic, explainable balancing: each free slot goes to the selected
// annotator with the lowest current workload who does not already annotate
// that document; ties break by actor id. Existing assignments are preserved.
export function planBalancedAllocation(
  input: BalancedAllocationInput,
): BalancedAllocationPlan {
  const actors = uniqueStrings(input.actors).sort();
  if (!actors.length)
    throw new BalancedAllocationError("NO_ACTORS", "请选择参与标注的人员");
  if (!Number.isInteger(input.perItem) || input.perItem < 1)
    throw new BalancedAllocationError(
      "INVALID_COUNT",
      "每份文书的标注人数至少为 1 人",
    );
  if (!input.items.length)
    throw new BalancedAllocationError("NO_ITEMS", "没有可分配的文书");
  const itemIds = uniqueStrings(input.items.map((item) => item.id)).sort();
  const byId = new Map(input.items.map((item) => [item.id, item]));
  const loads = new Map<string, number>();
  for (const actor of actors) {
    const provided = input.loads?.[actor];
    loads.set(
      actor,
      Number.isFinite(provided)
        ? Math.max(0, Math.trunc(provided as number))
        : 0,
    );
  }
  if (!input.loads) {
    for (const item of input.items) {
      const existing = uniqueStrings(item.annotators);
      for (const actor of actors)
        if (existing.includes(actor))
          loads.set(actor, (loads.get(actor) ?? 0) + 1);
    }
  }
  const before = new Map(loads);
  const additions: { actor: string; item: string }[] = [];
  const skipped: string[] = [];
  for (const itemId of itemIds) {
    const item = byId.get(itemId)!;
    const existing = new Set(uniqueStrings(item.annotators));
    if (existing.size >= input.perItem) {
      skipped.push(itemId);
      continue;
    }
    const need = input.perItem - existing.size;
    const candidates = actors.filter((actor) => !existing.has(actor));
    if (candidates.length < need)
      throw new BalancedAllocationError(
        "INSUFFICIENT_ACTORS",
        "所选人员不足，无法满足每份文书的标注人数",
        { item: itemId, required: need, available: candidates.length },
      );
    const local = new Set(candidates);
    for (let slot = 0; slot < need; slot += 1) {
      const chosen = [...local].sort((a, b) => {
        const diff = (loads.get(a) ?? 0) - (loads.get(b) ?? 0);
        return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0;
      })[0]!;
      local.delete(chosen);
      existing.add(chosen);
      loads.set(chosen, (loads.get(chosen) ?? 0) + 1);
      additions.push({ actor: chosen, item: itemId });
    }
  }
  const added = new Map<string, number>();
  for (const pair of additions)
    added.set(pair.actor, (added.get(pair.actor) ?? 0) + 1);
  return {
    additions,
    skipped,
    counts: actors.map((actor) => {
      const a = added.get(actor) ?? 0;
      const b = before.get(actor) ?? 0;
      return { actor, before: b, added: a, total: b + a };
    }),
    totals: {
      items: itemIds.length,
      slots: input.perItem,
      additions: additions.length,
    },
  };
}
