import type { Doc } from "./db.ts";

// Temporary, replaceable matching definitions. They describe agreement with the
// reference annotation only, never legal correctness. Reports must carry these
// assumptions verbatim for later professional review.
export const MATCH_ASSUMPTIONS = [
  "临时口径：命题边界按唯一精确区间配对，边界匹配率 = 2×匹配命题数 /（参考命题数 + 提交命题数）。",
  "标签匹配率 = 已匹配命题中标签一致的命题数 / 已匹配命题数；未匹配命题不进入标签分母。",
  "关系在命题配对后由内向外比较：S、M、A 区分方向与顺序，J、I 按成员集合比较；关系匹配率 = 2×匹配关系数 /（参考关系数 + 提交关系数）。",
  "同一区间出现多条命题、区间重叠等歧义项计入待复核，不计为匹配；缺少命题映射的关系列为待定，不重复判错外层关系。",
  "匹配率仅表示与参考标注的吻合程度，不代表法律观点正确与否，不合成总分或排名。",
];

function rate(matched: number, denominator: number) {
  return denominator > 0 ? (2 * matched) / denominator : null;
}

function ratio(matched: number, denominator: number) {
  return denominator > 0 ? matched / denominator : null;
}

// Match only unique identical anchors automatically. Ambiguous alternatives need review.
export function compare(answer: Doc, work: Doc) {
  const bySpan = (d: Doc) => {
    const result = new Map<string, Doc["annotations"]>();
    for (const a of d.annotations) {
      const key = a.span.join(":");
      result.set(key, [...(result.get(key) ?? []), a]);
    }
    return result;
  };
  const left = bySpan(answer),
    right = bySpan(work);
  const matched: { answer: string; work: string; label: boolean }[] = [];
  const missing: string[] = [],
    review: string[] = [];
  const used = new Set<string>(),
    map = new Map<string, string>();
  for (const x of answer.annotations) {
    const key = x.span.join(":"),
      options = right.get(key) ?? [];
    const y = options[0];
    if (y && options.length === 1 && left.get(key)?.length === 1) {
      used.add(y.id);
      map.set(y.id, x.id);
      matched.push({ answer: x.id, work: y.id, label: x.label === y.label });
    } else if (
      options.length > 1 ||
      work.annotations.some(
        (a) => a.span[0] < x.span[1] && a.span[1] > x.span[0],
      )
    )
      review.push(x.id);
    else missing.push(x.id);
  }
  const relationKey = (kind: string, ids: string[]) =>
    JSON.stringify([
      kind,
      ...(["I", "J"].includes(kind) ? [...ids].sort() : ids),
    ]);
  const pool = new Map<string, string[]>();
  for (const r of answer.relations) {
    if (r.args.includes(null)) continue;
    const key = relationKey(r.kind, r.args as string[]);
    pool.set(key, [...(pool.get(key) ?? []), r.id]);
  }
  const pairs: { answer: string; work: string }[] = [],
    unmatched: string[] = [];
  let todo = work.relations;
  while (todo.length) {
    const pending: typeof todo = [];
    for (const r of todo) {
      const args = r.args.map((k) => k && map.get(k));
      if (!args.every(Boolean)) {
        pending.push(r);
        continue;
      }
      const found = pool.get(relationKey(r.kind, args as string[]))?.shift();
      if (found) {
        map.set(r.id, found);
        pairs.push({ answer: found, work: r.id });
      } else unmatched.push(r.id);
    }
    if (pending.length === todo.length) break;
    todo = pending;
  }
  const labelsDifferent = matched.filter((x) => !x.label);
  const labelMatched = matched.length - labelsDifferent.length;
  const relationMissing = [...pool.values()].flat();
  const unresolved = todo.map((x) => x.id);
  const boundaryDenominator =
    answer.annotations.length + work.annotations.length;
  const relationDenominator = answer.relations.length + work.relations.length;
  const metrics = {
    boundaries: {
      rate: rate(matched.length, boundaryDenominator),
      matched: matched.length,
      answerCount: answer.annotations.length,
      workCount: work.annotations.length,
      sampleSize: boundaryDenominator,
      missing: missing.length,
      extra: work.annotations.length - used.size,
      review: review.length,
      basis: "2×精确区间匹配数/(参考命题数+提交命题数)",
    },
    labels: {
      rate: ratio(labelMatched, matched.length),
      matched: labelMatched,
      different: labelsDifferent.length,
      sampleSize: matched.length,
      basis: "标签一致数/已匹配命题数",
    },
    relations: {
      rate: rate(pairs.length, relationDenominator),
      matched: pairs.length,
      answerCount: answer.relations.length,
      workCount: work.relations.length,
      sampleSize: relationDenominator,
      missing: relationMissing.length,
      extra: unmatched.length,
      unresolved: unresolved.length,
      basis: "2×唯一匹配关系数/(参考关系数+提交关系数)",
    },
    assumptions: MATCH_ASSUMPTIONS,
  };
  return {
    boundaries: {
      matched,
      missing,
      review,
      extra: work.annotations.filter((x) => !used.has(x.id)).map((x) => x.id),
    },
    labels: {
      matched: labelMatched,
      different: labelsDifferent,
    },
    relations: {
      matched: pairs,
      missing: relationMissing,
      extra: unmatched,
      unresolved,
    },
    metrics,
    assumptions: MATCH_ASSUMPTIONS,
  };
}
