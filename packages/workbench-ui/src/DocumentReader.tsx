import type { ArgumentDocument } from "@arg/annotation-engine";
import { AnnotatedText } from "./AnnotatedText";

export type DocumentReaderProps = {
  document: ArgumentDocument;
  title?: string;
  fullText: boolean;
  onFullTextChange?: (full: boolean) => void;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  className?: string;
  showTitle?: boolean;
};

// Presentational reading surface for a judgment source and its marks.
export function DocumentReader({
  document,
  title,
  fullText,
  onFullTextChange,
  selected,
  onSelect,
  className,
  showTitle = true,
}: DocumentReaderProps) {
  const caseNumber = document.metadata.caseNumber;
  return (
    <section
      className={
        className ? `arg-document-reader ${className}` : "arg-document-reader"
      }
      aria-label={title ?? "裁判文书"}
    >
      <header className="arg-document-reader-head">
        {showTitle ? (
          <h3>
            {title ??
              (typeof document.metadata.title === "string"
                ? document.metadata.title
                : "裁判文书")}
          </h3>
        ) : null}
        <div
          className="arg-document-reader-modes"
          role="group"
          aria-label="显示范围"
        >
          <button
            type="button"
            className={fullText ? "mode-pill" : "mode-pill active"}
            aria-pressed={!fullText}
            onClick={() => onFullTextChange?.(false)}
          >
            理由范围
          </button>
          <button
            type="button"
            className={fullText ? "mode-pill active" : "mode-pill"}
            aria-pressed={fullText}
            onClick={() => onFullTextChange?.(true)}
          >
            全文
          </button>
        </div>
      </header>
      {typeof caseNumber === "string" && caseNumber.trim() ? (
        <p className="arg-document-reader-case">{caseNumber}</p>
      ) : null}
      <AnnotatedText
        document={document}
        fullText={fullText}
        selected={selected}
        onSelect={onSelect}
      />
    </section>
  );
}
