import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon, Modal } from "@arg/ui";
import { ApiError, workbenchApi, type TaskSchedule } from "../../api";
import type { LocalEntry } from "../../library";
import {
  deadlineView,
  researchTaskPhases,
  teachingTaskPhases,
  type TaskListItem,
  type TaskProgressItem,
} from "../../taskDisplay";
import { useCloudWrite } from "../../hooks/useCloudWrite";
import { CloudTaskManagement } from "./CloudTaskManagement";
import { CloudTeaching, type NewTaskPreset } from "../teaching/CloudTeaching";
import { TaskDeadlineControl } from "./TaskDeadlineControl";
import { TaskPhaseBar } from "./TaskPhaseBar";
import type { Assignment } from "../../taskParticipation";
import { localInputValue, validFutureLocal } from "./taskUi";
import "../../styles/components/TaskPage.css";

export type TaskSection = "docs" | "people" | "teaching";
type ScheduleAction = "reschedule" | "close" | "reopen";

type TaskPageProps = {
  token: string;
  documents?: LocalEntry[];
  task: TaskListItem;
  tasks: TaskListItem[];
  onClose: () => void;
  onUnauthorized: (failure: ApiError) => void;
  onChanged: () => void;
  onNewTask: (preset: NewTaskPreset) => void;
  onExport: (ids: string[]) => void;
  initialSection?: TaskSection;
  onOpenReview?: (target: { itemId: string; submission: string }) => void;
  assignments?: Assignment[];
  onOpenAssignment?: (assignment: Assignment) => void;
  onOpenTaskDocument?: (itemId: string) => void;
};

