import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { Icon, Select, UserName } from "@arg/ui";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import { compactMetrics, describeDifferences } from "../../feedbackMetrics";
import {
  cloudReplay,
  replayDocumentAt,
  type Replay,
} from "../../teachingReplay";
import { DocumentEditor } from "../documents/DocumentEditor";
import { GradeDetails } from "./GradeDetails";
import { ReplayPanel } from "./ReplayPanel";
import type { NewTaskPreset } from "./CloudTeaching";
import type { LearningRow } from "./learningModel";
import {
  buildReviewPeers,
  findPeerBySubmission,
  normalizeScope,
  peerEntriesForStudent,
  type TeachingPeer,
} from "./teachingPeers";
import { buildTeachingDiffItems, hasTeachingTarget } from "./teachingDiff";
import {
  readLearningView,
  readPanelOpen,
  savePanelOpen,
} from "./teachingSession";
import { feedbackStateLabel } from "./teachingLabels";
import "../../styles/components/TeachingReviewWorkspace.css";

export type TeachingReviewTarget = {
  itemId: string;
  submission: string;
};

type WorkspaceProps = {
  token: string;
  taskId: string;
  taskTitle?: string;
  itemId: string;
  submission: string;
  onNavigate: (target: TeachingReviewTarget) => void;
  onClose: () => void;
  onNewTask?: (preset: NewTaskPreset) => void;
  onChanged?: () => void;
  onUnauthorized?: (failure: ApiError) => void;
};

type PanelTab = "grade" | "diff" | "replay" | "history";

const panelTabLabels: Record<PanelTab, string> = {
  grade: "批阅",
  diff: "差异",
  replay: "回放",
  history: "历史",
};

function rowKeyOf(itemId: string, submission: string) {
  return `${itemId}:${submission}`;
}

// Route-level wrapper: keeps learning metadata and navigation order across
// student switches, while every submission gets a fresh read-only session.
export function TeachingReviewWorkspace(props: WorkspaceProps) {
  return <TeacherSession key={props.token} {...props} />;
}

