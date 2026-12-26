import type { components } from "@arg/contracts";
import { diffArrays } from "diff";

export type ArgumentDocument = components["schemas"]["Document"];
export type Annotation = ArgumentDocument["annotations"][number];
export type Relation = ArgumentDocument["relations"][number];
export type Span = Annotation["span"];
export type Notation = ArgumentDocument["notation"];
export type Diagnostic = {
  id: string;
  level: "error" | "warning";
  message: string;
};

export const defaultNotation: Notation = {
  version: "1.2",
  labels: {
    SF: "个别事实判断",
    GF: "一般事实判断",
    SM: "个别规范判断",
    "SM-C": "合同及合同解释",
    "GM-L": "法律条文",
    "GM-I": "法律解释",
    "GM-U": "习惯",
    "GM-M": "规范性文件",
    "GM-O": "其他一般规范判断",
    IS: "引入语",
    AS: "论证提示",
    SS: "总结语",
    JG: "裁判依据",
    JD: "裁判结果",
    "Non-O": "其他非命题",
  },
  relations: { S: "支持", A: "反对", J: "组合", M: "匹配", I: "同一" },
};

const nonPropositions = new Set(["IS", "AS", "SS", "JG", "JD", "Non-O"]);
const variadic = new Set(["I", "J"]);

export function utf16ToPoint(text: string, offset: number) {
  return Array.from(text.slice(0, offset)).length;
}

export function pointToUtf16(text: string, offset: number) {
  return Array.from(text).slice(0, offset).join("").length;
}

export function textAt(text: string, [start, end]: Span) {
  return Array.from(text).slice(start, end).join("");
}

export function orderedAnnotations(doc: ArgumentDocument) {
  return [...doc.annotations].sort(
    (a, b) =>
      a.span[0] - b.span[0] ||
      a.span[1] - b.span[1] ||
      a.id.localeCompare(b.id),
  );
}

export function displayNames(doc: ArgumentDocument) {
  return new Map([
    ...orderedAnnotations(doc).map(({ id }, i) => [id, `P${i + 1}`] as const),
    ...doc.relations.map(({ id }, i) => [id, `R${i + 1}`] as const),
  ]);
}

export function expression(
  doc: ArgumentDocument,
  root: string,
  names = displayNames(doc),
) {
  const relations = new Map(
    doc.relations.map((relation) => [relation.id, relation]),
  );
  const path = new Set<string>();
  function render(id: string | null): string {
    if (id === null) return "□";
    if (path.has(id)) return `↻${names.get(id) ?? "关系"}`;
    const relation = relations.get(id);
    if (!relation) return names.get(id) ?? "?";
    path.add(id);
    const args = relation.args.map(render);
    if (variadic.has(relation.kind))
      args.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    path.delete(id);
    return `${relation.kind}(${args.join(", ")})`;
  }
  return render(root);
}

export function reachableAnnotations(doc: ArgumentDocument, root: string) {
  const visited = new Set<string>();
  const relations = new Map(
    doc.relations.map((relation) => [relation.id, relation]),
  );
  const pending = [root];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const operand of relations.get(id)?.args ?? [])
      if (operand !== null) pending.push(operand);
  }
  return doc.annotations.filter(({ id }) => visited.has(id));
}

export function removeElements(
  doc: ArgumentDocument,
  removed: ReadonlySet<string>,
): ArgumentDocument {
  return {
    ...doc,
    annotations: doc.annotations.filter(({ id }) => !removed.has(id)),
    relations: doc.relations
      .filter(({ id }) => !removed.has(id))
      .map((relation) => ({
        ...relation,
        args: relation.args.map((id) =>
          id !== null && removed.has(id) ? null : id,
        ),
      })),
    layout: Object.fromEntries(
      Object.entries(doc.layout).filter(([id]) => !removed.has(id)),
    ),
  };
}

export function relationSignature(
  kind: string,
  args: readonly (string | null)[],
) {
  const items = args.map((arg) => arg ?? "□");
  if (variadic.has(kind)) items.sort();
  return `${kind}(${items.join(",")})`;
}

export function findDuplicateRelation(
  doc: ArgumentDocument,
  kind: string,
  args: readonly (string | null)[],
  ignoreId?: string,
) {
  if (!args.some((arg) => arg !== null)) return undefined;
  const signature = relationSignature(kind, args);
  return doc.relations.find(
    (relation) =>
      relation.id !== ignoreId &&
      relationSignature(relation.kind, relation.args) === signature,
  );
}

