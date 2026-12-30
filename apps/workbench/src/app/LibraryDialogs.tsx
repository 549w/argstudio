import type { ArgumentDocument } from "@arg/annotation-engine";
import { notationVersionLabel } from "@arg/annotation-engine";
import { Icon, Modal } from "@arg/ui";
import type { ApiResult } from "../api";
import type { LocalEntry } from "../library";
import { metadataFields as allMetadataFields, type ArchiveFormat } from "../files";
import {
  cloudCreatedAt,
  cloudUpdatedAt,
  formatStamp,
  type PendingTask,
} from "./display";
import { OriginText } from "../components/OriginText";
import type { CopyNotationChoice } from "./notationChoices";

export function DialogHead({
  title,
  onClose,
  disabled,
}: {
  title: string;
  onClose: () => void;
  disabled?: boolean;
}) {
  return (
    <header className="dialog-head">
      <h2>{title}</h2>
      <button
        type="button"
        className="icon-btn"
        aria-label="关闭"
        title="关闭"
        disabled={disabled}
        onClick={onClose}
      >
        <Icon name="x" size={16} />
      </button>
    </header>
  );
}

export function NewDocumentDialog({
  initialized,
  importing,
  onImport,
  onPaste,
  onClose,
}: {
  initialized: boolean;
  importing: boolean;
  onImport: () => void;
  onPaste: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      className="dialog-mid"
      label="新建文书"
      onClose={onClose}
      closeOnBackdrop
    >
      <DialogHead title="新建文书" onClose={onClose} />
      <div className="source-grid source-grid-compact">
        <button
          type="button"
          className="source-option"
          disabled={!initialized || importing}
          onClick={onImport}
        >
          <span className="source-option-icon">
            <Icon name="upload" size={18} />
          </span>
          <span className="source-option-copy">
            <strong>导入文件</strong>
          </span>
        </button>
        <button
          type="button"
          className="source-option"
          disabled={!initialized}
          onClick={onPaste}
        >
          <span className="source-option-icon">
            <Icon name="file-text" size={18} />
          </span>
          <span className="source-option-copy">
            <strong>粘贴原文</strong>
          </span>
        </button>
      </div>
    </Modal>
  );
}

