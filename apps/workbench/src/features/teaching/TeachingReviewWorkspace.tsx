import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  displayNames,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import { Icon, UserName } from "@arg/ui";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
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
import "../../styles/components/TeachingReviewWorkspace.css";

export type TeachingReviewPeer = {
  itemId: string;
  itemTitle: string;
  actor: string;
  name: string;
  copy: string;
  submission: string;
  version: string;
};

type Props = {
  token: string;
  peer: TeachingReviewPeer;
  peers: TeachingReviewPeer[];
  draftsRef: React.MutableRefObject<Map<string, string>>;
  onSelect: (peer: TeachingReviewPeer) => void;
  onClose: () => void;
  onNewTask?: (preset: NewTaskPreset) => void;
  onGraded?: (id: string) => void;
  onChanged?: () => void;
  onUnauthorized?: (failure: ApiError) => void;
};

type PanelTab = "grade" | "diff" | "replay" | "history";

function feedbackLabel(value: string | undefined) {
  return value === "live"
    ? "实时反馈"
    : value === "manual"
      ? "教师手动发布反馈"
      : "提交后立即反馈";
}

function elementText(document: ArgumentDocument, id: string) {
  const names = displayNames(document);
  const annotation = document.annotations.find((item) => item.id === id);
  const relation = document.relations.find((item) => item.id === id);
  const name = names.get(id) ?? id;
  if (annotation) {
    return `${name} · ${annotation.label ?? "待分类"} · ${textAt(document.source.text, annotation.span)}`;
  }
  if (relation) return `${name} · ${relation.kind}`;
  return name;
}

