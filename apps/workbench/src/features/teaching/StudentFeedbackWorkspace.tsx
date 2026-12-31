import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { Icon, Select } from "@arg/ui";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import { describeDifferences } from "../../feedbackMetrics";
import type { Assignment } from "../../taskParticipation";
import { DocumentEditor } from "../documents/DocumentEditor";
import { buildTeachingDiffItems, hasTeachingTarget } from "./teachingDiff";
import { feedbackStateLabel, submissionStageLabel } from "./teachingLabels";
import { readPanelOpen, savePanelOpen } from "./teachingSession";
import "../../styles/components/TeachingReviewWorkspace.css";

type StudentFeedbackProps = {
  token: string;
  assignmentId: string;
  onBackToAssignment: (assignment: Assignment) => void;
  onGoTasks: () => void;
  onUnauthorized?: (failure: ApiError) => void;
};

type PanelTab = "feedback" | "diff";

const panelLabels: Record<PanelTab, string> = {
  feedback: "反馈",
  diff: "差异",
};

const liveVersion = "live";

function shortTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function StudentFeedbackWorkspace({
  token,
  assignmentId,
  onBackToAssignment,
  onGoTasks,
  onUnauthorized,
}: StudentFeedbackProps) {
  const api = useMemo(() => workbenchApi(token), [token]);
  const [loading, setLoading] = useState(true);
  const [assignmentData, setAssignmentData] = useState<{
    assignment: Assignment;
    document: ArgumentDocument;
  }>();
  const [policy, setPolicy] = useState<ApiResult<"readPolicy">>();
  const [submissions, setSubmissions] = useState<
    ApiResult<"assignmentHistory">["submissions"]
  >([]);
  const [selectedVersion, setSelectedVersion] = useState("");
  const [metaVersion, setMetaVersion] = useState(0);
  const [ready, setReady] = useState(false);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedback, setFeedback] = useState<ApiResult<"feedback">>();
  const [workDoc, setWorkDoc] = useState<ArgumentDocument>();
  const [feedbackError, setFeedbackError] = useState("");
  const [error, setError] = useState("");
  const [viewMode, setViewMode] = useState<"work" | "reference">("work");
  const [panelOpen, setPanelOpen] = useState(() => readPanelOpen(true));
  const [tab, setTab] = useState<PanelTab>("feedback");
  const [focusTarget, setFocusTarget] = useState<{
    id: string;
    token: number;
  } | null>(null);

  const aliveRef = useRef(true);
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const metaSeqRef = useRef(0);
  const feedbackSeqRef = useRef(0);
  const focusTokenRef = useRef(0);
  const selectedRef = useRef(selectedVersion);
  selectedRef.current = selectedVersion;
  const dataRef = useRef({ assignmentData, policy });
  dataRef.current = { assignmentData, policy };
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const backRef = useRef(onBackToAssignment);
  backRef.current = onBackToAssignment;
  const tasksRef = useRef(onGoTasks);
  tasksRef.current = onGoTasks;

  const loadMeta = useCallback(
    async (preserve: boolean) => {
      const seq = ++metaSeqRef.current;
      if (!aliveRef.current) return;
      setLoading(true);
      setError("");
      if (!preserve) {
        setAssignmentData(undefined);
        setPolicy(undefined);
        setSubmissions([]);
        setSelectedVersion("");
        setFeedback(undefined);
        setWorkDoc(undefined);
        setFeedbackError("");
        setFeedbackLoading(false);
        setViewMode("work");
        setFocusTarget(null);
        setReady(false);
      }
      try {
        const [workspaceData, nextPolicy, history] = await Promise.all([
          api.open(assignmentId),
          api.lessonPolicy(assignmentId),
          api.assignmentHistory(assignmentId),
        ]);
        if (seq !== metaSeqRef.current || !aliveRef.current) return;
        setAssignmentData(workspaceData);
        setPolicy(nextPolicy);
        setSubmissions(history.submissions);
        const mode = nextPolicy.policy.feedback;
        const released = nextPolicy.released;
        const submissionsVisible =
          mode === "live" ||
          mode === "submitted" ||
          (mode === "manual" && released);
        const values = [
          ...(mode === "live" ? [liveVersion] : []),
          ...(submissionsVisible
            ? history.submissions.map((entry) => entry.id)
            : []),
        ];
        const previous = preserve ? selectedRef.current : "";
        let next = values.includes(previous) ? previous : "";
        if (!next) {
          if (submissionsVisible && history.submissions.length)
            next = history.submissions.at(-1)!.id;
          else if (mode === "live") next = liveVersion;
        }
        setSelectedVersion(next);
        setReady(true);
        setMetaVersion((value) => value + 1);
      } catch (failure) {
        if (seq !== metaSeqRef.current || !aliveRef.current) return;
        if (failure instanceof ApiError && failure.status === 401) {
          unauthorizedRef.current?.(failure);
          return;
        }
        if (preserve) {
          setError(
            failure instanceof Error ? failure.message : "刷新反馈失败，请重试",
          );
        } else {
          setAssignmentData(undefined);
          setPolicy(undefined);
          setSubmissions([]);
          setReady(false);
          setError(
            failure instanceof ApiError && [403, 404].includes(failure.status)
              ? "暂时无法查看这次练习的反馈。"
              : failure instanceof Error
                ? failure.message
                : "读取练习反馈失败",
          );
        }
      } finally {
        if (seq === metaSeqRef.current && aliveRef.current) setLoading(false);
      }
    },
    [api, assignmentId],
  );

  useEffect(() => {
    aliveRef.current = true;
    void loadMeta(false);
    return () => {
      aliveRef.current = false;
      metaSeqRef.current += 1;
      feedbackSeqRef.current += 1;
    };
  }, [loadMeta]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      if (loadingRef.current) return;
      void loadMeta(true);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadMeta]);

  useEffect(() => {
    if (!ready) return;
    const seq = ++feedbackSeqRef.current;
    setFocusTarget(null);
    setViewMode("work");
    setFeedbackError("");
    if (!selectedVersion) {
      setFeedback(undefined);
      setWorkDoc(dataRef.current.assignmentData?.document);
      setFeedbackLoading(false);
      return;
    }
    setFeedbackLoading(true);
    setFeedback(undefined);
    setWorkDoc(
      selectedVersion === liveVersion
        ? dataRef.current.assignmentData?.document
        : undefined,
    );
    void (async () => {
      try {
        const result = await api.lessonFeedback(
          assignmentId,
          selectedVersion === liveVersion
            ? {}
            : { submission: selectedVersion },
        );
        if (seq !== feedbackSeqRef.current || !aliveRef.current) return;
        const version = await api.assignmentVersion(
          assignmentId,
          result.report.workVersion,
        );
        if (seq !== feedbackSeqRef.current || !aliveRef.current) return;
        if (version.versionId !== result.report.workVersion)
          throw new Error("取得的作答版本与评价不一致，请刷新后再试。");
        setFeedback(result);
        setWorkDoc(version);
      } catch (failure) {
        if (seq !== feedbackSeqRef.current || !aliveRef.current) return;
        if (failure instanceof ApiError && failure.status === 401) {
          unauthorizedRef.current?.(failure);
          return;
        }
        setWorkDoc(undefined);
        setFeedbackError(
          failure instanceof ApiError && [403, 404].includes(failure.status)
            ? "反馈暂不可查看或尚未发布，请刷新后重试。"
            : failure instanceof Error
              ? failure.message
              : "读取反馈失败，请刷新后重试。",
        );
      } finally {
        if (seq === feedbackSeqRef.current && aliveRef.current)
          setFeedbackLoading(false);
      }
    })();
    return () => {
      feedbackSeqRef.current += 1;
    };
  }, [api, assignmentId, ready, selectedVersion, metaVersion]);

  const versionOptions = useMemo(() => {
    const options: { value: string; label: string }[] = [];
    if (!policy) return options;
    const mode = policy.policy.feedback;
    if (mode === "live")
      options.push({ value: liveVersion, label: "当前保存的作答" });
    const visible =
      mode === "live" ||
      mode === "submitted" ||
      (mode === "manual" && policy.released);
    if (visible) {
      submissions.forEach((entry, index) => {
        const time = shortTime(entry.created);
        options.push({
          value: entry.id,
          label: `第 ${index + 1} 次提交 · ${submissionStageLabel(entry.stage)}${time ? ` · ${time}` : ""}`,
        });
      });
    }
    return options;
  }, [policy, submissions]);

  const referenceDoc = useMemo(() => {
    if (!feedback) return undefined;
    const report = feedback.report;
    const snapshot = report.reference;
    if (snapshot && snapshot.versionId === report.answerVersion)
      return snapshot;
    return feedback.answer;
  }, [feedback]);

  const report = feedback?.report;
  const described = describeDifferences(report?.differences);
  const diffs = useMemo(
    () => buildTeachingDiffItems(report, workDoc, referenceDoc),
    [report, workDoc, referenceDoc],
  );

  const showMetaLoading = useDelayedFlag(loading && !assignmentData, 280);
  const showFeedbackLoading = useDelayedFlag(feedbackLoading && !feedback, 280);

  const togglePanel = useCallback(() => {
    setPanelOpen((open) => {
      const next = !open;
      savePanelOpen(next);
      return next;
    });
  }, []);

  function selectTab(next: PanelTab) {
    setTab(next);
    if (!panelOpen) {
      setPanelOpen(true);
      savePanelOpen(true);
    }
  }

  function locate(
    side: "work" | "reference",
    id: string,
    document: ArgumentDocument | undefined,
  ) {
    if (!hasTeachingTarget(document, id)) return;
    setViewMode(side);
    setFocusTarget({ id, token: ++focusTokenRef.current });
  }

  function goBack() {
    const current = assignmentData?.assignment;
    if (current) backRef.current(current);
    else tasksRef.current();
  }

  const documentTitle =
    typeof assignmentData?.document.metadata?.title === "string" &&
    assignmentData.document.metadata.title.trim()
      ? assignmentData.document.metadata.title.trim()
      : assignmentData?.assignment.title;
  const mode = policy?.policy.feedback;
  const released = Boolean(policy?.released);
  const submissionsVisible =
    mode === "live" || mode === "submitted" || (mode === "manual" && released);
  const statusReason = !policy
    ? "正在读取反馈状态…"
    : mode === "manual" && !released
      ? "教师尚未发布反馈。"
      : !submissionsVisible
        ? "暂无可查看的反馈。"
        : submissions.length === 0 && mode !== "live"
          ? "提交作答后可以查看反馈。"
          : feedback
            ? `当前反馈：${feedbackStateLabel(mode, released)}`
            : "暂无可查看的反馈。";
  const canContinue = Boolean(
    assignmentData &&
    !assignmentData.assignment.closed &&
    assignmentData.assignment.actions?.submit,
  );
  const selectedSubmission =
    selectedVersion && selectedVersion !== liveVersion
      ? submissions.find((entry) => entry.id === selectedVersion)
      : undefined;
  const selectedSubmissionNumber = selectedSubmission
    ? submissions.indexOf(selectedSubmission) + 1
    : 0;
  const headerMeta = [
    policy ? feedbackStateLabel(policy.policy.feedback, policy.released) : "",
    selectedSubmission
      ? `第 ${selectedSubmissionNumber} 次提交`
      : selectedVersion === liveVersion
        ? "当前保存的作答"
        : "",
    selectedSubmission ? shortTime(selectedSubmission.created) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section
      className="teaching-review-workspace student-feedback-workspace"
      aria-label="学生反馈工作区"
    >
      <header className="teaching-review-head">
        <button type="button" className="quiet btn-sm" onClick={goBack}>
          <Icon name="arrow-left" size={14} />
          {assignmentData ? "返回我的作答" : "返回我的任务"}
        </button>
        <div className="teaching-review-title">
          <strong>{documentTitle ?? "教学反馈"}</strong>
          {headerMeta ? <small className="muted">{headerMeta}</small> : null}
        </div>
        {versionOptions.length > 1 ? (
          <label className="compact-field student-version-select">
            提交版本
            <Select
              value={selectedVersion}
              aria-label="提交版本"
              onChange={(changeEvent) => {
                const next = changeEvent.target.value;
                setSelectedVersion(next);
                setFeedback(undefined);
                setFeedbackError("");
                setViewMode("work");
                setFocusTarget(null);
                setWorkDoc(
                  next === liveVersion ? assignmentData?.document : undefined,
                );
              }}
            >
              {versionOptions.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </label>
        ) : null}
      </header>

      <div className="teaching-review-toolbar">
        <div className="segmented" role="tablist" aria-label="反馈文档切换">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "work"}
            className={viewMode === "work" ? "active" : undefined}
            onClick={() => setViewMode("work")}
          >
            我的作答
          </button>
          {referenceDoc ? (
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "reference"}
              className={viewMode === "reference" ? "active" : undefined}
              onClick={() => setViewMode("reference")}
            >
              参考答案
            </button>
          ) : null}
        </div>
      </div>
      <div
        className={
          panelOpen ? "teaching-review-body panel-open" : "teaching-review-body"
        }
      >
        <div className="teaching-review-main">
          <div className="teaching-review-document">
            {loading && !assignmentData ? (
              showMetaLoading ? (
                <p className="empty-message">正在读取练习反馈…</p>
              ) : null
            ) : error && !assignmentData ? (
              <div className="empty-message">
                <p className="form-error" role="status">
                  {error}
                </p>
                <button
                  type="button"
                  className="quiet btn-sm"
                  onClick={() => void loadMeta(false)}
                >
                  重试
                </button>
              </div>
            ) : feedbackLoading ? (
              showFeedbackLoading ? (
                <p className="empty-message">正在读取反馈…</p>
              ) : null
            ) : viewMode === "reference" && referenceDoc ? (
              <DocumentEditor
                key={`${assignmentId}:reference:${referenceDoc.versionId}`}
                doc={referenceDoc}
                title={`${documentTitle ?? "练习"} · 参考答案`}
                locked
                readonly
                readonlyHint="参考答案只读"
                disableExport
                docKey={`${assignmentId}:reference`}
                focusTarget={focusTarget}
                onEdit={() => undefined}
                onNotice={() => undefined}
                onUndoNotice={() => undefined}
                onEditing={() => undefined}
              />
            ) : workDoc ? (
              <DocumentEditor
                key={`${assignmentId}:work:${workDoc.versionId}`}
                doc={workDoc}
                title={feedback ? "我的作答" : "我的当前作答"}
                locked
                readonly
                readonlyHint="查看反馈时不会修改你的作答"
                disableExport
                docKey={`${assignmentId}:work`}
                focusTarget={focusTarget}
                onEdit={() => undefined}
                onNotice={() => undefined}
                onUndoNotice={() => undefined}
                onEditing={() => undefined}
              />
            ) : (
              <div className="empty-message">
                {feedbackError ? (
                  <>
                    <p className="form-error" role="status">
                      {feedbackError}
                    </p>
                    <button
                      type="button"
                      className="quiet btn-sm"
                      onClick={() => void loadMeta(true)}
                    >
                      重试
                    </button>
                  </>
                ) : (
                  <p>暂无可展示的作答。</p>
                )}
              </div>
            )}
          </div>
        </div>

        {panelOpen ? (
          <aside className="teaching-review-panel" aria-label="反馈面板">
            <div className="teaching-panel-head">
              <div
                className="teaching-panel-tabs"
                role="tablist"
                aria-label="反馈功能"
              >
                {(Object.keys(panelLabels) as PanelTab[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={tab === key}
                    className={tab === key ? "chosen" : undefined}
                    onClick={() => selectTab(key)}
                  >
                    {panelLabels[key]}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="quiet btn-sm teaching-panel-collapse"
                aria-expanded="true"
                aria-label="收起反馈面板"
                title="收起反馈面板"
                onClick={togglePanel}
              >
                <Icon name="chevron-right" size={14} />
                收起
              </button>
            </div>
            {error ? (
              <p className="form-error" role="status">
                {error}
              </p>
            ) : null}
            {tab === "feedback" ? (
              <div className="stack teaching-panel-section student-feedback-panel">
                {report?.review ? (
                  <div
                    className="teacher-comment"
                    role="note"
                    aria-label="教师评语"
                  >
                    <h3>教师评语</h3>
                    <p>{report.review}</p>
                    <small className="muted">适用于本次提交整体</small>
                  </div>
                ) : feedback ? (
                  <p className="muted small">教师尚未为本次提交添加评语。</p>
                ) : null}
                <div className="student-feedback-status">
                  <strong>反馈与作答状态</strong>
                  <span>{statusReason}</span>
                  {assignmentData ? (
                    <span>
                      {assignmentData.assignment.closed
                        ? "本次练习已截止提交"
                        : canContinue
                          ? "仍可继续作答"
                          : "当前不可继续作答"}
                    </span>
                  ) : null}
                </div>
                {feedback && report ? (
                  <>
                    <strong>分项匹配率</strong>
                    {described?.comparable ? (
                      <ul className="student-feedback-metrics">
                        {described.boundaries ? (
                          <li>
                            命题边界 {described.boundaries.rateText}
                            <small>{described.boundaries.detail}</small>
                          </li>
                        ) : null}
                        {described.labels ? (
                          <li>
                            标签 {described.labels.rateText}
                            <small>{described.labels.detail}</small>
                          </li>
                        ) : null}
                        {described.relations ? (
                          <li>
                            关系 {described.relations.rateText}
                            <small>{described.relations.detail}</small>
                          </li>
                        ) : null}
                      </ul>
                    ) : (
                      <p className="muted small">暂无可比项</p>
                    )}
                    <p className="muted small">
                      点击差异可定位到对应原文、命题或关系。
                    </p>
                    {described?.assumptions.length ? (
                      <details className="muted small">
                        <summary>统计口径</summary>
                        {described.assumptions.map((line) => (
                          <p key={line}>{line}</p>
                        ))}
                      </details>
                    ) : null}
                  </>
                ) : (
                  <p className="muted small">
                    {feedbackLoading
                      ? showFeedbackLoading
                        ? "正在读取反馈…"
                        : ""
                      : statusReason}
                  </p>
                )}
                <div className="student-feedback-actions">
                  {canContinue && assignmentData ? (
                    <button
                      type="button"
                      className="primary btn-sm"
                      onClick={() =>
                        onBackToAssignment(assignmentData.assignment)
                      }
                    >
                      继续作答
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="quiet btn-sm"
                    onClick={onGoTasks}
                  >
                    我的任务
                  </button>
                </div>
              </div>
            ) : (
              <div className="stack teaching-panel-section">
                {!feedback || !report ? (
                  <p className="muted small">暂无可查看的差异。</p>
                ) : (
                  <>
                    <div className="diff-summary">
                      <span>
                        命题边界 {described?.boundaries?.rateText ?? "—"}
                      </span>
                      <span>标签 {described?.labels?.rateText ?? "—"}</span>
                      <span>关系 {described?.relations?.rateText ?? "—"}</span>
                    </div>
                    {!diffs.length ? (
                      <p className="muted small">
                        与参考答案一致，未发现差异。
                      </p>
                    ) : (
                      diffs.map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          className="diff-item"
                          onClick={() =>
                            locate(item.side, item.id, item.document)
                          }
                        >
                          <small className="muted">{item.group}</small>
                          <span>{item.text}</span>
                        </button>
                      ))
                    )}
                  </>
                )}
              </div>
            )}
          </aside>
        ) : (
          <button
            type="button"
            className="teaching-panel-rail"
            aria-expanded="false"
            aria-label={`展开${panelLabels[tab]}面板`}
            onClick={togglePanel}
          >
            <Icon name="chevron-left" size={14} />
            展开{panelLabels[tab]}
          </button>
        )}
      </div>
    </section>
  );
}

export default StudentFeedbackWorkspace;
