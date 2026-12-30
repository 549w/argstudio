import { useMemo, useRef, useState, type ReactNode } from "react";
import { diagnose, type ArgumentDocument } from "@arg/annotation-engine";
import { Icon, useModalFocus } from "@arg/ui";
import { exportName } from "../../cloudRules";
import {
  download,
  exportSpreadsheet,
  type SingleExportFormat,
} from "../../files";
import type { LocalEntry } from "../../library";
import { ArgumentCanvas, type ArgumentCanvasHandle } from "./ArgumentCanvas";

export type DocumentExportDialogProps = {
  entry: LocalEntry;
  onClose: () => void;
};

const formats: {
  value: SingleExportFormat;
  label: string;
  hint: string;
}[] = [
  { value: "json", label: "JSON", hint: "完整保存原文、标注、关系和规范" },
  { value: "xlsx", label: "Excel", hint: "命题、标签与关系表达式表格" },
  { value: "svg", label: "SVG", hint: "论证图矢量图" },
  { value: "png", label: "PNG", hint: "论证图位图" },
  { value: "jpg", label: "JPG", hint: "论证图压缩位图" },
];

const noop = () => {};

function nextFrame() {
  return new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === "function")
      requestAnimationFrame(() => resolve());
    else window.setTimeout(resolve, 0);
  });
}

async function settleCanvas() {
  await nextFrame();
  await nextFrame();
}

export function DocumentExportDialog({
  entry,
  onClose,
}: DocumentExportDialogProps): ReactNode {
  const [format, setFormat] = useState<SingleExportFormat>("json");
  const [name, setName] = useState(entry.title);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [stage, setStage] = useState<ArgumentDocument>();
  const busyRef = useRef(false);
  const canvasRef = useRef<ArgumentCanvasHandle | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const errors = useMemo(
    () => diagnose(entry.document).filter(({ level }) => level === "error"),
    [entry.document],
  );
  const title = name.trim() || entry.title;
  const fileStem = exportName(title);

  function close() {
    if (busyRef.current) return;
    onCloseRef.current();
  }

  useModalFocus(panelRef, close);

  async function exportSingle() {
    if (busyRef.current || !title) return;
    if (errors.length) {
      setMessage("文书存在结构错误，请先打开文书修复后再导出。");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setMessage("");
    const targetFormat = format;
    try {
      const document = entry.document;
      let blob: Blob | undefined;
      if (targetFormat === "json") {
        blob = new Blob([JSON.stringify(document, null, 2)], {
          type: "application/json",
        });
      } else if (targetFormat === "xlsx") {
        blob = await exportSpreadsheet(document);
      } else {
        setStage(document);
        await settleCanvas();
        if (!canvasRef.current) throw new Error("论证图尚未准备好，请重试");
        blob = await canvasRef.current.saveImage(targetFormat);
      }
      if (!blob) throw new Error("未能生成导出文件");
      download(blob, `${fileStem}.${targetFormat}`);
      setMessage(`已导出 ${fileStem}.${targetFormat}`);
    } catch (failure) {
      setMessage(
        failure instanceof Error ? failure.message : "导出失败，请重试",
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
      setStage(undefined);
    }
  }

  return (
    <div
      className="dialog-backdrop export-doc-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section
        ref={panelRef}
        className="dialog stack export-doc-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="导出文书"
      >
        <header className="dialog-head">
          <div>
            <h2>导出文书</h2>
            <p className="muted small">
              {entry.title} · {entry.document.annotations.length} 命题 ·{" "}
              {entry.document.relations.length} 关系
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭"
            title="关闭"
            disabled={busy}
            onClick={close}
          >
            <Icon name="x" size={16} />
          </button>
        </header>
        <div className="export-summary">
          <span>
            适用规范 <strong>{entry.document.notation.version}</strong>
          </span>
          <span>导出格式</span>
        </div>
        <div
          className="export-format-grid"
          role="radiogroup"
          aria-label="导出格式"
        >
          {formats.map((item) => {
            const chosen = format === item.value;
            return (
              <button
                key={item.value}
                type="button"
                className={
                  chosen
                    ? "export-format-option chosen"
                    : "export-format-option"
                }
                role="radio"
                aria-checked={chosen}
                disabled={busy}
                onClick={() => setFormat(item.value)}
              >
                <span className="export-format-code">{item.label}</span>
                <span className="export-format-hint">{item.hint}</span>
              </button>
            );
          })}
        </div>
        <label className="field">
          文件名
          <input
            value={name}
            disabled={busy}
            maxLength={80}
            placeholder="导出文件名称"
            onChange={(event) => setName(event.target.value)}
          />
          <small className="muted">
            将保存为 {fileStem}.{format}
          </small>
        </label>
        {errors.length ? (
          <div className="export-error" role="alert">
            <Icon name="alert-triangle" size={14} />
            <span>
              发现 {errors.length} 个结构错误，需打开文书修复后再导出（
              {errors[0]?.message}）。
            </span>
          </div>
        ) : (
          <p className="muted small">
            JSON 可重新导入为独立文书；Excel 与图片仅供查阅和展示。
          </p>
        )}
        {message ? (
          <p role="status" className="export-message">
            {message}
          </p>
        ) : null}
        <footer className="dialog-actions">
          <button type="button" disabled={busy} onClick={close}>
            关闭
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !title || Boolean(errors.length)}
            onClick={() => void exportSingle()}
          >
            {busy ? "正在生成…" : "导出"}
          </button>
        </footer>
        {stage ? (
          <div
            aria-hidden="true"
            inert
            style={{
              position: "fixed",
              left: "-10000px",
              top: 0,
              width: 1024,
              height: 768,
            }}
          >
            <ArgumentCanvas
              ref={canvasRef}
              key={stage.versionId}
              doc={stage}
              selected={null}
              onSelect={noop}
              onSelectRange={noop}
              onClear={noop}
              onMove={noop}
              onConnect={noop}
              onContextmenu={noop}
              onEdit={noop}
              onModeChange={noop}
            />
          </div>
        ) : null}
      </section>
    </div>
  );
}