export function TeachingReviewWorkspace({
  token,
  peer,
  peers,
  draftsRef,
  onSelect,
  onClose,
  onNewTask,
  onGraded,
  onChanged,
  onUnauthorized,
}: Props) {
  const api = useMemo(() => workbenchApi(token), [token]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [submission, setSubmission] = useState<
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
  const [comment, setComment] = useState(
    () => draftsRef.current.get(peer.submission) ?? "",
  );
  const [focusTarget, setFocusTarget] = useState<{
    id: string;
    token: number;
  } | null>(null);
  const [replay, setReplay] = useState<Replay | null>(null);
  const [replayLoading, setReplayLoading] = useState(false);
  const [replayIndex, setReplayIndex] = useState(0);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState(1);
  const [replaySkip, setReplaySkip] = useState(true);
  const [replayFocus, setReplayFocus] = useState<{
    id: string;
    token: number;
  } | null>(null);
  const seqRef = useRef(0);
  const focusTokenRef = useRef(0);
  const peerRef = useRef(peer);
  peerRef.current = peer;
  const busyRef = useRef(false);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const gradedRef = useRef(onGraded);
  gradedRef.current = onGraded;
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;

  const peerIndex = peers.findIndex(
    (entry) => entry.submission === peer.submission,
  );
  const previousPeer = peerIndex > 0 ? peers[peerIndex - 1] : undefined;
  const nextPeer =
    peerIndex >= 0 && peerIndex < peers.length - 1
      ? peers[peerIndex + 1]
      : undefined;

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
    const current = () => seq === seqRef.current;
    setLoading(true);
    setError("");
    setMessage("");
    setSubmission(undefined);
    setHistory(undefined);
    setPolicy(undefined);
    setReplay(null);
    setReplayIndex(0);
    setReplayPlaying(false);
    setReplaySpeed(1);
    setReplaySkip(true);
    setReplayFocus(null);
    setViewMode("work");
    setTab("grade");
    setFocusTarget(null);
    setComment(draftsRef.current.get(peer.submission) ?? "");
    try {
      const [nextSubmission, nextHistory, nextPolicy] = await Promise.all([
        api.teachingSubmission(peer.itemId, peer.submission),
        api.gradeHistory(peer.itemId, peer.submission),
        api.itemPolicy(peer.itemId).catch(() => undefined),
      ]);
      if (!current()) return;
      setSubmission(nextSubmission);
      setHistory(nextHistory);
      if (nextPolicy !== undefined) setPolicy(nextPolicy);
    } catch (failure) {
      handleFailure(failure, current);
    } finally {
      if (current()) setLoading(false);
    }
  }, [api, draftsRef, handleFailure, peer.itemId, peer.submission]);

  useEffect(() => {
    void load();
    return () => {
      seqRef.current += 1;
    };
  }, [load]);

  const workDoc = history?.work ?? submission?.body;
  const referenceDoc = history?.answer;
  const latestGrade = history?.grades.at(-1);
  const report = latestGrade?.report;

  async function refreshHistory(target: TeachingReviewPeer) {
    const next = await api.gradeHistory(target.itemId, target.submission);
    if (peerRef.current.submission === target.submission) setHistory(next);
    return next;
  }

  async function runGrade(action: "regrade" | "comment" | "release") {
    if (busyRef.current) return;
    const target = peerRef.current;
    const draft = comment.trim();
    if (action === "comment" && (!draft || !history?.grades.length)) return;
    busyRef.current = true;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      if (action === "release") {
        const result = await api.releaseLesson(target.itemId);
        if (peerRef.current.submission !== target.submission) return;
        if (result.released && policy) setPolicy({ ...policy, released: true });
        setMessage("已发布本练习反馈");
        changedRef.current?.();
      } else {
        const saved = await api.grade(target.itemId, {
          submission: target.submission,
          ...(action === "comment" ? { review: draft } : {}),
        });
        if (peerRef.current.submission !== target.submission) return;
        if (action === "comment") {
          draftsRef.current.delete(target.submission);
          setComment("");
        }
        const next = await refreshHistory(target);
        const latest = next.grades.at(-1);
        setMessage(
          action === "comment"
            ? "已保存教师评语"
            : `已重新批改${latest ? "" : "（等待评价记录）"}`,
        );
        gradedRef.current?.(saved.id);
      }
    } catch (failure) {
      if (peerRef.current.submission !== target.submission) return;
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current?.(failure);
      } else if (failure instanceof ApiError && failure.status === 409) {
        await refreshHistory(target).catch(() => undefined);
        setError("评价记录已发生变化，已刷新为最新状态，请核对后再操作。");
      } else {
        setError(
          failure instanceof Error ? failure.message : "批阅操作未能完成",
        );
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (tab !== "replay") {
      setReplayPlaying(false);
      setReplayIndex(0);
      setReplayFocus(null);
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
      .lessonReplay(peer.itemId, peer.copy)
      .then((data) => {
        if (cancelled) return;
        setReplay(cloudReplay(data));
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        if (failure instanceof ApiError && failure.status === 401)
          unauthorizedRef.current?.(failure);
        else
          setError(
            failure instanceof Error ? failure.message : "读取过程回放失败",
          );
      })
      .finally(() => {
        if (!cancelled) setReplayLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, peer.copy, peer.itemId, tab]);

  const replaying = tab === "replay";
  const replayEvent = replay?.events[replayIndex];
  const replayDoc = replayDocumentAt(replay, replayIndex, undefined);

  useEffect(() => {
    if (!replaying || !replayEvent?.document) {
      setReplayFocus(null);
      return;
    }
    const first = replayEvent.changedIds.find(
      (id) =>
        replayEvent.document!.annotations.some((item) => item.id === id) ||
        replayEvent.document!.relations.some((item) => item.id === id),
    );
    setReplayFocus(
      first ? { id: first, token: ++focusTokenRef.current } : null,
    );
  }, [replaying, replayEvent]);

  function exitReplay() {
    setReplayPlaying(false);
    setReplayIndex(0);
    setReplayFocus(null);
    setTab("grade");
  }

  function locateReplay(id: string, document?: ArgumentDocument) {
    if (!document) return;
    const exists =
      document.annotations.some((item) => item.id === id) ||
      document.relations.some((item) => item.id === id);
    if (!exists) return;
    setReplayFocus({ id, token: ++focusTokenRef.current });
  }

  function updateComment(value: string) {
    setComment(value);
    if (value.trim()) draftsRef.current.set(peer.submission, value);
    else draftsRef.current.delete(peer.submission);
  }

  function locate(id: string, document: ArgumentDocument | undefined) {
    if (!document) return;
    const exists =
      document.annotations.some((item) => item.id === id) ||
      document.relations.some((item) => item.id === id);
    if (!exists) return;
    setViewMode(document === referenceDoc ? "reference" : "work");
    setFocusTarget({ id, token: ++focusTokenRef.current });
  }

  function diffItems() {
    if (!report || !workDoc || !referenceDoc) return [];
    const differences = report.differences;
    const items: {
      key: string;
      group: string;
      text: string;
      document: ArgumentDocument;
      id: string;
    }[] = [];
    const add = (
      key: string,
      group: string,
      id: string,
      document: ArgumentDocument,
    ) => {
      items.push({
        key,
        group,
        id,
        document,
        text: elementText(document, id),
      });
    };
    differences.boundaries.missing.forEach((id, index) =>
      add(
        `b-missing-${index}`,
        "命题边界 · 参考答案有而学生缺少",
        id,
        referenceDoc,
      ),
    );
    differences.boundaries.extra.forEach((id, index) =>
      add(`b-extra-${index}`, "命题边界 · 学生多出", id, workDoc),
    );
    differences.boundaries.review.forEach((id, index) =>
      add(`b-review-${index}`, "命题边界 · 待人工核对", id, referenceDoc),
    );
    differences.labels.different.forEach((entry, index) => {
      const referenceName =
        displayNames(referenceDoc).get(entry.answer) ?? entry.answer;
      const workName = displayNames(workDoc).get(entry.work) ?? entry.work;
      items.push({
        key: `label-${index}`,
        group: "标签",
        id: entry.work,
        document: workDoc,
        text: `${workName}「${elementText(workDoc, entry.work)}」与参考 ${referenceName} 标签不同`,
      });
    });
    differences.relations.missing.forEach((id, index) =>
      add(
        `r-missing-${index}`,
        "关系 · 参考答案有而学生缺少",
        id,
        referenceDoc,
      ),
    );
    differences.relations.extra.forEach((id, index) =>
      add(`r-extra-${index}`, "关系 · 学生多出", id, workDoc),
    );
    differences.relations.unresolved.forEach((id, index) =>
      add(`r-unresolved-${index}`, "关系 · 待人工核对", id, workDoc),
    );
    return items;
  }

  const described = describeDifferences(report?.differences);
  const diffs = useMemo(diffItems, [report, workDoc, referenceDoc]);

  return (
    <section className="teaching-review-workspace" aria-label="教师批阅工作区">
      <header className="teaching-review-head">
        <button type="button" className="quiet btn-sm" onClick={onClose}>
          <Icon name="arrow-left" size={14} />
          返回学情
        </button>
        <div className="teaching-review-title">
          <strong>
            <UserName>{peer.name}</UserName> · {peer.itemTitle}
          </strong>
          <small className="muted">
            学生提交版本
            {submission?.created
              ? ` · ${new Date(submission.created).toLocaleString()}`
              : ""}
            {policy
              ? ` · ${feedbackLabel(policy.policy.feedback)}${policy.released ? "（已发布）" : policy.policy.feedback === "manual" ? "（未发布）" : ""}`
              : ""}
          </small>
        </div>
        <div className="teaching-review-nav">
          <button
            type="button"
            className="quiet btn-sm"
            disabled={!previousPeer || busy}
            onClick={() => previousPeer && onSelect(previousPeer)}
          >
            <Icon name="chevron-left" size={14} />
            上一位
          </button>
          <button
            type="button"
            className="quiet btn-sm"
            disabled={!nextPeer || busy}
            onClick={() => nextPeer && onSelect(nextPeer)}
          >
            下一位
            <Icon name="chevron-right" size={14} />
          </button>
        </div>
      </header>

      <div className="teaching-review-body">
        <div className="teaching-review-main">
          {replaying ? (
            <div
              className="teaching-review-toolbar replay-toolbar"
              role="status"
            >
              <span className="replay-badge">回放中</span>
              <span className="replay-toolbar-copy">
                {replayEvent
                  ? `${replayIndex + 1}/${replay?.events.length ?? 0} · ${replayEvent.description}`
                  : replayLoading
                    ? "正在读取版本回放…"
                    : "版本回放"}
              </span>
              <button
                type="button"
                className="quiet btn-sm"
                onClick={exitReplay}
              >
                退出回放
              </button>
            </div>
          ) : (
            <div className="teaching-review-toolbar">
              <div
                className="segmented"
                role="tablist"
                aria-label="批阅文档切换"
              >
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
              <span className="muted small">
                {viewMode === "work"
                  ? "只读查看学生原始提交，批阅不会修改学生作答"
                  : "当前练习的参考版本"}
              </span>
            </div>
          )}
          {replaying ? (
            replayLoading ? (
              <p className="empty-message">正在读取版本回放…</p>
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
                key={`${peer.submission}:replay:${replayDoc.versionId}`}
                doc={replayDoc}
                title={`${peer.name} · ${peer.itemTitle} · 版本回放`}
                locked
                readonly
                readonlyHint="版本回放只读展示历史版本，不会修改学生原始提交"
                disableExport
                docKey={`${peer.submission}:replay`}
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
            <p className="empty-message">正在读取学生提交与参考答案…</p>
          ) : error && !submission ? (
            <p className="form-error" role="status">
              {error}
            </p>
          ) : viewMode === "work" && workDoc ? (
            <DocumentEditor
              key={`${peer.submission}:work`}
              doc={workDoc}
              title={`${peer.name} · ${peer.itemTitle}`}
              locked
              readonly
              readonlyHint="学生提交版本只读，批阅不会修改学生原始作答"
              disableExport
              docKey={`${peer.submission}:work`}
              focusTarget={focusTarget}
              onEdit={() => undefined}
              onNotice={() => undefined}
              onUndoNotice={() => undefined}
              onEditing={() => undefined}
            />
          ) : viewMode === "reference" && referenceDoc ? (
            <DocumentEditor
              key={`${peer.submission}:reference`}
              doc={referenceDoc}
              title={`${peer.itemTitle} · 参考答案`}
              locked
              readonly
              readonlyHint="参考答案只读"
              disableExport
              docKey={`${peer.submission}:reference`}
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

        <aside className="teaching-review-panel" aria-label="批阅面板">
          <nav className="editor-tabs" aria-label="批阅功能">
            {(
              [
                ["grade", "批阅"],
                ["diff", "差异"],
                ["replay", "回放"],
                ["history", "历史"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={tab === key ? "chosen" : undefined}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </nav>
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
                    ? "正在读取…"
                    : "尚未生成评价。可先使用当前参考版本批改。"}
                </p>
              )}
              <label className="field">
                教师评语
                <textarea
                  rows={4}
                  maxLength={4000}
                  value={comment}
                  disabled={busy}
                  onChange={(event) => updateComment(event.target.value)}
                />
              </label>
              <div className="compact-actions">
                <button
                  type="button"
                  className="primary btn-sm"
                  disabled={busy || !comment.trim() || !history?.grades.length}
                  onClick={() => void runGrade("comment")}
                >
                  保存评语
                </button>
                <button
                  type="button"
                  className="quiet btn-sm"
                  disabled={busy || loading}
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
                    disabled={busy}
                    onClick={() => void runGrade("release")}
                  >
                    发布本练习反馈
                  </button>
                ) : null}
                {onNewTask ? (
                  <button
                    type="button"
                    className="quiet btn-sm"
                    disabled={busy || loading}
                    onClick={() => onNewTask({ learners: [peer.actor] })}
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
                    <p className="muted small">与参考答案一致，未发现差异。</p>
                  ) : (
                    diffs.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        className="diff-item"
                        onClick={() => locate(item.id, item.document)}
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
                <p className="muted small">正在读取编辑过程…</p>
              ) : replay ? (
                <ReplayPanel
                  key={peer.copy}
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
                <p className="form-error" role="status">
                  {error}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="stack teaching-panel-section">
              {!history?.grades.length ? (
                <p className="muted small">暂无评价记录。</p>
              ) : (
                [...history.grades].reverse().map((grade, index) => (
                  <details key={grade.id} className="inset" open={index === 0}>
                    <summary>
                      {index === 0 ? "当前有效评价" : "历史评价"} ·{" "}
                      {new Date(grade.created).toLocaleString()}
                    </summary>
                    {history.work ? (
                      <GradeDetails report={grade.report} work={history.work} />
                    ) : null}
                  </details>
                ))
              )}
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}

export default TeachingReviewWorkspace;
