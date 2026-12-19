import { displayNames, type ArgumentDocument } from "@arg/annotation-engine";

export type Shape = {
  id: string;
  label: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  height: number;
};
export type Link = {
  id: string;
  relation: string;
  source: string;
  target: string;
  arrow: boolean;
  dashed: boolean;
};

export function diagram(doc: ArgumentDocument) {
  const names = displayNames(doc);
  const shapes: Shape[] = [
    ...doc.annotations.map(({ id }, index) => ({
      id,
      label: names.get(id)!,
      kind: "P",
      x: 35 + (index % 4) * 105,
      y: 35 + Math.floor(index / 4) * 100,
      width: 56,
      height: 34,
    })),
    ...doc.relations.map(({ id, kind, args }, index) => {
      const label =
        kind === "I" && args.length
          ? args.map((arg) => names.get(arg ?? "") ?? "□").join(" / ")
          : kind;
      return {
        id,
        label,
        kind,
        x: 90 + (index % 4) * 105,
        y: 85 + Math.floor(index / 4) * 130,
        width: kind === "I" ? Math.max(47, label.length * 8 + 12) : 30,
        height: 30,
      };
    }),
  ];
  for (const shape of shapes) {
    if (Object.hasOwn(doc.layout, shape.id))
      [shape.x, shape.y] = doc.layout[shape.id]!;
  }
  const links: Link[] = [];
  const present = new Set(shapes.map(({ id }) => id));
  for (const { id, kind, args } of doc.relations) {
    for (const [index, arg] of args.entries()) {
      if (arg === null || !present.has(arg)) continue;
      const outward = (kind === "S" || kind === "A") && index === 1;
      links.push({
        id: JSON.stringify([id, index]),
        relation: id,
        source: outward ? id : arg,
        target: outward ? arg : id,
        arrow: outward,
        dashed: kind === "A",
      });
    }
  }
  return { shapes, links };
}

export function argumentComponent(links: Link[], start: string) {
  const neighbors = new Map<string, Set<string>>();
  for (const { source, target } of links) {
    if (!neighbors.has(source)) neighbors.set(source, new Set());
    if (!neighbors.has(target)) neighbors.set(target, new Set());
    neighbors.get(source)!.add(target);
    neighbors.get(target)!.add(source);
  }
  const found = new Set([start]);
  for (const id of found) {
    for (const neighbor of neighbors.get(id) ?? []) found.add(neighbor);
  }
  return found;
}

export const ink = "#26334a";
export const kindFill: Record<string, string> = {
  P: "#ffffff",
  J: "#eef2ff",
  M: "#ffffff",
  S: "#dbeafe",
  A: "#fff0ed",
  I: "#f0ecf9",
};

export async function automaticLayout(
  doc: ArgumentDocument,
): Promise<ArgumentDocument["layout"]> {
  const [{ default: Elk }, { default: workerUrl }] = await Promise.all([
    import("elkjs/lib/elk-api"),
    import("elkjs/lib/elk-worker.min.js?url"),
  ]);
  const elk = new Elk({ workerFactory: () => new Worker(workerUrl) });
  const { shapes, links } = diagram(doc);
  try {
    const result = await elk.layout({
      id: "root",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "DOWN",
        "elk.spacing.nodeNode": "42",
        "elk.layered.spacing.nodeNodeBetweenLayers": "50",
      },
      children: shapes.map(({ id, width, height }) => ({ id, width, height })),
      edges: links.map(({ id, source, target }) => ({
        id,
        sources: [source],
        targets: [target],
      })),
    });
    return Object.fromEntries(
      (result.children ?? []).map(({ id, x, y }) => [id, [x ?? 0, y ?? 0]]),
    );
  } finally {
    elk.terminateWorker();
  }
}
