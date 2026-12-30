import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { Icon, useModalFocus } from "@arg/ui";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
import type { CloudRevision, LocalEntry } from "../../library";
import { stageLabel } from "../../taskDisplay";
import {
  buildVersionHistory,
  versionDescription,
  versionTagLabels,
  type AgentBatch,
  type UnifiedVersion,
  type VersionSubmission,
  type VersionTag,
} from "../../versionHistory";
import "../../styles/components/VersionHistory.css";

export type VersionHistoryPreview = {
  document: ArgumentDocument;
  versionId: string;
  time: number;
  timeText?: string;
  tags: VersionTag[];
};

export type VersionHistoryProps = {
  entry: LocalEntry;
  token: string;
  onClose: () => void;
  onPreview: (payload: VersionHistoryPreview) => void;
  onRestore: (document: ArgumentDocument) => void;
  onCopyVersion: (versionId: string) => void;
  onUndone: (batch: AgentBatch) => void;
  onUnauthorized: (failure: ApiError) => void;
};

function useSyncedState<T>(initial: T) {
  const [value, setValueState] = useState(initial);
  const ref = useRef(initial);
  const setValue = useCallback((next: T | ((previous: T) => T)) => {
    const resolved =
      typeof next === "function"
        ? (next as (previous: T) => T)(ref.current)
        : next;
    ref.current = resolved;
    setValueState(resolved);
  }, []);
  return [value, ref, setValue] as const;
}

