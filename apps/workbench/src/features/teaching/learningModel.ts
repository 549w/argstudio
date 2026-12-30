import type { components } from "@arg/contracts";
import type { ApiResult } from "../../api";

export type LearningRow = ApiResult<"filterLearning">[number];
export type LearningStudent = LearningRow["students"][number];
export type GradeReport = components["schemas"]["GradeReport"];

export type LearningMetric = {
  rate: number | null;
  matched: number;
  sample: number;
};

export type LearningStudentStatus =
  "unsubmitted" | "pending" | "graded" | "partial" | "missing-reference";

export type LearningStudentRow = {
  key: string;
  actor: string;
  name: string;
  itemId: string;
  itemTitle: string;
  copy: string;
  submission: string | null;
  version: string | null;
  submittedCount: number;
  totalCount: number;
  boundaries: LearningMetric;
  labels: LearningMetric;
  relations: LearningMetric;
  status: LearningStudentStatus;
  report: GradeReport | null;
};

export type LearningSummary = {
  due: number;
  submitted: number;
  graded: number;
  pending: number;
  boundaries: LearningMetric;
  labels: LearningMetric;
  relations: LearningMetric;
  answerVersions: string[];
  scopeLabel: string;
};

export type LearningModel = {
  students: LearningStudentRow[];
  summary: LearningSummary;
  scopeRows: LearningRow[];
};

const emptyMetric = (): LearningMetric => ({
  rate: null,
  matched: 0,
  sample: 0,
});

export function learningItemTitle(
  row: Pick<LearningRow, "metadata">,
  index = 0,
) {
  const title = row.metadata?.title;
  if (typeof title === "string" && title.trim()) return title.trim();
  const cause = row.metadata?.cause;
  if (typeof cause === "string" && cause.trim()) return cause.trim();
  return `练习 ${index + 1}`;
}

function metricsOf(report: GradeReport | null | undefined) {
  const metrics = report?.differences?.metrics;
  if (!metrics)
    return {
      boundaries: emptyMetric(),
      labels: emptyMetric(),
      relations: emptyMetric(),
    };
  return {
    boundaries: {
      rate: metrics.boundaries.rate ?? null,
      matched: metrics.boundaries.matched,
      sample: metrics.boundaries.sampleSize,
    },
    labels: {
      rate: metrics.labels.rate ?? null,
      matched: metrics.labels.matched,
      sample: metrics.labels.sampleSize,
    },
    relations: {
      rate: metrics.relations.rate ?? null,
      matched: metrics.relations.matched,
      sample: metrics.relations.sampleSize,
    },
  };
}

function addMetric(target: LearningMetric, source: LearningMetric) {
  target.matched += source.matched;
  target.sample += source.sample;
}

export function percentText(metric: LearningMetric) {
  if (metric.rate === null || metric.sample <= 0) return "—";
  return `${Math.round(metric.rate * 100)}%`;
}

function rateFromTotals(metric: LearningMetric): LearningMetric {
  return {
    ...metric,
    rate: metric.sample > 0 ? metric.matched / metric.sample : null,
  };
}

function isMissingReference(report: GradeReport | null) {
  if (!report) return false;
  const metrics = metricsOf(report);
  return (
    metrics.boundaries.sample === 0 &&
    metrics.labels.sample === 0 &&
    metrics.relations.sample === 0
  );
}

function studentRow(
  student: LearningStudent,
  actor: string,
  name: string,
  item: Pick<LearningRow, "item" | "metadata">,
  itemTitle: string,
): LearningStudentRow {
  const report = student.report ?? null;
  const metrics = metricsOf(report);
  const submitted = Boolean(student.submission);
  const status: LearningStudentStatus = !submitted
    ? "unsubmitted"
    : !report
      ? "pending"
      : isMissingReference(report)
        ? "missing-reference"
        : "graded";
  return {
    key: `${item.item}:${actor}`,
    actor,
    name,
    itemId: item.item,
    itemTitle,
    copy: student.copy,
    submission: student.submission ?? null,
    version: student.version ?? null,
    submittedCount: submitted ? 1 : 0,
    totalCount: 1,
    boundaries: metrics.boundaries,
    labels: metrics.labels,
    relations: metrics.relations,
    status,
    report,
  };
}

