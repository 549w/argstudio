import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  displayNames,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import { UserName } from "@arg/ui";
import {
  ApiError,
  workbenchApi,
  type ApiResult,
} from "../../api";
import { compactMetrics } from "../../feedbackMetrics";
import type { Assignment } from "../../taskParticipation";
import { stageLabel } from "../../taskDisplay";
import { CloudStudentFeedback } from "../teaching/CloudStudentFeedback";
import { DocumentSnapshot } from "../documents/DocumentSnapshot";
import "../../styles/components/CloudReview.css";

export type CloudReviewProps = {
  token: string;
  assignment: Assignment;
  teaching?: boolean;
  onClose?: () => void;
  onUnauthorized?: (failure: ApiError) => void;
};

const outcomeLabels: Record<string, string> = {
  comment: "意见",
  disputed: "提出争议",
  resolved: "解决争议",
  approved: "认可",
  changes: "需修改",
};

function displayElement(document: ArgumentDocument, markId: string) {
  return displayNames(document).get(markId) ?? "标注对象";
}

function displayLabel(document: ArgumentDocument, label: string | null) {
  return label ? (document.notation.labels[label] ?? "已分类命题") : "待分类";
}

function textAtSafe(document: ArgumentDocument, span: [number, number]) {
  return textAt(document.source.text, span);
}

