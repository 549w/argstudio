import {
  validateRelationChange,
  type ArgumentDocument,
} from "@arg/annotation-engine";

export const relationTypeDescriptions: Record<string, string> = {
  S: "前者支持后者",
  A: "前者反对后者",
  J: "多个对象缺一不可的组合",
  M: "个别判断与一般判断的对应",
  I: "多个命题表达同一判断",
};

export type RelationTypeChoice = {
  code: string;
  name: string;
  description: string;
  shortcut: string;
  error: string | null;
};

export function relationShortcutMap(codes: readonly string[]) {
  const used = new Set<string>();
  const result = new Map<string, string>();
  for (const [index, code] of codes.entries()) {
    let shortcut = /^[a-z0-9]$/i.test(code)
      ? code.toUpperCase()
      : String(index + 1);
    if (used.has(shortcut)) {
      let next = index + 1;
      while (used.has(String(next))) next++;
      shortcut = String(next);
    }
    used.add(shortcut);
    result.set(code, shortcut);
  }
  return result;
}

export function relationTypeChoices(
  doc: ArgumentDocument,
  operands: readonly string[],
): RelationTypeChoice[] {
  const codes = Object.keys(doc.notation.relations);
  const shortcuts = relationShortcutMap(codes);
  return codes.map((code) => {
    const name = doc.notation.relations[code] ?? code;
    const error =
      operands.length < 2
        ? "至少需要两个操作数"
        : validateRelationChange(doc, code, operands);
    return {
      code,
      name,
      description: relationTypeDescriptions[code] ?? `创建${name}关系`,
      shortcut: shortcuts.get(code) ?? "",
      error,
    };
  });
}

export function matchRelationShortcut(
  choices: readonly RelationTypeChoice[],
  key: string,
) {
  const normalized = key.toUpperCase();
  if (normalized.length !== 1) return undefined;
  return choices.find((choice) => choice.shortcut === normalized);
}
