import { useEffect, useMemo, useRef, useState } from "react";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { UserName } from "@arg/ui";
import type { ApiResult } from "../../api";
import { compareMarks } from "../../reviewComparison";
import "../../styles/components/ReviewComparison.css";

export type ReviewComparisonProps = {
  data: ApiResult<"compareSubmissions">;
  draft?: ArgumentDocument;
  disabled?: boolean;
  onAdopt?: (document: ArgumentDocument) => void;
};

export function ReviewComparison({
  data,
  draft,
  disabled,
  onAdopt,
}: ReviewComparisonProps) {
  const marks = useMemo(
    () => compareMarks(data.rows, data.stage === "cut"),
    [data.rows, data.stage],
  );
  const differences = useMemo(
    () => marks.filter((mark) => mark.different),
    [marks],
  );
  const [cursor, setCursor] = useState(0);
  const [all, setAll] = useState(false);
  const current = differences[cursor];

  const previousDataRef = useRef(data);
  useEffect(() => {
    if (previousDataRef.current === data) return;
    previousDataRef.current = data;
    setCursor(0);
  }, [data]);

  useEffect(() => {
    setCursor((value) =>
      Math.min(value, Math.max(0, differences.length - 1)),
    );
  }, [differences.length]);

  const local = useMemo(() => {
    const mark = current;
    if (!draft || !mark || mark.relation) return undefined;
    const end = mark.start + Array.from(mark.text).length;
    const hit = draft.annotations.find(
      (annotation) =>
        annotation.span[0] === mark.start && annotation.span[1] === end,
    );
    const overlap = draft.annotations.some(
      (annotation) =>
        annotation !== hit &&
        annotation.span[0] < end &&
        annotation.span[1] > mark.start,
    );
    const referenced = hit
      ? draft.relations.some(
          (relation) =>
            relation.id === hit.id || relation.args.includes(hit.id),
        )
      : false;
    return { hit, overlap, end, referenced };
  }, [current, draft]);

  const rowsWithMatch = useMemo(() => {
    const mark = current;
    const loc = local;
    if (!mark || !loc) return [];
    return data.rows.map((row) => {
      const next = row.body.annotations.find(
        (annotation) =>
          annotation.span[0] === mark.start &&
          annotation.span[1] === loc.end,
      );
      const orphan = Boolean(loc.hit && !next && loc.referenced);
      return { row, next, orphan };
    });
  }, [current, local, data.rows]);

  useEffect(() => {
    setCursor(0);
  }, [data.stage]);

  function apply(index: number) {
    const mark = current;
    const loc = local;
    const row = data.rows[index];
    if (!draft || !mark || !loc || !row || disabled || loc.overlap) return;
    const next = row.body.annotations.find(
      (annotation) =>
        annotation.span[0] === mark.start && annotation.span[1] === loc.end,
    );
    if (!next && loc.hit && loc.referenced) return;
    const annotations = draft.annotations.filter(
      (annotation) => annotation !== loc.hit,
    );
    if (next)
      annotations.push({
        ...next,
        id: loc.hit?.id ?? crypto.randomUUID(),
      });
    annotations.sort((a, b) => a.span[0] - b.span[0]);
    onAdopt?.({ ...draft, annotations });
  }

  return (
    <section className="compare-sheet">
      <header className="compact-actions">
        <strong>
          {data.stage === "cut" ? "切割" : "标注"}比对 ·{" "}
          {data.rows.length} 人提交
        </strong>
        {data.rows.length > 1 && <span>{differences.length} 处差异</span>}
        {differences.length > 0 && (
          <button
            type="button"
            className="quiet"
            onClick={() => setAll((value) => !value)}
          >
            {all ? "只看差异" : "查看全部"}
          </button>
        )}
      </header>
      {!all && current ? (
        <div className="compare-focus">
          <div className="compact-actions">
            <span>
              差异 {cursor + 1} / {differences.length}
            </span>
            <button
              type="button"
              className="quiet"
              disabled={!cursor}
              onClick={() => setCursor((value) => Math.max(0, value - 1))}
            >
              上一处
            </button>
            <button
              type="button"
              className="quiet"
              disabled={cursor + 1 === differences.length}
              onClick={() =>
                setCursor((value) =>
                  Math.min(differences.length - 1, value + 1),
                )
              }
            >
              下一处
            </button>
          </div>
          <blockquote>
            <mark>{current.text}</mark>
          </blockquote>
          {local && (
            <p className="compare-local-state">
              当前草稿 ·{" "}
              {local.hit
                ? data.stage === "cut"
                  ? "已切割"
                  : local.hit.label
                    ? (draft?.notation.labels[local.hit.label] ??
                      local.hit.label)
                    : "待分类"
                : local.overlap
                  ? "边界不同，请在裁定稿调整"
                  : "未切割"}
            </p>
          )}
          <p className="muted small compare-adopt-hint">
            「采用此处」只修改当前裁定稿中的这一处标注，不会改动其他位置；被关系引用的标注会在替换时保留原编号。
          </p>
          <div className="compare-columns">
            {rowsWithMatch.map(({ row, next, orphan }, index) => {
              const values = current.values[index] ?? "";
              const canAdopt = Boolean(
                local &&
                  !local.overlap &&
                  !orphan &&
                  (data.stage === "cut"
                    ? !draft?.relations.length
                    : local.hit && Boolean(next)),
              );
              return (
                <div key={row.id}>
                  <small>
                    <UserName>{row.display || "提交"}</UserName>
                  </small>
                  <strong>{values}</strong>
                  {orphan && (
                    <small className="compare-orphan-hint">
                      该标注被裁定稿关系引用，不能直接移除；请先在编辑器中调整关系。
                    </small>
                  )}
                  {canAdopt && (
                    <button
                      type="button"
                      className="quiet"
                      disabled={disabled}
                      onClick={() => apply(index)}
                    >
                      采用此处
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="compare-table">
          <table>
            <thead>
              <tr>
                <th>原文与关系</th>
                {data.rows.map((row) => (
                  <th key={row.id}>
                    <UserName>{row.display || "提交"}</UserName>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {marks.map((mark, index) => (
                <tr
                  key={`${mark.start}:${mark.relation ? "r" : "a"}:${index}`}
                  className={mark.different ? "diff" : undefined}
                >
                  <td>{mark.text}</td>
                  {mark.values.map((value, valueIndex) => (
                    <td key={valueIndex}>{value}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default ReviewComparison;