export function buildLearningModel(
  rows: LearningRow[],
  scopeItem: string,
  names: ReadonlyMap<string, string>,
): LearningModel {
  const all = scopeItem === "__all__";
  const scopeRows = all ? rows : rows.filter((row) => row.item === scopeItem);
  const students: LearningStudentRow[] = [];
  const itemTitles = new Map(
    rows.map((row, index) => [row.item, learningItemTitle(row, index)]),
  );

  if (!all) {
    const row = scopeRows[0];
    if (row) {
      const title = itemTitles.get(row.item) ?? "练习";
      for (const student of row.students) {
        students.push(
          studentRow(
            student,
            student.actor,
            names.get(student.actor) ?? student.actor,
            row,
            title,
          ),
        );
      }
    }
  } else {
    const actors = new Map<string, LearningStudentRow[]>();
    for (const row of rows) {
      const title = itemTitles.get(row.item) ?? "练习";
      for (const student of row.students) {
        const list = actors.get(student.actor) ?? [];
        list.push(
          studentRow(
            student,
            student.actor,
            names.get(student.actor) ?? student.actor,
            row,
            title,
          ),
        );
        actors.set(student.actor, list);
      }
    }
    for (const [actor, entries] of actors) {
      const submitted = entries.filter((entry) => entry.submission);
      const graded = entries.filter((entry) => entry.report);
      const boundaries = emptyMetric();
      const labels = emptyMetric();
      const relations = emptyMetric();
      for (const entry of entries) {
        if (!entry.report) continue;
        addMetric(boundaries, entry.boundaries);
        addMetric(labels, entry.labels);
        addMetric(relations, entry.relations);
      }
      const earliestSubmitted = submitted[0];
      const latestGraded = graded.at(-1);
      const status: LearningStudentStatus = !submitted.length
        ? "unsubmitted"
        : !graded.length
          ? "pending"
          : graded.length === submitted.length
            ? graded.every((entry) => entry.status === "missing-reference")
              ? "missing-reference"
              : "graded"
            : "partial";
      students.push({
        key: `all:${actor}`,
        actor,
        name: names.get(actor) ?? actor,
        itemId: earliestSubmitted?.itemId ?? entries[0]!.itemId,
        itemTitle: earliestSubmitted?.itemTitle ?? entries[0]!.itemTitle,
        copy: earliestSubmitted?.copy ?? entries[0]!.copy,
        submission:
          earliestSubmitted?.submission ?? entries[0]!.submission ?? null,
        version: earliestSubmitted?.version ?? entries[0]!.version ?? null,
        submittedCount: submitted.length,
        totalCount: entries.length,
        boundaries: rateFromTotals(boundaries),
        labels: rateFromTotals(labels),
        relations: rateFromTotals(relations),
        status,
        report: latestGraded?.report ?? null,
      });
    }
  }

  students.sort(
    (left, right) =>
      left.name.localeCompare(right.name, "zh-CN") ||
      left.actor.localeCompare(right.actor),
  );

  const summaryMetric = () => emptyMetric();
  const boundaries = summaryMetric();
  const labels = summaryMetric();
  const relations = summaryMetric();
  const answerVersions = new Set<string>();
  let due = 0;
  let submitted = 0;
  let graded = 0;
  for (const row of scopeRows) {
    due += row.students.length;
    for (const student of row.students) {
      if (student.submission) submitted += 1;
      if (student.report) {
        graded += 1;
        const metrics = metricsOf(student.report);
        addMetric(boundaries, metrics.boundaries);
        addMetric(labels, metrics.labels);
        addMetric(relations, metrics.relations);
        if (student.report.answerVersion)
          answerVersions.add(student.report.answerVersion);
      }
    }
  }
  return {
    students,
    scopeRows,
    summary: {
      due,
      submitted,
      graded,
      pending: Math.max(0, submitted - graded),
      boundaries: rateFromTotals(boundaries),
      labels: rateFromTotals(labels),
      relations: rateFromTotals(relations),
      answerVersions: [...answerVersions].sort(),
      scopeLabel: all
        ? `全部练习（${rows.length} 份）`
        : (itemTitles.get(scopeItem) ?? "当前练习"),
    },
  };
}
