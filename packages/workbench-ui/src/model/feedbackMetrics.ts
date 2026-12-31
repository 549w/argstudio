import { matchingRate } from "@arg/domain";
import type { components } from "@arg/contracts";

type Differences = components["schemas"]["Differences"];
type Metric = {
  rateText: string;
  detail: string;
  basis: string;
  matched: number;
  sampleSize: number;
};

function rateText(rate: number | null | undefined) {
  if (rate === null || rate === undefined) return "暂无可比项";
  return `${Math.round(rate * 100)}%`;
}

export function describeDifferences(differences: Differences | undefined) {
  if (!differences) return null;
  const metrics = differences.metrics;
  if (!metrics)
    return {
      boundaries: null,
      labels: null,
      relations: null,
      assumptions: [] as string[],
      comparable: false,
    };
  const boundaries: Metric = {
    rateText: rateText(
      matchingRate(
        "boundaries",
        metrics.boundaries.matched,
        metrics.boundaries.sampleSize,
      ),
    ),
    detail: `匹配 ${metrics.boundaries.matched} · 参考 ${metrics.boundaries.answerCount} · 提交 ${metrics.boundaries.workCount} · 缺少 ${metrics.boundaries.missing} · 多出 ${metrics.boundaries.extra} · 待复核 ${metrics.boundaries.review} · 样本 ${metrics.boundaries.sampleSize}`,
    basis: metrics.boundaries.basis,
    matched: metrics.boundaries.matched,
    sampleSize: metrics.boundaries.sampleSize,
  };
  const labels: Metric = {
    rateText: rateText(
      matchingRate("labels", metrics.labels.matched, metrics.labels.sampleSize),
    ),
    detail: `一致 ${metrics.labels.matched} · 不同 ${metrics.labels.different} · 样本 ${metrics.labels.sampleSize}`,
    basis: metrics.labels.basis,
    matched: metrics.labels.matched,
    sampleSize: metrics.labels.sampleSize,
  };
  const relations: Metric = {
    rateText: rateText(
      matchingRate(
        "relations",
        metrics.relations.matched,
        metrics.relations.sampleSize,
      ),
    ),
    detail: `匹配 ${metrics.relations.matched} · 参考 ${metrics.relations.answerCount} · 提交 ${metrics.relations.workCount} · 缺少 ${metrics.relations.missing} · 多出 ${metrics.relations.extra} · 待定 ${metrics.relations.unresolved} · 样本 ${metrics.relations.sampleSize}`,
    basis: metrics.relations.basis,
    matched: metrics.relations.matched,
    sampleSize: metrics.relations.sampleSize,
  };
  return {
    boundaries,
    labels,
    relations,
    assumptions: metrics.assumptions ?? differences.assumptions ?? [],
    comparable:
      matchingRate(
        "boundaries",
        metrics.boundaries.matched,
        metrics.boundaries.sampleSize,
      ) !== null ||
      matchingRate(
        "labels",
        metrics.labels.matched,
        metrics.labels.sampleSize,
      ) !== null ||
      matchingRate(
        "relations",
        metrics.relations.matched,
        metrics.relations.sampleSize,
      ) !== null,
  };
}

export function compactMetrics(differences: Differences | undefined) {
  const described = describeDifferences(differences);
  if (!described) return "";
  const parts: string[] = [];
  if (described.boundaries)
    parts.push(
      `命题边界 ${described.boundaries.rateText}（匹配 ${described.boundaries.matched}，样本 ${described.boundaries.sampleSize}）`,
    );
  if (described.labels)
    parts.push(
      `标签 ${described.labels.rateText}（一致 ${described.labels.matched}，样本 ${described.labels.sampleSize}）`,
    );
  if (described.relations)
    parts.push(
      `关系 ${described.relations.rateText}（匹配 ${described.relations.matched}，样本 ${described.relations.sampleSize}）`,
    );
  return parts.join(" · ");
}
