import { useEffect, useMemo, useRef, useState } from "react";
import { UserName } from "@arg/ui";
import {
  ApiError,
  workbenchApi,
  type ApiBody,
  type ApiResult,
} from "../../api";
import { useCloudWrite } from "../../hooks/useCloudWrite";
import { compactMetrics } from "../../feedbackMetrics";
import { parseRosterCsv } from "../../roster";
import { cloudReplay, type Replay } from "../../teachingReplay";
import { GradeEntry } from "./GradeEntry";
import { ReplayPanel } from "./ReplayPanel";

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
  onGraded?: (id: string) => void;
  onNewTask?: (preset: NewTaskPreset) => void;
};

type Evaluation = {
  item: string;
  submission: string;
  history?: ApiResult<"gradeHistory">;
};

type FeedbackMode = "live" | "submitted" | "manual";
type PolicyDraft = { feedback: FeedbackMode; record: boolean };

type Material = NonNullable<
  ApiBody<"publishTask">["materials"]
>[number]["from"];

const rosterLabels: Record<string, string> = {
  notAccepted: "未接受",
  accepted: "已接受未提交",
  submitted: "已提交",
  check: "待核对",
};

const rosterIssueLabels: Record<string, string> = {
  duplicateName: "姓名重复",
  duplicateNumber: "学号重复",
  actorConflict: "账号冲突",
  unmatched: "未关联账号",
};

function rosterIssueText(issues: string[]) {
  return issues
    .map((issue) => rosterIssueLabels[issue] ?? "需人工核对")
    .join("、");
}

function libraryTitle(doc: { metadata?: Record<string, unknown> }) {
  const title = doc.metadata?.title;
  return typeof title === "string" && title.trim()
    ? title.trim()
    : "未命名文书";
}

