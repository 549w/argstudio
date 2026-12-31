import {
  displayNames,
  expression,
  textAt,
  type Annotation,
  type ArgumentDocument,
  type Relation,
} from "@arg/annotation-engine";

type Doc = ArgumentDocument;

export type DiffItemKind =
  | "label"
  | "boundary"
  | "missing-left"
  | "missing-right"
  | "overlap"
  | "relation-kind"
  | "relation-direction"
  | "relation-structure"
  | "relation-missing-left"
  | "relation-missing-right";

export type DiffItem = {
  id: string;
  kind: DiffItemKind;
  summary: string;
  region?: [number, number];
  leftMarks: Annotation[];
  rightMarks: Annotation[];
  leftRelations: Relation[];
  rightRelations: Relation[];
  leftSignatures: string[];
  rightSignatures: string[];
  leftText: string;
  rightText: string;
};

export type DiffChoice = "left" | "right" | "custom" | "pending";

const summaryLabels: Record<DiffItemKind, string> = {
  label: "标签不同",
  boundary: "命题边界不同",
  "missing-left": "左侧缺少命题",
  "missing-right": "右侧缺少命题",
  overlap: "边界重叠或一对多",
  "relation-kind": "关系类型不同",
  "relation-direction": "关系方向不同",
  "relation-structure": "关系结构不同",
  "relation-missing-left": "左侧缺少关系",
  "relation-missing-right": "右侧缺少关系",
};

function markKey(annotation: Annotation, isCut: boolean) {
  return isCut
    ? `${annotation.span[0]}:${annotation.span[1]}`
    : `${annotation.span[0]}:${annotation.span[1]}:${annotation.label ?? ""}`;
}

function spanKey(annotation: Annotation | { span: [number, number] }) {
  return `${annotation.span[0]}:${annotation.span[1]}`;
}

function sameKeys(left: string[], right: string[]) {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((value, index) => value === b[index]);
}

function unionRegion(
  marks: Annotation[],
  fallback?: [number, number],
): [number, number] | undefined {
  if (!marks.length) return fallback;
  return [
    Math.min(...marks.map((mark) => mark.span[0])),
    Math.max(...marks.map((mark) => mark.span[1])),
  ];
}

function relationIndex(doc: Doc) {
  return new Map(doc.relations.map((relation) => [relation.id, relation]));
}

function annotationSpanMap(annotations: Annotation[]) {
  return new Map(
    annotations.map((annotation) => [annotation.id, spanKey(annotation)]),
  );
}

function signatureResolver(
  annotations: Map<string, string>,
  relations: Map<string, Relation>,
) {
  const cache = new Map<string, string>();
  const active = new Set<string>();
  function signature(id: string): string {
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    const relation = relations.get(id);
    if (!relation) return annotations.get(id) ?? "?";
    if (active.has(id)) return "↻";
    active.add(id);
    const args = relation.args.map((arg) =>
      arg === null ? "□" : (annotations.get(arg) ?? signature(arg)),
    );
    if (relation.kind === "I" || relation.kind === "J") args.sort();
    active.delete(id);
    const value = `${relation.kind}(${args.join(",")})`;
    cache.set(id, value);
    return value;
  }
  return signature;
}

function semanticCache(doc: Doc) {
  const relations = relationIndex(doc);
  const signature = signatureResolver(
    annotationSpanMap(doc.annotations),
    relations,
  );
  return { relations, signature };
}

function rootRelations(doc: Doc) {
  const referenced = new Set<string>();
  for (const relation of doc.relations)
    for (const arg of relation.args) if (arg !== null) referenced.add(arg);
  return doc.relations.filter((relation) => !referenced.has(relation.id));
}

function reachedRelationIds(doc: Doc, rootId: string) {
  const relations = relationIndex(doc);
  const visited = new Set<string>();
  const pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const relation = relations.get(id);
    if (relation)
      for (const arg of relation.args) {
        if (arg !== null && relations.has(arg)) pending.push(arg);
      }
  }
  return visited;
}

function reachedAnnotations(doc: Doc, rootId: string) {
  const relations = relationIndex(doc);
  const annotations = new Map(
    doc.annotations.map((annotation) => [annotation.id, annotation]),
  );
  const visited = new Set<string>();
  const result: Annotation[] = [];
  const pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const annotation = annotations.get(id);
    if (annotation) result.push(annotation);
    const relation = relations.get(id);
    if (relation)
      for (const arg of relation.args) {
        if (arg !== null) pending.push(arg);
      }
  }
  return result;
}

