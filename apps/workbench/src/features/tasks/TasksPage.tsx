import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@arg/ui";
import { TaskCard, type PhaseStep } from "@arg/workbench-ui";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import type { Assignment } from "../../taskParticipation";
import {
  describeCreatorTask,
  describeParticipatingTask,
  deadlineView,
  formatDateTime,
  type CreatorTaskView,
  type TaskListItem,
} from "../../taskDisplay";
import "../../styles/components/TasksPage.css";

type TaskItem = TaskListItem & {
  deadline?: string | null;
  submissionClosed?: boolean;
  expired?: boolean;
  targeted?: boolean;
};

type LoadState =
  | { state: "loading" }
  | {
      state: "ready";
      view: CreatorTaskView;
      participants: ApiResult<"participants">;
    }
  | { state: "failed"; error: string };

type Scope = "all" | "managed" | "annotating" | "reviewing";
type Kind = "all" | "research" | "teaching";

type TasksPageProps = {
  token: string;
  tasks: TaskItem[];
  assignments: Assignment[];
  onOpenAssignment: (assignment: Assignment) => void;
  onOpenTask: (task: TaskListItem) => void;
  onRefreshTasks: () => Promise<void>;
  onUnauthorized: (failure: ApiError) => void;
};

function phaseBrief(phases: PhaseStep[]) {
  return phases
    .filter((phase) => (phase.count ?? 0) > 0 || phase.state === "active")
    .slice(0, 2)
    .map((phase) => `${phase.label} ${phase.hint ?? ""}`.trim())
    .join(" · ");
}

function deadlineLabel(deadline: string | null | undefined, now: number) {
  if (!deadline) return "不限期";
  const view = deadlineView(deadline, now);
  if (view.ended) return "提交已结束";
  if (view.overdue) return `已截止（${view.text}）`;
  const date = new Date(deadline);
  if (Number.isNaN(date.getTime())) return "时间待确认";
  return `${formatDateTime(deadline)} 截止`;
}

