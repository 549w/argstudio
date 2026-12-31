export type NewActionKey = "paste" | "import" | "research" | "teaching";

export type NewActionItem = {
  key: NewActionKey;
  label: string;
  icon: string;
  kind: "document" | "task";
};

export type NewActionGroup = {
  key: "document" | "task";
  title: string;
  items: NewActionItem[];
};

export const NEW_ACTION_GROUPS: NewActionGroup[] = [
  {
    key: "document",
    title: "新建文书",
    items: [
      { key: "paste", label: "粘贴原文", icon: "file-text", kind: "document" },
      { key: "import", label: "导入文书", icon: "upload", kind: "document" },
    ],
  },
  {
    key: "task",
    title: "新建任务",
    items: [
      { key: "research", label: "科研任务", icon: "layers", kind: "task" },
      {
        key: "teaching",
        label: "教学任务",
        icon: "graduation-cap",
        kind: "task",
      },
    ],
  },
];