function relationRegion(doc: Doc, relation: Relation) {
  return unionRegion(reachedAnnotations(doc, relation.id));
}

function relationText(doc: Doc, relation: Relation) {
  return expression(doc, relation.id, displayNames(doc));
}

function marksText(doc: Doc, marks: Annotation[], isCut: boolean) {
  if (!marks.length) return "无";
  const names = displayNames(doc);
  const labels = doc.notation.labels;
  return [...marks]
    .sort((a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1])
    .map((mark) => {
      const number = names.get(mark.id) ?? "命题";
      const label = isCut
        ? "已划分"
        : mark.label
          ? (labels[mark.label] ?? mark.label)
          : "待分类";
      return `${number}「${textAt(doc.source.text, mark.span)}」${label}`;
    })
    .join("；");
}

function buildAnnotationDiffs(
  left: Doc,
  right: Doc,
  isCut: boolean,
): DiffItem[] {
  const entries = [
    ...left.annotations.map((annotation) => ({
      side: "left" as const,
      annotation,
    })),
    ...right.annotations.map((annotation) => ({
      side: "right" as const,
      annotation,
    })),
  ].sort(
    (a, b) =>
      a.annotation.span[0] - b.annotation.span[0] ||
      a.annotation.span[1] - b.annotation.span[1],
  );
  type Cluster = { end: number; left: Annotation[]; right: Annotation[] };
  const clusters: Cluster[] = [];
  for (const entry of entries) {
    const [start, end] = entry.annotation.span;
    const current = clusters[clusters.length - 1];
    if (current && start < current.end) {
      current.end = Math.max(current.end, end);
      current[entry.side].push(entry.annotation);
    } else {
      clusters.push({
        end,
        left: entry.side === "left" ? [entry.annotation] : [],
        right: entry.side === "right" ? [entry.annotation] : [],
      });
    }
  }
  const items: DiffItem[] = [];
  for (const cluster of clusters) {
    const leftMarks = cluster.left.sort(
      (a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1],
    );
    const rightMarks = cluster.right.sort(
      (a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1],
    );
    const leftKeys = leftMarks.map((mark) => markKey(mark, isCut));
    const rightKeys = rightMarks.map((mark) => markKey(mark, isCut));
    if (sameKeys(leftKeys, rightKeys)) continue;
    let kind: DiffItemKind;
    if (!leftMarks.length) kind = "missing-left";
    else if (!rightMarks.length) kind = "missing-right";
    else if (leftMarks.length === 1 && rightMarks.length === 1) {
      const leftMark = leftMarks[0]!;
      const rightMark = rightMarks[0]!;
      const sameSpan =
        leftMark.span[0] === rightMark.span[0] &&
        leftMark.span[1] === rightMark.span[1];
      kind = sameSpan ? "label" : "boundary";
    } else {
      kind = "overlap";
    }
    const region = unionRegion([...leftMarks, ...rightMarks]);
    items.push({
      id: `anno:${leftKeys.join("|")}=>${rightKeys.join("|")}`,
      kind,
      summary: summaryLabels[kind],
      ...(region ? { region } : {}),
      leftMarks,
      rightMarks,
      leftRelations: [],
      rightRelations: [],
      leftSignatures: [],
      rightSignatures: [],
      leftText: marksText(left, leftMarks, isCut),
      rightText: marksText(right, rightMarks, isCut),
    });
  }
  return items;
}

type RootEntry = {
  side: "left" | "right";
  doc: Doc;
  relation: Relation;
  signature: string;
  kind: string;
  orderedArgs: string[];
  unorderedArgs: string[];
  region?: [number, number];
  text: string;
};

function buildRelationEntries(doc: Doc): RootEntry[] {
  const { relations, signature } = semanticCache(doc);
  const annotations = annotationSpanMap(doc.annotations);
  function resolveArg(arg: string | null): string {
    if (arg === null) return "□";
    const span = annotations.get(arg);
    if (span) return `A:${span}`;
    if (relations.has(arg)) return `R:${signature(arg)}`;
    return "?";
  }
  return rootRelations(doc).map((relation) => {
    const orderedArgs = relation.args.map(resolveArg);
    return {
      side: "left",
      doc,
      relation,
      signature: signature(relation.id),
      kind: relation.kind,
      orderedArgs,
      unorderedArgs: [...orderedArgs].sort(),
      region: relationRegion(doc, relation),
      text: relationText(doc, relation),
    };
  });
}

