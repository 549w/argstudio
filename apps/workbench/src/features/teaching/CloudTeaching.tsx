import { useEffect, useMemo, useRef, useState } from "react";
import { Select, UserName } from "@arg/ui";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import { useCloudWrite } from "../../hooks/useCloudWrite";
import {
  buildLearningModel,
  filterLearningStudents,
  learningItemTitle,
  percentText,
  type LearningStudentRow,
  type StudentStatusFilter,
} from "./learningModel";
import { peerForStudent } from "./teachingPeers";
import { readLearningView, saveLearningView } from "./teachingSession";
import "../../styles/components/LearningPage.css";

export type NewTaskPreset = {
  learner?: string;
  learners?: string[];
  material?: string;
};

type CloudTeachingProps = {
  token: string;
  tasks: ApiResult<"myTasks">;
  focusTask?: string;
  onUnauthorized?: (failure: ApiError) => void;
  onPublished?: () => void;
  onNewTask?: (preset: NewTaskPreset) => void;
  onOpenReview?: (target: { itemId: string; submission: string }) => void;
};

type FeedbackMode = "live" | "submitted" | "manual";
type PolicyDraft = { feedback: FeedbackMode; record: boolean };

function libraryTitle(doc: { metadata?: Record<string, unknown> }) {
  const title = doc.metadata?.title;
  return typeof title === "string" && title.trim()
    ? title.trim()
    : "未命名文书";
}

function feedbackLabel(value: string | undefined) {
  return value === "live"
    ? "实时反馈"
    : value === "manual"
      ? "教师手动发布反馈"
      : "提交后立即反馈";
}

function editablePolicy(
  policy: ApiResult<"readItemPolicy">["policy"],
): PolicyDraft {
  return {
    feedback:
      policy.feedback === "live"
        ? "live"
        : policy.feedback === "submitted"
          ? "submitted"
          : "manual",
    record: true,
  };
}

function statusLabel(row: LearningStudentRow) {
  if (row.status === "unsubmitted") return "未提交";
  if (row.status === "pending") return "待批阅";
  if (row.status === "partial")
    return `部分批阅 ${row.submittedCount}/${row.totalCount}`;
  if (row.status === "missing-reference") return "缺少参考版本";
  return "已批阅";
}

