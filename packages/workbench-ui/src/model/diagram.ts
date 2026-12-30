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

export const NODE_SIZE = {
  proposition: { width: 64, height: 40 },
  relation: { width: 36, height: 36 },
};

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

function relationMetrics(
  kind: string,
  args: readonly (string | null)[],
  names: Map<string, string>,
) {
  const label =
    kind === "I" && args.length
      ? args.map((arg) => names.get(arg ?? "") ?? "□").join(" / ")
      : kind;
  return {
    label,
    width:
      kind === "I"
        ? Math.max(48, label.length * 9 + 18)
        : NODE_SIZE.relation.width,
    height: NODE_SIZE.relation.height,
  };
}

export function diagram(doc: ArgumentDocument) {
  const names = displayNames(doc);
  const shapes: Shape[] = [
    ...doc.annotations.map(({ id }, index) => ({
      id,
      label: names.get(id)!,
      kind: "P",
      x: 40 + (index % 4) * 120,
      y: 40 + Math.floor(index / 4) * 90,
      width: NODE_SIZE.proposition.width,
      height: NODE_SIZE.proposition.height,
    })),
    ...doc.relations.map(({ id, kind, args }, index) => {
      const metrics = relationMetrics(kind, args, names);
      return {
        id,
        label: metrics.label,
        kind,
        x: 110 + (index % 4) * 120,
        y: 100 + Math.floor(index / 4) * 120,
        width: metrics.width,
        height: metrics.height,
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

function shapeBox(shape: Shape): Box {
  return { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
}

function boxCenter(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function componentBox(shapes: Shape[]): Box {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const shape of shapes) {
    minX = Math.min(minX, shape.x);
    minY = Math.min(minY, shape.y);
    maxX = Math.max(maxX, shape.x + shape.width);
    maxY = Math.max(maxY, shape.y + shape.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function expandBox(box: Box, margin: number): Box {
  return {
    x: box.x - margin,
    y: box.y - margin,
    width: box.width + margin * 2,
    height: box.height + margin * 2,
  };
}

function boxesOverlap(left: Box, right: Box, margin = 0) {
  return (
    left.x - margin < right.x + right.width &&
    left.x + left.width + margin > right.x &&
    left.y - margin < right.y + right.height &&
    left.y + left.height + margin > right.y
  );
}

function pointInBox(point: Point, box: Box) {
  return (
    point.x >= box.x &&
    point.x <= box.x + box.width &&
    point.y >= box.y &&
    point.y <= box.y + box.height
  );
}

function cross(left: Point, origin: Point, right: Point) {
  return (
    (origin.x - left.x) * (right.y - left.y) -
    (origin.y - left.y) * (right.x - left.x)
  );
}

function segmentsCrossProper(a: Point, b: Point, c: Point, d: Point) {
  const o1 = cross(a, b, c);
  const o2 = cross(a, b, d);
  const o3 = cross(c, d, a);
  const o4 = cross(c, d, b);
  return (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  );
}

function segmentIntersectsBox(a: Point, b: Point, box: Box) {
  if (pointInBox(a, box) || pointInBox(b, box)) return true;
  const corners: Point[] = [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height },
    { x: box.x, y: box.y + box.height },
  ];
  return corners.some((corner, index) =>
    segmentsCrossProper(a, b, corner, corners[(index + 1) % corners.length]!),
  );
}

function freeDefaultPosition(boxes: Box[], width: number, height: number) {
  for (let row = 0; row < 60; row++) {
    for (let column = 0; column < 8; column++) {
      const box = { x: 40 + column * 120, y: 40 + row * 90, width, height };
      if (!boxes.some((other) => boxesOverlap(box, other, 16)))
        return [box.x, box.y] as [number, number];
    }
  }
  return [40, 40] as [number, number];
}

/**
 * Picks an initial position for a new relation node close to its operands.
 * Existing nodes keep their manual positions; candidates around the operand
 * cluster are scored by overlap, edge crossings and total connection length.
 */
export function placeRelationNode(
  doc: ArgumentDocument,
  kind: string,
  args: readonly (string | null)[],
  ignoreId?: string,
): [number, number] {
  const names = displayNames(doc);
  const metrics = relationMetrics(kind, args, names);
  const { shapes, links } = diagram(doc);
  const existing = shapes.filter((shape) => shape.id !== ignoreId);
  const shapeById = new Map(existing.map((shape) => [shape.id, shape]));
  const boxes = existing.map(shapeBox);
  const operands = args
    .map((arg) => (arg ? shapeById.get(arg) : undefined))
    .filter((shape): shape is Shape => Boolean(shape));
  if (!operands.length)
    return freeDefaultPosition(boxes, metrics.width, metrics.height);
  const operandBoxes = operands.map(shapeBox);
  const operandCenters = operandBoxes.map(boxCenter);
  const ideal =
    operandCenters.length === 1
      ? {
          x:
            operandBoxes[0]!.x +
            operandBoxes[0]!.width +
            18 +
            metrics.width / 2,
          y: operandCenters[0]!.y,
        }
      : {
          x:
            operandCenters.reduce((sum, center) => sum + center.x, 0) /
            operandCenters.length,
          y:
            operandCenters.reduce((sum, center) => sum + center.y, 0) /
            operandCenters.length,
        };
  const segments = links
    .filter(({ relation }) => relation !== ignoreId)
    .flatMap(({ source, target }) => {
      const from = shapeById.get(source);
      const to = shapeById.get(target);
      return from && to
        ? [
            {
              source,
              target,
              a: boxCenter(shapeBox(from)),
              b: boxCenter(shapeBox(to)),
            },
          ]
        : [];
    });
  let best: { x: number; y: number; score: number } | undefined;
  const radii = [0];
  for (let radius = 16; radius <= 480; radius += 16) radii.push(radius);
  const directions = Array.from(
    { length: 24 },
    (_, index) => (index * Math.PI * 2) / 24,
  );
  const nodeMargin = 6;
  for (const radius of radii) {
    const points =
      radius === 0
        ? [ideal]
        : directions.map((angle) => ({
            x: ideal.x + Math.cos(angle) * radius,
            y: ideal.y + Math.sin(angle) * radius,
          }));
    for (const point of points) {
      const x = Math.round(point.x - metrics.width / 2);
      const y = Math.round(point.y - metrics.height / 2);
      const box: Box = {
        x,
        y,
        width: metrics.width,
        height: metrics.height,
      };
      const center = boxCenter(box);
      let score = radius * 0.02;
      for (const other of boxes) {
        if (!boxesOverlap(box, other, nodeMargin)) continue;
        const overlapX =
          Math.min(
            box.x + box.width + nodeMargin,
            other.x + other.width + nodeMargin,
          ) - Math.max(box.x - nodeMargin, other.x - nodeMargin);
        const overlapY =
          Math.min(
            box.y + box.height + nodeMargin,
            other.y + other.height + nodeMargin,
          ) - Math.max(box.y - nodeMargin, other.y - nodeMargin);
        score += 1_000_000 + overlapX * overlapY * 1000;
      }
      for (const segment of segments) {
        if (segmentIntersectsBox(segment.a, segment.b, expandBox(box, 4)))
          score += 80_000;
      }
      for (const operand of operands) {
        const target = boxCenter(shapeBox(operand));
        for (const other of existing) {
          if (other.id === operand.id) continue;
          if (segmentIntersectsBox(center, target, shapeBox(other)))
            score += 50_000;
        }
      }
      for (const operand of operands) {
        const target = boxCenter(shapeBox(operand));
        for (const segment of segments) {
          if (segment.source === operand.id || segment.target === operand.id)
            continue;
          if (segmentsCrossProper(center, target, segment.a, segment.b))
            score += 12_000;
        }
      }
      const edgeLength = operandCenters.reduce(
        (sum, centerPoint) =>
          sum + Math.hypot(center.x - centerPoint.x, center.y - centerPoint.y),
        0,
      );
      score +=
        edgeLength * 0.6 +
        Math.hypot(center.x - ideal.x, center.y - ideal.y) * 0.8;
      if (!best || score < best.score) best = { x, y, score };
    }
  }
  return best
    ? [best.x, best.y]
    : freeDefaultPosition(boxes, metrics.width, metrics.height);
}

export const ink = "#26334a";
export const kindFill: Record<string, string> = {
  P: "#ffffff",
  J: "#f1f0ed",
  M: "#e8f3f0",
  S: "#e8f0fa",
  A: "#faece8",
  I: "#f1eef8",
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
    const byId = new Map(shapes.map((shape) => [shape.id, shape]));
    const neighbors = new Map<string, Set<string>>();
    for (const { source, target } of links) {
      if (!neighbors.has(source)) neighbors.set(source, new Set());
      if (!neighbors.has(target)) neighbors.set(target, new Set());
      neighbors.get(source)!.add(target);
      neighbors.get(target)!.add(source);
    }
    const components: Shape[][] = [];
    const seen = new Set<string>();
    for (const shape of shapes) {
      if (seen.has(shape.id)) continue;
      const component: Shape[] = [];
      const pending = [shape.id];
      seen.add(shape.id);
      while (pending.length) {
        const id = pending.pop()!;
        const current = byId.get(id);
        if (current) component.push(current);
        for (const neighbor of neighbors.get(id) ?? [])
          if (!seen.has(neighbor)) {
            seen.add(neighbor);
            pending.push(neighbor);
          }
      }
      components.push(component);
    }
    components.sort((left, right) => {
      const leftBox = componentBox(left);
      const rightBox = componentBox(right);
      return leftBox.y - rightBox.y || leftBox.x - rightBox.x;
    });
    const layout: ArgumentDocument["layout"] = {};
    const startX = 40;
    const startY = 40;
    const gap = 64;
    const maxRowWidth = 1120;
    let cursorX = startX;
    let cursorY = startY;
    let rowHeight = 0;
    for (const component of components) {
      const ids = new Set(component.map(({ id }) => id));
      const local = new Map<string, [number, number]>();
      if (component.length === 1) {
        local.set(component[0]!.id, [0, 0]);
      } else {
        const result = await elk.layout({
          id: "component",
          layoutOptions: {
            "elk.algorithm": "layered",
            "elk.direction": "DOWN",
            "elk.spacing.nodeNode": "54",
            "elk.layered.spacing.nodeNodeBetweenLayers": "64",
            "elk.padding": "[top=0,left=0,bottom=0,right=0]",
          },
          children: component.map(({ id, width, height }) => ({
            id,
            width,
            height,
          })),
          edges: links
            .filter(({ source, target }) => ids.has(source) && ids.has(target))
            .map(({ id, source, target }) => ({
              id,
              sources: [source],
              targets: [target],
            })),
        });
        for (const child of result.children ?? [])
          local.set(child.id, [child.x ?? 0, child.y ?? 0]);
      }
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const shape of component) {
        const [x, y] = local.get(shape.id) ?? [0, 0];
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + shape.width);
        maxY = Math.max(maxY, y + shape.height);
      }
      const width = Math.max(1, maxX - minX);
      const height = Math.max(1, maxY - minY);
      if (cursorX > startX && cursorX + width > maxRowWidth) {
        cursorX = startX;
        cursorY += rowHeight + gap;
        rowHeight = 0;
      }
      for (const shape of component) {
        const [x, y] = local.get(shape.id) ?? [0, 0];
        layout[shape.id] = [
          Math.round(cursorX + x - minX),
          Math.round(cursorY + y - minY),
        ];
      }
      cursorX += width + gap;
      rowHeight = Math.max(rowHeight, height);
    }
    return layout;
  } finally {
    elk.terminateWorker();
  }
}