function overlaps(a?: [number, number], b?: [number, number]) {
  if (!a || !b) return false;
  return a[0] < b[1] && a[1] > b[0];
}

function combineRegion(
  left?: [number, number],
  right?: [number, number],
): [number, number] | undefined {
  if (left && right)
    return [Math.min(left[0], right[0]), Math.max(left[1], right[1])];
  return left ?? right;
}

function buildRelationDiffs(left: Doc, right: Doc): DiffItem[] {
  const leftEntries = buildRelationEntries(left);
  const rightEntries = buildRelationEntries(right);
  const rightMatched = new Set<RootEntry>();
  const leftOnly: RootEntry[] = [];
  for (const entry of leftEntries) {
    const match = rightEntries.find(
      (candidate) =>
        !rightMatched.has(candidate) && candidate.signature === entry.signature,
    );
    if (match) rightMatched.add(match);
    else leftOnly.push(entry);
  }
  const rightOnly = rightEntries.filter((entry) => !rightMatched.has(entry));
  const pairs: { kind: DiffItemKind; left?: RootEntry; right?: RootEntry }[] =
    [];
  const takeRight = (entry?: RootEntry) => {
    if (entry) rightOnly.splice(rightOnly.indexOf(entry), 1);
  };
  const takeLeft = (entry: RootEntry) => {
    leftOnly.splice(leftOnly.indexOf(entry), 1);
  };
  const entriesKey = (args: string[]) => args.join("\u0000");

  // Different relation kind on the same operands.
  for (const leftEntry of [...leftOnly]) {
    const match = rightOnly.find(
      (candidate) =>
        candidate.kind !== leftEntry.kind &&
        entriesKey(candidate.unorderedArgs) ===
          entriesKey(leftEntry.unorderedArgs),
    );
    if (!match) continue;
    pairs.push({ kind: "relation-kind", left: leftEntry, right: match });
    takeLeft(leftEntry);
    takeRight(match);
  }
  // Same kind and operands but ordered arguments swapped.
  for (const leftEntry of [...leftOnly]) {
    const match = rightOnly.find(
      (candidate) =>
        candidate.kind === leftEntry.kind &&
        entriesKey(candidate.unorderedArgs) ===
          entriesKey(leftEntry.unorderedArgs) &&
        entriesKey(candidate.orderedArgs) !== entriesKey(leftEntry.orderedArgs),
    );
    if (!match) continue;
    pairs.push({ kind: "relation-direction", left: leftEntry, right: match });
    takeLeft(leftEntry);
    takeRight(match);
  }
  // Remaining overlapping structures of the same kind.
  for (const leftEntry of [...leftOnly]) {
    const match = rightOnly.find(
      (candidate) =>
        candidate.kind === leftEntry.kind &&
        overlaps(candidate.region, leftEntry.region),
    );
    if (!match) continue;
    pairs.push({
      kind: "relation-structure",
      left: leftEntry,
      right: match,
    });
    takeLeft(leftEntry);
    takeRight(match);
  }
  for (const entry of leftOnly)
    pairs.push({ kind: "relation-missing-right", left: entry });
  for (const entry of rightOnly)
    pairs.push({ kind: "relation-missing-left", right: entry });

  return pairs.map((pair, index) => {
    const leftEntry = pair.left;
    const rightEntry = pair.right;
    const leftSignatures = leftEntry ? [leftEntry.signature] : [];
    const rightSignatures = rightEntry ? [rightEntry.signature] : [];
    return {
      id: `rel:${pair.kind}:${leftSignatures.join("|")}=>${rightSignatures.join("|")}:${index}`,
      kind: pair.kind,
      summary: summaryLabels[pair.kind],
      ...(combineRegion(leftEntry?.region, rightEntry?.region)
        ? { region: combineRegion(leftEntry?.region, rightEntry?.region) }
        : {}),
      leftMarks: leftEntry
        ? reachedAnnotations(leftEntry.doc, leftEntry.relation.id)
        : [],
      rightMarks: rightEntry
        ? reachedAnnotations(rightEntry.doc, rightEntry.relation.id)
        : [],
      leftRelations: leftEntry ? [leftEntry.relation] : [],
      rightRelations: rightEntry ? [rightEntry.relation] : [],
      leftSignatures,
      rightSignatures,
      leftText: leftEntry ? leftEntry.text : "无",
      rightText: rightEntry ? rightEntry.text : "无",
    };
  });
}

