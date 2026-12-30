import type { Diagnostic } from "@arg/annotation-engine";

type Props = {
  diagnostics: Diagnostic[];
  names: ReadonlyMap<string, string>;
  onSelect: (id: string) => void;
};

export function DiagnosticsPanel({ diagnostics, names, onSelect }: Props) {
  if (!diagnostics.length)
    return <p className="muted empty-message">没有需要处理的结构问题。</p>;
  return (
    <>
      {diagnostics.map((item, index) => (
        <button
          key={index}
          type="button"
          className="element-row diagnostic-row"
          onClick={() => onSelect(item.id)}
        >
          <span className="element-kicker">
            <b>{names.get(item.id) || "原文"}</b>
            <span className={item.level}>
              {item.level === "error" ? "错误" : "提示"}
            </span>
          </span>
          <span>{item.message}</span>
        </button>
      ))}
    </>
  );
}
