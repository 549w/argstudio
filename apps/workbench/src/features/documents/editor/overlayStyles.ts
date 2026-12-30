import type { CSSProperties } from "react";
import type { SelectionRect } from "../../../readingAnchor";
import type {
  CanvasRelationMenuState,
  MenuTarget,
  QuickEditorState,
  RelationComposerState,
} from "./types";

export function selectionToolbarStyle(rect: SelectionRect): CSSProperties {
  const width = 270;
  const left = Math.min(
    Math.max(12, rect.left),
    Math.max(12, window.innerWidth - width - 12),
  );
  const above = rect.top > 70;
  const top = above
    ? Math.max(8, rect.top - 46)
    : Math.min(window.innerHeight - 52, rect.bottom + 10);
  return { left: `${left}px`, top: `${top}px` };
}

export function menuStyle(target: MenuTarget): CSSProperties {
  const width = 236;
  const height = 320;
  return {
    left: `${Math.min(Math.max(8, target.x), Math.max(8, window.innerWidth - width - 8))}px`,
    top: `${Math.min(Math.max(8, target.y), Math.max(8, window.innerHeight - height - 8))}px`,
    width: `${width}px`,
  };
}

export function quickEditorStyle(editor: QuickEditorState): CSSProperties {
  const width = 304;
  const height = 420;
  return {
    left: `${Math.min(Math.max(12, editor.x), Math.max(12, window.innerWidth - width - 12))}px`,
    top: `${Math.min(Math.max(12, editor.y), Math.max(12, window.innerHeight - height - 12))}px`,
    width: `${width}px`,
  };
}

export function canvasRelationStyle(
  menu: CanvasRelationMenuState,
): CSSProperties {
  const width = 248;
  const height = 344;
  const left =
    menu.x + width + 16 <= window.innerWidth
      ? menu.x + 12
      : Math.max(12, menu.x - width - 12);
  const top =
    menu.y + height + 16 <= window.innerHeight
      ? menu.y + 12
      : Math.max(12, menu.y - height - 12);
  return {
    left: `${Math.min(Math.max(8, left), Math.max(8, window.innerWidth - width - 8))}px`,
    top: `${Math.min(Math.max(8, top), Math.max(8, window.innerHeight - height - 8))}px`,
    width: `${width}px`,
  };
}

export function relationComposerStyle(
  composer: RelationComposerState,
): CSSProperties {
  const width = 380;
  const height = 580;
  return {
    left: `${Math.min(Math.max(12, composer.x), Math.max(12, window.innerWidth - width - 12))}px`,
    top: `${Math.min(Math.max(12, composer.y), Math.max(12, window.innerHeight - height - 12))}px`,
    width: `min(${width}px, calc(100vw - 24px))`,
  };
}
