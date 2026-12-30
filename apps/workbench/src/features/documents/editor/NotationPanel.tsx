import {
  isNotationLocked,
  notationVersionLabel,
  type ArgumentDocument,
} from "@arg/annotation-engine";

type Props = {
  doc: ArgumentDocument;
  locked: boolean;
};

export function NotationPanel({ doc, locked }: Props) {
  const notationLocked = isNotationLocked(doc);
  return (
    <div className="inset notation-info">
      <p>
        适用规范 <strong>{notationVersionLabel(doc.notation.version)}</strong>
      </p>
      <p className="muted notation-note">
        {notationLocked
          ? "该文书已开始标注，适用规范保持固定。"
          : "适用规范在文书创建时确定。"}
      </p>
      {Object.entries(doc.notation.labels).map(([code, name]) => (
        <div key={`label-${code}`} className="definition">
          <code>{code}</code> {name}
        </div>
      ))}
      {Object.entries(doc.notation.relations).map(([code, name]) => (
        <div key={`relation-${code}`} className="definition">
          <code>{code}</code> {name}
        </div>
      ))}
      {locked ? (
        <p className="muted notation-note">
          当前任务文书的原文与规范版本已锁定。
        </p>
      ) : null}
    </div>
  );
}