function TeacherSession(props: WorkspaceProps) {
  // This map lives only for the current signed-in review session.
  const [drafts] = useState(() => new Map<string, string>());
  const {
    token,
    taskId,
    taskTitle = "",
    itemId,
    submission,
    onNavigate,
    onClose,
    onNewTask,
    onChanged,
    onUnauthorized,
  } = props;
  const api = useMemo(() => workbenchApi(token), [token]);
  const [rows, setRows] = useState<LearningRow[]>([]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [viewState] = useState(() => readLearningView(taskId));
  const [panelOpen, setPanelOpen] = useState(() =>
    readPanelOpen(
      typeof window === "undefined" ? true : window.innerWidth >= 1500,
    ),
  );
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const aliveRef = useRef(true);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const metaSeqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    const seq = ++metaSeqRef.current;
    setRows([]);
    setNames(new Map());
    void Promise.all([
      api.learning(taskId, {}).catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.status === 401)
          throw failure;
        return [] as LearningRow[];
      }),
      api.participants(taskId).catch(() => [] as ApiResult<"participants">),
    ])
      .then(([nextRows, people]) => {
        if (seq !== metaSeqRef.current || !aliveRef.current) return;
        setRows(nextRows);
        const map = new Map<string, string>();
        for (const person of people)
          if (person.display) map.set(person.actor, person.display);
        setNames(map);
      })
      .catch((failure: unknown) => {
        if (seq !== metaSeqRef.current || !aliveRef.current) return;
        if (failure instanceof ApiError && failure.status === 401)
          unauthorizedRef.current?.(failure);
      });
    return () => {
      metaSeqRef.current += 1;
    };
  }, [api, taskId]);

  const scope = useMemo(
    () => normalizeScope(rows, viewState.scopeItem),
    [rows, viewState.scopeItem],
  );
  const peers = useMemo(
    () =>
      rows.length
        ? buildReviewPeers(
            rows,
            scope,
            names,
            viewState.query ?? "",
            viewState.statusFilter ?? "all",
          )
        : [],
    [rows, scope, names, viewState.query, viewState.statusFilter],
  );
  const allPeers = useMemo(
    () => (rows.length ? buildReviewPeers(rows, scope, names, "", "all") : []),
    [rows, scope, names],
  );
  const currentPeer = useMemo(
    () => findPeerBySubmission(rows, itemId, submission, names),
    [rows, itemId, submission, names],
  );
  const actor = currentPeer?.actor ?? "";
  const navPeers = useMemo(() => {
    if (!actor) return peers;
    return peers.some((peer) => peer.actor === actor) ? peers : allPeers;
  }, [peers, allPeers, actor]);
  const index = actor ? navPeers.findIndex((peer) => peer.actor === actor) : -1;
  const previousPeer = index > 0 ? navPeers[index - 1] : undefined;
  const nextPeer =
    index >= 0 && index < navPeers.length - 1 ? navPeers[index + 1] : undefined;
  const exercises = useMemo(
    () => (actor ? peerEntriesForStudent(rows, actor, names) : []),
    [rows, actor, names],
  );

  const togglePanel = useCallback(() => {
    setPanelOpen((open) => {
      const next = !open;
      savePanelOpen(next);
      return next;
    });
  }, []);
  const openPanel = useCallback(() => {
    setPanelOpen((open) => {
      if (!open) savePanelOpen(true);
      return true;
    });
  }, []);

  const onPending = useCallback((key: string, value: boolean) => {
    setPendingKeys((current) => {
      const next = new Set(current);
      if (value) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const key = rowKeyOf(itemId, submission);
  const navigateToPeer = (peer: TeachingPeer | undefined) => {
    if (!peer) return;
    onNavigate({ itemId: peer.itemId, submission: peer.submission });
  };

  return (
    <TeachingReviewSession
      drafts={drafts}
      key={key}
      token={token}
      taskTitle={taskTitle}
      itemId={itemId}
      submission={submission}
      peer={currentPeer}
      exercises={exercises}
      previousPeer={previousPeer}
      nextPeer={nextPeer}
      onNavigate={onNavigate}
      onPrevious={() => navigateToPeer(previousPeer)}
      onNext={() => navigateToPeer(nextPeer)}
      onClose={onClose}
      onNewTask={onNewTask}
      onChanged={onChanged}
      onUnauthorized={onUnauthorized}
      panelOpen={panelOpen}
      onOpenPanel={openPanel}
      onTogglePanel={togglePanel}
      pending={pendingKeys.has(key)}
      onPending={(value) => onPending(key, value)}
    />
  );
}

type SessionProps = {
  drafts: Map<string, string>;
  token: string;
  taskTitle: string;
  itemId: string;
  submission: string;
  peer: TeachingPeer | null;
  exercises: TeachingPeer[];
  previousPeer?: TeachingPeer;
  nextPeer?: TeachingPeer;
  onNavigate: (target: TeachingReviewTarget) => void;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
  onNewTask?: (preset: NewTaskPreset) => void;
  onChanged?: () => void;
  onUnauthorized?: (failure: ApiError) => void;
  panelOpen: boolean;
  onOpenPanel: () => void;
  onTogglePanel: () => void;
  pending: boolean;
  onPending: (value: boolean) => void;
};

function TeachingReviewSession({
  drafts,
  token,
  taskTitle,
  itemId,
  submission,
  peer,
  exercises,
  previousPeer,
  nextPeer,
  onNavigate,
  onPrevious,
  onNext,
  onClose,
  onNewTask,
  onChanged,
  onUnauthorized,
  panelOpen,
  onOpenPanel,
  onTogglePanel,
  pending,
  onPending,
}: SessionProps) {
  const api = useMemo(() => workbenchApi(token), [token]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [submissionData, setSubmissionData] = useState<
    ApiResult<"teachingSubmission"> | undefined
  >();
  const [history, setHistory] = useState<
    ApiResult<"gradeHistory"> | undefined
  >();
  const [policy, setPolicy] = useState<
    ApiResult<"readItemPolicy"> | undefined
  >();
  const [viewMode, setViewMode] = useState<"work" | "reference">("work");
  const [tab, setTab] = useState<PanelTab>("grade");
  const [comment, setComment] = useState(() => drafts.get(submission) ?? "");
  const [focusTarget, setFocusTarget] = useState<{
    id: string;
    token: number;
  } | null>(null);
  const [replayAttempt, setReplayAttempt] = useState(0);
  const [replay, setReplay] = useState<Replay | null>(null);
  const [replayLoading, setReplayLoading] = useState(false);
  const [replayIndex, setReplayIndex] = useState(0);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState(1);
  const [replaySkip, setReplaySkip] = useState(true);
  const [replayModeKey, setReplayModeKey] = useState("");
  const [replayFocus, setReplayFocus] = useState<{
    id: string;
    token: number;
  } | null>(null);
  const seqRef = useRef(0);
  const aliveRef = useRef(true);
  const focusTokenRef = useRef(0);
  const currentRef = useRef({ itemId, submission });
  currentRef.current = { itemId, submission };
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const rowKey = rowKeyOf(itemId, submission);
  const replaying = tab === "replay" && replayModeKey === rowKey;
  const showLoading = useDelayedFlag(loading && !submissionData, 280);
  const showReplayLoading = useDelayedFlag(replayLoading && !replay, 280);

  const handleFailure = useCallback(
    (failure: unknown, current: () => boolean) => {
      if (!current()) return;
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current?.(failure);
        return;
      }
      setError(
        failure instanceof ApiError && failure.status === 403
          ? "暂时无法查看该学生提交，可能缺少权限或存在独立提交限制。"
          : failure instanceof Error
            ? failure.message
            : "读取批阅数据失败",
      );
    },
    [],
  );

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    const current = () => seq === seqRef.current && aliveRef.current;
    setLoading(true);
    setError("");
    setMessage("");
    setSubmissionData(undefined);
    setHistory(undefined);
    setPolicy(undefined);
    setReplay(null);
    setReplayIndex(0);
    setReplayPlaying(false);
    setReplaySpeed(1);
    setReplaySkip(true);
    setReplayFocus(null);
    setReplayModeKey("");
    setViewMode("work");
    setTab("grade");
    setFocusTarget(null);
    setComment(drafts.get(submission) ?? "");
    try {
      const [nextSubmission, nextHistory, nextPolicy] = await Promise.all([
        api.teachingSubmission(itemId, submission),
        api.gradeHistory(itemId, submission),
        api.itemPolicy(itemId).catch(() => undefined),
      ]);
      if (!current()) return;
      setSubmissionData(nextSubmission);
      setHistory(nextHistory);
      if (nextPolicy !== undefined) setPolicy(nextPolicy);
    } catch (failure) {
      handleFailure(failure, current);
    } finally {
      if (current()) setLoading(false);
    }
  }, [api, drafts, handleFailure, itemId, submission]);

  useEffect(() => {
    aliveRef.current = true;
    void load();
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, [load]);

  const workDoc = history?.work ?? submissionData?.body;
  const referenceDoc = history?.answer;
  const latestGrade = history?.grades.at(-1);
  const report = latestGrade?.report;
  const actor = submissionData?.actor ?? peer?.actor ?? "";
  const name = peer?.name ?? actor;
  const itemTitle = peer?.itemTitle ?? "练习";
  const copy = submissionData?.copy ?? peer?.copy ?? "";
  const selectedExercise = exercises.some(
    (entry) => entry.submission === submission,
  )
    ? submission
    : "";

  async function refreshHistory(target: {
    itemId: string;
    submission: string;
  }) {
    const next = await api.gradeHistory(target.itemId, target.submission);
    const current = currentRef.current;
    if (
      aliveRef.current &&
      current.itemId === target.itemId &&
      current.submission === target.submission
    )
      setHistory(next);
    return next;
  }

  async function runGrade(action: "regrade" | "comment" | "release") {
    if (pending) return;
    const target = { itemId, submission };
    const draft = comment.trim();
    if (action === "comment" && (!draft || !history?.grades.length)) return;
    const stillCurrent = () =>
      aliveRef.current &&
      currentRef.current.itemId === target.itemId &&
      currentRef.current.submission === target.submission;
    onPending(true);
    if (aliveRef.current) {
      setMessage("");
      setError("");
    }
    try {
      if (action === "release") {
        const result = await api.releaseLesson(target.itemId);
        changedRef.current?.();
        if (stillCurrent()) {
          if (result.released && policy)
            setPolicy({ ...policy, released: true });
          setMessage("已发布本练习反馈");
        }
      } else {
        await api.grade(target.itemId, {
          submission: target.submission,
          ...(action === "comment" ? { review: draft } : {}),
        });
        if (action === "comment") drafts.delete(target.submission);
        changedRef.current?.();
        if (!stillCurrent()) return;
        if (action === "comment") setComment("");
        let latestId: string | undefined;
        try {
          const next = await refreshHistory(target);
          latestId = next.grades.at(-1)?.id;
        } catch {
          /* The write succeeded; history will refresh on the next open. */
        }
        if (!stillCurrent()) return;
        setMessage(
          action === "comment"
            ? "已保存教师评语"
            : `已重新批改${latestId ? "" : "（等待评价记录）"}`,
        );
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current?.(failure);
        return;
      }
      if (!stillCurrent()) return;
      if (failure instanceof ApiError && failure.status === 409) {
        await refreshHistory(target).catch(() => undefined);
        if (stillCurrent())
          setError("评价记录已发生变化，已刷新为最新状态，请核对后再操作。");
      } else {
        setError(
          failure instanceof Error ? failure.message : "批阅操作未能完成",
        );
      }
    } finally {
      onPending(false);
    }
  }

  useEffect(() => {
    if (!replaying || !copy) {
      if (!replaying) {
        setReplayPlaying(false);
        setReplayIndex(0);
        setReplayFocus(null);
      }
      return;
    }
    let cancelled = false;
    setReplayLoading(true);
    setReplay(null);
    setReplayIndex(0);
    setReplayPlaying(false);
    setReplayFocus(null);
    setError("");
    void api
      .lessonReplay(itemId, copy)
      .then((data) => {
        if (cancelled || !aliveRef.current) return;
        setReplay(cloudReplay(data));
      })
      .catch((failure: unknown) => {
        if (cancelled || !aliveRef.current) return;
        if (failure instanceof ApiError && failure.status === 401)
          unauthorizedRef.current?.(failure);
        else
          setError(
            failure instanceof Error ? failure.message : "读取过程回放失败",
          );
      })
      .finally(() => {
        if (!cancelled && aliveRef.current) setReplayLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, copy, itemId, replaying, replayAttempt]);

  const replayEvent = replay?.events[replayIndex];
  const replayDoc = replayDocumentAt(replay, replayIndex, undefined);

  useEffect(() => {
    if (!replaying || !replayEvent?.document) {
      setReplayFocus(null);
      return;
    }
    const first = replayEvent.changedIds.find((id) =>
      hasTeachingTarget(replayEvent.document, id),
    );
    setReplayFocus(
      first ? { id: first, token: ++focusTokenRef.current } : null,
    );
  }, [replaying, replayEvent]);

  function exitReplay() {
    setReplayPlaying(false);
    setReplayIndex(0);
    setReplayFocus(null);
    setReplayModeKey("");
    setTab("grade");
  }

  function locateReplay(id: string, document?: ArgumentDocument) {
    if (!hasTeachingTarget(document, id)) return;
    setReplayFocus({ id, token: ++focusTokenRef.current });
  }

  function updateComment(value: string) {
    setComment(value);
    if (value.trim()) drafts.set(submission, value);
    else drafts.delete(submission);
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

  function selectTab(next: PanelTab) {
    setTab(next);
    if (next === "replay") setReplayModeKey(rowKey);
    else setReplayModeKey("");
    if (!panelOpen) onOpenPanel();
  }

  const described = describeDifferences(report?.differences);
  const diffs = useMemo(
    () => buildTeachingDiffItems(report, workDoc, referenceDoc),
    [report, workDoc, referenceDoc],
  );

  return (
    <section className="teaching-review-workspace" aria-label="教师批阅工作区">
      <header className="teaching-review-head">
        <button type="button" className="quiet btn-sm" onClick={onClose}>
          <Icon name="arrow-left" size={14} />
          返回学情
        </button>
        <div className="teaching-review-title">
          <strong>
            <UserName>{name}</UserName> · {itemTitle}
          </strong>
          <small className="muted">
            {taskTitle ? `${taskTitle} · ` : ""}学生提交版本
            {submissionData?.created
              ? ` · ${new Date(submissionData.created).toLocaleString()}`
              : ""}
            {policy
              ? ` · ${feedbackStateLabel(
                  policy.policy.feedback,
                  policy.released,
                )}`
              : ""}
          </small>
        </div>
        {exercises.length > 1 ? (
          <label className="compact-field teaching-exercise-select">
            当前练习
            <Select
              value={selectedExercise}
              aria-label="当前练习"
              onChange={(changeEvent) => {
                const target = exercises.find(
                  (entry) => entry.submission === changeEvent.target.value,
                );
                if (target)
                  onNavigate({
                    itemId: target.itemId,
                    submission: target.submission,
                  });
              }}
            >
              {selectedExercise ? null : <option value="">{itemTitle}</option>}
              {exercises.map((entry) => (
                <option key={entry.submission} value={entry.submission}>
                  {entry.itemTitle}
                </option>
              ))}
            </Select>
          </label>
        ) : null}
        <div className="teaching-review-nav">
          <button
            type="button"
            className="quiet btn-sm"
            disabled={!previousPeer}
            onClick={onPrevious}
          >
            <Icon name="chevron-left" size={14} />
            上一位
          </button>
          <button
            type="button"
            className="quiet btn-sm"
            disabled={!nextPeer}
            onClick={onNext}
          >
            下一位
            <Icon name="chevron-right" size={14} />
          </button>
        </div>
      </header>

      <div className="teaching-review-toolbar">
        {replaying ? (
          <div className="replay-toolbar" role="status">
            <span className="replay-badge">回放中</span>
            <span className="replay-toolbar-copy">
              {replayEvent
                ? `${replayIndex + 1}/${replay?.events.length ?? 0} · ${replayEvent.description}`
                : replayLoading
                  ? "正在读取版本回放…"
                  : "版本回放"}
            </span>
            <button type="button" className="quiet btn-sm" onClick={exitReplay}>
              退出回放
            </button>
          </div>
        ) : (
          <>
            <div className="segmented" role="tablist" aria-label="批阅文档切换">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "work"}
                className={viewMode === "work" ? "active" : undefined}
                onClick={() => setViewMode("work")}
              >
                学生作答
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "reference"}
                className={viewMode === "reference" ? "active" : undefined}
                onClick={() => setViewMode("reference")}
              >
                参考答案
              </button>
            </div>
            <span className="muted small teaching-review-hint">
              {viewMode === "work"
                ? "只读查看学生原始提交，批阅不会修改学生作答"
                : "当前练习的参考版本"}
            </span>
          </>
        )}
        <div className="teaching-panel-controls">
          <div
            className="teaching-panel-tabs"
            role="tablist"
            aria-label="批阅功能"
          >
            {(Object.keys(panelTabLabels) as PanelTab[]).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={panelOpen && tab === key}
                className={panelOpen && tab === key ? "chosen" : undefined}
                onClick={() => selectTab(key)}
              >
                {panelTabLabels[key]}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="quiet btn-sm teaching-panel-toggle"
            aria-expanded={panelOpen}
            onClick={onTogglePanel}
          >
            {panelOpen ? "收起面板" : "展开面板"}
          </button>
        </div>
      </div>
      <div
        className={
          panelOpen ? "teaching-review-body panel-open" : "teaching-review-body"
        }
      >
        <div className="teaching-review-main">
          <div className="teaching-review-document">
            {replaying ? (
              replayLoading ? (
                showReplayLoading ? (
                  <p className="empty-message">正在读取版本回放…</p>
                ) : null
              ) : error && !replay ? (
                <p className="form-error" role="status">
                  {error}
                </p>
              ) : replay && !replay.events.length ? (
                <div className="empty-message replay-empty">
                  此练习尚无可播放的版本记录。
                </div>
              ) : replayDoc ? (
                <DocumentEditor
                  key={`${submission}:replay:${replayDoc.versionId}`}
                  doc={replayDoc}
                  title={`${name} · ${itemTitle} · 版本回放`}
                  locked
                  readonly
                  readonlyHint="版本回放只读展示历史版本，不会修改学生原始提交"
                  disableExport
                  docKey={`${submission}:replay`}
                  focusTarget={replayFocus}
                  onEdit={() => undefined}
                  onNotice={() => undefined}
                  onUndoNotice={() => undefined}
                  onEditing={() => undefined}
                />
              ) : (
                <p className="empty-message">
                  当前回放事件没有可恢复的历史版本。
                </p>
              )
            ) : loading ? (
              showLoading ? (
                <p className="empty-message">正在读取学生提交与参考答案…</p>
              ) : null
            ) : error && !submissionData ? (
              <div className="empty-message">
                <p className="form-error" role="status">
                  {error}
                </p>
                <button
                  type="button"
                  className="quiet btn-sm"
                  onClick={() => void load()}
                >
                  重试
                </button>
              </div>
            ) : viewMode === "work" && workDoc ? (
              <DocumentEditor
                key={`${submission}:work`}
                doc={workDoc}
                title={`${name} · ${itemTitle}`}
                locked
                readonly
                readonlyHint="学生提交版本只读，批阅不会修改学生原始作答"
                disableExport
                docKey={`${submission}:work`}
                focusTarget={focusTarget}
                onEdit={() => undefined}
                onNotice={() => undefined}
                onUndoNotice={() => undefined}
                onEditing={() => undefined}
              />
            ) : viewMode === "reference" && referenceDoc ? (
              <DocumentEditor
                key={`${submission}:reference`}
                doc={referenceDoc}
                title={`${itemTitle} · 参考答案`}
                locked
                readonly
                readonlyHint="参考答案只读"
                disableExport
                docKey={`${submission}:reference`}
                focusTarget={focusTarget}
                onEdit={() => undefined}
                onNotice={() => undefined}
                onUndoNotice={() => undefined}
                onEditing={() => undefined}
              />
            ) : (
              <p className="empty-message">暂未读取到参考答案。</p>
            )}
          </div>
        </div>

        {panelOpen ? (
          <aside className="teaching-review-panel" aria-label="批阅面板">
            <div className="teaching-panel-head">
              <strong>{panelTabLabels[tab]}</strong>
              <button
                type="button"
                className="quiet btn-sm"
                onClick={onTogglePanel}
              >
                收起
              </button>
            </div>
            {message ? (
              <p className="muted small" role="status">
                {message}
              </p>
            ) : null}
            {tab === "grade" ? (
              <div className="stack teaching-panel-section">
                {report ? (
                  <>
                    <strong>自动评价</strong>
                    <p>{compactMetrics(report.differences)}</p>
                    {report.review ? (
                      <p className="muted small">当前评语：{report.review}</p>
                    ) : null}
                  </>
                ) : (
                  <p className="muted small">
                    {loading
                      ? showLoading
                        ? "正在读取…"
                        : ""
                      : "尚未生成评价。可先使用当前参考版本批改。"}
                  </p>
                )}
                <label className="field">
                  教师评语
                  <textarea
                    rows={4}
                    maxLength={4000}
                    value={comment}
                    disabled={pending}
                    onChange={(event) => updateComment(event.target.value)}
                  />
                </label>
                <div className="compact-actions">
                  <button
                    type="button"
                    className="primary btn-sm"
                    disabled={
                      pending || !comment.trim() || !history?.grades.length
                    }
                    onClick={() => void runGrade("comment")}
                  >
                    保存评语
                  </button>
                  <button
                    type="button"
                    className="quiet btn-sm"
                    disabled={pending || loading}
                    onClick={() => void runGrade("regrade")}
                  >
                    使用当前参考版本重新批改
                  </button>
                </div>
                {!history?.grades.length ? (
                  <p className="muted small">
                    需先完成一次批改或重新批改，才能添加教师评语。
                  </p>
                ) : null}
                <div className="compact-actions">
                  {policy?.policy.feedback === "manual" &&
                  !policy.released &&
                  !loading ? (
                    <button
                      type="button"
                      className="quiet btn-sm"
                      disabled={pending}
                      onClick={() => void runGrade("release")}
                    >
                      发布本练习反馈
                    </button>
                  ) : null}
                  {onNewTask ? (
                    <button
                      type="button"
                      className="quiet btn-sm"
                      disabled={pending || loading}
                      onClick={() => onNewTask({ learners: [actor] })}
                    >
                      布置针对性练习
                    </button>
                  ) : null}
                </div>
                {error ? (
                  <p className="form-error" role="status">
                    {error}
                  </p>
                ) : null}
              </div>
            ) : tab === "diff" ? (
              <div className="stack teaching-panel-section">
                {!described || !report ? (
                  <p className="muted small">
                    尚无自动评价差异，可先在“批阅”中重新批改。
                  </p>
                ) : (
                  <>
                    <div className="diff-summary">
                      <span>
                        命题边界 {described.boundaries?.rateText ?? "—"}
                      </span>
                      <span>标签 {described.labels?.rateText ?? "—"}</span>
                      <span>关系 {described.relations?.rateText ?? "—"}</span>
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
                    {described.assumptions.length ? (
                      <details className="muted small">
                        <summary>统计口径</summary>
                        {described.assumptions.map((line) => (
                          <p key={line}>{line}</p>
                        ))}
                      </details>
                    ) : null}
                  </>
                )}
              </div>
            ) : tab === "replay" ? (
              <div className="stack teaching-panel-section">
                {replayLoading ? (
                  showReplayLoading ? (
                    <p className="muted small">正在读取编辑过程…</p>
                  ) : null
                ) : replay ? (
                  <ReplayPanel
                    key={copy}
                    cloud={replay}
                    index={replayIndex}
                    playing={replayPlaying}
                    speed={replaySpeed}
                    skip={replaySkip}
                    onIndex={setReplayIndex}
                    onPlaying={setReplayPlaying}
                    onSpeed={setReplaySpeed}
                    onSkip={setReplaySkip}
                    onExit={exitReplay}
                    onLocate={locateReplay}
                  />
                ) : error ? (
                  <div className="stack">
                    <p className="form-error" role="status">
                      {error}
                    </p>
                    <button
                      type="button"
                      className="quiet btn-sm"
                      onClick={() => setReplayAttempt((value) => value + 1)}
                    >
                      重试
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="stack teaching-panel-section">
                {!history?.grades.length ? (
                  <p className="muted small">暂无评价记录。</p>
                ) : (
                  [...history.grades].reverse().map((grade, index) => (
                    <details
                      key={grade.id}
                      className="inset"
                      open={index === 0}
                    >
                      <summary>
                        {index === 0 ? "当前有效评价" : "历史评价"} ·{" "}
                        {new Date(grade.created).toLocaleString()}
                      </summary>
                      {history.work ? (
                        <GradeDetails
                          report={grade.report}
                          work={history.work}
                        />
                      ) : null}
                    </details>
                  ))
                )}
              </div>
            )}
          </aside>
        ) : null}
      </div>
    </section>
  );
}

export default TeachingReviewWorkspace;
