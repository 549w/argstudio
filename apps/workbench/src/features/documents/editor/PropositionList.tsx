import type { MouseEvent } from "react";
import type { Annotation } from "@arg/annotation-engine";
import { Icon } from "@arg/ui";

type Props = {
  annotations: Annotation[];
  selectedIds: string[];
  primary: string | null;
  names: ReadonlyMap<string, string>;
  roles: ReadonlyMap<string, string>;
  sourcePoints: string[];
  toneFor: (id: string) => number;
  multiMode: boolean;
  canEdit: boolean;
  onToggleMulti: (id: string) => void;
  onRowClick: (id: string) => void;
  onOpenLabel: (id: string, x: number, y: number) => void;
  onOpenMenu: (event: MouseEvent<HTMLElement>, id: string) => void;
};

export function PropositionList({
  annotations,
  selectedIds,
  primary,
  names,
  roles,
  sourcePoints,
  toneFor,
  multiMode,
  canEdit,
  onToggleMulti,
  onRowClick,
  onOpenLabel,
  onOpenMenu,
}: Props) {
  if (!annotations.length)
    return (
      <p className="muted empty-message">
        在原文中选中文字后，点击“新建命题”。
      </p>
    );
  return (
    <>
      {annotations.map((item) => {
        const active = selectedIds.includes(item.id);
        return (
          <div
            id={`element-${item.id}`}
            key={item.id}
            className={`element-row${active ? " active" : ""}${
              active && primary !== item.id ? " multi" : ""
            } tone-${toneFor(item.id)}`}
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
                if (canEdit) onOpenLabel(item.id, event.clientX, event.clientY);
              }}
              onContextMenu={(event) => onOpenMenu(event, item.id)}
            >
              <span className="element-kicker">
                <b>{names.get(item.id)}</b>
                <span>{item.label || "待分类"}</span>
                {roles.has(item.id) ? <span>{roles.get(item.id)}</span> : null}
              </span>
              <span className="row-text">
                {sourcePoints.slice(...item.span).join("")}
              </span>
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
