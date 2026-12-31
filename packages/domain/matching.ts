export type MatchingMetricKind = "boundaries" | "labels" | "relations";

// Single authoritative definition shared by server grading, learning
// aggregation and UI formatting. Boundaries and relations use Dice-style
// agreement (2×matched/(reference+submission)); labels use agreement over
// matched propositions only. Totals are merged by sample size, never by
// averaging percentages across students or exercises.
export function matchingRate(
  kind: MatchingMetricKind,
  matched: number,
  sampleSize: number,
): number | null {
  if (
    !Number.isFinite(matched) ||
    !Number.isFinite(sampleSize) ||
    matched < 0 ||
    sampleSize <= 0
  )
    return null;
  const rate =
    (kind === "labels" ? matched : 2 * matched) / sampleSize;
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) return null;
  return rate;
}
