import { useEffect, useRef, useState } from "react";
import { notationVersionLabel } from "@arg/annotation-engine";
import { Icon } from "@arg/ui";
import { originSummary } from "../../cloudDocuments";
import type { LocalEntry } from "../../library";
import { builtinSamples, type BuiltinSample } from "../../samples";
import type { ApiResult } from "../../api";
import { formatStamp } from "../../app/display";
import { OriginText } from "../../components/OriginText";
import "../../styles/components/LibraryPage.css";

export type LibrarySection = {
  key: string;
  title?: string;
  docs: LocalEntry[];
};

export function buildLibrarySections(
  docs: LocalEntry[],
  cloudTasks: ApiResult<"myTasks">,
): LibrarySection[] {
  const independent: LocalEntry[] = [];
  const groups = new Map<string, { title: string; docs: LocalEntry[] }>();
  for (const entry of docs) {
    const summary = originSummary(entry.cloud?.origin, cloudTasks);
    const taskId =
      entry.cloud?.origin &&
      typeof entry.cloud.origin === "object" &&
      typeof (entry.cloud.origin as Record<string, unknown>).task === "string"
        ? ((entry.cloud.origin as Record<string, unknown>).task as string)
        : undefined;
    if (taskId && summary) {
      const group = groups.get(taskId) ?? {
        title: summary.taskTitle ?? "来自任务的文书",
        docs: [],
      };
      group.docs.push(entry);
      groups.set(taskId, group);
    } else {
      independent.push(entry);
    }
  }
  const sections: LibrarySection[] = [];
  if (independent.length)
    sections.push({
      key: "independent",
      ...(groups.size || sections.length ? { title: "独立文书" } : {}),
      docs: independent,
    });
  for (const [taskId, group] of groups)
    sections.push({
      key: "task:" + taskId,
      title: group.title,
      docs: group.docs,
    });
  return sections;
}

export type RowMenuState = { id: string; x: number; y: number } | null;

function originTextPresent(entry: LocalEntry) {
  return Boolean(entry.assignment?.title || entry.cloud?.origin);
}

type LibraryPageProps = {
  documents: LocalEntry[];
  allPersonalCount: number;
  cloudTasks: ApiResult<"myTasks">;
  query: string;
  onQueryChange: (value: string) => void;
  selectMode: boolean;
  selectedDocs: string[];
  hiddenSelected: number;
  allVisibleSelected: boolean;
  onStartSelectMode: () => void;
  onExitSelectMode: () => void;
  onToggleDocSelection: (id: string) => void;
  onToggleAllVisible: () => void;
  onClearSelected: () => void;
  onOpenDoc: (entry: LocalEntry) => void;
  onRename: (entry: LocalEntry, title: string) => Promise<void>;
  onOpenRowMenu: (event: React.MouseEvent, entry: LocalEntry) => void;
  onCloseRowMenu: () => void;
  onOpenBatchMetadata: () => void;
  onOpenArchive: () => void;
  onOpenSample: (sample: BuiltinSample) => void;
  onOpenDetail: (entry: LocalEntry) => void;
  onOpenExport: (entry: LocalEntry) => void;
  onQuickCopy: (entry: LocalEntry) => void;
  onStartCopy: (entry: LocalEntry) => void;
  onUseForTask: (entry: LocalEntry) => void;
  onAskDelete: (entry: LocalEntry) => void;
  rowMenu: RowMenuState;
};

