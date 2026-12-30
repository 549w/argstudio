import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon, Modal } from "@arg/ui";
import { ApiError, workbenchApi } from "../../api";
import type { LocalEntry } from "../../library";
import type { TaskListItem, TaskProgressItem } from "../../taskDisplay";
import { CloudAllocations } from "./CloudAllocations";
import "../../styles/components/CloudTaskManagement.css";

type CloudTaskManagementProps = {
  token: string;
  documents?: LocalEntry[];
  tasks: TaskListItem[];
  focusTask?: string;
  peopleTab?: boolean;
  inviteOpen?: boolean;
  rows?: TaskProgressItem[];
  stageFilter?: string | null;
  onUnauthorized: (failure: ApiError) => void;
  onChanged: () => void;
  onDismiss?: () => void;
  onRowsChange?: (rows: TaskProgressItem[]) => void;
  onExport: (ids: string[]) => void;
  onRosterCount?: (count: number) => void;
};

export function CloudTaskManagement({
  token,
  documents,
  tasks,
  focusTask,
  peopleTab = false,
  inviteOpen = false,
  rows: controlledRows,
  stageFilter,
  onUnauthorized,
  onChanged,
  onDismiss,
  onRowsChange,
  onExport,
  onRosterCount,
}: CloudTaskManagementProps) {
  const manageable = useMemo(
    () => tasks.filter((item) => item.canManage),
    [tasks],
  );
  const [taskId, setTaskId] = useState(focusTask ?? "");
  const selectedTask = useMemo(
    () => manageable.find((item) => item.id === taskId),
    [manageable, taskId],
  );
  const [internalRows, setInternalRows] = useState<TaskProgressItem[]>(
    controlledRows ?? [],
  );
  const currentRows = controlledRows ?? internalRows;
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const loadRef = useRef(0);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const rowsChangeRef = useRef(onRowsChange);
  rowsChangeRef.current = onRowsChange;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const taskIdRef = useRef(taskId);
  taskIdRef.current = taskId;
  const controlled = controlledRows !== undefined;
  const controlledRef = useRef(controlled);
  controlledRef.current = controlled;

  useEffect(() => {
    if (controlledRows !== undefined) setInternalRows(controlledRows);
  }, [controlledRows]);

  useEffect(() => {
    if (focusTask) {
      setTaskId(focusTask);
      return;
    }
    setTaskId((current) =>
      manageable.some((item) => item.id === current) ? current : "",
    );
  }, [focusTask, manageable]);

  const reloadRows = useCallback(async (id = taskIdRef.current) => {
    if (!id) return;
    const requestId = ++loadRef.current;
    setLoading(true);
    setNotice("");
    try {
      const next = await workbenchApi(tokenRef.current).progress(id);
      if (requestId !== loadRef.current || taskIdRef.current !== id) return;
      if (!controlledRef.current) setInternalRows(next);
      rowsChangeRef.current?.(next);
    } catch (error) {
      if (requestId !== loadRef.current) return;
      if (error instanceof ApiError && error.status === 401) {
        unauthorizedRef.current(error);
      } else {
        if (
          error instanceof ApiError &&
          [403, 404].includes(error.status) &&
          !controlledRef.current
        ) {
          setInternalRows([]);
        }
        setNotice(
          error instanceof Error ? error.message : "无法读取任务文书，请重试",
        );
      }
    } finally {
      if (requestId === loadRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!taskId) {
      if (!controlled) setInternalRows([]);
      return;
    }
    if (controlled) return;
    setInternalRows([]);
    void reloadRows(taskId);
    return () => {
      loadRef.current += 1;
    };
  }, [taskId, controlled, reloadRows]);

  const afterAllocationChange = useCallback(() => {
    changedRef.current?.();
    if (!controlledRef.current) void reloadRows();
  }, [reloadRows]);

  const handleReadInvitations = useCallback(() => {
    changedRef.current?.();
  }, []);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerSelected, setPickerSelected] = useState<string[]>([]);

  function needsReference(entry: LocalEntry) {
    return Boolean(
      selectedTask?.teaching && !entry.document.annotations.length,
    );
  }

  const pickerDocs = useMemo(() => {
    const query = pickerQuery.trim().toLocaleLowerCase();
    return (documents ?? []).filter(
      (entry) =>
        entry.cloud &&
        (!query || entry.title.toLocaleLowerCase().includes(query)),
    );
  }, [documents, pickerQuery]);

  function openPicker() {
    setPickerQuery("");
    setPickerSelected([]);
    setNotice("");
    setPickerOpen(true);
  }

  function closePicker() {
    if (picking) return;
    setPickerOpen(false);
  }

  async function addMaterials() {
    if (!selectedTask || picking || !pickerSelected.length) return;
    const chosen = pickerSelected
      .map((id) => documents?.find((entry) => entry.id === id))
      .filter((entry): entry is LocalEntry => {
        if (!entry?.cloud) return false;
        return !needsReference(entry);
      });
    if (!chosen.length) return;
    setPicking(true);
    setNotice("");
    try {
      const api = workbenchApi(token);
      for (const entry of chosen) {
        await api.addTaskItem(selectedTask.id, {
          from: { library: entry.cloud!.id, version: entry.cloud!.head },
        });
      }
      setPickerOpen(false);
      setPickerSelected([]);
      setNotice(`已添加 ${chosen.length} 份文书`);
      if (controlled) {
        changedRef.current?.();
      } else {
        await reloadRows(selectedTask.id);
        changedRef.current?.();
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        unauthorizedRef.current(error);
      } else {
        setNotice(
          error instanceof Error ? error.message : "添加文书失败，请重试",
        );
      }
    } finally {
      setPicking(false);
    }
  }

  function togglePick(id: string) {
    setPickerSelected((current) =>
      current.includes(id)
        ? current.filter((entry) => entry !== id)
        : [...current, id],
    );
  }

  const shellVisible =
    manageable.length > 0 || loading || Boolean(notice) || Boolean(taskId);

  return (
    <div className="task-manage-root">
      {shellVisible ? (
        <section className="task-manage stack">
          {!focusTask ? (
            <label className="field">
              可管理的任务
              <select
                value={taskId}
                disabled={picking}
                onChange={(event) => {
                  setTaskId(event.target.value);
                  setNotice("");
                }}
              >
                <option value="">选择一项任务</option>
                {manageable.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {taskId ? (
            <>
              {loading && !currentRows.length ? (
                <p role="status" className="muted small">
                  正在读取任务…
                </p>
              ) : null}
              {!loading && !currentRows.length && notice ? (
                <button
                  type="button"
                  className="quiet btn-sm"
                  onClick={() => {
                    if (controlled) changedRef.current?.();
                    else void reloadRows();
                  }}
                >
                  重试
                </button>
              ) : null}
              {!peopleTab ? (
                <>
                  <div className="task-tools">
                    {documents ? (
                      <button
                        type="button"
                        className="quiet btn-sm add-doc-btn"
                        disabled={picking}
                        onClick={openPicker}
                      >
                        <Icon name="plus" size={14} />
                        添加文书
                      </button>
                    ) : null}
                  </div>
                  {selectedTask ? (
                    <CloudAllocations
                      key={selectedTask.id}
                      token={token}
                      task={selectedTask}
                      items={currentRows}
                      stageFilter={stageFilter}
                      onUnauthorized={onUnauthorized}
                      onChanged={afterAllocationChange}
                      onReadInvitations={handleReadInvitations}
                      onExport={onExport}
                      onRosterCount={onRosterCount}
                    />
                  ) : null}
                </>
              ) : (
                selectedTask ? (
                  <CloudAllocations
                    key={`${selectedTask.id}:people`}
                    peopleTab
                    token={token}
                    task={selectedTask}
                    items={currentRows}
                    inviteOpen={inviteOpen}
                    stageFilter={stageFilter}
                    onUnauthorized={onUnauthorized}
                    onChanged={afterAllocationChange}
                    onReadInvitations={handleReadInvitations}
                    onDismiss={onDismiss}
                    onRosterCount={onRosterCount}
                    onExport={onExport}
                  />
                ) : null
              )}
            </>
          ) : null}
          {notice && !pickerOpen ? (
            <p role="status" className="muted small task-manage-notice">
              {notice}
            </p>
          ) : null}
        </section>
      ) : null}

      {pickerOpen ? (
        <Modal
          className="team-dialog doc-picker-dialog"
          label="从我的文书添加"
          onClose={closePicker}
        >
          <header>
            <strong>从我的文书添加</strong>
            <button
              type="button"
              className="quiet"
              aria-label="关闭"
              disabled={picking}
              onClick={closePicker}
            >
              <Icon name="x" size={15} />
            </button>
          </header>
          <input
            type="search"
            value={pickerQuery}
            aria-label="搜索文书"
            placeholder="搜索我的文书"
            disabled={picking}
            onChange={(event) => setPickerQuery(event.target.value)}
          />
          {!pickerDocs.length ? (
            <p className="muted small">没有可用文书</p>
          ) : (
            <div className="pick-doc-list">
              {pickerDocs.map((entry) => (
                <label key={entry.id} className="check pick-doc">
                  <input
                    type="checkbox"
                    checked={pickerSelected.includes(entry.id)}
                    disabled={picking || needsReference(entry)}
                    onChange={() => togglePick(entry.id)}
                  />
                  <span>
                    {entry.title}
                    {needsReference(entry) ? (
                      <small className="muted">需先标注参考答案</small>
                    ) : null}
                  </span>
                </label>
              ))}
            </div>
          )}
          {notice ? (
            <p role="status" className="form-error">
              {notice}
            </p>
          ) : null}
          <div className="dialog-actions">
            <button
              type="button"
              className="quiet"
              disabled={picking}
              onClick={closePicker}
            >
              取消
            </button>
            <button
              type="button"
              className="primary btn-sm"
              disabled={picking || !pickerSelected.length}
              onClick={() => void addMaterials()}
            >
              {picking ? "正在添加…" : `添加（${pickerSelected.length}）`}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

export default CloudTaskManagement;