export function buildDiffItems(
  left: Doc,
  right: Doc,
  isCut: boolean,
): DiffItem[] {
  if (left.source.text !== right.source.text) return [];
  return [
    ...buildAnnotationDiffs(left, right, isCut),
    ...buildRelationDiffs(left, right),
  ].sort((a, b) => {
    const aStart = a.region?.[0] ?? Number.MAX_SAFE_INTEGER;
    const bStart = b.region?.[0] ?? Number.MAX_SAFE_INTEGER;
    if (aStart !== bStart) return aStart - bStart;
    return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
  });
}

function draftMarksInRegion(doc: Doc, region?: [number, number]) {
  if (!region) return doc.annotations;
  return doc.annotations.filter(
    (annotation) =>
      annotation.span[0] < region[1] && annotation.span[1] > region[0],
  );
}

export function diffChoice(
  item: DiffItem,
  draft: Doc,
  isCut: boolean,
  omitted?: ReadonlySet<string>,
): DiffChoice {
  if (item.kind.startsWith("relation")) {
    const { signature } = semanticCache(draft);
    const draftRelevant: string[] = [];
    for (const root of rootRelations(draft)) {
      const value = signature(root.id);
      if (
        item.leftSignatures.includes(value) ||
        item.rightSignatures.includes(value)
      )
        draftRelevant.push(value);
    }
    if (
      !draftRelevant.length &&
      (!item.leftSignatures.length || !item.rightSignatures.length) &&
      !omitted?.has(item.id)
    )
      return "pending";
    if (sameKeys(draftRelevant, item.leftSignatures)) return "left";
    if (sameKeys(draftRelevant, item.rightSignatures)) return "right";
    if (draftRelevant.length) return "custom";
    const customRoot = rootRelations(draft).some((root) =>
      overlaps(relationRegion(draft, root), item.region),
    );
    return customRoot ? "custom" : "pending";
  }
  const marks = draftMarksInRegion(draft, item.region);
  if (!marks.length && !omitted?.has(item.id)) return "pending";
  const draftKeys = marks.map((mark) => markKey(mark, isCut));
  const leftKeys = item.leftMarks.map((mark) => markKey(mark, isCut));
  const rightKeys = item.rightMarks.map((mark) => markKey(mark, isCut));
  if (sameKeys(draftKeys, leftKeys)) return "left";
  if (sameKeys(draftKeys, rightKeys)) return "right";
  if (marks.length) return "custom";
  return "pending";
}

function cloneDoc(doc: Doc): Doc {
  return JSON.parse(JSON.stringify(doc)) as Doc;
}

export type ApplyDiffResult =
  { ok: true; doc: Doc } | { ok: false; error: string };