export function TaskPage({
  token,
  documents,
  task,
  tasks,
  onClose,
  onUnauthorized,
  onChanged,
  onNewTask,
  onExport,
  initialSection = "docs",
  onOpenReview,
  assignments = [],
  onOpenAssignment,
  onOpenTaskDocument,
}: TaskPageProps) {
  const [section, setSection] = useState<TaskSection>(initialSection);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [displayTitle, setDisplayTitle] = useState(task.title);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [titleSaving, setTitleSaving] = useState(false);
  const [titleError, setTitleError] = useState("");
  const [rows, setRows] = useState<TaskProgressItem[]>([]);
  const [participantCount, setParticipantCount] = useState<number | null>(null);
  const [schedule, setSchedule] = useState<TaskSchedule | null>(null);
  const [scheduleUnsupported, setScheduleUnsupported] = useState(false);
  const [rowsError, setRowsError] = useState("");
  const [loadingRows, setLoadingRows] = useState(true);
  const [rowsLoaded, setRowsLoaded] = useState(false);
  const [scheduleError, setScheduleError] = useState("");
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"close" | "reopen" | null>(
    null,
  );
  const write = useCloudWrite();
  const requestRef = useRef(0);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const scheduleBusyRef = useRef(false);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const tokenRef = useRef(token);
  tokenRef.current = token;

  const loadData = useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoadingRows(true);
    const api = workbenchApi(tokenRef.current);
    let progressFailure: unknown = null;
    try {
      const [progressResult, scheduleResult] = await Promise.allSettled([
        api.progress(task.id),
        api.taskSchedule(task.id),
      ]);
      if (requestId !== requestRef.current) return;
      if (progressResult.status === "rejected") {
        const failure = progressResult.reason;
        if (failure instanceof ApiError && failure.status === 401) {
          unauthorizedRef.current(failure);
          return;
        }
        progressFailure = failure;
        setRowsError(
          failure instanceof Error
            ? failure.message
            : "任务进度暂不可读，请重试",
        );
      } else {
        setRows(progressResult.value ?? []);
        setRowsError("");
        setRowsLoaded(true);
      }
      if (scheduleResult.status === "fulfilled") {
        setSchedule(scheduleResult.value ?? null);
        setScheduleUnsupported(false);
      } else {
        const failure = scheduleResult.reason;
        if (failure instanceof ApiError && failure.status === 401) {
          unauthorizedRef.current(failure);
          return;
        }
        setSchedule(null);
        setScheduleUnsupported(true);
      }
    } finally {
      if (requestId === requestRef.current) setLoadingRows(false);
    }
    if (progressFailure) throw progressFailure;
  }, [task.id, token]);

  useEffect(() => {
    void loadData().catch(() => {});
    return () => {
      requestRef.current += 1;
    };
  }, [loadData]);

  const phaseModel = useMemo(
    () =>
      task.teaching
        ? teachingTaskPhases(rows)
        : researchTaskPhases(Boolean(task.workflow), rows),
    [task.teaching, task.workflow, rows],
  );

  const openRow = rows.find((row) => !row.closed);
  const fallbackTarget = openRow ?? rows.find((row) => !row.final);
  const closed = schedule
    ? schedule.submissionClosed || !schedule.open
    : !openRow;
  const hasScheduleTarget = Boolean(schedule || fallbackTarget);
  const deadline = schedule ? schedule.deadline : (openRow?.deadline ?? null);
  const deadlineState = deadlineView(deadline, Date.now(), closed);
  const scheduleLocked = write.needsRead || write.uncertain;
  const canEditDeadline =
    Boolean(task.canManage) &&
    !closed &&
    Boolean(schedule || openRow) &&
    !scheduleBusy &&
    !scheduleLocked;

  const tabs = useMemo(
    () => [
      {
        key: "docs" as const,
        label: "文书",
        count: rowsLoaded ? rows.length : null,
      },
      {
        key: "people" as const,
        label: "参与者",
        count: participantCount,
      },
      ...(task.teaching
        ? [{ key: "teaching" as const, label: "练习反馈", count: null }]
        : []),
    ],
    [rows.length, rowsLoaded, participantCount, task.teaching],
  );

  useEffect(() => {
    setDisplayTitle(task.title);
  }, [task.title]);

  useEffect(() => {
    if (titleEditing) titleInputRef.current?.focus();
  }, [titleEditing]);

  function startTitleEdit() {
    setTitleDraft(displayTitle);
    setTitleError("");
    setTitleEditing(true);
  }

  function cancelTitleEdit() {
    if (titleSaving) return;
    setTitleEditing(false);
    setTitleDraft(displayTitle);
    setTitleError("");
  }

  async function saveTitle() {
    const next = titleDraft.trim();
    if (!next) {
      setTitleError("任务名称不能为空");
      return;
    }
    if (next === displayTitle) {
      setTitleEditing(false);
      setTitleError("");
      return;
    }
    if (titleSaving) return;
    setTitleSaving(true);
    setTitleError("");
    try {
      const result = await workbenchApi(tokenRef.current).renameTask(task.id, {
        title: next,
      });
      setDisplayTitle(result.title);
      setTitleDraft(result.title);
      setTitleEditing(false);
      onChanged();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current(failure);
      } else if (failure instanceof ApiError && failure.status === 403) {
        setTitleError("当前账号已无权修改这个任务");
      } else {
        setTitleError(
          failure instanceof Error
            ? failure.message
            : "任务名称保存失败，请重试",
        );
      }
    } finally {
      setTitleSaving(false);
    }
  }

  function selectSection(key: TaskSection) {
    setSection(key);
    if (key !== "docs") setInviteOpen(false);
  }

  function openInvite() {
    setSection("people");
    setInviteOpen(true);
  }

  async function refreshRows() {
    try {
      await write.read(async () => {
        await loadData();
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401)
        unauthorizedRef.current(error);
      else
        setScheduleError(
          error instanceof Error ? error.message : "任务状态暂不可读，请重试",
        );
    }
  }

  const handleManagementChanged = useCallback(() => {
    changedRef.current?.();
    void loadData().catch(() => {});
  }, [loadData]);

  async function runSchedule(
    action: ScheduleAction,
    deadlineIso?: string | null,
  ) {
    if (scheduleBusyRef.current || write.needsRead || write.uncertain) return;
    scheduleBusyRef.current = true;
    setScheduleBusy(true);
    setScheduleError("");
    const currentSchedule = schedule;
    const fallback = action === "reschedule" ? openRow : fallbackTarget;
    const api = workbenchApi(token);
    const perform = async () => {
      if (currentSchedule) {
        return api.changeTaskSchedule(task.id, {
          expectedEpoch: currentSchedule.epoch,
          action,
          ...(action === "reschedule" ? { deadline: deadlineIso ?? null } : {}),
        });
      }
      if (!fallback) {
        throw new Error("当前任务暂时无法调整提交设置");
      }
      return api.schedule(fallback.id, {
        epoch: fallback.epoch ?? 0,
        action,
        ...(action === "reschedule" ? { deadline: deadlineIso ?? null } : {}),
      });
    };
    const describe = () =>
      action === "reschedule"
        ? "截止时间已更新"
        : action === "close"
          ? "已提前截止提交"
          : "已重新开放提交";
    const actionLabel =
      action === "reschedule"
        ? "修改截止时间"
        : action === "close"
          ? "提前截止"
          : "重新开放提交";
    try {
      const accepted = await write.send(
        perform,
        describe,
        actionLabel,
        "任务安排已由其他人更新，请核对后重新确认",
      );
      if (accepted) changedRef.current?.();
      await write.read(async () => {
        await loadData();
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        unauthorizedRef.current(error);
      } else {
        setScheduleError(
          error instanceof Error ? error.message : "操作未能完成，请重试",
        );
      }
    } finally {
      scheduleBusyRef.current = false;
      setScheduleBusy(false);
      setConfirmAction(null);
    }
  }

  function changeDeadline(next: string) {
    setScheduleError("");
    if (!next) {
      void runSchedule("reschedule", null);
      return;
    }
    const iso = validFutureLocal(next);
    if (!iso) {
      setScheduleError("截止时间需晚于当前时间");
      return;
    }
    void runSchedule("reschedule", iso);
  }

  function askSchedule(action: "close" | "reopen") {
    if (!hasScheduleTarget || scheduleBusy || scheduleLocked) return;
    setConfirmAction(action);
  }

  function openDocWorkspace(item: TaskProgressItem) {
    const mine = assignments.filter(
      (entry) => entry.taskDocumentId === item.id,
    );
    const ownAnnotator = mine.find((entry) => entry.role === "annotator");
    if (ownAnnotator && onOpenAssignment) {
      onOpenAssignment(ownAnnotator);
      return;
    }
    if (task.teaching) {
      const submitted = item.participants?.find(
        (entry) => entry.role === "annotator" && entry.submittedVersionId,
      );
      if (submitted?.submittedVersionId && onOpenReview) {
        onOpenReview({
          itemId: item.id,
          submission: submitted.submittedVersionId,
        });
        return;
      }
      onOpenTaskDocument?.(item.id);
      return;
    }
    const ownReviewer = mine.find((entry) => entry.role === "reviewer");
    if (ownReviewer && onOpenAssignment) {
      onOpenAssignment(ownReviewer);
      return;
    }
    onOpenTaskDocument?.(item.id);
  }

  function confirmScheduleAction() {
    if (!confirmAction) return;
    void runSchedule(confirmAction);
  }

  return (
    <section className="task-page stack">
      <button type="button" className="quiet task-back" onClick={onClose}>
        <Icon name="arrow-left" size={15} />
        <span>我管理的任务</span>
      </button>
      <header className="section-heading page-head task-page-head">
        <div className="task-title-row">
          {titleEditing ? (
            <form
              className="task-title-edit"
              onSubmit={(event) => {
                event.preventDefault();
                void saveTitle();
              }}
            >
              <input
                ref={titleInputRef}
                value={titleDraft}
                maxLength={240}
                aria-label="任务名称"
                disabled={titleSaving}
                onChange={(event) => setTitleDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    cancelTitleEdit();
                  }
                }}
              />
              <button
                type="submit"
                className="primary btn-sm"
                disabled={titleSaving}
              >
                {titleSaving ? "保存中…" : "保存"}
              </button>
              <button
                type="button"
                className="quiet btn-sm"
                disabled={titleSaving}
                onClick={cancelTitleEdit}
              >
                取消
              </button>
            </form>
          ) : (
            <>
              <h1>{displayTitle}</h1>
              {task.canManage ? (
                <button
                  type="button"
                  className="icon-btn task-title-edit-btn"
                  aria-label="重命名任务"
                  title="重命名任务"
                  onClick={startTitleEdit}
                >
                  <Icon name="pen-line" size={14} />
                </button>
              ) : null}
            </>
          )}
          <div className="task-head-actions">
            <TaskDeadlineControl
              value={localInputValue(deadline)}
              closed={closed}
              hint={
                deadline &&
                !closed &&
                deadlineState.relative &&
                (deadlineState.overdue || deadlineState.ended)
                  ? { text: deadlineState.relative, tone: deadlineState.tone }
                  : null
              }
              canManage={Boolean(task.canManage)}
              canEdit={canEditDeadline}
              hasScheduleTarget={hasScheduleTarget}
              busy={scheduleBusy}
              locked={scheduleLocked}
              onChange={changeDeadline}
              onClose={() => askSchedule("close")}
              onReopen={() => askSchedule("reopen")}
            />
            {task.canManage ? (
              <button
                type="button"
                className="invite-button"
                onClick={openInvite}
              >
                <Icon name="user-plus" size={14} />
                邀请成员
              </button>
            ) : null}
          </div>
        </div>
        {titleError ? (
          <p className="form-error task-title-error" role="alert">
            {titleError}
          </p>
        ) : null}
      </header>
      {task.canManage ? (
        <>
          {scheduleUnsupported && !rows.length && rowsLoaded ? (
            <p className="muted small deadline-note">
              空任务暂不支持设置截止时间，添加文书后可调整提交时间。
            </p>
          ) : null}
          <div className="task-progress-strip">
            <TaskPhaseBar
              phases={phaseModel.phases}
              empty={phaseModel.empty}
              label={task.teaching ? "教学任务阶段进度" : "科研任务阶段进度"}
            />
          </div>
          {rowsError && !loadingRows ? (
            <p className="task-error" role="status">
              {rowsError}{" "}
              <button
                type="button"
                className="quiet btn-sm"
                onClick={() => void refreshRows()}
              >
                重试
              </button>
            </p>
          ) : null}
          {scheduleError || write.status ? (
            <p
              className={`task-schedule-status${scheduleError ? " form-error" : ""}`}
              role="status"
            >
              {scheduleError || write.status}
            </p>
          ) : null}
          {write.uncertain && !write.needsRead ? (
            <div className="compact-actions">
              <button
                type="button"
                className="quiet btn-sm"
                onClick={() => write.reset()}
              >
                已核对，开始新的操作
              </button>
            </div>
          ) : null}
          <nav className="editor-tabs page-tabs" aria-label="任务管理">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={section === tab.key ? "chosen" : ""}
                aria-pressed={section === tab.key}
                data-count={tab.count === null ? undefined : tab.count}
                onClick={() => selectSection(tab.key)}
              >
                {tab.label}
                {tab.count !== null ? (
                  <small className="tab-count">{tab.count}</small>
                ) : null}
              </button>
            ))}
          </nav>
          <div hidden={section === "teaching"}>
            <CloudTaskManagement
              key={task.id}
              token={token}
              documents={documents}
              tasks={tasks}
              focusTask={task.id}
              peopleTab={section === "people"}
              inviteOpen={inviteOpen}
              rows={rows}
              stageFilter={null}
              onUnauthorized={onUnauthorized}
              onChanged={handleManagementChanged}
              onDismiss={() => setInviteOpen(false)}
              onRowsChange={(next) => setRows(next)}
              onExport={onExport}
              onRosterCount={(count) => setParticipantCount(count)}
              rowsLoading={!rowsLoaded && loadingRows}
              onOpenDocument={openDocWorkspace}
            />
          </div>
          {task.teaching && section === "teaching" ? (
            <CloudTeaching
              key={task.id}
              token={token}
              tasks={tasks}
              focusTask={task.id}
              onUnauthorized={onUnauthorized}
              onPublished={onChanged}
              onNewTask={onNewTask}
              onOpenReview={onOpenReview}
            />
          ) : null}
        </>
      ) : (
        <p>你没有管理此任务的权限。</p>
      )}

      {confirmAction ? (
        <Modal
          className="stack task-confirm-dialog"
          label={confirmAction === "close" ? "提前截止提交" : "重新开放提交"}
          onClose={() => {
            if (!scheduleBusy) setConfirmAction(null);
          }}
        >
          <h2>
            {confirmAction === "close" ? "提前截止提交？" : "重新开放提交？"}
          </h2>
          <p>
            {confirmAction === "close"
              ? "提前截止后，参与者将不能再提交当前阶段，一致的标注可能自动定稿。"
              : "重新开放所有未定稿文书的提交，参与者可以继续编辑和提交。"}
          </p>
          <div className="dialog-actions">
            <button
              type="button"
              disabled={scheduleBusy}
              onClick={() => setConfirmAction(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={scheduleBusy}
              onClick={confirmScheduleAction}
            >
              {scheduleBusy
                ? "正在处理…"
                : confirmAction === "close"
                  ? "确认提前截止"
                  : "确认重新开放"}
            </button>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}

export default TaskPage;