export function referencesElement(
  doc: ArgumentDocument,
  fromId: string,
  targetId: string,
) {
  if (fromId === targetId) return true;
  const relations = new Map(
    doc.relations.map((relation) => [relation.id, relation]),
  );
  const seen = new Set<string>();
  function visit(id: string): boolean {
    if (id === targetId) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const relation = relations.get(id);
    return Boolean(relation?.args.some((arg) => arg !== null && visit(arg)));
  }
  return visit(fromId);
}

export function validateRelationChange(
  doc: ArgumentDocument,
  kind: string,
  args: readonly (string | null)[],
  options: { id?: string; checkDuplicate?: boolean } = {},
): string | null {
  if (!Object.hasOwn(doc.notation.relations, kind))
    return "关系类型不属于当前标注规范";
  if (args.length < 2)
    return variadic.has(kind) ? "至少需要两个操作数" : "需要两个操作数";
  if (!variadic.has(kind) && args.length !== 2) return "需要两个操作数";
  const targets = args.filter((arg): arg is string => arg !== null);
  if (new Set(targets).size !== targets.length)
    return "同一关系不能重复引用同一操作数";
  const annotations = new Set(doc.annotations.map(({ id }) => id));
  const elements = new Set([
    ...annotations,
    ...doc.relations.map(({ id }) => id),
  ]);
  for (const target of targets) {
    if (!elements.has(target)) return "操作数引用失效";
    if (kind === "I" && !annotations.has(target)) return "同一关系仅连接命题";
    if (
      options.id &&
      (target === options.id || referencesElement(doc, target, options.id))
    )
      return "关系不能直接或间接引用自身";
  }
  if (options.checkDuplicate !== false) {
    const duplicate = findDuplicateRelation(doc, kind, args, options.id);
    if (duplicate) return "已存在操作数相同的关系";
  }
  return null;
}

export function reviseText(
  doc: ArgumentDocument,
  [start, end]: Span,
  insert: string,
  revisionId: string,
) {
  const points = Array.from(doc.source.text);
  if (
    start < 0 ||
    end < start ||
    end > points.length ||
    !Number.isInteger(start) ||
    !Number.isInteger(end)
  ) {
    throw new Error("原文修订区间无效");
  }
  const added = Array.from(insert).length;
  const delta = added - (end - start);
  function transform([left, right]: Span): Span | null {
    if (right <= start) return [left, right];
    if (left >= end) return [left + delta, right + delta];
    // A replacement wholly inside one span belongs to that span. Boundary-spanning
    // replacements leave the inserted text outside edge fragments where possible.
    if (
      left <= start &&
      end <= right &&
      (left !== start || right !== end || added)
    ) {
      return [left, right + delta];
    }
    if (left < start) return [left, start];
    if (right > end) return [start + added, right + delta];
    return null;
  }
  const removed = new Set<string>();
  const annotations = doc.annotations.flatMap((item) => {
    const span = transform(item.span);
    if (span) return [{ ...item, span }];
    removed.add(item.id);
    return [];
  });
  const text =
    points.slice(0, start).join("") + insert + points.slice(end).join("");
  if (!text.length) throw new Error("文书原文不能为空");
  return {
    ...removeElements(doc, removed),
    annotations,
    source: {
      text,
      revisionId,
      reasoningSpan:
        transform(doc.source.reasoningSpan) ??
        ([0, Array.from(text).length] as Span),
    },
  };
}

export function reviseTextTo(
  doc: ArgumentDocument,
  text: string,
  revisionId: string,
) {
  if (text === doc.source.text) return doc;
  const before = Array.from(doc.source.text);
  const after = Array.from(text);
  let prefix = 0;
  while (
    prefix < Math.min(before.length, after.length) &&
    before[prefix] === after[prefix]
  )
    prefix++;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  // Preserve the outside context before diffing repeated phrases inside the edit.
  while (
    beforeEnd > prefix &&
    afterEnd > prefix &&
    before[beforeEnd - 1] === after[afterEnd - 1]
  ) {
    beforeEnd--;
    afterEnd--;
  }
  const changes = diffArrays(
    before.slice(prefix, beforeEnd),
    after.slice(prefix, afterEnd),
  );
  const edits: { span: Span; insert: string[] }[] = [];
  let offset = prefix;
  let edit: (typeof edits)[number] | undefined;
  for (const change of changes) {
    if (!change.added && !change.removed) {
      offset += change.value.length;
      edit = undefined;
      continue;
    }
    if (!edit) {
      edit = { span: [offset, offset], insert: [] };
      edits.push(edit);
    }
    if (change.added) edit.insert = change.value;
    else {
      offset += change.value.length;
      edit.span[1] = offset;
    }
  }
  // Earlier offsets remain valid while edits are applied from the end of the source.
  let current = doc;
  for (const { span, insert } of edits.reverse()) {
    current = reviseText(current, span, insert.join(""), revisionId);
  }
  return current;
}

