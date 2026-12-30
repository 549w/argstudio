import type { CSSProperties } from "react";
import { Icon } from "@arg/ui";
import type { SelectionInfo } from "./types";

type Props = {
  info: SelectionInfo;
  style: CSSProperties;
  onAddAnnotation: () => void;
  onSetReasoning: () => void;
};

export function SelectionToolbar({
  info,
  style,
  onAddAnnotation,
  onSetReasoning,
}: Props) {
  return (
    <div
      className="selection-toolbar"
      style={style}
      role="toolbar"
      aria-label="选区操作"
      onPointerDown={(event) => event.preventDefault()}
    >
      <span className="selection-count">
        <Icon name="pen-line" size={13} />
        <span>{info.reason}</span>
      </span>
      {info.status === "valid" ? (
        <>
          <span className="selection-sep"></span>
          <button
            type="button"
            className="primary btn-sm"
            onClick={onAddAnnotation}
          >
            <Icon name="plus" size={14} />
            新建命题
          </button>
        </>
      ) : info.status === "outside" && info.canSetReasoning ? (
        <button type="button" className="btn-sm" onClick={onSetReasoning}>
          设为理由范围
        </button>
      ) : null}
    </div>
  );
}