export function PasteDialog({
  title,
  onTitleChange,
  notationChoices,
  notationKey,
  onNotationChange,
  metadataKind,
  onKindChange,
  metadata,
  onMetadataChange,
  paste,
  onPasteChange,
  onBack,
  onSubmit,
  onClose,
}: {
  title: string;
  onTitleChange: (value: string) => void;
  notationChoices: CopyNotationChoice[];
  notationKey: string;
  onNotationChange: (value: string) => void;
  metadataKind: string;
  onKindChange: (value: string) => void;
  metadata: Record<string, string>;
  onMetadataChange: (key: string, value: string) => void;
  paste: string;
  onPasteChange: (value: string) => void;
  onBack: () => void;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const fields = allMetadataFields[metadataKind] ?? {};
  return (
    <Modal label="粘贴原文" onClose={onClose} closeOnBackdrop>
      <DialogHead title="粘贴原文" onClose={onClose} />
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <label className="field">
          文书名称
          <input
            value={title}
            placeholder="文书标题"
            onChange={(event) => onTitleChange(event.target.value)}
          />
        </label>
        <label className="field">
          适用规范
          <select
            value={notationKey}
            onChange={(event) => onNotationChange(event.target.value)}
          >
            {notationChoices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          文书类型
          <select
            value={metadataKind}
            onChange={(event) => onKindChange(event.target.value)}
          >
            {Object.keys(allMetadataFields).map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </select>
        </label>
        <div className="paste-case-fields">
          {Object.entries(fields).map(([key, label]) => (
            <label key={key} className="field">
              {label}
              <input
                value={metadata[key] ?? ""}
                placeholder={label}
                onChange={(event) =>
                  onMetadataChange(key, event.target.value)
                }
              />
            </label>
          ))}
        </div>
        <label className="field">
          裁判文书原文
          <textarea
            value={paste}
            rows={8}
            required
            onChange={(event) => onPasteChange(event.target.value)}
          />
        </label>
        <div className="dialog-actions">
          <button type="button" className="quiet" onClick={onBack}>
            返回
          </button>
          <span className="detail-actions-spacer" />
          <button type="submit" className="primary">
            创建文书
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function CopyDialog({
  sourceTitle,
  title,
  onTitleChange,
  onTitleTouched,
  includeAnnotations,
  onIncludeAnnotations,
  notationChoices,
  notationKey,
  onNotationKeyChange,
  notationVersion,
  onNotationVersionChange,
  notationSpec,
  onClose,
  onSubmit,
}: {
  sourceTitle: string;
  title: string;
  onTitleChange: (value: string) => void;
  onTitleTouched: () => void;
  includeAnnotations: boolean;
  onIncludeAnnotations: (value: boolean) => void;
  notationChoices: CopyNotationChoice[];
  notationKey: string;
  onNotationKeyChange: (value: string) => void;
  notationVersion: string;
  onNotationVersionChange: (value: string) => void;
  notationSpec: ArgumentDocument["notation"] | null;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <Modal
      className="dialog-mid"
      label="复制文书"
      onClose={onClose}
      closeOnBackdrop
    >
      <DialogHead title="复制文书" onClose={onClose} />
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <p className="copy-source">来源：{sourceTitle}</p>
        <label className="field">
          文书名称
          <input
            value={title}
            maxLength={200}
            onChange={(event) => {
              onTitleTouched();
              onTitleChange(event.target.value);
            }}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={includeAnnotations}
            onChange={(event) => onIncludeAnnotations(event.target.checked)}
          />
          包含已有标注
        </label>
        {!includeAnnotations ? (
          <>
            <label className="field">
              适用规范
              <select
                value={notationKey}
                onChange={(event) => onNotationKeyChange(event.target.value)}
              >
                {notationChoices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.name}
                  </option>
                ))}
                <option value="__custom__">新建规范版本…</option>
              </select>
            </label>
            {notationKey === "__custom__" ? (
              <label className="field">
                新规范版本号
                <input
                  value={notationVersion}
                  placeholder="例如 local-2026"
                  onChange={(event) =>
                    onNotationVersionChange(event.target.value)
                  }
                />
              </label>
            ) : null}
            {!notationSpec ? (
              <p className="form-error" role="alert">
                请填写规范版本号
              </p>
            ) : null}
          </>
        ) : null}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={includeAnnotations ? false : !notationSpec}
          >
            复制文书
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function SubmitErrorDialog({
  onBack,
  onContinue,
}: {
  onBack: () => void;
  onContinue: () => void;
}) {
  return (
    <Modal label="草稿仍有结构错误" onClose={onBack}>
      <h2>草稿仍有结构错误</h2>
      <p>你可以继续提交，裁定和导出成果前需要修复这些问题。</p>
      <div className="dialog-actions">
        <button type="button" onClick={onBack}>
          返回编辑
        </button>
        <button type="button" className="primary" onClick={onContinue}>
          继续提交
        </button>
      </div>
    </Modal>
  );
}

export function MetadataDialog({
  count,
  kind,
  onKindChange,
  category,
  onCategoryChange,
  cause,
  onCauseChange,
  onClose,
  onSubmit,
}: {
  count: number;
  kind: string;
  onKindChange: (value: string) => void;
  category: string;
  onCategoryChange: (value: string) => void;
  cause: string;
  onCauseChange: (value: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <Modal
      label="批量设置案例属性"
      onClose={onClose}
      closeOnBackdrop
    >
      <DialogHead title="批量设置案例属性" onClose={onClose} />
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <p className="muted small">
          将为选中的 {count}{" "}
          份个人文书统一填写以下已填写的属性，其余案例信息保持不变。
        </p>
        <label className="field">
          文书类型
          <select
            value={kind}
            onChange={(event) => onKindChange(event.target.value)}
          >
            <option value="">不修改</option>
            {Object.keys(allMetadataFields).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          案件性质 / 案件类型
          <input
            value={category}
            placeholder="如 民事"
            onChange={(event) => onCategoryChange(event.target.value)}
          />
        </label>
        <label className="field">
          案由
          <input
            value={cause}
            placeholder="如 劳务合同纠纷"
            onChange={(event) => onCauseChange(event.target.value)}
          />
        </label>
        <div className="dialog-actions">
          <button type="button" className="quiet" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary">
            应用属性
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function ArchiveDialog({
  docs,
  hasErrors,
  name,
  onNameChange,
  formats,
  onFormatsChange,
  busy,
  progress,
  onClose,
  onSubmit,
}: {
  docs: LocalEntry[];
  hasErrors: boolean;
  name: string;
  onNameChange: (value: string) => void;
  formats: ArchiveFormat[];
  onFormatsChange: (value: ArchiveFormat[]) => void;
  busy: boolean;
  progress: number;
  onClose: () => void;
  onSubmit: () => void;
}) {
  function toggleFormat(format: ArchiveFormat, checked: boolean) {
    onFormatsChange(
      checked
        ? [...new Set([...formats, format])]
        : formats.filter((item) => item !== format),
    );
  }
  return (
    <Modal label="批量导出" className="dialog-wide" onClose={onClose}>
      <DialogHead
        title={`导出所选 ${docs.length} 份文书`}
        onClose={onClose}
        disabled={busy}
      />
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <div className="archive-pick">
          <div className="archive-pick-head">
            <strong>已选文书</strong>
            <button
              type="button"
              className="quiet btn-sm"
              disabled={busy}
              onClick={onClose}
            >
              返回列表调整
            </button>
          </div>
          <div className="archive-list">
            {docs.map((entry) => (
              <div key={entry.id} className="archive-item archive-item-fixed">
                <span>{entry.title}</span>
                <small>
                  {entry.document.annotations.length} 命题 ·{" "}
                  {entry.document.relations.length} 关系
                </small>
              </div>
            ))}
          </div>
        </div>
        {hasErrors ? (
          <p className="form-error" role="alert">
            所选文书中存在结构错误，请先打开对应文书修复后再批量导出。
          </p>
        ) : null}
        <label className="field">
          压缩包名称
          <input
            value={name}
            disabled={busy}
            required
            onChange={(event) => onNameChange(event.target.value)}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            value="json"
            checked={formats.includes("json")}
            disabled={busy}
            onChange={(event) => toggleFormat("json", event.target.checked)}
          />
          JSON（可重新导入）
        </label>
        <label className="check">
          <input
            type="checkbox"
            value="xlsx"
            checked={formats.includes("xlsx")}
            disabled={busy}
            onChange={(event) => toggleFormat("xlsx", event.target.checked)}
          />
          Excel
        </label>
        {busy ? (
          <div role="status">
            已整理 {progress} / {docs.length} 份
          </div>
        ) : null}
        <div className="dialog-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            关闭
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy || !formats.length || !docs.length || hasErrors}
          >
            下载 ZIP
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function LogoutConfirmDialog({
  busy,
  onCancel,
  onConfirm,
}: {
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal label="退出登录" onClose={onCancel}>
      <h2>还有尚未同步的修改</h2>
      <p>退出将放弃这些修改，之后可重新登录核对。</p>
      <div className="dialog-actions">
        <button type="button" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="danger"
          disabled={busy}
          onClick={onConfirm}
        >
          放弃并退出
        </button>
      </div>
    </Modal>
  );
}

export function DocumentDetailDialog({
  entry,
  tasks,
  onClose,
}: {
  entry: LocalEntry;
  tasks: ApiResult<"myTasks">;
  onClose: () => void;
}) {
  return (
    <Modal
      className="detail-dialog"
      label={`文书详情 ${entry.title}`}
      onClose={onClose}
      closeOnBackdrop
    >
      <DialogHead title={entry.title} onClose={onClose} />
      <dl className="detail-grid">
        <div>
          <dt>文书名称</dt>
          <dd>{entry.title}</dd>
        </div>
        <div>
          <dt>适用规范</dt>
          <dd>{notationVersionLabel(entry.document.notation.version)}</dd>
        </div>
        <div>
          <dt>创建时间</dt>
          <dd>{formatStamp(cloudCreatedAt(entry))}</dd>
        </div>
        <div>
          <dt>最近修改</dt>
          <dd>{formatStamp(cloudUpdatedAt(entry))}</dd>
        </div>
        <div>
          <dt>标注内容</dt>
          <dd>
            {entry.document.annotations.length} 个命题 ·{" "}
            {entry.document.relations.length} 个关系
          </dd>
        </div>
        <div>
          <dt>版本</dt>
          <dd>{entry.cloud?.history.length ?? 0} 个版本</dd>
        </div>
        {entry.assignment || entry.cloud?.origin ? (
          <div className="detail-span">
            <dt>来源</dt>
            <dd>
              <OriginText entry={entry} cloudTasks={tasks} />
            </dd>
          </div>
        ) : null}
      </dl>
      <footer className="dialog-actions">
        <button type="button" onClick={onClose}>
          关闭
        </button>
      </footer>
    </Modal>
  );
}

export function DeleteDocumentDialog({
  entry,
  onCancel,
  onConfirm,
}: {
  entry: LocalEntry;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal label="确认删除文书" onClose={onCancel} closeOnBackdrop>
      <h2>删除《{entry.title}》？</h2>
      <p>
        删除后将从你的文书库移除，无法恢复；不会影响任务中的提交或其他副本。
      </p>
      <div className="dialog-actions">
        <button type="button" onClick={onCancel}>
          取消
        </button>
        <button type="button" className="danger" onClick={onConfirm}>
          删除文书
        </button>
      </div>
    </Modal>
  );
}

export type { PendingTask };
