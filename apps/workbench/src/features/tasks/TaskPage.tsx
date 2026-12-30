import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon, Modal, UserName } from "@arg/ui";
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
import { DeadlinePicker } from "./DeadlinePicker";
import { TaskPhaseBar } from "./TaskPhaseBar";
import { TeamAvatar } from "./TeamAvatar";
import { localInputValue, validFutureLocal } from "./taskUi";
import "../../styles/components/TaskPage.css";

type Section = "docs" | "people" | "teaching";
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
};

type TaskWithExtras = TaskListItem & {
  creatorAvatar?: string | null;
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
}: TaskPageProps) {
  const [section, setSection] = useState<Section>("docs");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [rows, setRows] = useState<TaskProgressItem[]>([]);
  const [participantCount, setParticipantCount] = useState<number | null>(null);
  const [schedule, setSchedule] = useState<TaskSchedule | null>(null);
  const [scheduleUnsupported, setScheduleUnsupported] = useState(false);
  const [rowsError, setRowsError] = useState("");
  const [loadingRows, setLoadingRows] = useState(false);
  const [scheduleError, setScheduleError] = useState("");
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"close" | "reopen" | null>(
    null,
  );
  const write = useCloudWrite();
  const requestRef = useRef(0);
  const scheduleBusyRef = useRef(false);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const moreRef = useRef<HTMLDivElement>(null);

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
  }, [task.id]);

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
  const scheduleAction: "close" | "reopen" = closed ? "reopen" : "close";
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
  const taskExtras = task as TaskWithExtras;

  useEffect(() => {
    if (!moreOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!moreRef.current?.contains(event.target as Node | null)) {
        setMoreOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMoreOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [moreOpen]);

  const tabs = useMemo(
    () => [
      { key: "docs" as const, label: "文书", count: rows.length },
      {
        key: "people" as const,
        label: "参与者",
        count: participantCount,
      },
      ...(task.teaching
        ? [{ key: "teaching" as const, label: "练习反馈", count: null }]
        : []),
    ],
    [rows.length, participantCount, task.teaching],
  );

  function selectSection(key: Section) {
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
    setMoreOpen(false);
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
          ? "已结束任务提交"
          : "已重开任务提交";
    const actionLabel =
      action === "reschedule"
        ? "修改截止时间"
        : action === "close"
          ? "结束提交"
          : "重开提交";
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

  function askScheduleAction() {
    if (!hasScheduleTarget || scheduleBusy || scheduleLocked) return;
    setMoreOpen(false);
    setConfirmAction(scheduleAction);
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
          <h1>{task.title}</h1>
          {task.canManage ? (
            <div className="compact-actions">
              <button
                type="button"
                className="invite-button"
                onClick={openInvite}
              >
                <Icon name="user-plus" size={14} />
                邀请成员
              </button>
              <div className="task-more" ref={moreRef}>
                <button
                  type="button"
                  className="icon-btn task-more-trigger"
                  aria-label="任务更多操作"
                  title="更多操作"
                  aria-haspopup="menu"
                  aria-expanded={moreOpen}
                  onClick={() => setMoreOpen((current) => !current)}
                >
                  <Icon name="more-horizontal" size={16} />
                </button>
                {moreOpen ? (
                  <div
                    className="task-more-menu"
                    role="menu"
                    aria-label="任务操作"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      disabled={
                        !hasScheduleTarget || scheduleBusy || scheduleLocked
                      }
                      title={
                        !hasScheduleTarget
                          ? "当前任务暂无可操作的提交"
                          : scheduleLocked
                            ? "请先重试核对任务状态，或确认已核对结果"
                            : undefined
                      }
                      onClick={askScheduleAction}
                    >
                      {scheduleAction === "close"
                        ? "结束任务提交"
                        : "重开任务提交"}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
        <div className="task-basic-info">
          <span className="task-creator">
            <TeamAvatar
              person={{
                display: task.creator || "创建者",
                avatar: taskExtras.creatorAvatar,
              }}
            />
            <span className="task-creator-label">创建者</span>
            <UserName>{task.creator}</UserName>
          </span>
          <div className="task-deadline">
            <DeadlinePicker
              value={localInputValue(deadline)}
              onChange={changeDeadline}
              disabled={!canEditDeadline}
            />
            {deadlineState.relative ? (
              <span className={`deadline-relative tone-${deadlineState.tone}`}>
                {deadlineState.relative}
              </span>
            ) : null}
          </div>
        </div>
      </header>
      {task.canManage ? (
        <>
          {scheduleUnsupported && !rows.length ? (
            <p className="muted small deadline-note">
              当前服务暂不支持为尚未添加文书的空任务设置截止时间。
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
              onGraded={onChanged}
              onNewTask={onNewTask}
            />
          ) : null}
        </>
      ) : (
        <p>你没有管理此任务的权限。</p>
      )}

      {confirmAction ? (
        <Modal
          className="stack task-confirm-dialog"
          label={confirmAction === "close" ? "结束任务提交" : "重开任务提交"}
          onClose={() => {
            if (!scheduleBusy) setConfirmAction(null);
          }}
        >
          <h2>
            {confirmAction === "close" ? "结束任务提交？" : "重开任务提交？"}
          </h2>
          <p>
            {confirmAction === "close"
              ? "结束所有文书当前阶段的提交，一致的标注可能自动定稿。结束后参与者将不能再提交。"
              : "重开所有未定稿文书的提交，参与者可以继续编辑和提交。"}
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
                  ? "确认结束"
                  : "确认重开"}
            </button>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}

export default TaskPage;
