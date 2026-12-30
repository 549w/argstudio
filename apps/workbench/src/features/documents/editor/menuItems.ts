import type { ArgumentDocument } from "@arg/annotation-engine";
import { operandLabel } from "./helpers";
import type { MenuItem, MenuTarget } from "./types";

export type MenuBuildContext = {
  doc: ArgumentDocument;
  menu: MenuTarget;
  readonly: boolean;
  selected: string | null;
  multiSelected: string[];
  relationIds: ReadonlySet<string>;
  layoutBusy: boolean;
  elementName: (id: string) => string;
  arrange: () => void;
  fitGraph: () => void;
  resetZoom: () => void;
  clearAllSelection: () => void;
  revealInGraph: (id: string) => void;
  revealInSource: (id: string) => void;
  revealInList: (id: string) => void;
  revealElement: (id: string) => void;
  openLabelEditor: (id: string, x: number, y: number) => void;
  openRelationComposer: (
    kind: string,
    operands: string[],
    point: { x: number; y: number },
  ) => void;
  deleteElements: (ids: string[]) => void;
  selectForEdit: (id: string) => void;
  openRelationEditor: (id: string, x: number, y: number) => void;
  focusRelationArgument: (id: string) => void;
};

export function buildMenuItems(ctx: MenuBuildContext): MenuItem[] {
  const target = ctx.menu;
  const { x, y } = target;
  if (target.kind === "blank") {
    const items: MenuItem[] = [];
    if (!ctx.readonly)
      items.push({
        label: "自动排版",
        icon: "sparkle",
        disabled: ctx.layoutBusy,
        action: ctx.arrange,
      });
    items.push(
      {
        label: "适应窗口",
        icon: "maximize",
        action: ctx.fitGraph,
      },
      {
        label: "重置为 100%",
        icon: "rotate-ccw",
        action: ctx.resetZoom,
      },
    );
    if (ctx.selected || ctx.multiSelected.length)
      items.push(
        { separator: true },
        {
          label: "取消选择",
          icon: "x",
          action: ctx.clearAllSelection,
        },
      );
    return items;
  }
  const id = target.id;
  if (!id) return [];
  const batchDeleteIds =
    ctx.multiSelected.length > 1 && ctx.multiSelected.includes(id)
      ? [...ctx.multiSelected]
      : [id];
  if (!ctx.relationIds.has(id)) {
    const items: MenuItem[] = [];
    if (target.source === "list")
      items.push({
        label: "在画布中显示",
        icon: "circle-dot",
        action: () => ctx.revealInGraph(id),
      });
    else
      items.push({
        label: "定位到原文",
        icon: "crosshair",
        action: () => ctx.revealInSource(id),
      });
    if (target.source === "canvas")
      items.push({
        label: "定位到列表",
        icon: "list",
        action: () => ctx.revealInList(id),
      });
    if (!ctx.readonly) {
      items.push({
        label: "修改命题标签…",
        icon: "pen-line",
        action: () => ctx.openLabelEditor(id, x, y),
      });
      if (target.source === "list")
        items.push({
          label: "新建关系…",
          icon: "link",
          action: () => ctx.openRelationComposer("S", [id], { x, y }),
        });
      items.push(
        { separator: true },
        {
          label:
            batchDeleteIds.length > 1
              ? `删除所选 ${batchDeleteIds.length} 个对象`
              : "删除命题",
          icon: "trash",
          danger: true,
          action: () => ctx.deleteElements(batchDeleteIds),
        },
      );
    }
    return items;
  }
  const relation = ctx.doc.relations.find((item) => item.id === id);
  if (!relation) return [];
  const items: MenuItem[] = [];
  if (!ctx.readonly)
    items.push({
      label: "编辑操作数…",
      icon: "pen-line",
      action: () => {
        ctx.selectForEdit(id);
        ctx.openRelationEditor(id, x, y);
      },
    });
  if (target.source === "canvas")
    items.push({
      label: "定位到列表",
      icon: "list",
      action: () => ctx.revealInList(id),
    });
  items.push(
    {
      label: "查看关联对象",
      icon: "link",
      children: relation.args.map((arg, index) => ({
        label: arg
          ? `${operandLabel(relation, index)} · ${ctx.elementName(arg)}`
          : `${operandLabel(relation, index)} · 等待连接`,
        icon: arg ? "corner-down-right" : "circle-dot",
        disabled: !arg,
        action: () => {
          if (arg) ctx.revealElement(arg);
        },
      })),
    },
    {
      label: "定位所属论证",
      icon: "crosshair",
      action: () => ctx.focusRelationArgument(id),
    },
  );
  if (!ctx.readonly) {
    items.push(
      { separator: true },
      {
        label:
          batchDeleteIds.length > 1
            ? `删除所选 ${batchDeleteIds.length} 个对象`
            : "删除关系",
        icon: "trash",
        danger: true,
        action: () => ctx.deleteElements(batchDeleteIds),
      },
    );
  }
  return items;
}