export function VersionHistory({
  entry,
  token,
  onClose,
  onPreview,
  onRestore,
  onCopyVersion,
  onUndone,
  onUnauthorized,
}: VersionHistoryProps): ReactNode {
  const api = useMemo(() => workbenchApi(token), [token]);
  const [server, setServer] = useState<ApiResult<"assignmentHistory">>();
  const [cloudHistory, setCloudHistory] = useState<CloudRevision[]>();
  const [batches, setBatches] = useState<AgentBatch[]>([]);
  const [busy, busyRef, setBusy] = useSyncedState(false);
  const [loadingVersion, loadingVersionRef, setLoadingVersion] =
    useSyncedState("");
  const [message, , setMessage] = useSyncedState("");
  const [receipt, setReceipt] = useState<{
    id: string;
    versionId: string;
    submission: string;
  }>();
  const loadSeqRef = useRef(0);
  const aliveRef = useRef(true);
  const panelRef = useRef<HTMLElement | null>(null);
  const entryRef = useRef(entry);
  const tokenRef = useRef(token);
  const apiRef = useRef(api);
  const onCloseRef = useRef(onClose);
  const onPreviewRef = useRef(onPreview);
  const onRestoreRef = useRef(onRestore);
  const onCopyVersionRef = useRef(onCopyVersion);
  const onUndoneRef = useRef(onUndone);
  const onUnauthorizedRef = useRef(onUnauthorized);
  entryRef.current = entry;
  tokenRef.current = token;
  apiRef.current = api;
  onCloseRef.current = onClose;
  onPreviewRef.current = onPreview;
  onRestoreRef.current = onRestore;
  onCopyVersionRef.current = onCopyVersion;
  onUndoneRef.current = onUndone;
  onUnauthorizedRef.current = onUnauthorized;

  const versions = useMemo(
    () =>
      entry.sample
        ? []
        : buildVersionHistory({
            current: entry.document,
            updated: entry.updated,
            savedVersion: entry.savedVersion ?? entry.cloud?.head,
            dirty: entry.dirty,
            serverVersions: entry.assignment
              ? server?.versions
              : (cloudHistory ?? entry.cloud?.history),
            submissions: server?.submissions,
            batches,
          }),
    [entry, server, cloudHistory, batches],
  );

  const handleError = useCallback(
    (failure: unknown, fallback: string) => {
      if (failure instanceof ApiError && failure.status === 401)
        onUnauthorizedRef.current(failure);
      else if (failure instanceof ApiError && [403, 404].includes(failure.status)) {
        setServer(undefined);
        setCloudHistory(undefined);
        setBatches([]);
        setMessage(failure.message);
      } else
        setMessage(failure instanceof Error ? failure.message : fallback);
    },
    [setMessage],
  );

  const load = useCallback(async () => {
    if (!tokenRef.current) return;
    const currentEntry = entryRef.current;
    const currentApi = apiRef.current;
    const seq = ++loadSeqRef.current;
    const isCurrent = () => aliveRef.current && seq === loadSeqRef.current;
    setBusy(true);
    setMessage("");
    try {
      if (currentEntry.assignment) {
        const [history, batchRows] = await Promise.all([
          currentApi.assignmentHistory(currentEntry.assignment.id),
          currentApi.assignmentAgentBatches(currentEntry.assignment.id),
        ]);
        if (!isCurrent()) return;
        setServer(history);
        setBatches(batchRows);
      } else if (currentEntry.cloud) {
        const [value, batchRows] = await Promise.all([
          currentApi.document(currentEntry.cloud.id),
          currentApi.documentAgentBatches(currentEntry.cloud.id),
        ]);
        if (!isCurrent()) return;
        setCloudHistory(value.history);
        setBatches(batchRows);
      }
    } catch (failure) {
      if (!isCurrent()) return;
      handleError(failure, "读取版本历史失败");
    } finally {
      if (isCurrent()) setBusy(false);
    }
  }, [handleError, setBusy, setMessage]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      loadSeqRef.current += 1;
    };
  }, []);

  const assignmentId = entry.assignment?.id;
  const cloudId = entry.cloud?.id;
  useEffect(() => {
    void load();
  }, [token, assignmentId, cloudId, load]);

  function formatTime(version: UnifiedVersion) {
    if (version.timeText) return new Date(version.timeText).toLocaleString();
    return version.time ? new Date(version.time).toLocaleString() : "时间未提供";
  }

  function dateTime(version: UnifiedVersion) {
    const date = version.timeText
      ? new Date(version.timeText)
      : new Date(version.time);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }

  async function loadDocument(version: UnifiedVersion) {
    if (version.document) return version.document;
    const currentEntry = entryRef.current;
    const currentToken = tokenRef.current;
    const currentApi = apiRef.current;
    if (currentEntry.assignment && currentToken)
      return currentApi.assignmentVersion(
        currentEntry.assignment.id,
        version.versionId,
      );
    if (currentEntry.cloud && currentToken)
      return currentApi.revision(currentEntry.cloud.id, version.versionId);
    return undefined;
  }

  function previewVersion(version: UnifiedVersion) {
    if (loadingVersionRef.current || busyRef.current) return;
    if (version.document) {
      onPreviewRef.current({
        document: version.document,
        versionId: version.versionId,
        time: version.time,
        timeText: version.timeText,
        tags: version.tags,
      });
      return;
    }
    if (!tokenRef.current) {
      setMessage("请先微信登录后预览历史版本");
      return;
    }
    setLoadingVersion(version.versionId);
    setMessage("");
    void loadDocument(version)
      .then((document) => {
        if (!aliveRef.current) return;
        if (!document) throw new Error("当前无法读取该版本内容");
        onPreviewRef.current({
          document,
          versionId: version.versionId,
          time: version.time,
          timeText: version.timeText,
          tags: version.tags,
        });
      })
      .catch((failure: unknown) => {
        if (aliveRef.current) handleError(failure, "读取历史版本失败");
      })
      .finally(() => {
        if (aliveRef.current) setLoadingVersion("");
      });
  }

  function restoreVersion(version: UnifiedVersion) {
    if (loadingVersionRef.current || busyRef.current) return;
    setLoadingVersion(version.versionId);
    setMessage("");
    void loadDocument(version)
      .then((document) => {
        if (!aliveRef.current) return;
        if (!document) throw new Error("当前无法读取该版本内容");
        onRestoreRef.current(document);
      })
      .catch((failure: unknown) => {
        if (aliveRef.current) handleError(failure, "读取历史版本失败");
      })
      .finally(() => {
        if (aliveRef.current) setLoadingVersion("");
      });
  }

  async function recover(
    version: UnifiedVersion,
    submission: VersionSubmission,
  ) {
    const assignment = entryRef.current.assignment;
    if (!submission.operationId || !assignment || busyRef.current) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await apiRef.current.submissionReceipt(assignment.id, {
        id: submission.id,
        version: submission.version,
        stage: submission.stage,
        created: submission.created,
        operationId: submission.operationId,
      });
      if (!result) throw new Error("未找到原回执");
      if (!aliveRef.current) return;
      setReceipt({
        id: result.id,
        versionId: result.versionId,
        submission: submission.id,
      });
      setMessage("");
    } catch (failure) {
      if (aliveRef.current) handleError(failure, "核对回执失败");
    } finally {
      setBusy(false);
    }
  }

  function batchSummary(batch: AgentBatch) {
    const { annotations, relations, layoutChanged } = batch.summary;
    const parts: string[] = [];
    if (annotations.added) parts.push(`新增 ${annotations.added} 个命题`);
    if (annotations.updated) parts.push(`修改 ${annotations.updated} 个命题`);
    if (annotations.removed) parts.push(`删除 ${annotations.removed} 个命题`);
    if (relations.added) parts.push(`新增 ${relations.added} 条关系`);
    if (relations.updated) parts.push(`修改 ${relations.updated} 条关系`);
    if (relations.removed) parts.push(`删除 ${relations.removed} 条关系`);
    if (layoutChanged) parts.push("调整图示布局");
    return parts.length ? parts.join("、") : "没有可见内容变化";
  }

  function currentServerHead() {
    return (
      entry.savedVersion ??
      entry.cloud?.head ??
      entry.assignment?.versionId ??
      entry.document.versionId
    );
  }

  function isLatestBatch(batch: AgentBatch) {
    return batch.resultVersion === currentServerHead();
  }

  const canUndoNow =
    !entry.sample &&
    !entry.dirty &&
    !entry.pendingSave &&
    !entry.conflict &&
    !entry.pendingSubmission &&
    !busy;

  async function undoBatch(batch: AgentBatch) {
    if (busyRef.current || !canUndoNow) return;
    setBusy(true);
    setMessage("");
    try {
      await apiRef.current.undoAgentBatch(batch.id);
      if (!aliveRef.current) return;
      await load();
      if (!aliveRef.current) return;
      onUndoneRef.current(batch);
      setMessage("已撤销该批修改，撤销结果保留为新的版本。");
    } catch (failure) {
      if (!aliveRef.current) return;
      if (failure instanceof ApiError && failure.status === 409)
        setMessage(
          "该批修改之后已有新的编辑，无法直接撤销。可只读预览历史版本后手动恢复需要的内容。",
        );
      else handleError(failure, "撤销该批修改失败");
    } finally {
      setBusy(false);
    }
  }

  function canCopy(version: UnifiedVersion) {
    return (
      !version.current &&
      !entry.sample &&
      Boolean(entry.cloud || entry.assignment)
    );
  }

  function copyVersion(version: UnifiedVersion) {
    if (!tokenRef.current) {
      setMessage("请先微信登录后另存为独立副本");
      return;
    }
    if (loadingVersionRef.current || busyRef.current) return;
    onCopyVersionRef.current(version.versionId);
  }

  function requestClose() {
    if (busyRef.current) return;
    onCloseRef.current();
  }

  useModalFocus(panelRef, requestClose);

  return (
    <div
      className="dialog-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section
        ref={panelRef}
        className="dialog dialog-wide stack"
        role="dialog"
        aria-modal="true"
        aria-label="版本历史"
      >
        <header className="dialog-head">
          <div>
            <h2>版本历史</h2>
            <p className="version-subtitle">
              {entry.title}
              {entry.dirty ? " · 有未保存的修改" : ""}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭"
            title="关闭"
            disabled={busy}
            onClick={() => onCloseRef.current()}
          >
            <Icon name="x" size={16} />
          </button>
        </header>
        <div className="compact-actions">
          {entry.cloud || entry.assignment ? (
            <button
              type="button"
              className="btn-sm"
              disabled={busy}
              onClick={() => void load()}
            >
              <Icon name="rotate-ccw" size={14} />
              刷新版本历史
            </button>
          ) : null}
        </div>
        {entry.sample ? (
          <p className="empty-message">
            体验案例不会保存版本。创建正式文书后可查看版本历史。
          </p>
        ) : null}
        {message ? (
          <p role="status" className="form-error">
            {message}
          </p>
        ) : null}
        {!entry.sample && !versions.length ? (
          <p className="empty-message">当前还没有可显示的版本。</p>
        ) : (
          <ol className="version-timeline" aria-label="版本时间线">
            {versions.map((version) => {
              const batch = version.batch;
              const latest = batch ? isLatestBatch(batch) : false;
              return (
                <li
                  key={version.versionId}
                  className={
                    version.current
                      ? "version-entry current"
                      : "version-entry"
                  }
                >
                  <span className="version-marker" aria-hidden="true" />
                  <div className="version-main">
                    <div className="version-top">
                      <time
                        className="version-time"
                        dateTime={dateTime(version)}
                      >
                        {formatTime(version)}
                      </time>
                      <span className="version-tags">
                        {version.tags.map((tag) => (
                          <span
                            key={tag}
                            className={`version-tag tag-${tag}`}
                          >
                            {versionTagLabels[tag]}
                          </span>
                        ))}
                      </span>
                    </div>
                    <div className="version-meta">
                      <span>{versionDescription(version)}</span>
                    </div>
                    {batch ? (
                      <div className="version-batch">
                        <p>
                          <strong>{batch.clientName}</strong>{" "}
                          发起的外部应用编辑 · {batchSummary(batch)}
                        </p>
                        {batch.changes.length ? (
                          <details>
                            <summary>查看修改内容</summary>
                            <ul>
                              {batch.changes.map((change, index) => (
                                <li key={index}>{change}</li>
                              ))}
                            </ul>
                          </details>
                        ) : null}
                        {batch.undoneAt ? (
                          <p className="muted small">
                            该批次已撤销，撤销结果保留为新版本。
                          </p>
                        ) : (
                          <>
                            {!latest ? (
                              <p className="muted small">
                                此批次之后已有新的编辑，无法直接撤销；可只读预览历史版本后手动恢复需要的内容。
                              </p>
                            ) : (
                              <button
                                type="button"
                                className="btn-sm quiet"
                                disabled={!canUndoNow}
                                onClick={() => void undoBatch(batch)}
                              >
                                撤销该批修改
                              </button>
                            )}
                            {latest && !canUndoNow && !busy ? (
                              <p className="muted small">
                                请先保存或处理当前未保存的修改，再撤销该批修改。
                              </p>
                            ) : null}
                          </>
                        )}
                      </div>
                    ) : null}
                    {version.undoOf ? (
                      <div className="version-batch">
                        <p className="muted small">
                          已撤销 <strong>{version.undoOf.clientName}</strong>{" "}
                          的修改。
                        </p>
                      </div>
                    ) : null}
                    {version.submissions.length ? (
                      <div className="version-submissions">
                        {version.submissions.map((submission) => (
                          <div
                            key={submission.id}
                            className="version-submission"
                          >
                            <span>
                              已提交（{stageLabel(submission.stage)}） ·{" "}
                              {new Date(submission.created).toLocaleString()}
                            </span>
                            {submission.operationId ? (
                              <button
                                type="button"
                                className="btn-sm quiet"
                                disabled={busy}
                                onClick={() => void recover(version, submission)}
                              >
                                核对提交回执
                              </button>
                            ) : null}
                            {receipt &&
                            receipt.submission === submission.id ? (
                              <p className="receipt-line" role="status">
                                原提交回执已确认
                              </p>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div className="version-actions">
                    {!version.current ? (
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={Boolean(loadingVersion) || busy}
                        onClick={() => previewVersion(version)}
                      >
                        <Icon name="eye" size={14} />
                        {loadingVersion === version.versionId
                          ? "读取中…"
                          : "只读预览"}
                      </button>
                    ) : null}
                    {!version.current && !entry.sample ? (
                      <button
                        type="button"
                        className="btn-sm quiet"
                        disabled={busy || Boolean(loadingVersion)}
                        onClick={() => restoreVersion(version)}
                      >
                        {entry.cloud ? "恢复为当前版本" : "载入历史版本"}
                      </button>
                    ) : null}
                    {canCopy(version) ? (
                      <button
                        type="button"
                        className="btn-sm quiet"
                        disabled={busy}
                        onClick={() => copyVersion(version)}
                      >
                        {entry.assignment ? "放入我的文书库" : "复制该版本"}
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <footer className="dialog-actions">
          <button type="button" onClick={() => onCloseRef.current()}>
            关闭
          </button>
        </footer>
      </section>
    </div>
  );
}
