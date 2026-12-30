import {
  displayNames,
  orderedAnnotations,
  propositionRoles,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";

export type PropositionListProps = {
  document: ArgumentDocument;
  selected?: string | null;
  onSelect?: (id: string) => void;
  className?: string;
  emptyMessage?: string;
  compact?: boolean;
};

export function PropositionList({
  document,
  selected,
  onSelect,
  className,
  emptyMessage = "还没有命题",
  compact = false,
}: PropositionListProps) {
  const names = displayNames(document);
  const roles = propositionRoles(document);
  const annotations = orderedAnnotations(document);
  if (!annotations.length) {
    return (
      <div
        className={
          className ? `arg-propositions ${className}` : "arg-propositions"
        }
      >
        <p className="arg-list-empty">{emptyMessage}</p>
      </div>
    );
  }
  return (
    <ol
      className={
        className ? `arg-propositions ${className}` : "arg-propositions"
      }
      aria-label="命题列表"
    >
      {annotations.map((annotation) => {
        const name = names.get(annotation.id) ?? annotation.id;
        const role = roles.get(annotation.id);
        const quote = textAt(document.source.text, annotation.span);
        const active = selected === annotation.id;
        return (
          <li
            key={annotation.id}
            className={active ? "arg-proposition selected" : "arg-proposition"}
          >
            <button
              type="button"
              onClick={() => onSelect?.(annotation.id)}
              aria-pressed={active}
            >
              <span className="arg-proposition-head">
                <span className="arg-proposition-number">{name}</span>
                {annotation.label ? (
                  <span className="arg-proposition-label">
                    {annotation.label}
                  </span>
                ) : (
                  <span className="arg-proposition-label unclassified">
                    未分类
                  </span>
                )}
                {role ? (
                  <span className="arg-proposition-role">{role}</span>
                ) : null}
              </span>
              {!compact ? (
                <span className="arg-proposition-quote">{quote}</span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