function teachingTitle(metadata: Record<string, unknown>) {
  const title = metadata.title;
  return typeof title === "string" && title.trim() ? title.trim() : "教学文书";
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

export function CloudTeaching({
  token,
  tasks,
  focusTask,
  onUnauthorized,
  onPublished,
  onGraded,
  onNewTask,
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
  const [roster, setRoster] = useState("");
  const [rosterName, setRosterName] = useState("");
  const [csv, setCsv] = useState("");
  const [rosters, setRosters] = useState<ApiResult<"listRosters">>([]);
  const [reconciliation, setReconciliation] = useState<ApiResult<"checkRoster">>();
  const [people, setPeople] = useState<ApiResult<"participants">>([]);
  const [actor, setActor] = useState("");
  const [metadataKey, setMetadataKey] = useState("");
  const [metadataValue, setMetadataValue] = useState("");
  const [learning, setLearning] = useState<ApiResult<"filterLearning">>();
  const [item, setItem] = useState("");
  const [answer, setAnswer] = useState<ApiResult<"currentAnswer">>();
  const [evaluation, setEvaluation] = useState<Evaluation>();
  const [library, setLibrary] = useState<ApiResult<"listDocuments">>([]);
  const [answerSource, setAnswerSource] = useState("");
  const [gradeReview, setGradeReview] = useState("");
  const [releaseItem, setReleaseItem] = useState("");
  const [playback, setPlayback] = useState<{ copy: string; data: Replay }>();
  const [learners, setLearners] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const grading = useCloudWrite();
  const policy = useCloudWrite();
  const [policyItem, setPolicyItem] = useState("");
  const [policyState, setPolicyState] = useState<ApiResult<"readItemPolicy">>();
  const [policyDraft, setPolicyDraft] = useState<PolicyDraft>();

  const taskRef = useRef(task);
  const policyItemRef = useRef("");
  const aliveRef = useRef(true);
  const pendingRef = useRef(false);
  const sequenceRef = useRef(0);
  const unauthorizedRef = useRef(onUnauthorized);
  const publishedRef = useRef(onPublished);
  const gradedRef = useRef(onGraded);
  const newTaskRef = useRef(onNewTask);
  unauthorizedRef.current = onUnauthorized;
  publishedRef.current = onPublished;
  gradedRef.current = onGraded;
  newTaskRef.current = onNewTask;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      sequenceRef.current += 1;
      pendingRef.current = false;
    };
  }, []);

  async function run(
    action: (current: () => boolean) => Promise<unknown>,
    force = false,
  ) {
    if (pendingRef.current && !force) return;
    const id = ++sequenceRef.current;
    pendingRef.current = true;
    if (aliveRef.current) {
      setPending(true);
      setMessage("");
    }
    const current = () => aliveRef.current && sequenceRef.current === id;
    try {
      await action(current);
    } catch (failure) {
      if (!current()) return;
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current?.(failure);
      } else if (
        failure instanceof ApiError &&
        [403, 404].includes(failure.status)
      ) {
        setLearning(undefined);
        setAnswer(undefined);
        setReconciliation(undefined);
        setEvaluation(undefined);
        setPlayback(undefined);
        policyItemRef.current = "";
        setPolicyItem("");
        setPolicyState(undefined);
        setPolicyDraft(undefined);
        policy.reset();
        setMessage(failure.message);
      } else {
        setMessage(
          failure instanceof Error ? failure.message : "教学操作失败",
        );
      }
    } finally {
      if (current()) {
        pendingRef.current = false;
        setPending(false);
      }
    }
  }

  async function loadPeople(target: string | undefined = taskRef.current) {
    if (!target) {
      if (aliveRef.current) setPeople([]);
      return;
    }
    try {
      const list = await api.participants(target);
      if (!aliveRef.current || taskRef.current !== target) return;
      setPeople([
        ...new Map(
          list
            .filter((person) => person.role === "annotator")
            .map((person) => [person.actor, person]),
        ).values(),
      ]);
    } catch {
      if (aliveRef.current && taskRef.current === target) setPeople([]);
    }
  }

  function resetTask() {
    setLearners([]);
    setLearning(undefined);
    setAnswer(undefined);
    setReconciliation(undefined);
    setItem("");
    setEvaluation(undefined);
    grading.reset();
    policyItemRef.current = "";
    setPolicyItem("");
    setPolicyState(undefined);
    setPolicyDraft(undefined);
    policy.reset();
    setGradeReview("");
    setReleaseItem("");
    setPlayback(undefined);
    setActor("");
  }

  function selectTaskChange(next: string) {
    taskRef.current = next;
    setTask(next);
    resetTask();
    void loadPeople(next);
  }

  function openPolicy(target: string) {
    return run(async () => {
      if (policyItemRef.current !== target) policy.reset();
      policyItemRef.current = target;
      setPolicyItem(target);
      setPolicyState(undefined);
      setPolicyDraft(undefined);
      await policy.read(() => loadPolicy(target));
    });
  }

  async function loadPolicy(target: string) {
    const current = await api.itemPolicy(target);
    if (!aliveRef.current || policyItemRef.current !== target) return;
    setPolicyState(current);
    setPolicyDraft(editablePolicy(current.policy));
  }

  function savePolicy() {
    const target = policyItemRef.current;
    const draft = policyDraft;
    if (!target || !draft || policy.needsRead || policy.uncertain) return;
    return run(async () => {
      await policy.send(
        () => api.configureLesson(target, { ...draft }),
        (result) =>
          `已保存设置 · ${feedbackLabel(result.feedback)} · ${
            result.record ? "记录编辑过程" : "不记录编辑过程"
          }`,
        "设置更新",
        "设置已由其他人更新，请核对后重新确认",
      );
      await policy.read(() => loadPolicy(target));
    });
  }

  function openGradeHistory(itemId: string, submission: string) {
    return run(async () => {
      if (evaluation?.item !== itemId || evaluation.submission !== submission)
        grading.reset();
      setGradeReview("");
      setEvaluation({ item: itemId, submission });
      await grading.read(() => loadGradeHistory(itemId, submission));
    });
  }

  async function loadGradeHistory(itemId: string, submission: string) {
    if (aliveRef.current) setEvaluation({ item: itemId, submission });
    const history = await api.gradeHistory(itemId, submission);
    if (aliveRef.current)
      setEvaluation({ item: itemId, submission, history });
  }

  function regrade(review?: string) {
    const selected = evaluation;
    if (!selected?.history || grading.needsRead || grading.uncertain) return;
    return run(async () => {
      const accepted = await grading.send(
        () =>
          api.grade(selected.item, {
            submission: selected.submission,
            ...(review ? { review } : {}),
          }),
        () => `${review ? "已记录人工复核" : "已重批"}`,
        review ? "人工复核" : "重批",
        "参考版本或阶段已变更，请核对最新记录后再次确认",
      );
      if (accepted) {
        setGradeReview("");
        gradedRef.current?.(accepted.id);
      }
      await grading.read(() =>
        loadGradeHistory(selected.item, selected.submission),
      );
    });
  }

  function saveGradeReview() {
    const review = gradeReview.trim();
    if (review) return regrade(review);
  }

  function releaseFeedback() {
    return run(async () => {
      const target = releaseItem;
      if (!target) return;
      const result = await api.releaseLesson(target);
      if (result.released) {
        setMessage("已发布该文书的反馈");
        publishedRef.current?.();
      }
      setReleaseItem("");
    });
  }

  function openReplay(itemId: string, copy: string) {
    return run(async () => {
      setPlayback(undefined);
      const data = cloudReplay(await api.lessonReplay(itemId, copy));
      if (aliveRef.current) setPlayback({ copy, data });
    });
  }

  function saveRoster() {
    return run(async () => {
      const entries = parseRosterCsv(csv).map(
        ({ name, studentNumber }) => ({ name, number: studentNumber }),
      );
      if (!entries.length) throw new Error("名单至少需要一行姓名和学号");
      const saved = await api.saveRoster({
        title: rosterName.trim(),
        entries,
      });
      setRoster(saved.id);
      setRosters(await api.rosters());
      setRosterName("");
      setCsv("");
      setMessage("已保存私有名单");
    });
  }

  function query() {
    return run(async (current) => {
      const key = metadataKey.trim();
      const value = metadataValue.trim();
      if (Boolean(key) !== Boolean(value))
        throw new Error("请同时填写元数据字段和值");
      setLearners([]);
      setLearning(undefined);
      setAnswer(undefined);
      setItem("");
      setEvaluation(undefined);
      grading.reset();
      setPlayback(undefined);
      const result = await api.learning(taskRef.current, {
        ...(actor ? { actor } : {}),
        ...(key && value ? { metadata: { [key]: value } } : {}),
      });
      if (current()) setLearning(result);
    });
  }

  function material(id: string): Material {
    const entry = library.find((row) => row.id === id);
    if (entry) return { library: entry.id, version: entry.head };
    throw new Error("请重新选择可访问的文书");
  }

  function changeAnswer() {
    return run(async () => {
      if (!answer || !answerSource) return;
      try {
        await api.replaceAnswer(item, {
          expected: answer.answerRef,
          answer: material(answerSource),
        });
        setAnswer(await api.answer(item));
        setMessage("参考版本已切换；需要重新批改时请手动重批");
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          setAnswer(await api.answer(item));
          setAnswerSource("");
          setMessage(
            "参考版本已被另一窗口更新。已刷新，请重新确认后再切换。",
          );
        } else throw error;
      }
    });
  }

  function requestNewTask(selected: string[] = learners) {
    if (!selected.length) return;
    newTaskRef.current?.({ learners: [...new Set(selected)] });
  }

  function actorName(id: string) {
    return people.find((person) => person.actor === id)?.display || "学生";
  }

  function studentMetrics(student: {
    report?: { differences?: Parameters<typeof compactMetrics>[0] } | null;
  }) {
    return student.report?.differences
      ? compactMetrics(student.report.differences)
      : "";
  }

  useEffect(() => {
    if (!focusTask) return;
    taskRef.current = focusTask;
    setTask(focusTask);
    resetTask();
    void loadPeople(focusTask);
  }, [focusTask]);

  useEffect(() => {
    taskRef.current = task;
  }, [task]);

  useEffect(() => {
    void run(async (current) => {
      const [nextRosters, nextLibrary] = await Promise.all([
        api.rosters(),
        api.documents(),
      ]);
      if (!current()) return;
      setRosters(nextRosters);
      setLibrary(nextLibrary);
      if (focusTask) {
        const nextLearning = await api.learning(focusTask, {});
        if (current()) setLearning(nextLearning);
      }
    }, true);
    if (taskRef.current) void loadPeople(taskRef.current);
    return () => {
      sequenceRef.current += 1;
      pendingRef.current = false;
    };
  }, [api]);

  function renderEvaluation() {
    if (!evaluation) return null;
    const { item: itemId, submission } = evaluation;
    const history = evaluation.history;
    return (
      <section className="inset stack">
        <h3>评价历史</h3>
        {history && !history.grades.length ? <p>暂无评价记录</p> : null}
        {history && history.grades.length ? (
          <>
            {history.grades.map((grade) => (
              <GradeEntry
                key={grade.id}
                grade={grade}
                work={history.work}
              />
            ))}
          </>
        ) : null}
        <button
          disabled={pending}
          onClick={() =>
            void run(() =>
              grading.read(() => loadGradeHistory(itemId, submission)),
            )
          }
        >
          刷新评价历史
        </button>
        <button
          disabled={
            pending || !history || grading.needsRead || grading.uncertain
          }
          onClick={() => void regrade()}
        >
          使用当前参考版本重批此提交
        </button>
        {history?.grades.length ? (
          <form
            className="stack"
            onSubmit={(submitEvent) => {
              submitEvent.preventDefault();
              void saveGradeReview();
            }}
          >
            <label>
              为当前最新评价添加人工复核
              <textarea
                value={gradeReview}
                required
                maxLength={4000}
                onChange={(changeEvent) =>
                  setGradeReview(changeEvent.target.value)
                }
              />
            </label>
            <button
              disabled={
                pending ||
                grading.needsRead ||
                grading.uncertain ||
                !gradeReview.trim()
              }
            >
              保存人工复核
            </button>
          </form>
        ) : null}
        {grading.uncertain && !grading.needsRead && history ? (
          <button disabled={pending} onClick={() => grading.reset()}>
            已核对评价记录，开始新的确认
          </button>
        ) : null}
      </section>
    );
  }

  return (
    <section className="panel stack">
      <div>
        <h2>教学管理</h2>
      </div>
      {!focusTask ? (
        <label>
          教学任务
          <select
            value={task}
            aria-label="教学任务"
            disabled={pending}
            onChange={(changeEvent) =>
              selectTaskChange(changeEvent.target.value)
            }
          >
            <option value="">选择一项任务</option>
            {manageable.map((row) => (
              <option key={row.id} value={row.id}>
                {row.title}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {task ? (
        <>
          <details className="task-disclosure">
            <summary>导入与核对名单</summary>
            <form
              className="inset stack"
              onSubmit={(submitEvent) => {
                submitEvent.preventDefault();
                void saveRoster();
              }}
            >
              <label>
                私有名单名称
                <input
                  value={rosterName}
                  required
                  onChange={(changeEvent) =>
                    setRosterName(changeEvent.target.value)
                  }
                />
              </label>
              <label>
                姓名与学号 CSV
                <textarea
                  value={csv}
                  placeholder="姓名,学号"
                  required
                  onChange={(changeEvent) => setCsv(changeEvent.target.value)}
                />
              </label>
              <button disabled={pending}>保存名单</button>
            </form>
            <label>
              复用名单
              <select
                value={roster}
                disabled={pending}
                onChange={(changeEvent) => {
                  setRoster(changeEvent.target.value);
                  setReconciliation(undefined);
                }}
              >
                <option value="">选择名单</option>
                {rosters.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.title}
                  </option>
                ))}
              </select>
            </label>
            <button
              disabled={pending || !roster}
              onClick={() =>
                void run(async (current) => {
                  const result = await api.checkRoster(task, roster);
                  if (current()) setReconciliation(result);
                })
              }
            >
              核对名单
            </button>
            {reconciliation ? (
              <ul>
                {reconciliation.rows.map((row, index) => (
                  <li key={index}>
                    {row.name} · {row.number} ·{" "}
                    {rosterLabels[row.status] ?? row.status}{" "}
                    {rosterIssueText(row.issues)}
                  </li>
                ))}
                {reconciliation.unmatched.map((row) => (
                  <li key={row.actor}>
                    <UserName>{actorName(row.actor)}</UserName> · 待核对
                  </li>
                ))}
              </ul>
            ) : null}
          </details>
          <form
            className="inset stack learning-query"
            onSubmit={(submitEvent) => {
              submitEvent.preventDefault();
              void query();
            }}
          >
            <label>
              学生
              <select
                value={actor}
                disabled={pending}
                onChange={(changeEvent) => setActor(changeEvent.target.value)}
              >
                <option value="">全部学生</option>
                {people.map((person) => (
                  <option key={person.actor} value={person.actor}>
                    {person.display || "学生"}
                  </option>
                ))}
              </select>
            </label>
            <label>
              元数据字段
              <input
                value={metadataKey}
                onChange={(changeEvent) =>
                  setMetadataKey(changeEvent.target.value)
                }
              />
            </label>
            <label>
              元数据值
              <input
                value={metadataValue}
                onChange={(changeEvent) =>
                  setMetadataValue(changeEvent.target.value)
                }
              />
            </label>
            <button disabled={pending}>筛选当前阶段学情</button>
          </form>
          {learning && !learning.length ? (
            <p>当前阶段没有符合条件的记录。</p>
          ) : null}
          {learning?.map((row) => (
            <section key={row.item} className="inset">
              <h3>{teachingTitle(row.metadata)}</h3>
              <p>
                练习 · 已提交 {row.submitted} · 已批改 {row.graded}
              </p>
              <div className="compact-actions">
                <button
                  disabled={pending}
                  onClick={() =>
                    void run(async (current) => {
                      setItem(row.item);
                      setAnswerSource("");
                      setAnswer(undefined);
                      const next = await api.answer(row.item);
                      if (current()) setAnswer(next);
                    })
                  }
                >
                  查看参考版本
                </button>
                <button
                  disabled={pending}
                  onClick={() => void openPolicy(row.item)}
                >
                  反馈设置
                </button>
                {policyState?.policy.feedback === "manual" &&
                policyItem === row.item ? (
                  <button
                    disabled={pending}
                    onClick={() => setReleaseItem(row.item)}
                  >
                    发布反馈
                  </button>
                ) : null}
              </div>
              {releaseItem === row.item ? (
                <form
                  className="inset stack"
                  onSubmit={(submitEvent) => {
                    submitEvent.preventDefault();
                    void releaseFeedback();
                  }}
                >
                  <p>发布后已提交的学生将可查看参考答案与完整比对。</p>
                  <button disabled={pending}>确认发布反馈</button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => setReleaseItem("")}
                  >
                    取消
                  </button>
                </form>
              ) : null}
              {policyItem === row.item && policyDraft ? (
                <form
                  className="inset stack"
                  onSubmit={(submitEvent) => {
                    submitEvent.preventDefault();
                    void savePolicy();
                  }}
                >
                  <h4>反馈时机</h4>
                  <p>
                    当前状态：
                    {policyState?.released ? "反馈已发布" : "反馈未发布"}
                    {policyState &&
                    policyState.policy.feedback !== policyDraft.feedback ? (
                      <span> · 修改反馈时机将重置已发布状态</span>
                    ) : null}
                  </p>
                  <label>
                    反馈时机
                    <select
                      value={policyDraft.feedback}
                      aria-label="既有题目反馈时机"
                      onChange={(changeEvent) =>
                        setPolicyDraft((current) =>
                          current
                            ? {
                                ...current,
                                feedback: changeEvent.target
                                  .value as FeedbackMode,
                              }
                            : current,
                        )
                      }
                    >
                      <option value="submitted">提交后立即反馈</option>
                      <option value="live">实时反馈</option>
                      <option value="manual">教师手动发布反馈</option>
                    </select>
                  </label>
                  {policyDraft.feedback === "live" ? (
                    <p className="muted small">
                      实时反馈允许学生在提交前查看完整参考答案与差异，可能影响独立判断。
                    </p>
                  ) : null}
                  <button
                    className="primary"
                    disabled={pending || policy.needsRead || policy.uncertain}
                  >
                    保存设置
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => {
                      policyItemRef.current = "";
                      setPolicyItem("");
                    }}
                  >
                    关闭设置
                  </button>
                </form>
              ) : null}
              <ul>
                {row.students.map((student) => {
                  const submission = student.submission;
                  const metricsText = studentMetrics(student);
                  return (
                    <li className="learning-result" key={student.copy}>
                      <label>
                        <input
                          type="checkbox"
                          checked={learners.includes(student.actor)}
                          onChange={(changeEvent) => {
                            const checked = changeEvent.target.checked;
                            setLearners((current) =>
                              checked
                                ? [...new Set([...current, student.actor])]
                                : current.filter(
                                    (id) => id !== student.actor,
                                  ),
                            );
                          }}
                        />
                        <UserName>{actorName(student.actor)}</UserName>
                      </label>
                      · {submission ? "已提交" : "待提交"}
                      {metricsText ? (
                        <span className="muted small"> · {metricsText}</span>
                      ) : null}
                      {submission ? (
                        <button
                          disabled={pending}
                          onClick={() =>
                            void openGradeHistory(row.item, submission)
                          }
                        >
                          差异与评价
                        </button>
                      ) : null}
                      <button
                        disabled={pending}
                        onClick={() => void openReplay(row.item, student.copy)}
                      >
                        查看编辑回放
                      </button>
                      <button
                        disabled={pending}
                        onClick={() => requestNewTask([student.actor])}
                      >
                        布置练习
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {learners.length ? (
            <button
              disabled={pending}
              onClick={() => requestNewTask()}
            >
              为选中的 {learners.length} 人布置练习
            </button>
          ) : null}
          {answer ? (
            <form
              className="inset stack"
              onSubmit={(submitEvent) => {
                submitEvent.preventDefault();
                void changeAnswer();
              }}
            >
              <p>
                当前参考版本：{answer.answer.annotations.length} 命题 ·{" "}
                {answer.answer.relations.length} 关系 · 规范{" "}
                {answer.answer.notation.version}
              </p>
              <label>
                更换为
                <select
                  value={answerSource}
                  aria-label="更换参考版本"
                  required
                  onChange={(changeEvent) =>
                    setAnswerSource(changeEvent.target.value)
                  }
                >
                  <option value="">选择文书</option>
                  {library.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {libraryTitle(doc)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="muted small">
                仅可选择与题面原文和规范一致且已完成标注的文书。
              </p>
              <button disabled={pending || !answerSource}>确认更换</button>
            </form>
          ) : null}
        </>
      ) : null}
      {playback ? (
        <ReplayPanel key={playback.copy} cloud={playback.data} />
      ) : null}
      {renderEvaluation()}
      {grading.status ? <p role="status">{grading.status}</p> : null}
      {policy.status ? <p role="status">{policy.status}</p> : null}
      {policy.uncertain && !policy.needsRead && policyDraft ? (
        <button disabled={pending} onClick={() => policy.reset()}>
          已核对设置，开始新的操作
        </button>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}

export default CloudTeaching;
