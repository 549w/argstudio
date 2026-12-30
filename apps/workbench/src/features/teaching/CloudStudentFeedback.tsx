import { Select } from "@arg/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, workbenchApi, type ApiResult } from "../../api";
import { GradeDetails } from "./GradeDetails";
import { DocumentEditor } from "../documents/DocumentEditor";
import "../../styles/components/CloudStudentFeedback.css";

type CloudStudentFeedbackProps = {
  token: string;
  assignmentId: string;
  onUnauthorized?: (failure: ApiError) => void;
};

type Step = {
  label: string;
  state: "done" | "active" | "pending";
  hint: string;
};

function submissionStageLabel(stage: string) {
  switch (stage) {
    case "annotation":
      return "标注";
    case "graph":
      return "论证图";
    case "review":
      return "批阅";
    default:
      return "练习";
  }
}

export function CloudStudentFeedback({
  token,
  assignmentId,
  onUnauthorized,
}: CloudStudentFeedbackProps) {
  const api = useMemo(() => workbenchApi(token), [token]);
  const [policy, setPolicy] = useState<ApiResult<"readPolicy">>();
  const [submissions, setSubmissions] = useState<
    ApiResult<"assignmentHistory">["submissions"]
  >([]);
  const [feedback, setFeedback] = useState<ApiResult<"feedback">>();
  const [work, setWork] = useState<ApiResult<"assignmentVersion">>();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const unauthorizedRef = useRef(onUnauthorized);
  const aliveRef = useRef(true);
  const busyRef = useRef(false);
  const sequenceRef = useRef(0);
  unauthorizedRef.current = onUnauthorized;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      sequenceRef.current += 1;
      busyRef.current = false;
    };
  }, []);

  function fail(error: unknown) {
    if (error instanceof ApiError && error.status === 401) {
      unauthorizedRef.current?.(error);
      return;
    }
    if (error instanceof ApiError && [403, 404].includes(error.status)) {
      setPolicy(undefined);
      setSubmissions([]);
      setSelected("");
    }
    setMessage(error instanceof Error ? error.message : "暂时无法读取教学反馈");
  }

  async function perform(
    action: (current: () => boolean) => Promise<void>,
    force = false,
  ) {
    if (busyRef.current && !force) return;
    const id = ++sequenceRef.current;
    busyRef.current = true;
    if (aliveRef.current) {
      setBusy(true);
      setMessage("");
      setFeedback(undefined);
      setWork(undefined);
    }
    const current = () => aliveRef.current && sequenceRef.current === id;
    try {
      await action(current);
    } catch (error) {
      if (current()) fail(error);
    } finally {
      if (current()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  function refresh(force = false) {
    return perform(async (current) => {
      const [next, history] = await Promise.all([
        api.lessonPolicy(assignmentId),
        api.assignmentHistory(assignmentId),
      ]);
      if (!current()) return;
      setPolicy(next);
      setSubmissions(history.submissions);
      setSelected(history.submissions.at(-1)?.id ?? "");
    }, force);
  }

  function readFeedback(submission?: string) {
    return perform(async (current) => {
      const result = await api.lessonFeedback(
        assignmentId,
        submission ? { submission } : {},
      );
      const version = await api.assignmentVersion(
        assignmentId,
        result.report.workVersion,
      );
      if (version.versionId !== result.report.workVersion)
        throw new Error("取得的作答版本与评价不一致，请刷新后再试。");
      if (!current()) return;
      setWork(version);
      setFeedback(result);
    });
  }

  useEffect(() => {
    void refresh(true);
    return () => {
      sequenceRef.current += 1;
      busyRef.current = false;
    };
  }, [api, assignmentId]);

  const progressSteps = useMemo<Step[]>(() => {
    if (!policy) return [];
    const submitted = submissions.length > 0;
    const mode = policy.policy.feedback;
    const ready =
      mode === "live" ||
      ((mode === "submitted" || mode === "live") && submitted) ||
      (mode === "manual" && policy.released);
    return [
      { label: "领取练习", state: "done", hint: "已获得练习" },
      {
        label: "完成标注",
        state: submitted ? "done" : "active",
        hint: submitted ? "已提交" : "完成后提交",
      },
      {
        label: "查看反馈",
        state: ready ? "active" : "pending",
        hint: ready
          ? "可查看参考答案与差异"
          : mode === "manual"
            ? "等待教师发布"
            : "提交后开放",
      },
    ];
  }, [policy, submissions.length]);

  return (
    <section className="inset stack">
      <h3>教学反馈</h3>
      {progressSteps.length ? (
        <ol className="student-steps" aria-label="练习进度">
          {progressSteps.map((step) => (
            <li key={step.label} className={`is-${step.state}`}>
              <span className="step-marker" aria-hidden="true"></span>
              <strong>{step.label}</strong>
              <small>{step.hint}</small>
            </li>
          ))}
        </ol>
      ) : null}
      <button disabled={busy} onClick={() => void refresh()}>
        刷新反馈状态
      </button>
      {policy ? (
        <>
          <p>
            此练习
            {policy.policy.record
              ? "已开启过程记录：会记录保存的时间和版本，供本任务教师回放查看；不记录按键或屏幕。"
              : "未开启过程记录：不会采集或向教师披露你的编辑过程。"}
          </p>
          {policy.policy.feedback === "manual" && !policy.released ? (
            <p>教师尚未发布反馈。</p>
          ) : (
            <>
              {policy.policy.feedback === "live" ? (
                <button disabled={busy} onClick={() => void readFeedback()}>
                  预览已保存作答的反馈
                </button>
              ) : null}
              {submissions.length ? (
                <>
                  <label>
                    已提交作答
                    <Select
                      value={selected}
                      disabled={busy}
                      onChange={(changeEvent) => {
                        setSelected(changeEvent.target.value);
                        setFeedback(undefined);
                        setWork(undefined);
                      }}
                    >
                      {submissions.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {submissionStageLabel(entry.stage)}阶段提交
                        </option>
                      ))}
                    </Select>
                  </label>
                  <button
                    disabled={busy || !selected}
                    onClick={() => void readFeedback(selected)}
                  >
                    查看该次提交的评价
                  </button>
                </>
              ) : policy.policy.feedback === "submitted" ? (
                <p>提交作答后可以查看反馈。</p>
              ) : null}
            </>
          )}
        </>
      ) : null}
      {feedback && work ? (
        <div className="student-feedback-workspace">
          <div className="student-feedback-editor">
            <DocumentEditor
              key={work.versionId}
              doc={work}
              title="我的作答"
              locked
              readonly
              readonlyHint="查看反馈时不会修改你的作答"
              disableExport
              docKey={work.versionId}
              onEdit={() => undefined}
              onNotice={() => undefined}
              onUndoNotice={() => undefined}
              onEditing={() => undefined}
            />
          </div>
          <div className="student-feedback-report">
            <GradeDetails report={feedback.report} work={work} />
          </div>
        </div>
      ) : feedback ? (
        <GradeDetails report={feedback.report} work={work} />
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}

export default CloudStudentFeedback;
