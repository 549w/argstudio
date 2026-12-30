import type { MouseEvent } from "react";
import type { ArgumentDocument, Relation } from "@arg/annotation-engine";
import { Icon } from "@arg/ui";

type Props = {
  doc: ArgumentDocument;
  names: ReadonlyMap<string, string>;
  selectedIds: string[];
  primary: string | null;
  multiMode: boolean;
  canEdit: boolean;
  toneFor: (id: string) => number;
  annotationIds: ReadonlySet<string>;
  onToggleMulti: (id: string) => void;
  onRowClick: (id: string) => void;
  onOpenRelation: (id: string, x: number, y: number) => void;
  onOpenMenu: (event: MouseEvent<HTMLElement>, id: string) => void;
};

function RelationExpression({
  doc,
  id,
  names,
  toneFor,
  annotationIds,
  depth = 0,
  path = new Set<string>(),
}: {
  doc: ArgumentDocument;
  id: string | null;
  names: ReadonlyMap<string, string>;
  toneFor: (id: string) => number;
  annotationIds: ReadonlySet<string>;
  depth?: number;
  path?: Set<string>;
}) {
  if (id === null)
    return <span className="relation-operator relation-placeholder">□</span>;
  const relation = doc.relations.find((item) => item.id === id);
  if (!relation) {
    const name = names.get(id) ?? "对象";
    return annotationIds.has(id) ? (
      <span className={`relation-ref tone-${toneFor(id)}`}>{name}</span>
    ) : (
      <span className="relation-ref">{name}</span>
    );
  }
  if (path.has(id)) {
    return <span className="relation-ref">↻{names.get(id) ?? "关系"}</span>;
  }
  const nextPath = new Set(path);
  nextPath.add(id);
  const className = `relation-depth relation-node depth-${Math.min(depth, 3)}`;
  return (
    <span className={className}>
      <span className={`relation-operator kind-${relation.kind}`}>
        {relation.kind}
      </span>
      <span className="relation-punct">(</span>
      {relation.args.map((arg, index) => (
        <span key={index}>
          {index ? <span className="relation-punct">,</span> : null}
          <RelationExpression
            doc={doc}
            id={arg}
            names={names}
            toneFor={toneFor}
            annotationIds={annotationIds}
            depth={depth + 1}
            path={nextPath}
          />
        </span>
      ))}
      <span className="relation-punct">)</span>
    </span>
  );
}

function relationKindLabel(doc: ArgumentDocument, kind: Relation["kind"]) {
  return doc.notation.relations[kind] ?? kind;
}

export function RelationList({
  doc,
  names,
  selectedIds,
  primary,
  multiMode,
  canEdit,
  toneFor,
  annotationIds,
  onToggleMulti,
  onRowClick,
  onOpenRelation,
  onOpenMenu,
}: Props) {
  if (!doc.relations.length)
    return (
      <p className="muted empty-message">
        从画布节点的连接点拖到另一对象，或点击“新建关系”。
      </p>
    );
  return (
    <>
      {doc.relations.map((item) => {
        const active = selectedIds.includes(item.id);
        return (
          <div
            id={`element-${item.id}`}
            key={item.id}
            className={`element-row relation-row${active ? " active" : ""}${
              active && primary !== item.id ? " multi" : ""
            }`}
          >
            {multiMode ? (
              <button
                type="button"
                className={`row-multi-toggle${active ? " selected" : ""}`}
                aria-pressed={active}
                aria-label={`${names.get(item.id)} ${
                  active ? "取消多选" : "加入多选"
                }`}
                title={active ? "取消多选" : "加入多选"}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleMulti(item.id);
                }}
              >
                <Icon name="check" size={12} />
              </button>
            ) : canEdit ? (
              <span className="row-multi-slot" aria-hidden="true" />
            ) : null}
            <button
              type="button"
              className="row-main"
              onClick={() => onRowClick(item.id)}
              onDoubleClick={(event) => {
                if (canEdit)
                  onOpenRelation(item.id, event.clientX, event.clientY);
              }}
              onContextMenu={(event) => onOpenMenu(event, item.id)}
            >
              <span className="element-kicker relation-kicker">
                <b className="relation-name">{names.get(item.id)}</b>
                <span className={`relation-kind-chip kind-${item.kind}`}>
                  <strong>{item.kind}</strong>
                  {relationKindLabel(doc, item.kind)}
                </span>
              </span>
              <code className="relation-expression">
                <RelationExpression
                  doc={doc}
                  id={item.id}
                  names={names}
                  toneFor={toneFor}
                  annotationIds={annotationIds}
                />
              </code>
            </button>
            <button
              type="button"
              className="row-menu-btn icon-btn xs"
              aria-label="更多操作"
              title="更多操作"
              onClick={(event) => onOpenMenu(event, item.id)}
            >
              <Icon name="more-horizontal" size={14} />
            </button>
          </div>
        );
      })}
    </>
  );
}
