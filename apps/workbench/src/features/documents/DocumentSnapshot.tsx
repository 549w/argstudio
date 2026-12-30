import { useMemo, useState, type ReactNode } from "react";
import {
  displayNames,
  expression,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import "../../styles/components/DocumentSnapshot.css";

export type DocumentSnapshotProps = {
  title: string;
  document: ArgumentDocument;
};

export function DocumentSnapshot({
  title,
  document,
}: DocumentSnapshotProps): ReactNode {
  const [opened, setOpened] = useState(false);
  const names = useMemo(() => displayNames(document), [document]);

  return (
    <details
      className="inset"
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary>{title}</summary>
      {opened ? (
        <div className="stack">
          <p className="snapshot-text">{document.source.text}</p>
          {!document.annotations.length && !document.relations.length ? (
            <p>此版本没有标注或关系。</p>
          ) : null}
          {document.annotations.length ? (
            <ul aria-label="标注">
              {document.annotations.map((mark) => (
                <li key={mark.id}>
                  {names.get(mark.id) ?? "命题"} · {mark.label ?? "待分类"} ·{" "}
                  {textAt(document.source.text, mark.span)}
                </li>
              ))}
            </ul>
          ) : null}
          {document.relations.length ? (
            <ul aria-label="关系">
              {document.relations.map((edge) => (
                <li key={edge.id}>
                  {names.get(edge.id) ?? "关系"} ·{" "}
                  {expression(document, edge.id)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}