export function CloudReview({
  token,
  assignment,
  teaching,
  onClose,
  onUnauthorized,
}: CloudReviewProps) {
  const api = useMemo(() => workbenchApi(token), [token]);
  const id = assignment.id;

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [workflow, setWorkflow] = useState<ApiResult<"assignmentWorkflow">>();
  const [results, setResults] = useState<ApiResult<"compareSubmissions">>();
  const [source, setSource] = useState<ApiResult<"reviewSource">>();
  const [grading, setGrading] = useState<ApiResult<"gradeHistory">>();
  const [final, setFinal] = useState<ApiResult<"readFinal">>();
  const [ownVersion, setOwnVersion] =
    useState<ApiResult<"assignmentVersion">>();
  const [selected, setSelected] = useState("");
  const [comment, setComment] = useState("");

  const isCompare = Boolean(assignment.actions?.compare);
  const isTeachingCompare = Boolean(teaching && isCompare);

  const propsRef = useRef({ teaching, onClose, onUnauthorized });
  propsRef.current = { teaching, onClose, onUnauthorized };
  const busyRef = useRef(false);
  const aliveRef = useRef(false);
  const seqRef = useRef(0);
  const commentRef = useRef(comment);
  commentRef.current = comment;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const resultsRef = useRef(results);
  resultsRef.current = results;

  const isCurrent = useCallback(
    (seq: number) => aliveRef.current && seq === seqRef.current,
    [],
  );

  const handleError = useCallback((error: unknown) => {
    const callbacks = propsRef.current;
    if (error instanceof ApiError && error.status === 401) {
      callbacks.onUnauthorized?.(error);
      return;
    }
    if (error instanceof ApiError && [403, 404].includes(error.status)) {
      setResults(undefined);
      setWorkflow(undefined);
      setSource(undefined);
      setFinal(undefined);
      setOwnVersion(undefined);
      setGrading(undefined);
    }
    setMessage(
      error instanceof ApiError && error.status === 403
        ? "暂时无法查看。若你也负责标注这篇文书，请先独立提交。"
        : error instanceof Error
          ? error.message
          : "读取阶段信息失败",
    );
  }, []);

  const execute = useCallback(
    async (action: (seq: number) => Promise<void>) => {
      const seq = ++seqRef.current;
      busyRef.current = true;
      setBusy(true);
      setMessage("");
      try {
        await action(seq);
      } catch (error) {
        if (isCurrent(seq)) handleError(error);
      } finally {
        if (seq === seqRef.current) {
          busyRef.current = false;
          setBusy(false);
        }
      }
    },
    [handleError, isCurrent],
  );

  const run = useCallback(
    (action: (seq: number) => Promise<void>) => {
      if (busyRef.current) return;
      return execute(action);
    },
    [execute],
  );

  const readSource = useCallback(
    async (submission: string, seq: number) => {
      const current = propsRef.current;
      setGrading(undefined);
      setComment("");
      commentRef.current = "";
      const nextSource = await api.reviewSource(id, submission);
      if (!isCurrent(seq)) return;
      setSource(nextSource);
      const nextSelected = resultsRef.current?.rows.some(
        (row) => row.id === submission,
      )
        ? submission
        : "";
      setSelected(nextSelected);
      selectedRef.current = nextSelected;
      if (assignment.taskDocumentId && current.teaching) {
        const nextGrading = await api.gradeHistory(
          assignment.taskDocumentId,
          submission,
        );
        if (!isCurrent(seq)) return;
        setGrading(nextGrading);
      }
    },
    [api, id, assignment.taskDocumentId, isCurrent],
  );

  const autoRefresh = useCallback(() => {
    if (busyRef.current) return;
    return execute(async (seq) => {
      const current = propsRef.current;
      const compare = Boolean(assignment.actions?.compare);
      const teachingCompare = Boolean(current.teaching && compare);
      if (teachingCompare) {
        const nextResults = await api.comparison(id);
        if (!isCurrent(seq)) return;
        resultsRef.current = nextResults;
        setResults(nextResults);
        const keepId = nextResults.rows.some(
          (row) => row.id === selectedRef.current,
        )
          ? selectedRef.current
          : (nextResults.rows[0]?.id ?? "");
        if (!keepId) {
          setSelected("");
          selectedRef.current = "";
          setSource(undefined);
          return;
        }
        await readSource(keepId, seq);
      } else if (!compare) {
        const nextWorkflow = await api.workflow(id);
        if (!isCurrent(seq)) return;
        setWorkflow(nextWorkflow);
      }
    });
  }, [api, id, assignment.actions?.compare, execute, isCurrent, readSource]);

  useEffect(() => {
    aliveRef.current = true;
    setWorkflow(undefined);
    setResults(undefined);
    setSource(undefined);
    setGrading(undefined);
    setFinal(undefined);
    setOwnVersion(undefined);
    setSelected("");
    selectedRef.current = "";
    setComment("");
    commentRef.current = "";
    setMessage("");
    resultsRef.current = undefined;
    void execute(async (seq) => {
      if (isTeachingCompare) {
        const nextResults = await api.comparison(id);
        if (!isCurrent(seq)) return;
        resultsRef.current = nextResults;
        setResults(nextResults);
        const first = nextResults.rows[0];
        setSelected(first?.id ?? "");
        selectedRef.current = first?.id ?? "";
        if (first) await readSource(first.id, seq);
      } else if (!isCompare) {
        const nextWorkflow = await api.workflow(id);
        if (!isCurrent(seq)) return;
        setWorkflow(nextWorkflow);
      }
    });
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, [
    token,
    id,
    isCompare,
    isTeachingCompare,
    api,
    execute,
    isCurrent,
    readSource,
  ]);

  useEffect(() => {
    const maybeRefresh = () => {
      if (document.visibilityState !== "visible") return;
      if (busyRef.current) return;
      if (commentRef.current.trim()) return;
      void autoRefresh();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") maybeRefresh();
    };
    window.addEventListener("focus", maybeRefresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", maybeRefresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [autoRefresh]);

  const viewSource = (submission: string) =>
    run((seq) => readSource(submission, seq));

  const saveComment = () =>
    run(async (seq) => {
      const item = assignment.taskDocumentId;
      const submission = source?.id;
      if (
        !item ||
        !submission ||
        !comment.trim() ||
        selected !== submission
      )
        return;
      await api.grade(item, {
        submission,
        review: comment.trim(),
      });
      if (!isCurrent(seq)) return;
      const nextGrading = await api.gradeHistory(item, submission);
      if (!isCurrent(seq)) return;
      setGrading(nextGrading);
      setComment("");
      commentRef.current = "";
    });

  const viewFinal = () =>
    run(async (seq) => {
      setFinal(undefined);
      try {
        const nextFinal = await api.final(id);
        if (!isCurrent(seq)) return;
        setFinal(nextFinal);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          if (isCurrent(seq)) setMessage("当前没有可查看的定稿");
        } else {
          throw error;
        }
      }
    });

  const latestGrade = grading?.grades.at(-1);
  const sourceRow = results?.rows.find((row) => row.id === source?.id);

  return (
    <section className="review-page stage-page cloud-review">
      <div className="review-content stack">
        <header className="section-heading">
          <h2>
            {isTeachingCompare
              ? "作业批阅"
              : assignment.role === "annotator" && teaching
                ? "查看反馈与作答"
                : "阶段反馈与定稿"}
          </h2>
          <div className="compact-actions">
            <button
              type="button"
              className="quiet"
              disabled={busy}
              onClick={() => propsRef.current.onClose?.()}
            >
              {isTeachingCompare ? "返回作业" : "返回文书"}
            </button>
          </div>
        </header>
        {teaching && assignment.role === "annotator" && (
          <CloudStudentFeedback
            token={token}
            assignmentId={id}
            onUnauthorized={(failure) =>
              propsRef.current.onUnauthorized?.(failure)
            }
          />
        )}
        {workflow && (
          <>
            <p>{teaching ? "当前进度" : "当前阶段"}：{stageLabel(workflow.stage)}</p>
            {workflow.warnings.map((warning) => (
              <p key={warning} className="cloud-warning">
                {warning === "EARLY_ANNOTATIONS"
                  ? teaching
                    ? "已提前完成部分标注"
                    : "切分阶段已提前标注"
                  : warning === "BOUNDARIES_CHANGED"
                    ? teaching
                      ? "作答边界与统一要求不同"
                      : "草稿边界与统一起点不同"
                    : teaching
                      ? "请核对当前状态提醒"
                      : "请核对当前阶段提醒"}
              </p>
            ))}
            {workflow.feedback.map((item) => (
              <div key={item.id} className="inset">
                <p>{item.feedback}</p>
                <button
                  type="button"
                  className="quiet btn-sm"
                  disabled={busy}
                  onClick={() =>
                    run(async (seq) => {
                      const nextVersion = await api.assignmentVersion(
                        id,
                        item.version,
                      );
                      if (!isCurrent(seq)) return;
                      setOwnVersion(nextVersion);
                    })
                  }
                >
                  {teaching ? "查看反馈所指作答" : "查看反馈所指版本"}
                </button>
              </div>
            ))}
            {ownVersion && (
              <div className="inset">
                <strong>{teaching ? "我的作答" : "本人提交"}</strong>
                {ownVersion.annotations.map((mark) => (
                  <p key={mark.id}>
                    {displayElement(ownVersion, mark.id)} ·{" "}
                    {displayLabel(ownVersion, mark.label)} ·{" "}
                    {textAtSafe(ownVersion, mark.span)}
                  </p>
                ))}
              </div>
            )}
            {!teaching && (
              <button
                type="button"
                className="quiet"
                disabled={busy}
                onClick={() => void viewFinal()}
              >
                对照本人提交与定稿
              </button>
            )}
            {final && (
              <div className="inset">
                <p>定稿对比</p>
                {final.differences && (
                  <ul>
                    <li>
                      边界缺少{" "}
                      {final.differences.boundaries.missing.length} 处，额外{" "}
                      {final.differences.boundaries.extra.length} 处
                    </li>
                    <li>
                      标签差异 {final.differences.labels.different.length} 处
                    </li>
                    <li>
                      关系缺少{" "}
                      {final.differences.relations.missing.length} 处，额外{" "}
                      {final.differences.relations.extra.length} 处
                    </li>
                  </ul>
                )}
                {final.work && (
                  <details>
                    <summary>{teaching ? "我的作答标注" : "本人提交标注"}</summary>
                    {final.work.annotations.map((mark) => (
                      <p key={mark.id}>
                        {displayElement(final.work!, mark.id)} ·{" "}
                        {displayLabel(final.work!, mark.label)} ·{" "}
                        {textAtSafe(final.work!, mark.span)}
                      </p>
                    ))}
                  </details>
                )}
                <details>
                  <summary>{teaching ? "参考标注" : "定稿标注"}</summary>
                  {final.result.annotations.map((mark) => (
                    <p key={mark.id}>
                      {displayElement(final.result, mark.id)} ·{" "}
                      {displayLabel(final.result, mark.label)} ·{" "}
                      {textAtSafe(final.result, mark.span)}
                    </p>
                  ))}
                </details>
              </div>
            )}
          </>
        )}
        {isTeachingCompare && results && (
          <>
            {!results.rows.length ? (
              <p>还没有学生提交{stageLabel(results.stage)}结果。</p>
            ) : (
              <>
                <div className="compact-actions student-list">
                  {results.rows.map((row, index) => (
                    <button
                      key={row.id}
                      type="button"
                      className={
                        selected === row.id
                          ? "student-chip active"
                          : "student-chip"
                      }
                      aria-pressed={selected === row.id}
                      disabled={busy}
                      onClick={() => void viewSource(row.id)}
                    >
                      <UserName>
                        {row.display || "学生 " + (index + 1)}
                      </UserName>
                      的作业 · {row.body.annotations.length} 个命题
                    </button>
                  ))}
                </div>
                {source && (
                  <div className="stack">
                    <strong>
                      {sourceRow?.display ? (
                        <UserName>{sourceRow.display}</UserName>
                      ) : (
                        "学生作业"
                      )}
                      {" · "}
                      {source.body.annotations.length} 个命题 ·{" "}
                      {source.body.relations.length} 条关系
                    </strong>
                    {grading && grading.grades.length > 0 && latestGrade && (
                      <div className="stack inset grading-panel">
                        <strong>参考答案比对</strong>
                        <p>
                          {compactMetrics(latestGrade.report.differences)}
                        </p>
                        {latestGrade.report.review && (
                          <p>评语 · {latestGrade.report.review}</p>
                        )}
                        <label>
                          补充评语
                          <textarea
                            value={comment}
                            maxLength={4000}
                            rows={3}
                            onChange={(event) => setComment(event.target.value)}
                            onInput={(event) =>
                              setComment(event.currentTarget.value)
                            }
                          />
                        </label>
                        <button
                          type="button"
                          className="primary"
                          disabled={
                            busy || !comment.trim() || selected !== source.id
                          }
                          onClick={() => void saveComment()}
                        >
                          保存评语
                        </button>
                      </div>
                    )}
                    <DocumentSnapshot
                      key={source.id}
                      title={
                        teaching
                          ? "查看完整作答、命题和关系"
                          : "查看完整原文、命题和关系"
                      }
                      document={source.body}
                    />
                  </div>
                )}
              </>
            )}
            {results.notes.map((note) => (
              <details key={note.id} className="inset">
                <summary>{note.reason}</summary>
                <small className="muted">
                  {outcomeLabels[note.outcome] ?? note.outcome} ·{" "}
                  {note.current ? "当前" : "历史"}
                </small>
                {note.feedback && (
                  <p className="cloud-note-feedback">{note.feedback}</p>
                )}
              </details>
            ))}
          </>
        )}
        {message && (
          <p role="status" className="review-message">
            {message}
          </p>
        )}
      </div>
    </section>
  );
}

export default CloudReview;