export function CloudTeaching({
  token,
  tasks,
  focusTask,
  onUnauthorized,
  onPublished,
  onNewTask,
  onOpenReview,
}: CloudTeachingProps) {
  const api = useMemo(() => workbenchApi(token), [token]);
  const manageable = useMemo(
    () =>
      tasks.filter(
        (task) =>
          task.canManage &&
          task.teaching &&
          (!focusTask || task.id === focusTask),
      ),
    [tasks, focusTask],
  );

  const [task, setTask] = useState(focusTask ?? "");
  const [people, setPeople] = useState<ApiResult<"participants">>([]);
  const [learning, setLearning] = useState<ApiResult<"filterLearning">>();
  const [library, setLibrary] = useState<ApiResult<"listDocuments">>([]);
  const [scopeItem, setScopeItem] = useState(
    () => readLearningView(focusTask ?? "").scopeItem ?? "__all__",
  );
  const [query, setQuery] = useState(
    () => readLearningView(focusTask ?? "").query ?? "",
  );
  const [statusFilter, setStatusFilter] = useState<StudentStatusFilter>(
    () => readLearningView(focusTask ?? "").statusFilter ?? "all",
  );
  const [learners, setLearners] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [answer, setAnswer] = useState<ApiResult<"currentAnswer">>();
  const [answerSource, setAnswerSource] = useState("");
  const [policyState, setPolicyState] = useState<ApiResult<"readItemPolicy">>();
  const [policyDraft, setPolicyDraft] = useState<PolicyDraft>();
  const [provenanceOpen, setProvenanceOpen] = useState(false);
  const policy = useCloudWrite();

  const taskRef = useRef(task);
  const aliveRef = useRef(true);
  const sequenceRef = useRef(0);
  const pendingRef = useRef(false);
  const unauthorizedRef = useRef(onUnauthorized);
  const publishedRef = useRef(onPublished);
  const newTaskRef = useRef(onNewTask);
  const openReviewRef = useRef(onOpenReview);
  const restoredScrollRef = useRef("");
  unauthorizedRef.current = onUnauthorized;
  publishedRef.current = onPublished;
  newTaskRef.current = onNewTask;
  openReviewRef.current = onOpenReview;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      sequenceRef.current += 1;
      pendingRef.current = false;
    };
  }, []);

  async function loadLearning(target = taskRef.current) {
    if (!target) return;
    const seq = ++sequenceRef.current;
    pendingRef.current = true;
    setPending(true);
    setError("");
    try {
      const [rows, participants, docs] = await Promise.all([
        api.learning(target, {}),
        api.participants(target).catch(() => [] as ApiResult<"participants">),
        api.documents().catch(() => [] as ApiResult<"listDocuments">),
      ]);
      if (!aliveRef.current || seq !== sequenceRef.current) return;
      setLearning(rows);
      setPeople(participants);
      setLibrary(docs);
      setScopeItem((current) => {
        if (rows.length === 1) return rows[0]!.item;
        if (current === "__all__") return "__all__";
        return rows.some((row) => row.item === current) ? current : "__all__";
      });
      const storedScroll = readLearningView(target).scrollTop;
      if (
        storedScroll &&
        storedScroll > 0 &&
        restoredScrollRef.current !== target
      ) {
        restoredScrollRef.current = target;
        const restore = () => {
          const container = document.querySelector(
            ".page-content",
          ) as HTMLElement | null;
          if (container) container.scrollTop = storedScroll;
        };
        if (typeof window !== "undefined") {
          window.requestAnimationFrame(() => {
            restore();
            window.setTimeout(restore, 0);
          });
        }
      }
    } catch (failure) {
      if (!aliveRef.current || seq !== sequenceRef.current) return;
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current?.(failure);
      } else if (
        failure instanceof ApiError &&
        [403, 404].includes(failure.status)
      ) {
        setLearning([]);
        setError("当前账号无权查看该教学任务的学情。");
      } else {
        setError(
          failure instanceof Error ? failure.message : "读取学情失败，请重试",
        );
      }
    } finally {
      if (seq === sequenceRef.current) {
        pendingRef.current = false;
        setPending(false);
      }
    }
  }

  const loadRef = useRef(loadLearning);
  loadRef.current = loadLearning;
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      if (pendingRef.current) return;
      const target = taskRef.current;
      if (target) void loadRef.current(target);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  useEffect(() => {
    if (!focusTask) return;
    taskRef.current = focusTask;
    const stored = readLearningView(focusTask);
    setTask(focusTask);
    setSettingsOpen(false);
    setLearners([]);
    setScopeItem(stored.scopeItem ?? "__all__");
    setQuery(stored.query ?? "");
    setStatusFilter(stored.statusFilter ?? "all");
    setLearning(undefined);
    void loadLearning(focusTask);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTask, token]);

  const names = useMemo(() => {
    const map = new Map<string, string>();
    for (const person of people)
      if (person.display) map.set(person.actor, person.display);
    return map;
  }, [people]);

  const model = useMemo(
    () => buildLearningModel(learning ?? [], scopeItem, names),
    [learning, scopeItem, names],
  );

  const visibleStudents = useMemo(
    () => filterLearningStudents(model.students, query, statusFilter),
    [model.students, query, statusFilter],
  );

  function selectTaskChange(next: string) {
    taskRef.current = next;
    const stored = readLearningView(next);
    setTask(next);
    setLearning(undefined);
    setSettingsOpen(false);
    setLearners([]);
    setQuery(stored.query ?? "");
    setStatusFilter(stored.statusFilter ?? "all");
    setScopeItem(stored.scopeItem ?? "__all__");
    setMessage("");
    setError("");
    if (next) void loadLearning(next);
  }

  const settingsItemId =
    scopeItem !== "__all__"
      ? scopeItem
      : (learning?.find((row) => row.students.length)?.item ??
        learning?.[0]?.item ??
        "");

  async function openSettings(itemId: string) {
    if (!itemId) return;
    setSettingsOpen(true);
    setMessage("");
    setError("");
    setAnswerSource("");
    setAnswer(undefined);
    setPolicyState(undefined);
    setPolicyDraft(undefined);
    try {
      const [nextAnswer, nextPolicy] = await Promise.all([
        api.answer(itemId),
        api.itemPolicy(itemId),
      ]);
      if (!aliveRef.current) return;
      setAnswer(nextAnswer);
      setPolicyState(nextPolicy);
      setPolicyDraft(editablePolicy(nextPolicy.policy));
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        unauthorizedRef.current?.(failure);
      else
        setError(
          failure instanceof Error ? failure.message : "读取练习设置失败",
        );
    }
  }

  async function savePolicy() {
    if (!settingsItemId || !policyDraft || policy.needsRead || policy.uncertain)
      return;
    const target = settingsItemId;
    await policy.send(
      () => api.configureLesson(target, { ...policyDraft }),
      (result) =>
        `已保存设置 · ${feedbackLabel(result.feedback)} · ${
          result.record ? "记录编辑过程" : "不记录编辑过程"
        }`,
      "设置更新",
      "设置已由其他人更新，请核对后重新确认",
    );
    await policy.read(async () => {
      const current = await api.itemPolicy(target);
      if (aliveRef.current) {
        setPolicyState(current);
        setPolicyDraft(editablePolicy(current.policy));
      }
    });
  }

  async function changeAnswer() {
    if (!settingsItemId || !answerSource) return;
    if (!answer) return;
    const source = library.find((doc) => doc.id === answerSource);
    if (!source) {
      setError("请选择可用的文书");
      return;
    }
    setPending(true);
    setError("");
    try {
      await api.replaceAnswer(settingsItemId, {
        expected: answer.answerRef,
        answer: { library: source.id, version: source.head },
      });
      const nextAnswer = await api.answer(settingsItemId);
      if (aliveRef.current) {
        setAnswer(nextAnswer);
        setAnswerSource("");
        setMessage("参考版本已切换；需要重新批改时请在学生批阅工作区手动重批");
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        unauthorizedRef.current?.(failure);
      else if (failure instanceof ApiError && failure.status === 409) {
        try {
          const latest = await api.answer(settingsItemId);
          if (aliveRef.current) {
            setAnswer(latest);
            setAnswerSource("");
          }
        } catch {
          /* Keep the conflict message below. */
        }
        setError("参考版本已被另一窗口更新，请核对后重新确认。");
      } else {
        setError(
          failure instanceof Error ? failure.message : "更换参考版本失败",
        );
      }
    } finally {
      if (aliveRef.current) setPending(false);
    }
  }

  async function releaseFeedback(itemId: string) {
    if (!itemId) return;
    setPending(true);
    setError("");
    try {
      const result = await api.releaseLesson(itemId);
      if (aliveRef.current) {
        if (result.released) {
          setMessage("已发布本练习反馈");
          const current = await api.itemPolicy(itemId).catch(() => undefined);
          if (current && aliveRef.current) {
            setPolicyState(current);
            setPolicyDraft(editablePolicy(current.policy));
          }
        }
        publishedRef.current?.();
        await loadLearning();
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        unauthorizedRef.current?.(failure);
      else
        setError(
          failure instanceof Error ? failure.message : "发布反馈失败，请重试",
        );
    } finally {
      if (aliveRef.current) setPending(false);
    }
  }

  function openStudent(row: LearningStudentRow) {
    if (!row.submission || !row.version) return;
    const target = peerForStudent(
      learning ?? [],
      scopeItem,
      row.actor,
      names,
    ) ?? {
      itemId: row.itemId,
      submission: row.submission,
    };
    const container = document.querySelector(
      ".page-content",
    ) as HTMLElement | null;
    saveLearningView(taskRef.current, {
      scopeItem,
      query,
      statusFilter,
      scrollTop: container?.scrollTop ?? 0,
    });
    openReviewRef.current?.({
      itemId: target.itemId,
      submission: target.submission,
    });
  }

  const summary = model.summary;
  const scopeRows = learning ?? [];
  const toggleLearner = (actor: string) =>
    setLearners((current) =>
      current.includes(actor)
        ? current.filter((id) => id !== actor)
        : [...current, actor],
    );

  const showLearningLoading = useDelayedFlag(!learning && pending, 280);

  return (
    <section className="teaching-learning-page stack">
      <div className="teaching-head">
        <div>
          <h2>学情</h2>
        </div>
        {!focusTask ? (
          <label className="compact-field">
            教学任务
            <Select
              value={task}
              aria-label="教学任务"
              disabled={pending}
              onChange={(event) => selectTaskChange(event.target.value)}
            >
              <option value="">选择一项任务</option>
              {manageable.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.title}
                </option>
              ))}
            </Select>
          </label>
        ) : null}
      </div>

      {!task ? (
        <p className="empty-message">请选择一项教学任务。</p>
      ) : (
        <>
          {error ? (
            <p className="form-error" role="status">
              {error}
            </p>
          ) : null}
          {message ? (
            <p className="muted small" role="status">
              {message}
            </p>
          ) : null}

          <div className="learning-toolbar">
            <label className="compact-field">
              统计范围
              <Select
                value={scopeItem}
                aria-label="统计范围"
                disabled={pending}
                onChange={(event) => {
                  setScopeItem(event.target.value);
                  setLearners([]);
                  saveLearningView(taskRef.current, {
                    scopeItem: event.target.value,
                  });
                }}
              >
                {scopeRows.length > 1 ? (
                  <option value="__all__">
                    全部练习（{scopeRows.length} 份）
                  </option>
                ) : null}
                {scopeRows.map((row, index) => (
                  <option key={row.item} value={row.item}>
                    {learningItemTitle(row, index)}
                  </option>
                ))}
              </Select>
            </label>
            <div className="search-box">
              <input
                type="search"
                value={query}
                aria-label="搜索学生"
                placeholder="搜索学生"
                onChange={(event) => {
                  setQuery(event.target.value);
                  saveLearningView(taskRef.current, {
                    query: event.target.value,
                  });
                }}
              />
            </div>
            <label className="compact-field">
              状态
              <Select
                value={statusFilter}
                aria-label="按状态筛选学生"
                onChange={(event) => {
                  setStatusFilter(event.target.value as StudentStatusFilter);
                  saveLearningView(taskRef.current, {
                    statusFilter: event.target.value as StudentStatusFilter,
                  });
                }}
              >
                <option value="all">全部</option>
                <option value="unsubmitted">未提交</option>
                <option value="pending">待批阅</option>
                <option value="graded">已批阅</option>
                <option value="missing-reference">缺少参考版本</option>
              </Select>
            </label>
            <span className="grow" />
            <button
              type="button"
              className="quiet btn-sm"
              disabled={pending || !settingsItemId}
              onClick={() => void openSettings(settingsItemId)}
            >
              练习设置
            </button>
          </div>

          {settingsOpen && settingsItemId ? (
            <section
              className="inset stack learning-settings"
              aria-label="练习设置"
            >
              <div className="section-heading">
                <h3>练习设置 · {summary.scopeLabel}</h3>
                <button
                  type="button"
                  className="quiet btn-sm"
                  onClick={() => setSettingsOpen(false)}
                >
                  收起
                </button>
              </div>
              {answer ? (
                <form
                  className="stack"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void changeAnswer();
                  }}
                >
                  <p className="muted small">
                    当前参考版本：{answer.answer.annotations.length} 命题 ·{" "}
                    {answer.answer.relations.length} 关系 · 规范{" "}
                    {answer.answer.notation.version}
                  </p>
                  <div className="learning-settings-row">
                    <label className="compact-field grow">
                      更换参考版本
                      <Select
                        value={answerSource}
                        aria-label="更换参考版本"
                        disabled={pending}
                        onChange={(event) =>
                          setAnswerSource(event.target.value)
                        }
                      >
                        <option value="">选择已完成标注的文书</option>
                        {library.map((doc) => (
                          <option key={doc.id} value={doc.id}>
                            {libraryTitle(doc)}
                          </option>
                        ))}
                      </Select>
                    </label>
                    <button
                      type="submit"
                      className="quiet btn-sm"
                      disabled={pending || !answerSource}
                    >
                      确认更换
                    </button>
                  </div>
                  <p className="muted small">
                    仅可选择与题面原文和规范一致且已完成标注的文书；更换后由教师手动重新批改。
                  </p>
                </form>
              ) : (
                <p className="muted small">正在读取参考版本…</p>
              )}
              {policyDraft ? (
                <form
                  className="stack"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void savePolicy();
                  }}
                >
                  <div className="learning-settings-row">
                    <label className="compact-field grow">
                      反馈时机
                      <Select
                        value={policyDraft.feedback}
                        aria-label="既有题目反馈时机"
                        onChange={(event) =>
                          setPolicyDraft((current) =>
                            current
                              ? {
                                  ...current,
                                  feedback: event.target.value as FeedbackMode,
                                }
                              : current,
                          )
                        }
                      >
                        <option value="submitted">提交后立即反馈</option>
                        <option value="live">实时反馈</option>
                        <option value="manual">教师手动发布反馈</option>
                      </Select>
                    </label>
                    <button
                      type="submit"
                      className="primary btn-sm"
                      disabled={pending || policy.needsRead || policy.uncertain}
                    >
                      保存设置
                    </button>
                  </div>
                  <p className="muted small">
                    当前状态：
                    {policyState?.released ? "反馈已发布" : "反馈未发布"}
                    {policyState &&
                    policyState.policy.feedback !== policyDraft.feedback ? (
                      <span> · 修改反馈时机将重置已发布状态</span>
                    ) : null}
                  </p>
                  {policyDraft.feedback === "live" ? (
                    <p className="muted small">
                      实时反馈允许学生在提交前查看完整参考答案与差异，可能影响独立判断。
                    </p>
                  ) : null}
                  {policyDraft.feedback === "manual" ? (
                    <div className="compact-actions">
                      <button
                        type="button"
                        className="quiet btn-sm"
                        disabled={pending || policyState?.released}
                        onClick={() => void releaseFeedback(settingsItemId)}
                      >
                        {policyState?.released ? "反馈已发布" : "发布反馈"}
                      </button>
                    </div>
                  ) : null}
                </form>
              ) : null}
              {policy.status ? (
                <p className="muted small" role="status">
                  {policy.status}
                </p>
              ) : null}
              {policy.uncertain && !policy.needsRead && policyDraft ? (
                <button
                  type="button"
                  className="quiet btn-sm"
                  disabled={pending}
                  onClick={() => policy.reset()}
                >
                  已核对设置，开始新的操作
                </button>
              ) : null}
            </section>
          ) : null}

          {!learning ? (
            showLearningLoading ? (
              <div
                className="doc-list-skeleton"
                role="status"
                aria-label="正在读取学情"
              >
                <span className="skeleton-line" />
                <span className="skeleton-line short" />
              </div>
            ) : null
          ) : !learning.length ? (
            <p className="empty-message">当前任务还没有可统计的练习。</p>
          ) : (
            <>
              <div className="learning-stats" aria-label="整体统计">
                <div className="learning-stat tone-info">
                  <small>已提交</small>
                  <strong>
                    {summary.submitted}/{summary.due}
                  </strong>
                </div>
                <div className="learning-stat tone-warning">
                  <small>待批阅</small>
                  <strong>{summary.pending}</strong>
                </div>
                <div className="learning-stat tone-success">
                  <small>已批阅</small>
                  <strong>{summary.graded}</strong>
                </div>
                <div
                  className="learning-stat learning-averages"
                  title="按样本量合并的整体指标，不是学生百分比或练习平均值的算术平均"
                >
                  <small>班级整体</small>
                  <strong>
                    命题边界 {percentText(summary.boundaries)} · 标签{" "}
                    {percentText(summary.labels)} · 关系{" "}
                    {percentText(summary.relations)}
                  </strong>
                </div>
              </div>
              {summary.missingReference > 0 ? (
                <p className="muted small" role="status">
                  缺少参考版本 {summary.missingReference}{" "}
                  份：已提交但当前参考版本无法比较，未计入已批阅和指标样本。
                </p>
              ) : null}
              <div className="learning-scope-line">
                <span className="muted small">
                  当前范围：{scopeRows.length} 份练习 · 应交 {summary.due} 人次
                </span>
                <button
                  type="button"
                  className="link-action"
                  aria-expanded={provenanceOpen}
                  onClick={() => setProvenanceOpen((open) => !open)}
                >
                  统计口径
                </button>
              </div>
              {provenanceOpen ? (
                <details className="inset muted small" open>
                  <summary>统计口径与样本</summary>
                  <p>
                    应交提交记录按被实际分配练习的参与者计算，不含教师、管理者和未分派成员。
                  </p>
                  <p>
                    已提交：存在当前阶段最新提交的记录；已批阅：已有可计算的自动或教师评价；待批阅：已提交但尚无评价；缺少参考：已提交但当前参考版本没有可比较样本。未提交与无评价记录不计入指标样本。
                  </p>
                  <p>
                    指标按样本量合并（不是学生百分比或练习平均值的算术平均）：命题边界
                    = 2×匹配命题数 ÷（参考命题数+提交命题数），匹配{" "}
                    {summary.boundaries.matched} · 缺少{" "}
                    {summary.boundaries.missing} · 多出{" "}
                    {summary.boundaries.extra} · 待复核{" "}
                    {summary.boundaries.review} · 样本{" "}
                    {summary.boundaries.sample}；标签 = 一致数 ÷
                    已匹配命题数，一致 {summary.labels.matched} · 不同{" "}
                    {summary.labels.different} · 样本 {summary.labels.sample}
                    ；关系 = 2×匹配关系数 ÷（参考关系数+提交关系数），匹配{" "}
                    {summary.relations.matched} · 缺少{" "}
                    {summary.relations.missing} · 多出 {summary.relations.extra}{" "}
                    · 待定 {summary.relations.unresolved} · 样本{" "}
                    {summary.relations.sample}。
                  </p>
                  <p>
                    参考答案版本：
                    {summary.answerVersions.length
                      ? summary.answerVersions.length === 1
                        ? "当前版本"
                        : `${summary.answerVersions.length} 个版本存在评价记录`
                      : "暂无评价记录"}
                    。
                  </p>
                </details>
              ) : null}

              {!model.students.length ? (
                <p className="empty-message">
                  当前范围还没有被分配练习的学生。
                </p>
              ) : !visibleStudents.length ? (
                <p className="empty-message">没有符合条件的学生。</p>
              ) : (
                <div className="learning-table-wrap">
                  <table className="learning-table" aria-label="学生学情">
                    <thead>
                      <tr>
                        <th scope="col" aria-label="选择学生" />
                        <th scope="col">学生</th>
                        <th scope="col">提交状态</th>
                        <th scope="col">命题边界</th>
                        <th scope="col">标签</th>
                        <th scope="col">关系</th>
                        <th scope="col">批阅状态</th>
                        <th scope="col" aria-label="进入批阅" />
                      </tr>
                    </thead>
                    <tbody>
                      {visibleStudents.map((row) => {
                        const canOpen = Boolean(row.submission && row.version);
                        return (
                          <tr
                            key={row.key}
                            className={canOpen ? "openable" : "unsubmitted"}
                            onClick={() => canOpen && openStudent(row)}
                            tabIndex={canOpen ? 0 : undefined}
                            onKeyDown={(event) => {
                              if (
                                canOpen &&
                                (event.key === "Enter" || event.key === " ")
                              ) {
                                event.preventDefault();
                                openStudent(row);
                              }
                            }}
                          >
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`选择 ${row.name}`}
                                checked={learners.includes(row.actor)}
                                onClick={(event) => event.stopPropagation()}
                                onChange={() => toggleLearner(row.actor)}
                              />
                            </td>
                            <td className="learning-name">
                              <UserName>{row.name}</UserName>
                            </td>
                            <td>
                              {row.status === "unsubmitted"
                                ? "未提交"
                                : row.totalCount > 1
                                  ? `已提交 ${row.submittedCount}/${row.totalCount}`
                                  : "已提交"}
                            </td>
                            <td className="learning-metric">
                              {percentText(row.boundaries)}
                            </td>
                            <td className="learning-metric">
                              {percentText(row.labels)}
                            </td>
                            <td className="learning-metric">
                              {percentText(row.relations)}
                            </td>
                            <td>
                              <span
                                className={`learning-status status-${row.status}`}
                              >
                                {statusLabel(row)}
                              </span>
                            </td>
                            <td className="learning-arrow" aria-hidden="true">
                              {canOpen ? "→" : ""}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {learners.length && onNewTask ? (
                <div className="learning-followup-bar">
                  <span>已选 {learners.length} 位学生</span>
                  <button
                    type="button"
                    className="primary btn-sm"
                    disabled={pending}
                    onClick={() => newTaskRef.current?.({ learners })}
                  >
                    布置练习
                  </button>
                </div>
              ) : null}
            </>
          )}
        </>
      )}
    </section>
  );
}

export default CloudTeaching;