export function isNotationLocked(doc: ArgumentDocument) {
  return doc.annotations.length > 0 || doc.relations.length > 0;
}

export function notationVersionLabel(version: string) {
  return /^\d/.test(version) ? `v${version}` : version;
}

export function diagnose(doc: ArgumentDocument): Diagnostic[] {
  const result: Diagnostic[] = [];
  const report = (
    id: string,
    message: string,
    level: Diagnostic["level"] = "error",
  ) => result.push({ id, level, message });
  const annotations = orderedAnnotations(doc);
  const elements = new Map<string, Annotation | Relation>();
  const names = displayNames(doc);
  for (const element of [...annotations, ...doc.relations]) {
    if (elements.has(element.id)) report(element.id, "要素标识重复");
    elements.set(element.id, element);
  }
  const limit = Array.from(doc.source.text).length;
  const [from, to] = doc.source.reasoningSpan;
  if (from < 0 || to <= from || to > limit)
    report(doc.documentId, "裁判理由范围无效");
  for (const [index, annotation] of annotations.entries()) {
    const {
      id,
      span: [start, end],
      label,
    } = annotation;
    if (start < from || end > to || start >= end)
      report(id, "命题超出裁判理由范围或为空");
    if (label === null) report(id, "待分类命题", "warning");
    else if (!Object.hasOwn(doc.notation.labels, label))
      report(id, "标签不属于当前标注规范");
    for (let next = index + 1; next < annotations.length; next++) {
      const other = annotations[next]!;
      if (other.span[0] >= end) break;
      report(id, `与 ${names.get(other.id)} 的命题范围重叠`, "warning");
    }
  }
  const active = new Set<string>();
  const checked = new Set<string>();
  function visit(relation: Relation) {
    if (active.has(relation.id)) {
      report(relation.id, "关系存在循环引用");
      return;
    }
    if (checked.has(relation.id)) return;
    active.add(relation.id);
    if (!Object.hasOwn(doc.notation.relations, relation.kind))
      report(relation.id, "关系类型不属于当前标注规范");
    if (
      variadic.has(relation.kind)
        ? relation.args.length < 2
        : relation.args.length !== 2
    ) {
      report(
        relation.id,
        variadic.has(relation.kind) ? "至少需要两个操作数" : "需要两个操作数",
      );
    }
    const targets = relation.args.filter((id) => id !== null);
    if (new Set(targets).size !== targets.length)
      report(relation.id, "操作数重复");
    for (const [index, id] of relation.args.entries()) {
      const target = id === null ? undefined : elements.get(id);
      if (!target) {
        report(
          relation.id,
          `操作数 ${index + 1} ${id === null ? "待连接" : "引用失效"}`,
        );
        continue;
      }
      if ("kind" in target) {
        visit(target);
        if (relation.kind === "I") report(relation.id, "同一关系仅连接命题");
        if (relation.kind === "M" && index === 1)
          report(relation.id, "匹配的第二项需要一般判断");
        if (relation.kind === "A" && target.kind === "A")
          report(relation.id, "反对关系嵌套需要按指南复核", "warning");
      } else if (target.label && nonPropositions.has(target.label)) {
        report(relation.id, `${names.get(target.id)} 是非命题`);
      } else if (
        relation.kind === "M" &&
        target.label &&
        ((index === 0 && /^(GM-|GF$)/.test(target.label)) ||
          (index === 1 && /^(SM|SF$)/.test(target.label)))
      ) {
        report(relation.id, "匹配应由个别判断指向一般判断");
      }
    }
    active.delete(relation.id);
    checked.add(relation.id);
  }
  doc.relations.forEach(visit);
  return result;
}

export function propositionRoles(doc: ArgumentDocument) {
  const premises = new Set<string>();
  const conclusions = new Set<string>();
  const marks = new Set(doc.annotations.map(({ id }) => id));
  const relations = new Map(doc.relations.map(({ id, args }) => [id, args]));
  const visited = new Set<string>();
  function collect(id: string) {
    if (visited.has(id)) return;
    visited.add(id);
    if (marks.has(id)) premises.add(id);
    else
      for (const arg of relations.get(id) ?? []) if (arg !== null) collect(arg);
  }
  for (const {
    kind,
    args: [source, target],
  } of doc.relations) {
    if (kind !== "S" || !source || !target) continue;
    collect(source);
    if (marks.has(target)) conclusions.add(target);
  }
  return new Map(
    doc.annotations.flatMap(({ id }) => {
      const reason = premises.has(id);
      const supported = conclusions.has(id);
      return reason || supported
        ? ([[id, reason ? (supported ? "子结论" : "前提") : "结论"]] as const)
        : [];
    }),
  );
}
