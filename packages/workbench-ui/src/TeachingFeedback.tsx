import type { ReactNode } from "react";
import type { components } from "@arg/contracts";
import {
  displayNames,
  expression,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import { describeDifferences } from "./model/feedbackMetrics";
import { AnnotatedText } from "./AnnotatedText";
import { PropositionList } from "./PropositionList";

export type GradeReport = components["schemas"]["GradeReport"];

function describe(
  document: ArgumentDocument | undefined,
  id: string,
): ReactNode {
  if (!document) return "未匹配的标注对象";
  const mark = document.annotations.find((entry) => entry.id === id);
  const name = displayNames(document).get(id) ?? "标注对象";
  if (mark)
    return (
      <>
        {name} · {mark.label ?? "待分类"} ·{" "}
        <span className="arg-feedback-quote">
          {textAt(document.source.text, mark.span)}
        </span>
      </>
    );
  if (document.relations.some((entry) => entry.id === id))
    return `${name} · ${expression(document, id)}`;
  return "标注对象";
}

function Snapshot({
  title,
  document,
}: {
  title: string;
  document: ArgumentDocument;
}) {
  return (
    <details className="arg-feedback-snapshot">
      <summary>{title}</summary>
      <AnnotatedText document={document} />
      <PropositionList document={document} compact />
    </details>
  );
}

export type TeachingFeedbackProps = {
  report: GradeReport;
  work?: ArgumentDocument;
  className?: string;
};

// Presentation-only rendering of a teaching grade report. It depends on the
// supplied report and work documents, never on live requests or session state.
export function TeachingFeedback({
  report,
  work,
  className,
}: TeachingFeedbackProps) {
  const matchedWork = work?.versionId === report.workVersion ? work : undefined;
  const reference =
    report.reference?.versionId === report.answerVersion
      ? report.reference
      : undefined;
  const metrics = describeDifferences(report.differences);
  return (
    <section
      className={className ? `arg-feedback ${className}` : "arg-feedback"}
      aria-label="评价内容"
    >
      {matchedWork ? (
        <Snapshot title="对应作答" document={matchedWork} />
      ) : (
        <p>当前未取得对应的作答快照。</p>
      )}
      {reference ? (
        <Snapshot title="当次参考答案" document={reference} />
      ) : (
        <p>该评价未提供可核对的参考答案快照。</p>
      )}
      {report.review ? (
        <div className="arg-feedback-review" role="note" aria-label="教师评语">
          <h4>教师评语</h4>
          <p>{report.review}</p>
        </div>
      ) : null}
      {report.differences ? (
        <>
          {metrics ? (
            <>
              <h4>分项匹配率</h4>
              {!metrics.comparable ? <p className="muted">暂无可比项</p> : null}
              <ul className="arg-feedback-metrics">
                {metrics.boundaries ? (
                  <li>
                    命题边界 {metrics.boundaries.rateText} ·{" "}
                    {metrics.boundaries.detail}
                    <small className="muted">
                      依据：{metrics.boundaries.basis}
                    </small>
                  </li>
                ) : null}
                {metrics.labels ? (
                  <li>
                    标签 {metrics.labels.rateText} · {metrics.labels.detail}
                    <small className="muted">
                      依据：{metrics.labels.basis}
                    </small>
                  </li>
                ) : null}
                {metrics.relations ? (
                  <li>
                    关系 {metrics.relations.rateText} ·{" "}
                    {metrics.relations.detail}
                    <small className="muted">
                      依据：{metrics.relations.basis}
                    </small>
                  </li>
                ) : null}
              </ul>
              {metrics.assumptions.length ? (
                <details className="muted">
                  <summary>计算口径与临时假设</summary>
                  <ul>
                    {metrics.assumptions.map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          ) : null}
          <h4>边界差异</h4>
          <p>
            匹配 {report.differences.boundaries.matched.length} · 缺少{" "}
            {report.differences.boundaries.missing.length} · 额外{" "}
            {report.differences.boundaries.extra.length} · 待核对{" "}
            {report.differences.boundaries.review.length}
          </p>
          {report.differences.boundaries.missing.length ||
          report.differences.boundaries.extra.length ||
          report.differences.boundaries.review.length ? (
            <ul>
              {report.differences.boundaries.missing.map((id) => (
                <li key={"missing:" + id}>
                  答案中有 {describe(reference, id)}
                </li>
              ))}
              {report.differences.boundaries.extra.map((id) => (
                <li key={"extra:" + id}>
                  作答新增 {describe(matchedWork, id)}
                </li>
              ))}
              {report.differences.boundaries.review.map((id) => (
                <li key={"review:" + id}>待核对项</li>
              ))}
            </ul>
          ) : null}
          <h4>标签差异</h4>
          <p>
            匹配 {report.differences.labels.matched} · 不同{" "}
            {report.differences.labels.different.length}
          </p>
          {report.differences.labels.different.length ? (
            <ul>
              {report.differences.labels.different.map((pair) => (
                <li key={pair.answer + ":" + pair.work}>
                  答案 {describe(reference, pair.answer)}；作答{" "}
                  {describe(matchedWork, pair.work)}
                </li>
              ))}
            </ul>
          ) : null}
          <h4>关系差异</h4>
          <p>
            匹配 {report.differences.relations.matched.length} · 缺少{" "}
            {report.differences.relations.missing.length} · 额外{" "}
            {report.differences.relations.extra.length} · 待核对{" "}
            {report.differences.relations.unresolved.length}
          </p>
          {report.differences.relations.missing.length ||
          report.differences.relations.extra.length ||
          report.differences.relations.unresolved.length ? (
            <ul>
              {report.differences.relations.missing.map((id) => (
                <li key={"missing:" + id}>
                  答案中有 {describe(reference, id)}
                </li>
              ))}
              {report.differences.relations.extra.map((id) => (
                <li key={"extra:" + id}>
                  作答新增 {describe(matchedWork, id)}
                </li>
              ))}
              {report.differences.relations.unresolved.map((id) => (
                <li key={"unresolved:" + id}>
                  待核对 {describe(matchedWork, id)}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
