import {
  expression,
  textAt,
  validateRelationChange,
  type ArgumentDocument,
  type Relation,
} from "@arg/annotation-engine";
import type { RelationComposerState } from "./types";

export type AnchorEvent = {
  currentTarget?: EventTarget | null;
  clientX?: number;
  clientY?: number;
};

export type ComposerOption = {
  id: string;
  name: string;
  kindLabel: string;
  detail: string;
  issue: string;
  search: string;
};

export function namesExpression(
  doc: ArgumentDocument,
  id: string,
  names: ReadonlyMap<string, string>,
) {
  return expression(
    doc,
    id,
    names as Map<string, `P${number}` | `R${number}`>,
  );
}

export function anchorPoint(event?: AnchorEvent) {
  if (event?.currentTarget instanceof HTMLElement) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: rect.left, y: rect.bottom + 6 };
  }
  if (
    event &&
    typeof event.clientX === "number" &&
    typeof event.clientY === "number" &&
    event.clientX &&
    event.clientY
  )
    return { x: event.clientX, y: event.clientY };
  return { x: 232, y: 120 };
}

export function truncate(text: string, max = 18) {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join("") + "…" : text;
}

export function elementNameOf(
  id: string,
  names: ReadonlyMap<string, string>,
  annotationIds: ReadonlySet<string>,
  relationIds: ReadonlySet<string>,
) {
  return (
    names.get(id) ??
    (annotationIds.has(id)
      ? "命题"
      : relationIds.has(id)
        ? "关系"
        : "标注对象")
  );
}

export function operandLabel(relation: Relation, index: number) {
  if (relation.kind === "S" || relation.kind === "A")
    return index === 0 ? "前提" : "结论";
  if (relation.kind === "M") return index === 0 ? "个别判断" : "一般判断";
  return `操作数 ${index + 1}`;
}

export function operandDetail(
  doc: ArgumentDocument,
  id: string | null,
  names: ReadonlyMap<string, string>,
  annotationIds: ReadonlySet<string>,
  relationIds: ReadonlySet<string>,
) {
  if (!id) return "等待连接";
  const annotation = doc.annotations.find((item) => item.id === id);
  if (annotation) return truncate(textAt(doc.source.text, annotation.span), 22);
  const relation = doc.relations.find((item) => item.id === id);
  if (relation) return truncate(namesExpression(doc, id, names), 26);
  return elementNameOf(id, names, annotationIds, relationIds);
}

export function operandOptions(
  relation: Relation,
  index: number,
  doc: ArgumentDocument,
  names: ReadonlyMap<string, string>,
  annotationIds: ReadonlySet<string>,
  relationIds: ReadonlySet<string>,
) {
  return [...names.entries()]
    .filter(([id]) => id !== relation.id)
    .filter(([id]) => {
      if (id === relation.args[index]) return true;
      const nextArgs = [...relation.args];
      nextArgs[index] = id;
      return (
        validateRelationChange(doc, relation.kind, nextArgs, {
          id: relation.id,
          checkDuplicate: false,
        }) === null
      );
    })
    .map(([id, name]) => ({
      id,
      label: relationIds.has(id)
        ? `${name} · ${namesExpression(doc, id, names)}`
        : `${name} · ${operandDetail(doc, id, names, annotationIds, relationIds)}`,
    }));
}

export function relationKindOptions(relation: Relation, doc: ArgumentDocument) {
  const annotationIds = new Set(doc.annotations.map(({ id }) => id));
  const length = relation.args.length;
  return Object.entries(doc.notation.relations).filter(([code]) => {
    if (code === relation.kind) return true;
    if (code === "J" || code === "I") {
      if (
        code === "I" &&
        relation.args.some((arg) => arg !== null && !annotationIds.has(arg))
      )
        return false;
      return true;
    }
    return length === 2;
  });
}

export function relationExpressionLabel(
  kind: string,
  args: readonly (string | null)[],
  elementName: (id: string) => string,
) {
  return `${kind}(${args.map((arg) => (arg ? elementName(arg) : "□")).join(", ")})`;
}

export function relationChangeCommand(
  relation: Relation,
  kind: string,
  args: readonly (string | null)[],
  names: ReadonlyMap<string, string>,
) {
  const name = names.get(relation.id) ?? "";
  if (relation.kind !== kind) return `修改关系类型 ${name}`.trim();
  if (args.length > relation.args.length)
    return `添加关系操作数 ${name}`.trim();
  if (args.length < relation.args.length)
    return `移除关系操作数 ${name}`.trim();
  return `修改关系操作数 ${name}`.trim();
}

export function composerOperandIssue(
  id: string,
  editor: RelationComposerState,
  relationIds: ReadonlySet<string>,
) {
  if (editor.operands.includes(id)) return "已添加";
  if (editor.kind === "I" && relationIds.has(id)) return "同一关系仅连接命题";
  if (!["J", "I"].includes(editor.kind) && editor.operands.length >= 2)
    return "该关系只需要两个操作数";
  return "";
}

export function buildComposerOptions(
  doc: ArgumentDocument,
  names: ReadonlyMap<string, string>,
  editor: RelationComposerState,
  relationIds: ReadonlySet<string>,
) {
  const query = editor.query.trim().toLowerCase();
  const options: ComposerOption[] = [];
  for (const [id, name] of names) {
    const annotation = doc.annotations.find((item) => item.id === id);
    const relation = doc.relations.find((item) => item.id === id);
    if (!annotation && !relation) continue;
    const detail = annotation
      ? textAt(doc.source.text, annotation.span)
      : namesExpression(doc, id, names);
    const kindLabel = annotation
      ? `命题 · ${
          annotation.label
            ? (doc.notation.labels[annotation.label] ?? annotation.label)
            : "待分类"
        }`
      : `关系 · ${doc.notation.relations[relation!.kind] ?? relation!.kind}`;
    const search = [
      id,
      name,
      kindLabel,
      detail,
      annotation ? (annotation.label ?? "") : relation!.kind,
    ]
      .join(" ")
      .toLowerCase();
    if (query && !search.includes(query)) continue;
    options.push({
      id,
      name,
      kindLabel,
      detail: truncate(detail, 36),
      issue: composerOperandIssue(id, editor, relationIds),
      search,
    });
  }
  return options;
}
