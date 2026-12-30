import { useMemo } from "react";
import { displayNames, type ArgumentDocument } from "@arg/annotation-engine";
import { buildSourceRuns } from "./model/annotationView";

function toneIndexMap(doc: ArgumentDocument) {
  const tones = new Map<string, number>();
  const ordered = [...doc.annotations].sort(
    (a, b) =>
      a.span[0] - b.span[0] ||
      a.span[1] - b.span[1] ||
      a.id.localeCompare(b.id),
  );
  ordered.forEach((item, index) => tones.set(item.id, index % 6));
  return tones;
}

export type AnnotatedTextProps = {
  document: ArgumentDocument;
  range?: readonly [number, number];
  fullText?: boolean;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  className?: string;
  showNumbers?: boolean;
  ariaLabel?: string;
};

// Controlled rendering of judgment source text with colored annotation marks.
// Offsets follow code points, matching the annotation engine.
export function AnnotatedText({
  document,
  range,
  fullText = false,
  selected,
  onSelect,
  className,
  showNumbers = true,
  ariaLabel = "裁判文书原文",
}: AnnotatedTextProps) {
  const points = useMemo(
    () => Array.from(document.source.text),
    [document.source.text],
  );
  const rangeStart = fullText ? 0 : (range ?? document.source.reasoningSpan)[0];
  const rangeEnd = fullText
    ? points.length
    : (range ?? document.source.reasoningSpan)[1];
  const names = useMemo(() => displayNames(document), [document]);
  const tones = useMemo(() => toneIndexMap(document), [document]);
  const runs = useMemo(
    () =>
      buildSourceRuns(
        points,
        [rangeStart, rangeEnd],
        document.annotations.map(({ id, span: annotationSpan }) => ({
          id,
          span: annotationSpan,
        })),
      ),
    [points, rangeStart, rangeEnd, document.annotations],
  );
  return (
    <div
      className={
        className ? `arg-annotated-text ${className}` : "arg-annotated-text"
      }
      role="document"
      aria-label={ariaLabel}
    >
      {runs.map((run) => {
        if (!run.ids.length) {
          return <span key={`${run.from}-${run.to}`}>{run.text}</span>;
        }
        const primary = [...run.starting].at(-1) ?? run.ids.at(-1)!;
        const number = showNumbers
          ? (names.get(primary) ?? "").replace(/^P/, "")
          : undefined;
        return (
          <span
            key={`${run.from}-${run.to}`}
            className={`arg-mark arg-tone-${tones.get(primary) ?? 0}${
              run.ids.length > 1 ? " overlap" : ""
            }${selected === primary ? " focused" : ""}`}
            data-number={number}
            title={run.ids.map((id) => names.get(id)).join("、")}
            onClick={(event) => {
              if (!onSelect) return;
              event.stopPropagation();
              onSelect(primary);
            }}
          >
            {run.text}
          </span>
        );
      })}
    </div>
  );
}
