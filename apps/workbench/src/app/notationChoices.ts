import {
  defaultNotation,
  notationVersionLabel,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import type { LocalEntry } from "../library";
import { uniqueCopyTitle } from "./display";

export type CopyNotationChoice = {
  id: string;
  name: string;
  notation: ArgumentDocument["notation"];
};

export function buildNotationChoices(
  personalDocuments: LocalEntry[],
): CopyNotationChoice[] {
  const list: CopyNotationChoice[] = [
    {
      id: "builtin:default",
      name: `内置规范 ${notationVersionLabel(defaultNotation.version)}`,
      notation: defaultNotation,
    },
  ];
  const seen = new Set([JSON.stringify(defaultNotation)]);
  for (const entry of personalDocuments) {
    const notation = entry.document.notation;
    if (notation.version === defaultNotation.version) continue;
    const key = JSON.stringify(notation);
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({
      id: key,
      name: `规范 ${notationVersionLabel(notation.version)}`,
      notation,
    });
  }
  return list;
}

export function buildCopyNotationSpec(
  choiceKey: string,
  customVersion: string,
  choices: CopyNotationChoice[],
): ArgumentDocument["notation"] | null {
  if (choiceKey === "__custom__") {
    const base = choices[0]?.notation;
    const version = customVersion.trim();
    if (!base || !version) return null;
    return {
      ...(JSON.parse(JSON.stringify(base)) as ArgumentDocument["notation"]),
      version,
    };
  }
  return choices.find(({ id }) => id === choiceKey)?.notation ?? null;
}

export function copyNotationLabel(
  notation: ArgumentDocument["notation"] | null,
  choices: CopyNotationChoice[],
) {
  if (!notation) return "";
  const version = notationVersionLabel(notation.version);
  const choice = choices.find(
    ({ notation: candidate }) =>
      JSON.stringify(candidate) === JSON.stringify(notation),
  );
  return choice && choice.id !== "builtin:default"
    ? choice.name
    : `规范 ${version}`;
}

export function suggestedCopyTitle(
  source: LocalEntry | undefined,
  includeAnnotations: boolean,
  notationSpec: ArgumentDocument["notation"] | null,
  choices: CopyNotationChoice[],
  personalDocuments: LocalEntry[],
) {
  if (!source) return "新文书";
  const sameNotation =
    !!notationSpec &&
    JSON.stringify(notationSpec) ===
      JSON.stringify(source.document.notation);
  const base =
    !includeAnnotations && notationSpec && !sameNotation
      ? `${source.title} · ${copyNotationLabel(notationSpec, choices)}`
      : source.title;
  return uniqueCopyTitle(
    base,
    personalDocuments
      .filter(({ id }) => id !== source.id)
      .map(({ title }) => title),
  );
}
