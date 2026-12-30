import { useEffect, useMemo, useState } from "react";
import { Icon } from "@arg/ui";
import type { LocalEntry } from "../../library";
import type { ApiResult } from "../../api";
import { workbenchApi } from "../../api";
import type { Assignment } from "../../taskParticipation";
import {
  deadlineView,
  describeParticipatingTask,
  type TaskListItem,
  type TaskProgressItem,
} from "../../taskDisplay";
import { formatStamp } from "../../app/display";
import "../../styles/components/WelcomePage.css";

type TaskItem = TaskListItem & {
  deadline?: string | null;
  submissionClosed?: boolean;
  expired?: boolean;
};

type WelcomeTask = {
  task: TaskItem;
  teaching: boolean;
  nextLabel?: string;
  nextAssignment?: Assignment;
  workText: string;
  workTone: "default" | "warning" | "success";
  meta: string;
  completed: boolean;
};

function isReviewerPending(assignment: Assignment, teaching: boolean) {
  return (
    assignment.role === "reviewer" &&
    (assignment.reviewReady ??
      Boolean(
        !teaching &&
        assignment.closed &&
        assignment.actions?.decide &&
        !assignment.finalized,
      ))
  );
}

function deadlineText(task: TaskItem) {
  if (!task.deadline) return "不限期";
  const view = deadlineView(task.deadline);
  if (view.ended) return "提交已结束";
  if (view.overdue) return `已截止（${view.text}）`;
  return `${view.text} 截止`;
}