export function TasksPage({
  token,
  tasks,
  assignments,
  onOpenAssignment,
  onOpenTask,
  onRefreshTasks,
  onUnauthorized,
}: TasksPageProps) {
  const [loads, setLoads] = useState<Record<string, LoadState>>({});
  const [query, setQuery] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [scope, setScope] = useState<Scope>("all");
  const [kind, setKind] = useState<Kind>("all");
  const aliveRef = useRef(true);
  const loadsRef = useRef(loads);
  loadsRef.current = loads;
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const filterRef = useRef<HTMLDivElement>(null);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const loadsTokenRef = useRef(token);
  const showLoadingMeta = useDelayedFlag(
    Object.values(loads).some((load) => load.state === "loading"),
    320,
  );

  useEffect(() => {
    aliveRef.current = true;
    let cancelled = false;
    if (loadsTokenRef.current !== token) {
      loadsTokenRef.current = token;
      loadsRef.current = {};
      setLoads({});
    }
    const canManage = tasks.filter((task) => task.canManage);
    for (const task of canManage) {
      if (loadsRef.current[task.id]?.state === "ready") continue;
      if (loadsRef.current[task.id]?.state === "loading") continue;
      setLoads((current) => ({
        ...current,
        [task.id]: { state: "loading" },
      }));
      const api = workbenchApi(token);
      void (async () => {
        const [progressResult, participantsResult] = await Promise.allSettled([
          api.progress(task.id),
          api.participants(task.id),
        ]);
        if (cancelled || tokenRef.current !== token) return;
        if (progressResult.status === "rejected") {
          const failure = progressResult.reason;
          if (failure instanceof ApiError && failure.status === 401) {
            unauthorizedRef.current(failure);
            return;
          }
          setLoads((current) => ({
            ...current,
            [task.id]: {
              state: "failed",
              error:
                failure instanceof Error
                  ? failure.message
                  : "任务进度暂不可读，请重试",
            },
          }));
          return;
        }
        let participants: ApiResult<"participants"> = [];
        let participantsError = "";
        if (participantsResult.status === "fulfilled") {
          participants = participantsResult.value;
        } else {
          const failure = participantsResult.reason;
          if (failure instanceof ApiError && failure.status === 401) {
            unauthorizedRef.current(failure);
            return;
          }
          participantsError = "参与者信息暂不可读";
        }
        setLoads((current) => ({
          ...current,
          [task.id]: {
            state: "ready",
            participants,
            view: describeCreatorTask(
              task,
              progressResult.value,
              participants,
              Date.now(),
              participantsError,
            ),
          },
        }));
      })();
    }
    return () => {
      cancelled = true;
      aliveRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, tasks.map((task) => `${task.id}:${task.canManage}`).join("|")]);

  useEffect(() => {
    if (!filterOpen) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setFilterOpen(false);
      }
    }
    function onPointer(event: PointerEvent) {
      if (
        filterRef.current &&
        !filterRef.current.contains(event.target as Node)
      )
        setFilterOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [filterOpen]);

  async function retryLoad(task: TaskItem) {
    setLoads((current) => {
      const next = { ...current };
      delete next[task.id];
      return next;
    });
    await onRefreshTasks();
  }

  const now = Date.now();
  const uniqueTasks = useMemo(() => {
    const seen = new Set<string>();
    const list: TaskItem[] = [];
    for (const task of tasks) {
      if (seen.has(task.id)) continue;
      if (!task.participating && !task.canManage) continue;
      seen.add(task.id);
      list.push(task);
    }
    return list;
  }, [tasks]);

  const entries = uniqueTasks.flatMap((task) => {
    const teaching = Boolean(task.teaching);
    const mine = assignments.filter((item) => item.taskId === task.id);
    const view = describeParticipatingTask(task, mine, now);
    const load = loads[task.id];
    const apiView = load?.state === "ready" ? load.view : undefined;
    const hasAnnotations = mine.some((item) => item.role === "annotator");
    const hasReviewer = mine.some((item) => item.role === "reviewer");
    const keyword = query.trim().toLocaleLowerCase();
    if (
      keyword &&
      !task.title.toLocaleLowerCase().includes(keyword) &&
      !task.creator.toLocaleLowerCase().includes(keyword)
    )
      return [];
    if (kind === "teaching" && !task.teaching) return [];
    if (kind === "research" && task.teaching) return [];
    if (scope === "managed" && !task.canManage) return [];
    if (scope === "annotating" && !hasAnnotations) return [];
    if (scope === "reviewing" && !hasReviewer) return [];
    const annotatorRemaining = view.annotator?.remaining ?? 0;
    const reviewerRemaining = view.reviewer?.remaining ?? 0;
    const hasTodo = annotatorRemaining > 0 || reviewerRemaining > 0;
    const allClosed =
      mine.length > 0 &&
      mine.every((item) => Boolean(item.closed) || Boolean(item.finalized));
    const taskClosed =
      task.submissionClosed === true ||
      task.expired === true ||
      allClosed ||
      apiView?.statusText === "已结束";
    const allDocsFinal = Boolean(
      apiView &&
      apiView.documents.length > 0 &&
      apiView.documents.every((doc) => doc.finalText === "已定稿"),
    );
    const completed =
      !hasTodo &&
      (task.canManage
        ? teaching
          ? taskClosed
          : allDocsFinal
        : mine.length > 0 &&
          (teaching
            ? taskClosed && allClosed
            : mine.every((item) => item.finalized)));
    return [
      {
        task,
        view,
        apiView,
        load,
        mine,
        hasTodo,
        annotatorRemaining,
        reviewerRemaining,
        completed,
      },
    ];
  });

  entries.sort((left, right) => {
    if (left.completed !== right.completed) return left.completed ? 1 : -1;
    if (left.hasTodo !== right.hasTodo) return left.hasTodo ? -1 : 1;
    const leftTime = left.task.deadline
      ? Date.parse(left.task.deadline)
      : Number.POSITIVE_INFINITY;
    const rightTime = right.task.deadline
      ? Date.parse(right.task.deadline)
      : Number.POSITIVE_INFINITY;
    if (leftTime !== rightTime) return leftTime - rightTime;
    return left.task.title.localeCompare(right.task.title, "zh-CN");
  });

  const ongoing = entries.filter((entry) => !entry.completed);
  const completed = entries.filter((entry) => entry.completed);
  const activeFilters = [
    scope !== "all"
      ? {
          key: "scope",
          label:
            scope === "managed"
              ? "我管理的"
              : scope === "annotating"
                ? "参与标注的"
                : "负责裁定的",
          clear: () => setScope("all"),
        }
      : null,
    kind !== "all"
      ? {
          key: "kind",
          label: kind === "teaching" ? "教学" : "科研",
          clear: () => setKind("all"),
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => Boolean(item));

  function clearFilters() {
    setScope("all");
    setKind("all");
  }

  function renderCard(entry: (typeof entries)[number], compact = false) {
    const { task, view, apiView, load, mine, hasTodo } = entry;
    const teaching = Boolean(task.teaching);
    const participantsCount =
      load?.state === "ready" && Array.isArray(load.participants)
        ? new Set(load.participants.map((person) => person.actor)).size
        : undefined;
    let statusText = view.statusText;
    let statusTone = view.statusTone as
      "default" | "success" | "warning" | "danger" | "muted" | "brand";
    if (hasTodo) {
      statusText = "进行中";
      statusTone = "success";
    } else if (apiView) {
      statusText = apiView.statusText;
      statusTone = apiView.statusTone;
    } else if (entry.completed) {
      statusText = "已结束";
      statusTone = "muted";
    } else if (
      teaching &&
      view.annotator &&
      view.annotator.assigned > 0 &&
      view.annotator.completed >= view.annotator.assigned &&
      !view.reviewer
    ) {
      statusText = "等待反馈";
      statusTone = "warning";
    }
    let workText = "";
    let hint = "";
    let workTone: "default" | "warning" | "success" = "default";
    if (entry.annotatorRemaining > 0) {
      workText = teaching
        ? `你还有 ${entry.annotatorRemaining} 份练习待完成`
        : `你还有 ${entry.annotatorRemaining} 份文书需要标注`;
    } else if (entry.reviewerRemaining > 0) {
      workText = teaching
        ? `有 ${entry.reviewerRemaining} 份练习等待你批阅`
        : `有 ${entry.reviewerRemaining} 份文书等待你裁定`;
    } else if (
      teaching &&
      view.annotator &&
      view.annotator.assigned > 0 &&
      view.annotator.completed >= view.annotator.assigned &&
      !view.reviewer
    ) {
      workText = "已完成全部练习";
      hint = "等待教师发布反馈";
      workTone = "success";
    } else if (view.annotator || view.reviewer) {
      workText = view.continueHint;
    }
    const meta: string[] = [];
    if (task.canManage) {
      if (participantsCount !== undefined) {
        meta.push(
          participantsCount > 0
            ? `已有 ${participantsCount} 人参与`
            : "还没有成员接受邀请",
        );
      } else if (load?.state === "loading" && showLoadingMeta)
        meta.push("正在读取进度…");
      if (apiView) {
        const brief = phaseBrief(apiView.phases);
        if (brief) meta.push(brief);
      }
    }
    if (task.targeted) meta.push("针对性练习");
    const deadlineText = task.deadline
      ? deadlineLabel(task.deadline, now)
      : apiView && apiView.deadlineText !== "已结束"
        ? apiView.deadlineText === "未设截止时间"
          ? "不限期"
          : `${apiView.deadlineText} 截止`
        : view.deadlineText === "已结束"
          ? "提交已结束"
          : view.deadlineText === "未设截止时间"
            ? "不限期"
            : `${view.deadlineText} 截止`;
    const details =
      load?.state === "failed" ? (
        <div role="status" className="task-error tasks-load-error">
          {load.error}
          <button type="button" onClick={() => void retryLoad(task)}>
            重试
          </button>
        </div>
      ) : undefined;
    const continueAssignment =
      view.continueAssignment ??
      (entry.annotatorRemaining > 0
        ? mineAssignment(assignments, task.id, "annotator")
        : undefined) ??
      (entry.reviewerRemaining > 0
        ? mineAssignment(assignments, task.id, "reviewer")
        : undefined);
    return (
      <TaskCard
        key={task.id}
        className={compact ? "tasks-card completed-card" : "tasks-card"}
        task={{
          id: task.id,
          title: task.title,
          statusText,
          statusTone,
          creator: {
            display: task.creator,
            avatar: task.creatorAvatar,
          },
          deadlineText,
          meta,
          workText,
          workTone,
          hint,
          continueLabel:
            hasTodo && continueAssignment
              ? teaching
                ? entry.reviewerRemaining > 0
                  ? "继续批阅"
                  : "继续练习"
                : entry.reviewerRemaining > 0
                  ? "继续裁定"
                  : "继续标注"
              : undefined,
          onContinue: continueAssignment
            ? () => onOpenAssignment(continueAssignment)
            : undefined,
          manageLabel: task.canManage ? "管理任务" : undefined,
          onManage: task.canManage ? () => onOpenTask(task) : undefined,
          onOpen: task.canManage
            ? () => onOpenTask(task)
            : continueAssignment
              ? () => onOpenAssignment(continueAssignment)
              : mine[0]
                ? () => onOpenAssignment(mine[0]!)
                : undefined,
          details,
        }}
      />
    );
  }

  return (
    <div className="tasks-page">
      <header className="tasks-page-head">
        <h1>我的任务</h1>
        <div className="tasks-tools">
          <div className="search-box tasks-search">
            <Icon name="search" size={15} />
            <input
              type="search"
              value={query}
              aria-label="搜索任务"
              placeholder="搜索任务"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="tasks-filter" ref={filterRef}>
            <button
              type="button"
              className={
                filterOpen || activeFilters.length
                  ? "filter-btn active"
                  : "filter-btn"
              }
              aria-haspopup="dialog"
              aria-expanded={filterOpen}
              onClick={() => setFilterOpen((open) => !open)}
            >
              <Icon name="filter" size={14} />
              筛选
              {activeFilters.length ? (
                <span className="filter-count">{activeFilters.length}</span>
              ) : null}
            </button>
            {filterOpen ? (
              <div
                className="tasks-filter-panel"
                role="dialog"
                aria-label="筛选任务"
              >
                <fieldset>
                  <legend>范围</legend>
                  {(
                    [
                      ["all", "全部"],
                      ["managed", "我管理的"],
                      ["annotating", "参与标注的"],
                      ["reviewing", "负责裁定的"],
                    ] as const
                  ).map(([value, label]) => (
                    <label key={value} className="filter-radio">
                      <input
                        type="radio"
                        name="tasks-scope"
                        checked={scope === value}
                        onChange={() => setScope(value)}
                      />
                      {label}
                    </label>
                  ))}
                </fieldset>
                <fieldset>
                  <legend>类型</legend>
                  {(
                    [
                      ["all", "全部"],
                      ["research", "科研"],
                      ["teaching", "教学"],
                    ] as const
                  ).map(([value, label]) => (
                    <label key={value} className="filter-radio">
                      <input
                        type="radio"
                        name="tasks-kind"
                        checked={kind === value}
                        onChange={() => setKind(value)}
                      />
                      {label}
                    </label>
                  ))}
                </fieldset>
              </div>
            ) : null}
          </div>
        </div>
      </header>
      {activeFilters.length ? (
        <div className="tasks-filter-chips" aria-label="当前筛选条件">
          {activeFilters.map((item) => (
            <button
              key={item.key}
              type="button"
              className="filter-chip"
              aria-label={`移除筛选 ${item.label}`}
              onClick={item.clear}
            >
              {item.label}
              <Icon name="x" size={12} />
            </button>
          ))}
          <button type="button" className="link-action" onClick={clearFilters}>
            清除全部
          </button>
        </div>
      ) : null}
      {!entries.length ? (
        <div className="empty-panel tasks-empty">
          <p>
            {query || activeFilters.length
              ? "没有符合条件的任务"
              : "还没有任务"}
          </p>
          {activeFilters.length ? (
            <button
              type="button"
              className="quiet btn-sm"
              onClick={clearFilters}
            >
              清除筛选
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <section className="tasks-group" aria-label="进行中">
            <h2 className="tasks-group-title">
              进行中 <span>{ongoing.length}</span>
            </h2>
            {ongoing.length ? (
              ongoing.map((entry) => renderCard(entry))
            ) : (
              <p className="empty-message">暂无进行中的任务</p>
            )}
          </section>
          {completed.length ? (
            <section className="tasks-group" aria-label="已完成">
              <h2 className="tasks-group-title">
                已完成 <span>{completed.length}</span>
              </h2>
              {completed.map((entry) => renderCard(entry, true))}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}

function mineAssignment(
  assignments: Assignment[],
  taskId: string,
  role: "annotator" | "reviewer",
) {
  return assignments.find(
    (item) =>
      item.taskId === taskId &&
      item.role === role &&
      (role === "annotator"
        ? !item.closed &&
          !item.submittedVersionId &&
          item.actions?.submit !== false
        : (item.reviewReady ??
          Boolean(item.closed && item.actions?.decide && !item.finalized))),
  );
}