function applyAnnotationDiff(
  draft: Doc,
  item: DiffItem,
  side: "left" | "right",
  isCut: boolean,
  chosenDoc: Doc,
): ApplyDiffResult {
  const region = item.region;
  if (!region) return { ok: false, error: "该差异缺少可定位的原文范围" };
  const chosen = side === "left" ? item.leftMarks : item.rightMarks;
  const next = cloneDoc(draft);
  const overlapping = next.annotations.filter(
    (annotation) =>
      annotation.span[0] < region[1] && annotation.span[1] > region[0],
  );
  if (
    overlapping.some(({ span }) => span[0] < region[0] || span[1] > region[1])
  )
    return {
      ok: false,
      error: "裁定稿中有命题跨出当前差异范围，请先手动调整命题边界。",
    };
  const remaining = next.annotations.filter(
    (annotation) => !overlapping.includes(annotation),
  );
  const usedDraftIds = new Set<string>();
  const assigned: { source: Annotation; target: Annotation }[] = [];
  const removed: Annotation[] = [...overlapping];
  for (const source of chosen) {
    const sameSpan = overlapping.filter(
      (annotation) =>
        annotation.span[0] === source.span[0] &&
        annotation.span[1] === source.span[1] &&
        !usedDraftIds.has(annotation.id),
    );
    const exact = sameSpan.find(
      (annotation) =>
        (isCut ? null : annotation.label) === (isCut ? null : source.label),
    );
    const match = exact ?? sameSpan[0];
    if (match) {
      usedDraftIds.add(match.id);
      const index = removed.indexOf(match);
      if (index >= 0) removed.splice(index, 1);
      assigned.push({
        source,
        target: {
          id: match.id,
          span: [source.span[0], source.span[1]],
          label: isCut ? null : source.label,
        },
      });
    } else {
      assigned.push({
        source,
        target: {
          id: crypto.randomUUID(),
          span: [source.span[0], source.span[1]],
          label: isCut ? null : source.label,
        },
      });
    }
  }
  const removedIds = new Set(removed.map((annotation) => annotation.id));
  const remap = new Map<string, string | null>();
  for (const annotation of removed) {
    const candidates = assigned.filter(
      ({ source }) =>
        source.span[0] < annotation.span[1] &&
        source.span[1] > annotation.span[0],
    );
    const newIds = [...new Set(candidates.map(({ target }) => target.id))];
    remap.set(annotation.id, newIds.length === 1 ? newIds[0]! : null);
  }
  const relations = next.relations.map((relation) => {
    const args: (string | null)[] = [];
    const seen = new Set<string>();
    for (const arg of relation.args) {
      if (arg === null) {
        args.push(null);
        continue;
      }
      if (!removedIds.has(arg)) {
        args.push(arg);
        continue;
      }
      const mapped = remap.get(arg) ?? null;
      if (!mapped)
        throw new Error(
          "该命题被裁定稿中的关系引用，无法安全替换边界；请先调整关系或使用编辑裁定稿。",
        );
      if (seen.has(mapped))
        throw new Error(
          "多个命题合并后会使现有关系引用同一命题；请先调整关系或使用编辑裁定稿。",
        );
      seen.add(mapped);
      args.push(mapped);
    }
    return { ...relation, args };
  });
  const annotations = [...remaining, ...assigned.map(({ target }) => target)];
  annotations.sort((a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1]);
  const layout: Doc["layout"] = { ...next.layout };
  for (const id of removedIds) delete layout[id];
  for (const { source, target } of assigned) {
    if (!layout[target.id] && chosenDoc.layout[source.id])
      layout[target.id] = [...chosenDoc.layout[source.id]!];
  }
  return { ok: true, doc: { ...next, annotations, relations, layout } };
}