export function WelcomePage({
  token,
  recent,
  tasks,
  assignments,
  onOpen,
  onGoLibrary,
  onGoTasks,
  onPaste,
  onImport,
  onCreateResearch,
  onCreateTeaching,
  onOpenAssignment,
  onOpenManagedTask,
  onOpenMcpGuide,
}: {
  token: string;
  recent: LocalEntry[];
  tasks: ApiResult<"myTasks">;
  assignments: Assignment[];
  onOpen: (entry: LocalEntry) => void;
  onGoLibrary: () => void;
  onGoTasks: () => void;
  onPaste: () => void;
  onImport: () => void;
  onCreateResearch: () => void;
  onCreateTeaching: () => void;
  onOpenAssignment: (assignment: Assignment) => void;
  onOpenManagedTask: (task: TaskListItem) => void;
  onOpenMcpGuide: () => void;
}) {
  const [progress, setProgress] = useState<
    Record<string, TaskProgressItem[] | null>
  >({});

  const managedIds = useMemo(
    () =>
      tasks
        .filter((task) => task.canManage)
        .map((task) => task.id)
        .sort()
        .join("|"),
    [tasks],
  );

  useEffect(() => {
    if (!token || !managedIds) {
      setProgress({});
      return;
    }
    let cancelled = false;
    const ids = managedIds.split("|");
    const api = workbenchApi(token);
    void Promise.all(
      ids.map(async (id) => {
        try {
          return [id, await api.progress(id)] as const;
        } catch {
          return [id, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setProgress(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [token, managedIds]);

  const taskEntries = useMemo<WelcomeTask[]>(() => {
    const seen = new Set<string>();
    const now = Date.now();
    const list: WelcomeTask[] = [];
    for (const task of tasks) {
      if (seen.has(task.id)) continue;
      if (!task.canManage && !task.participating) continue;
      seen.add(task.id);
      const teaching = Boolean(task.teaching);
      const mine = assignments.filter((item) => item.taskId === task.id);
      const view = describeParticipatingTask(task, mine, now);
      const annotatorPending = mine.filter(
        (item) =>
          item.role === "annotator" &&
          !item.closed &&
          !item.submittedVersionId &&
          item.actions?.submit !== false,
      );
      const reviewerPending = mine.filter((item) =>
        isReviewerPending(item, teaching),
      );
      const nextAssignment =
        annotatorPending[0] ??
        reviewerPending[0] ??
        mine.find((item) => item.role === "reviewer" && !item.finalized) ??
        mine[0];
      const nextLabel =
        annotatorPending.length > 0
          ? teaching
            ? "继续练习"
            : "继续标注"
          : reviewerPending.length > 0
            ? teaching
              ? "继续批阅"
              : "继续裁定"
            : undefined;
      const rows = progress[task.id];
      const allMineDone =
        mine.length > 0 &&
        mine.every((item) => item.finalized || item.closed) &&
        annotatorPending.length === 0 &&
        reviewerPending.length === 0;
      const allDocsFinal =
        Array.isArray(rows) &&
        rows.length > 0 &&
        rows.every((row) => row.final !== null);
      const completed =
        task.submissionClosed === true
          ? allMineDone && (!task.canManage || allDocsFinal)
          : task.canManage && Array.isArray(rows)
            ? allDocsFinal && allMineDone
            : allMineDone || (mine.length === 0 && task.canManage && !rows)
              ? false
              : allMineDone;
      const total = annotatorPending.length + reviewerPending.length;
      let workText = "";
      let workTone: WelcomeTask["workTone"] = "default";
      if (annotatorPending.length) {
        workText = teaching
          ? `你还有 ${annotatorPending.length} 份练习待完成`
          : `你还有 ${annotatorPending.length} 份文书需要标注`;
        workTone = "warning";
      } else if (reviewerPending.length) {
        workText = teaching
          ? `有 ${reviewerPending.length} 份练习等待你批阅`
          : `有 ${reviewerPending.length} 份文书等待你裁定`;
        workTone = "warning";
      } else if (Array.isArray(rows) && task.canManage) {
        const finalized = rows.filter((row) => row.final !== null).length;
        workText = rows.length
          ? `已定稿 ${finalized}/${rows.length}`
          : "尚未添加文书";
        workTone =
          finalized === rows.length && rows.length > 0 ? "success" : "default";
      } else if (mine.length) {
        workText = total ? "" : "暂无待处理事项";
        workTone = "success";
      } else if (task.canManage) {
        workText = "查看任务进度";
      }
      const metaParts = [
        teaching ? "教学任务" : "科研任务",
        task.creator ? task.creator : "",
        deadlineText(task),
      ].filter(Boolean);
      list.push({
        task,
        teaching,
        nextLabel:
          nextLabel ??
          (task.canManage ? "查看任务" : view.continueLabel || undefined),
        nextAssignment: nextLabel
          ? nextAssignment
          : task.canManage
            ? undefined
            : nextAssignment,
        workText,
        workTone,
        meta: metaParts.join(" · "),
        completed,
      });
    }
    return list.sort((left, right) => {
      if (left.completed !== right.completed) return left.completed ? 1 : -1;
      const leftTodo = left.workTone === "warning" ? 0 : 1;
      const rightTodo = right.workTone === "warning" ? 0 : 1;
      if (leftTodo !== rightTodo) return leftTodo - rightTodo;
      const leftTime = left.task.deadline
        ? Date.parse(left.task.deadline)
        : Number.POSITIVE_INFINITY;
      const rightTime = right.task.deadline
        ? Date.parse(right.task.deadline)
        : Number.POSITIVE_INFINITY;
      if (leftTime !== rightTime) return leftTime - rightTime;
      return left.task.title.localeCompare(right.task.title, "zh-CN");
    });
  }, [tasks, assignments, progress]);

  const visibleTasks = taskEntries.slice(0, 5);

  function openTaskEntry(entry: WelcomeTask) {
    if (entry.nextAssignment) {
      onOpenAssignment(entry.nextAssignment);
      return;
    }
    if (entry.task.canManage) onOpenManagedTask(entry.task);
    else onGoTasks();
  }

  return (
    <div className="welcome-page">
      <header className="welcome-head">
        <h1>Argument Studio</h1>
      </header>
      <div className="welcome-grid">
        <section className="welcome-section welcome-start" aria-label="开始">
          <h2>开始</h2>
          <div className="welcome-actions">
            <button type="button" onClick={onPaste}>
              <span className="welcome-action-icon">
                <Icon name="file-text" size={16} />
              </span>
              <span>
                <strong>粘贴原文</strong>
                <small>直接粘贴裁判文书，自动识别标题与理由范围</small>
              </span>
            </button>
            <button type="button" onClick={onImport}>
              <span className="welcome-action-icon">
                <Icon name="upload" size={16} />
              </span>
              <span>
                <strong>导入文书</strong>
                <small>导入 JSON 或打包格式的文书成果</small>
              </span>
            </button>
            <button type="button" onClick={onCreateResearch}>
              <span className="welcome-action-icon">
                <Icon name="layers" size={16} />
              </span>
              <span>
                <strong>新建科研任务</strong>
                <small>组织文书标注、独立提交与裁定定稿</small>
              </span>
            </button>
            <button type="button" onClick={onCreateTeaching}>
              <span className="welcome-action-icon">
                <Icon name="graduation-cap" size={16} />
              </span>
              <span>
                <strong>新建教学任务</strong>
                <small>发布练习、自动批改并查看学情</small>
              </span>
            </button>
          </div>
        </section>

        <section
          className="welcome-section welcome-recent"
          aria-label="最近打开"
        >
          <div className="section-heading">
            <h2>最近打开</h2>
            <button type="button" className="link-action" onClick={onGoLibrary}>
              查看全部
              <Icon name="arrow-right" size={14} />
            </button>
          </div>
          {!recent.length ? (
            <p className="empty-message">
              还没有打开过文书。可以从左侧开始粘贴原文或导入文书。
            </p>
          ) : (
            <div className="list-rows">
              {recent.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="resource-row"
                  onClick={() => onOpen(entry)}
                >
                  <span className="resource-icon">
                    <Icon name="file-text" size={16} />
                  </span>
                  <span className="resource-main">
                    <strong>{entry.title}</strong>
                    <small>
                      {entry.document.annotations.length} 命题 ·{" "}
                      {entry.document.relations.length} 关系 · 更新于{" "}
                      {formatStamp(entry.updated)}
                    </small>
                  </span>
                  <span className="row-arrow">
                    <Icon name="arrow-right" size={15} />
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section
          className="welcome-section welcome-tasks"
          aria-label="进行中的任务"
        >
          <div className="section-heading">
            <h2>进行中的任务</h2>
            <button type="button" className="link-action" onClick={onGoTasks}>
              查看全部
              <Icon name="arrow-right" size={14} />
            </button>
          </div>
          {!visibleTasks.length ? (
            <p className="empty-message">
              还没有与你有关的任务。可以新建科研任务或教学任务开始协作。
            </p>
          ) : (
            <div className="list-rows">
              {visibleTasks.map((entry) => (
                <div
                  key={entry.task.id}
                  className={`welcome-task${entry.completed ? " completed" : ""}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => openTaskEntry(entry)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openTaskEntry(entry);
                    }
                  }}
                >
                  <div className="welcome-task-main">
                    <div className="welcome-task-title">
                      <strong>{entry.task.title}</strong>
                      <span
                        className={`welcome-task-state ${entry.completed ? "muted" : "success"}`}
                      >
                        {entry.completed ? "已完成" : "进行中"}
                      </span>
                    </div>
                    <small className="muted">{entry.meta}</small>
                    {entry.workText ? (
                      <small
                        className={`welcome-task-work tone-${entry.workTone}`}
                      >
                        {entry.workText}
                      </small>
                    ) : null}
                  </div>
                  {entry.nextLabel ? (
                    <button
                      type="button"
                      className="quiet btn-sm welcome-task-next"
                      onClick={(event) => {
                        event.stopPropagation();
                        openTaskEntry(entry);
                      }}
                    >
                      {entry.nextLabel}
                      <Icon name="arrow-right" size={14} />
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="welcome-section welcome-guide" aria-label="指南">
          <h2>指南</h2>
          <div className="welcome-guide">
            <button
              type="button"
              className="resource-row"
              onClick={onOpenMcpGuide}
            >
              <span className="resource-icon">
                <Icon name="link" size={16} />
              </span>
              <span className="resource-main">
                <strong>接入 MCP</strong>
                <small>在 Claude、Cursor、VS Code 等客户端中授权使用 ARG</small>
              </span>
              <span className="row-arrow">
                <Icon name="arrow-right" size={15} />
              </span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
