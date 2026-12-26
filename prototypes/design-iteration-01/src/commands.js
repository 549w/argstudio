// Platform-neutral command structure. The Web prototype uses it for the
// command palette, overflow menu and shortcuts; the future Electron host can
// map the same groups and ids onto native menu roles without a second model.

export const MENU_STRUCTURE = [
  {
    id: "file",
    label: "文书",
    items: [
      {
        id: "file.saveVersion",
        label: "保存当前版本",
        icon: "bookmark",
        shortcut: "⌘S",
      },
      { id: "file.versionHistory", label: "版本历史", icon: "history" },
      { type: "separator" },
      { id: "file.duplicate", label: "复制文书", icon: "copy" },
      {
        id: "file.exportSvg",
        label: "导出 SVG 论证图",
        icon: "download",
      },
      { id: "file.print", label: "打印…", icon: "printer" },
      { type: "separator" },
      { id: "file.reset", label: "重置为初始数据", icon: "rotate-ccw" },
    ],
  },
  {
    id: "edit",
    label: "编辑",
    items: [
      { id: "edit.undo", label: "撤销", icon: "undo", shortcut: "⌘Z" },
      { id: "edit.redo", label: "重做", icon: "redo", shortcut: "⇧⌘Z" },
      { type: "separator" },
      {
        id: "edit.delete",
        label: "删除所选",
        icon: "trash",
        shortcut: "⌫",
      },
    ],
  },
  {
    id: "view",
    label: "显示",
    items: [
      {
        id: "view.reason",
        label: "只看理由",
        icon: "file-text",
        shortcut: "⌘1",
      },
      { id: "view.full", label: "查看全文", icon: "eye", shortcut: "⌘2" },
      { type: "separator" },
      {
        id: "view.fitGraph",
        label: "适应画布",
        icon: "maximize",
        shortcut: "⌘0",
      },
      { id: "view.zoomIn", label: "放大画布", icon: "plus" },
      { id: "view.zoomOut", label: "缩小画布", icon: "minus" },
      { type: "separator" },
      {
        id: "view.locateSelected",
        label: "定位所选要素",
        icon: "crosshair",
      },
    ],
  },
];

export const COMMAND_META = Object.fromEntries(
  MENU_STRUCTURE.flatMap((group) =>
    group.items
      .filter((item) => item.id)
      .map((item) => [
        item.id,
        { ...item, group: group.label, groupId: group.id },
      ]),
  ),
);

export const COMMAND_ORDER = Object.keys(COMMAND_META);

// Secondary commands in the toolbar's overflow menu. File / Edit / View stay
// in the shared structure above so a native menu can expose all of them later.
export const OVERFLOW_MENU = [
  "file.duplicate",
  "file.exportSvg",
  "file.print",
  { type: "separator" },
  "view.fitGraph",
  { type: "separator" },
  "file.reset",
];