function applyRelationDiff(
  draft: Doc,
  item: DiffItem,
  side: "left" | "right",
  chosenDoc: Doc,
): ApplyDiffResult {
  const next = cloneDoc(draft);
  const chosenRoots =
    side === "left" ? item.leftRelations : item.rightRelations;
  const sideSignatures = new Set([
    ...item.leftSignatures,
    ...item.rightSignatures,
  ]);
  const { signature: draftSignature } = semanticCache(next);
  const dirtyRoots = rootRelations(next).filter((root) =>
    sideSignatures.has(draftSignature(root.id)),
  );
  const removedIds = new Set<string>();
  for (const root of dirtyRoots)
    for (const id of reachedRelationIds(next, root.id)) removedIds.add(id);
  const keptRootIds = rootRelations(next)
    .filter((root) => !dirtyRoots.includes(root))
    .map((root) => root.id);
  const keptIds = new Set<string>();
  for (const root of keptRootIds)
    for (const id of reachedRelationIds(next, root)) keptIds.add(id);
  const removable = new Set([...removedIds].filter((id) => !keptIds.has(id)));
  let relations = next.relations.filter(
    (relation) => !removable.has(relation.id),
  );
  const layout: Doc["layout"] = { ...next.layout };
  for (const id of removable) delete layout[id];

  const annotationBySpan = new Map<string, Annotation[]>();
  for (const annotation of next.annotations) {
    const key = spanKey(annotation);
    const list = annotationBySpan.get(key) ?? [];
    list.push(annotation);
    annotationBySpan.set(key, list);
  }
  const sourceRelations = relationIndex(chosenDoc);
  const idMap = new Map<string, string>();
  const addedNodes: Relation[] = [];
  const addedIds = new Set<string>();

  function copyNode(sourceId: string): string {
    const mapped = idMap.get(sourceId);
    if (mapped) return mapped;
    const source = sourceRelations.get(sourceId);
    if (!source) throw new Error("所选版本的关系内容不完整，无法采用。");
    const newId = crypto.randomUUID();
    idMap.set(sourceId, newId);
    const args = source.args.map((arg) => {
      if (arg === null) return null;
      if (sourceRelations.has(arg)) return copyNode(arg);
      const sourceAnnotation = chosenDoc.annotations.find(
        (annotation) => annotation.id === arg,
      );
      if (!sourceAnnotation)
        throw new Error(
          "所选版本的关系引用了无法识别的标注；请重新核对版本内容。",
        );
      const candidates = annotationBySpan.get(spanKey(sourceAnnotation)) ?? [];
      const match =
        candidates.find(
          (annotation) => annotation.label === sourceAnnotation.label,
        ) ?? candidates[0];
      if (!match)
        throw new Error(
          "所选版本的关系引用了当前裁定稿中不存在的命题；请先采用对应命题差异或手动调整。",
        );
      return match.id;
    });
    addedNodes.push({ id: newId, kind: source.kind, args });
    addedIds.add(newId);
    if (layout[newId] === undefined && chosenDoc.layout[sourceId])
      layout[newId] = [...chosenDoc.layout[sourceId]!];
    return newId;
  }

  function rootSignature(
    relationMap: Map<string, Relation>,
    annotationMap: Map<string, string>,
    rootId: string,
  ) {
    const sig = signatureResolver(annotationMap, relationMap);
    return sig(rootId);
  }

  try {
    const existingRoots = new Set<string>();
    const baseRelations = new Map(
      relations.map((relation) => [relation.id, relation]),
    );
    const baseAnnotations = annotationSpanMap(next.annotations);
    for (const root of rootRelations({ ...next, relations }))
      existingRoots.add(rootSignature(baseRelations, baseAnnotations, root.id));

    for (const root of chosenRoots) {
      const before = addedNodes.length;
      const rootId = copyNode(root.id);
      const nodes = addedNodes.slice(before);
      const relationMap = new Map(baseRelations);
      for (const node of nodes) relationMap.set(node.id, node);
      const signature = rootSignature(relationMap, baseAnnotations, rootId);
      if (existingRoots.has(signature)) {
        const drop = new Set(nodes.map((node) => node.id));
        for (let index = addedNodes.length - 1; index >= 0; index -= 1) {
          if (drop.has(addedNodes[index]!.id)) addedNodes.splice(index, 1);
        }
        for (const id of drop) {
          addedIds.delete(id);
          delete layout[id];
        }
        idMap.delete(root.id);
      } else {
        existingRoots.add(signature);
      }
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "无法采用所选关系",
    };
  }
  relations = [...relations, ...addedNodes];
  return { ok: true, doc: { ...next, relations, layout } };
}

export function applyDiffChoice(
  draft: Doc,
  item: DiffItem,
  side: "left" | "right",
  isCut: boolean,
  chosenDoc: Doc,
): ApplyDiffResult {
  try {
    if (item.kind.startsWith("relation"))
      return applyRelationDiff(draft, item, side, chosenDoc);
    return applyAnnotationDiff(draft, item, side, isCut, chosenDoc);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "无法采用所选内容",
    };
  }
}

export function relationSpan(doc: Doc, relationId: string) {
  const relation = relationIndex(doc).get(relationId);
  return relation ? relationRegion(doc, relation) : undefined;
}

export function diffFocusTarget(item: DiffItem, draft: Doc) {
  if (item.region) {
    const mark = draft.annotations.find(
      (annotation) =>
        annotation.span[0] < item.region![1] &&
        annotation.span[1] > item.region![0],
    );
    if (mark) return mark.id;
    const relation = rootRelations(draft).find((root) =>
      overlaps(relationRegion(draft, root), item.region),
    );
    if (relation) return relation.id;
  }
  if (item.leftMarks[0]) {
    const span = item.leftMarks[0].span;
    return draft.annotations.find(
      (annotation) =>
        annotation.span[0] === span[0] && annotation.span[1] === span[1],
    )?.id;
  }
  if (item.rightMarks[0]) {
    const span = item.rightMarks[0].span;
    return draft.annotations.find(
      (annotation) =>
        annotation.span[0] === span[0] && annotation.span[1] === span[1],
    )?.id;
  }
  return undefined;
}

export function diffSummary(
  items: DiffItem[],
  draft: Doc,
  isCut: boolean,
  omitted?: ReadonlySet<string>,
) {
  let pending = 0;
  let left = 0;
  let right = 0;
  let custom = 0;
  for (const item of items) {
    const choice = diffChoice(item, draft, isCut, omitted);
    if (choice === "pending") pending += 1;
    else if (choice === "left") left += 1;
    else if (choice === "right") right += 1;
    else custom += 1;
  }
  return { pending, left, right, custom };
}

export { spanKey };