export function LibraryPage({
  documents,
  allPersonalCount,
  cloudTasks,
  query,
  onQueryChange,
  selectMode,
  selectedDocs,
  hiddenSelected,
  allVisibleSelected,
  onStartSelectMode,
  onExitSelectMode,
  onToggleDocSelection,
  onToggleAllVisible,
  onClearSelected,
  onOpenDoc,
  onRename,
  onOpenRowMenu,
  onCloseRowMenu,
  onOpenBatchMetadata,
  onOpenArchive,
  onOpenSample,
  onOpenDetail,
  onOpenExport,
  onQuickCopy,
  onStartCopy,
  onUseForTask,
  onAskDelete,
  rowMenu,
}: LibraryPageProps) {
  const sections = buildLibrarySections(documents, cloudTasks);
  const rowMenuEntry = rowMenu
    ? documents.find(({ id }) => id === rowMenu.id)
    : undefined;
  const [renamingId, setRenamingId] = useState("");
  const [renameDraft, setRenameDraft] = useState("");
  const [renameError, setRenameError] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!renamingId) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [renamingId]);

  function startRename(entry: LocalEntry) {
    if (entry.sample) return;
    setRenamingId(entry.id);
    setRenameDraft(entry.title);
    setRenameError("");
  }

  function cancelRename() {
    if (renameBusy) return;
    setRenamingId("");
    setRenameDraft("");
    setRenameError("");
  }

  async function commitRename(entry: LocalEntry) {
    if (renameBusy) return;
    const title = renameDraft.trim();
    if (!title) {
      setRenameError("文书名称不能为空");
      return;
    }
    if (title === entry.title) {
      cancelRename();
      return;
    }
    if (
      documents.some(
        (item) => item.id !== entry.id && item.title.trim() === title,
      )
    ) {
      setRenameError("已有同名文书");
      return;
    }
    setRenameBusy(true);
    setRenameError("");
    try {
      await onRename(entry, title);
      setRenamingId("");
      setRenameDraft("");
    } catch (failure) {
      setRenameError(
        failure instanceof Error ? failure.message : "重命名失败，请重试",
      );
    } finally {
      setRenameBusy(false);
    }
  }

  function rowMenuStyle(): React.CSSProperties {
    if (!rowMenu) return {};
    const width = 168;
    return {
      left: `${Math.min(Math.max(8, rowMenu.x), Math.max(8, window.innerWidth - width - 8))}px`,
      top: `${Math.min(Math.max(8, rowMenu.y), Math.max(8, window.innerHeight - 330))}px`,
      width: `${width}px`,
    };
  }

  function renderDocumentRow(entry: LocalEntry) {
    const selected = selectedDocs.includes(entry.id);
    return (
      <div
        key={entry.id}
        className={
          selected ? "resource-row doc-row selected" : "resource-row doc-row"
        }
      >
        {selectMode ? (
          <label
            className="row-check"
            onClick={(event) => event.stopPropagation()}
          >
            <input
              type="checkbox"
              checked={selected}
              aria-label={`选择 ${entry.title}`}
              onChange={() => onToggleDocSelection(entry.id)}
            />
          </label>
        ) : null}
        <span className="resource-icon">
          <Icon name="file-text" size={16} />
        </span>
        {renamingId === entry.id ? (
          <div className="resource-title rename-inline">
            <input
              ref={renameInputRef}
              className="rename-input"
              value={renameDraft}
              aria-label="重命名文书"
              aria-invalid={Boolean(renameError)}
              maxLength={200}
              disabled={renameBusy}
              onChange={(event) => {
                setRenameDraft(event.target.value);
                setRenameError("");
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.stopPropagation();
                  void commitRename(entry);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  cancelRename();
                }
              }}
            />
            {renameError ? (
              <small className="form-error rename-error" role="alert">
                {renameError}
              </small>
            ) : (
              <small className="muted rename-hint">Enter 确认 · Esc 取消</small>
            )}
          </div>
        ) : (
          <button
            type="button"
            className="resource-title"
            onClick={() =>
              selectMode ? onToggleDocSelection(entry.id) : onOpenDoc(entry)
            }
          >
            <strong>{entry.title}</strong>
            <small className="doc-meta">
              <span>更新于 {formatStamp(entry.updated)}</span>
              <span>{entry.document.annotations.length} 命题</span>
              <span>{entry.document.relations.length} 关系</span>
              <span>
                规范 {notationVersionLabel(entry.document.notation.version)}
              </span>
            </small>
            {originTextPresent(entry) ? (
              <small className="doc-origin">
                <OriginText entry={entry} cloudTasks={cloudTasks} />
              </small>
            ) : null}
          </button>
        )}
        {!selectMode ? (
          <div className="row-actions">
            <button
              type="button"
              className="icon-btn row-menu-btn"
              aria-label="更多操作"
              title="更多操作"
              onClick={(event) => onOpenRowMenu(event, entry)}
            >
              <Icon name="more-horizontal" size={16} />
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="library-page">
      <div className="section-heading page-head">
        <div>
          <h1>我的文书</h1>
        </div>
      </div>
      <div className="filter-strip">
        <div className="search-box">
          <Icon name="search" size={15} />
          <input
            value={query}
            type="search"
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) onQueryChange("");
            }}
            aria-label="搜索文书"
            placeholder="按文书名称搜索"
          />
        </div>
      </div>
      <div className="list-heading-row">
        <div className="list-heading-main">
          <h2 className="list-title">文书</h2>
          <span className="list-count">{documents.length} 份</span>
        </div>
        {documents.length && !selectMode ? (
          <button
            type="button"
            className="quiet btn-sm"
            onClick={onStartSelectMode}
          >
            <Icon name="list-checks" size={14} />
            选择
          </button>
        ) : selectMode ? (
          <button
            type="button"
            className="quiet btn-sm"
            onClick={onExitSelectMode}
          >
            完成
          </button>
        ) : null}
      </div>
      {selectMode ? (
        <div
          className="library-select-bar"
          role="toolbar"
          aria-label="文书选择操作"
        >
          <span className="library-select-count">
            已选 {selectedDocs.length} 份
            {hiddenSelected ? (
              <small>（其中 {hiddenSelected} 份不在搜索结果中）</small>
            ) : null}
          </span>
          <button
            type="button"
            className="quiet btn-sm"
            disabled={!documents.length}
            onClick={onToggleAllVisible}
          >
            {query.trim()
              ? allVisibleSelected
                ? "取消选择搜索结果"
                : "全选搜索结果"
              : allVisibleSelected
                ? "取消全选"
                : "全选"}
          </button>
          <button
            type="button"
            className="quiet btn-sm"
            disabled={!selectedDocs.length}
            onClick={onClearSelected}
          >
            清除
          </button>
          <span className="library-select-spacer" />
          <button
            type="button"
            className="quiet btn-sm"
            disabled={!selectedDocs.length}
            onClick={onOpenBatchMetadata}
          >
            设置属性
          </button>
          <button
            type="button"
            className="secondary btn-sm"
            disabled={!selectedDocs.length}
            onClick={onOpenArchive}
          >
            <Icon name="download" size={14} />
            导出所选…
          </button>
        </div>
      ) : null}
      {!documents.length ? (
        <p className="empty-message">
          {query ? "没有匹配名称的文书" : "还没有文书"}
        </p>
      ) : (
        sections.map((section) =>
          section.title ? (
            <details key={section.key} open className="library-group-details">
              <summary className="library-group-summary">
                <span>{section.title}</span>
                <span className="list-count">{section.docs.length} 份</span>
              </summary>
              <div className="list-rows">
                {section.docs.map(renderDocumentRow)}
              </div>
            </details>
          ) : (
            <div key={section.key} className="list-rows">
              {section.docs.map(renderDocumentRow)}
            </div>
          ),
        )
      )}
      <section className="sample-section" aria-labelledby="sample-heading">
        <div className="list-heading-row">
          <div className="list-heading-main">
            <h2 id="sample-heading" className="list-title">
              内置体验案例
            </h2>
            <span className="list-count">{builtinSamples.length} 份</span>
          </div>
        </div>
        <div className="list-rows">
          {builtinSamples.map((sample) => (
            <div key={sample.id} className="resource-row doc-row sample-row">
              <span className="resource-icon sample-icon">
                <Icon name="bookmark" size={16} />
              </span>
              <button
                type="button"
                className="resource-title"
                aria-label={`打开体验案例 ${sample.title}`}
                onClick={() => onOpenSample(sample)}
              >
                <span className="sample-title-line">
                  <strong>{sample.title}</strong>
                  <span className="sample-badge">体验</span>
                </span>
                <small className="doc-meta">
                  <span>{sample.document.annotations.length} 命题</span>
                  <span>{sample.document.relations.length} 关系</span>
                  <span>
                    规范{" "}
                    {notationVersionLabel(sample.document.notation.version)}
                  </span>
                </small>
              </button>
              <div className="row-actions">
                <button
                  type="button"
                  className="sample-copy-btn"
                  aria-label={`打开体验案例 ${sample.title}`}
                  title={`打开体验案例 ${sample.title}`}
                  onClick={() => onOpenSample(sample)}
                >
                  <Icon name="arrow-right" size={14} />
                  <span className="btn-text">打开体验</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
      {rowMenu && rowMenuEntry ? (
        <div
          className="context-menu row-menu"
          role="menu"
          style={rowMenuStyle()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              onCloseRowMenu();
              onOpenDoc(rowMenuEntry);
            }}
          >
            <Icon name="file-text" size={15} className="menu-icon" />
            <span className="menu-text">打开</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              onCloseRowMenu();
              onOpenDetail(rowMenuEntry);
            }}
          >
            <Icon name="info" size={15} className="menu-icon" />
            <span className="menu-text">查看详情</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => onOpenExport(rowMenuEntry)}
          >
            <Icon name="download" size={15} className="menu-icon" />
            <span className="menu-text">导出…</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              onCloseRowMenu();
              startRename(rowMenuEntry);
            }}
          >
            <Icon name="pen-line" size={15} className="menu-icon" />
            <span className="menu-text">重命名</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              onCloseRowMenu();
              onQuickCopy(rowMenuEntry);
            }}
          >
            <Icon name="copy" size={15} className="menu-icon" />
            <span className="menu-text">复制文书</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => onStartCopy(rowMenuEntry)}
          >
            <Icon name="settings" size={15} className="menu-icon" />
            <span className="menu-text">复制选项…</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => onUseForTask(rowMenuEntry)}
          >
            <Icon name="layers" size={15} className="menu-icon" />
            <span className="menu-text">用该文书创建任务</span>
          </button>
          <div className="menu-sep" role="separator" />
          <button
            type="button"
            className="menu-item danger"
            role="menuitem"
            onClick={() => {
              onCloseRowMenu();
              onAskDelete(rowMenuEntry);
            }}
          >
            <Icon name="trash" size={15} className="menu-icon" />
            <span className="menu-text">删除文书</span>
          </button>
        </div>
      ) : null}
      {allPersonalCount > 0 && selectMode ? null : null}
    </div>
  );
}
