import type { MouseEvent } from "react";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { Icon } from "@arg/ui";
import { namesExpression } from "./helpers";

type Props = {
  doc: ArgumentDocument;
  names: ReadonlyMap<string, string>;
  selectedIds: string[];
  primary: string | null;
  multiMode: boolean;
  canEdit: boolean;
  onToggleMulti: (id: string) => void;
  onRowClick: (id: string) => void;
  onOpenRelation: (id: string, x: number, y: number) => void;
  onOpenMenu: (event: MouseEvent<HTMLElement>, id: string) => void;
};

export function RelationList({
  doc,
  names,
  selectedIds,
  primary,
  multiMode,
  canEdit,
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
            className={`element-row${active ? " active" : ""}${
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
              <span className="element-kicker">
                <b>{names.get(item.id)}</b>
                <span>{doc.notation.relations[item.kind]}</span>
              </span>
              <code>{namesExpression(doc, item.id, names)}</code>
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
