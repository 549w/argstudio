import {
  displayNames,
  expression,
  type ArgumentDocument,
} from "@arg/annotation-engine";

const kindLabels: Record<string, string> = {
  S: "支持",
  A: "反对",
  J: "组合",
  M: "匹配",
  I: "同一",
};

export type RelationListProps = {
  document: ArgumentDocument;
  selected?: string | null;
  onSelect?: (id: string) => void;
  className?: string;
  emptyMessage?: string;
};

export function RelationList({
  document,
  selected,
  onSelect,
  className,
  emptyMessage = "还没有关系",
}: RelationListProps) {
  const names = displayNames(document);
  if (!document.relations.length) {
    return (
      <div
        className={className ? `arg-relations ${className}` : "arg-relations"}
      >
        <p className="arg-list-empty">{emptyMessage}</p>
      </div>
    );
  }
  return (
    <ol
      className={className ? `arg-relations ${className}` : "arg-relations"}
      aria-label="关系列表"
    >
      {document.relations.map((relation) => {
        const name = names.get(relation.id) ?? relation.id;
        const active = selected === relation.id;
        return (
          <li
            key={relation.id}
            className={active ? "arg-relation selected" : "arg-relation"}
          >
            <button
              type="button"
              onClick={() => onSelect?.(relation.id)}
              aria-pressed={active}
            >
              <span className={`arg-relation-kind kind-${relation.kind}`}>
                {document.notation.relations[relation.kind] ??
                  kindLabels[relation.kind] ??
                  relation.kind}
              </span>
              <span className="arg-relation-name">{name}</span>
              <span className="arg-relation-expression">
                {expression(document, relation.id, names)}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
