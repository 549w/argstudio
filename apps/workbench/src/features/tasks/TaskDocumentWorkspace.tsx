import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@arg/ui";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import { DocumentEditor } from "../documents/DocumentEditor";
import "../../styles/components/TaskDocumentWorkspace.css";

export type TaskDocumentWorkspaceProps = {
  token: string;
  taskId: string;
  taskTitle?: string;
  itemId: string;
  onClose: () => void;
  onUnauthorized: (failure: ApiError) => void;
};

export function TaskDocumentWorkspace({
  token,
  taskId,
  taskTitle,
  itemId,
  onClose,
  onUnauthorized,
}: TaskDocumentWorkspaceProps) {
  const api = useMemo(() => workbenchApi(token), [token]);
  const [data, setData] = useState<ApiResult<"itemDocument">>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<"document" | "final">("document");
  const seqRef = useRef(0);
  const aliveRef = useRef(false);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const showLoading = useDelayedFlag(loading && !data, 260);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError("");
    try {
      const next = await api.itemDocument(itemId);
      if (!aliveRef.current || seq !== seqRef.current) return;
      setData(next);
      if (!next.final) setView("document");
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current(failure);
        return;
      }
      if (aliveRef.current && seq === seqRef.current)
        setError(
          failure instanceof Error
            ? failure.message
            : "无法读取任务文书，请重试",
        );
    } finally {
      if (aliveRef.current && seq === seqRef.current) setLoading(false);
    }
  }, [api, itemId]);

  useEffect(() => {
    aliveRef.current = true;
    setData(undefined);
    setView("document");
    void load();
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, [load, taskId]);

  const metaTitle =
    data &&
    typeof data.document.metadata?.title === "string" &&
    data.document.metadata.title.trim()
      ? data.document.metadata.title.trim()
      : "";
  const title = metaTitle || taskTitle || "任务文书";
  const activeDoc =
    view === "final" && data?.final ? data.final.result : data?.document;

  return (
    <section className="task-doc-workspace stack">
      <header className="task-doc-head">
        <div className="task-doc-title-row">
          <button type="button" className="quiet task-back" onClick={onClose}>
            <Icon name="arrow-left" size={15} />
            <span>返回任务</span>
          </button>
          <h1>{title}</h1>
          <span className="task-doc-badge">只读</span>
        </div>
        {data?.final ? (
          <div
            className="segmented task-doc-tabs"
            role="tablist"
            aria-label="查看内容"
          >
            <button
              type="button"
              role="tab"
              aria-selected={view === "document"}
              className={view === "document" ? "active" : undefined}
              onClick={() => setView("document")}
            >
              任务文书
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "final"}
              className={view === "final" ? "active" : undefined}
              onClick={() => setView("final")}
            >
              当前定稿
            </button>
          </div>
        ) : data ? (
          <span className="task-doc-state">
            {data.closed ? "提交已结束" : "提交开放中"}
          </span>
        ) : null}
      </header>
      {notice ? (
        <p role="status" className="task-doc-notice">
          {notice}
        </p>
      ) : null}
      {data && activeDoc ? (
        <div className="task-doc-editor">
          <DocumentEditor
            key={`${data.itemId}:${view}`}
            doc={activeDoc}
            title={
              view === "final" ? `${title} · 当前定稿` : `${title} · 任务文书`
            }
            locked
            readonly
            readonlyHint="任务文书只读查看；标注与裁定在对应工作区进行"
            allowReadonlyExport
            docKey={`task-doc:${data.itemId}:${view}`}
            onEdit={() => undefined}
            onNotice={setNotice}
            onUndoNotice={() => undefined}
            onEditing={() => undefined}
          />
        </div>
      ) : showLoading ? (
        <div
          className="doc-list-skeleton"
          role="status"
          aria-label="正在读取任务文书"
        >
          <span className="skeleton-line" />
          <span className="skeleton-line" />
          <span className="skeleton-line short" />
        </div>
      ) : error ? (
        <div className="empty-panel task-doc-error">
          <p className="form-error" role="status">
            {error}
          </p>
          <button
            type="button"
            className="quiet"
            disabled={loading}
            onClick={() => void load()}
          >
            重试
          </button>
        </div>
      ) : null}
    </section>
  );
}

export default TaskDocumentWorkspace;
