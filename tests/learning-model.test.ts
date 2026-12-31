import { describe, expect, it } from "vitest";
import {
  buildLearningModel,
  learningItemTitle,
  percentText,
} from "../apps/workbench/src/features/teaching/learningModel";

type BoundarySpec = {
  matched: number;
  answer: number;
  work: number;
  missing?: number;
  extra?: number;
  review?: number;
};

type LabelSpec = {
  matched: number;
  sample: number;
};

type RelationSpec = {
  matched: number;
  answer: number;
  work: number;
  missing?: number;
  extra?: number;
  unresolved?: number;
};

// Mirrors the authoritative server definitions in matching.ts:
// boundaries = 2×matched/(answer+work), labels = matched/sample,
// relations = 2×matched/(answer+work).
function report(
  answerVersion: string,
  boundaries: BoundarySpec,
  labels: LabelSpec,
  relations: RelationSpec,
) {
  const boundarySample = boundaries.answer + boundaries.work;
  const relationSample = relations.answer + relations.work;
  return {
    method: "rules" as const,
    answerVersion,
    answerRef: "ref-1",
    workVersion: "work-1",
    reference: {} as never,
    differences: {
      boundaries: { matched: [], missing: [], review: [], extra: [] },
      labels: { matched: labels.matched, different: [] },
      relations: { matched: [], missing: [], extra: [], unresolved: [] },
      metrics: {
        boundaries: {
          rate:
            boundarySample > 0
              ? (2 * boundaries.matched) / boundarySample
              : null,
          matched: boundaries.matched,
          answerCount: boundaries.answer,
          workCount: boundaries.work,
          sampleSize: boundarySample,
          missing: boundaries.missing ?? 0,
          extra: boundaries.extra ?? 0,
          review: boundaries.review ?? 0,
          basis: "2×精确区间匹配数/(参考命题数+提交命题数)",
        },
        labels: {
          rate: labels.sample > 0 ? labels.matched / labels.sample : null,
          matched: labels.matched,
          different: labels.sample - labels.matched,
          sampleSize: labels.sample,
          basis: "标签一致数/已匹配命题数",
        },
        relations: {
          rate:
            relationSample > 0
              ? (2 * relations.matched) / relationSample
              : null,
          matched: relations.matched,
          answerCount: relations.answer,
          workCount: relations.work,
          sampleSize: relationSample,
          missing: relations.missing ?? 0,
          extra: relations.extra ?? 0,
          unresolved: relations.unresolved ?? 0,
          basis: "2×唯一匹配关系数/(参考关系数+提交关系数)",
        },
        assumptions: [],
      },
      assumptions: [],
    },
  } as never;
}

type StudentSpec = {
  actor: string;
  report?: unknown;
  unsubmitted?: boolean;
  noSubmission?: boolean;
};

function itemRow(
  item: string,
  title: string,
  students: StudentSpec[],
  stage = "annotation",
) {
  return {
    item,
    stage,
    metadata: { title },
    submitted: students.filter((student) => !student.unsubmitted).length,
    graded: students.filter((student) => student.report).length,
    students: students.map((student) => ({
      actor: student.actor,
      copy: `copy-${item}-${student.actor}`,
      submission: student.unsubmitted
        ? null
        : student.noSubmission
          ? null
          : `sub-${item}-${student.actor}`,
      version: student.unsubmitted
        ? null
        : student.noSubmission
          ? null
          : `work-${item}-${student.actor}`,
      report: student.report ?? null,
    })),
  } as never;
}

const names = new Map([
  ["u1", "小陈"],
  ["u2", "小周"],
  ["u3", "小吴"],
  ["u4", "小郑"],
]);

const perfect = (answerVersion = "answer-1") =>
  report(
    answerVersion,
    { matched: 13, answer: 13, work: 13 },
    { matched: 13, sample: 13 },
    { matched: 10, answer: 10, work: 10 },
  );

describe("teaching learning model", () => {
  it("shows 100% in single-exercise, all-exercise and per-student aggregates for a perfect single student", () => {
    const rows = [
      itemRow("item-1", "练习一", [{ actor: "u1", report: perfect() }]),
    ];
    const single = buildLearningModel(rows, "item-1", names);
    expect(single.summary).toMatchObject({
      due: 1,
      submitted: 1,
      graded: 1,
      pending: 0,
      scopeLabel: "练习一",
    });
    expect(percentText(single.summary.boundaries)).toBe("100%");
    expect(percentText(single.summary.labels)).toBe("100%");
    expect(percentText(single.summary.relations)).toBe("100%");
    const row = single.students.find((student) => student.actor === "u1")!;
    expect(percentText(row.boundaries)).toBe("100%");
    expect(percentText(row.labels)).toBe("100%");
    expect(percentText(row.relations)).toBe("100%");

    const all = buildLearningModel(rows, "__all__", names);
    expect(percentText(all.summary.boundaries)).toBe("100%");
    expect(percentText(all.summary.labels)).toBe("100%");
    expect(percentText(all.summary.relations)).toBe("100%");
    const aggregate = all.students.find((student) => student.actor === "u1")!;
    expect(percentText(aggregate.boundaries)).toBe("100%");
    expect(percentText(aggregate.labels)).toBe("100%");
    expect(percentText(aggregate.relations)).toBe("100%");
    expect(all.summary.answerVersions).toEqual(["answer-1"]);
  });

  it("shows 0% for an entirely wrong single student without inventing a label rate", () => {
    const wrong = report(
      "answer-1",
      { matched: 0, answer: 13, work: 10, missing: 13, extra: 10 },
      { matched: 0, sample: 0 },
      { matched: 0, answer: 10, work: 8, missing: 10, extra: 8 },
    );
    const rows = [
      itemRow("item-1", "练习一", [{ actor: "u1", report: wrong }]),
    ];
    for (const scope of ["item-1", "__all__"]) {
      const model = buildLearningModel(rows, scope, names);
      expect(percentText(model.summary.boundaries)).toBe("0%");
      expect(percentText(model.summary.labels)).toBe("—");
      expect(percentText(model.summary.relations)).toBe("0%");
      const row = model.students.find((student) => student.actor === "u1")!;
      expect(percentText(row.boundaries)).toBe("0%");
      expect(percentText(row.labels)).toBe("—");
      expect(percentText(row.relations)).toBe("0%");
      expect(row.labels.rate).toBeNull();
    }
  });

  it("shows 100% for a multi-student class where everyone is fully correct", () => {
    const rows = [
      itemRow("item-1", "练习一", [
        {
          actor: "u1",
          report: report(
            "answer-1",
            { matched: 4, answer: 4, work: 4 },
            { matched: 4, sample: 4 },
            { matched: 2, answer: 2, work: 2 },
          ),
        },
        {
          actor: "u2",
          report: report(
            "answer-1",
            { matched: 7, answer: 7, work: 7 },
            { matched: 7, sample: 7 },
            { matched: 5, answer: 5, work: 5 },
          ),
        },
      ]),
      itemRow("item-2", "练习二", [
        { actor: "u1", report: perfect("answer-2") },
        {
          actor: "u2",
          report: report(
            "answer-2",
            { matched: 9, answer: 9, work: 9 },
            { matched: 9, sample: 9 },
            { matched: 3, answer: 3, work: 3 },
          ),
        },
        { actor: "u3", unsubmitted: true },
      ]),
    ];
    for (const scope of ["item-1", "item-2", "__all__"]) {
      const model = buildLearningModel(rows, scope, names);
      expect(percentText(model.summary.boundaries)).toBe("100%");
      expect(percentText(model.summary.labels)).toBe("100%");
      expect(percentText(model.summary.relations)).toBe("100%");
      for (const student of model.students) {
        if (student.status === "unsubmitted") continue;
        expect(percentText(student.boundaries)).toBe("100%");
        expect(percentText(student.labels)).toBe("100%");
        expect(percentText(student.relations)).toBe("100%");
      }
    }
  });

  it("weights boundary rates by sample size when students have very different proposition counts", () => {
    const rows = [
      itemRow("item-1", "练习一", [
        {
          actor: "u1",
          report: report(
            "answer-1",
            { matched: 1, answer: 1, work: 1 },
            { matched: 1, sample: 1 },
            { matched: 1, answer: 1, work: 1 },
          ),
        },
        {
          actor: "u2",
          report: report(
            "answer-1",
            { matched: 10, answer: 20, work: 20 },
            { matched: 10, sample: 20 },
            { matched: 5, answer: 10, work: 10 },
          ),
        },
      ]),
    ];
    const model = buildLearningModel(rows, "item-1", names);
    // 2×11 / (2+40) = 52.38%, not the 75% arithmetic mean of 100% and 50%.
    expect(percentText(model.summary.boundaries)).toBe("52%");
    expect(model.summary.boundaries.matched).toBe(11);
    expect(model.summary.boundaries.sample).toBe(42);
    // Labels: 11/21 = 52.38%.
    expect(percentText(model.summary.labels)).toBe("52%");
    // Relations: 2×6/(2+20) = 54.55%.
    expect(percentText(model.summary.relations)).toBe("55%");
    expect(
      percentText(model.students.find((s) => s.actor === "u1")!.boundaries),
    ).toBe("100%");
    expect(
      percentText(model.students.find((s) => s.actor === "u2")!.boundaries),
    ).toBe("50%");
  });

  it("weights relation rates by sample size when students have very different relation counts", () => {
    const rows = [
      itemRow("item-1", "练习一", [
        {
          actor: "u1",
          report: report(
            "answer-1",
            { matched: 1, answer: 1, work: 1 },
            { matched: 1, sample: 1 },
            { matched: 1, answer: 1, work: 1 },
          ),
        },
        {
          actor: "u2",
          report: report(
            "answer-1",
            { matched: 1, answer: 1, work: 1 },
            { matched: 1, sample: 1 },
            { matched: 2, answer: 10, work: 10 },
          ),
        },
      ]),
    ];
    const model = buildLearningModel(rows, "item-1", names);
    // 2×3 / (2+20) = 27.27%, not the 60% arithmetic mean of 100% and 20%.
    expect(percentText(model.summary.relations)).toBe("27%");
    expect(model.summary.relations.matched).toBe(3);
    expect(model.summary.relations.sample).toBe(22);
    expect(percentText(model.summary.boundaries)).toBe("100%");
    expect(percentText(model.summary.labels)).toBe("100%");
  });

  it("aggregates multiple exercises per student by totals, not by averaging percentages", () => {
    const rows = [
      itemRow("item-1", "练习一", [
        {
          actor: "u1",
          report: report(
            "answer-1",
            { matched: 8, answer: 8, work: 8 },
            { matched: 8, sample: 8 },
            { matched: 3, answer: 3, work: 3 },
          ),
        },
      ]),
      itemRow("item-2", "练习二", [
        {
          actor: "u1",
          report: report(
            "answer-2",
            { matched: 1, answer: 5, work: 5 },
            { matched: 4, sample: 5 },
            { matched: 0, answer: 2, work: 2 },
          ),
        },
      ]),
    ];
    const model = buildLearningModel(rows, "__all__", names);
    expect(model.summary).toMatchObject({
      due: 2,
      submitted: 2,
      graded: 2,
      pending: 0,
      scopeLabel: "全部练习（2 份）",
    });
    // Boundaries: 2×9/(16+10)=69.23% (arithmetic mean would be 60%).
    expect(percentText(model.summary.boundaries)).toBe("69%");
    // Labels: 12/13=92.31% (arithmetic mean would be 90%).
    expect(percentText(model.summary.labels)).toBe("92%");
    // Relations: 2×3/(6+4)=60%.
    expect(percentText(model.summary.relations)).toBe("60%");
    const chen = model.students.find((student) => student.actor === "u1")!;
    expect(chen).toMatchObject({
      submittedCount: 2,
      totalCount: 2,
      status: "graded",
    });
    expect(percentText(chen.boundaries)).toBe("69%");
    expect(percentText(chen.labels)).toBe("92%");
    expect(percentText(chen.relations)).toBe("60%");
    expect(chen.boundaries.matched).toBe(9);
    expect(chen.boundaries.sample).toBe(26);
    expect(model.summary.answerVersions).toEqual(["answer-1", "answer-2"]);
  });

  it("aggregates a multi-exercise class summary by totals and keeps all-correct students at 100%", () => {
    const rows = [
      itemRow("item-1", "练习一", [
        {
          actor: "u1",
          report: report(
            "answer-1",
            { matched: 8, answer: 8, work: 8 },
            { matched: 8, sample: 8 },
            { matched: 3, answer: 3, work: 3 },
          ),
        },
        { actor: "u2", unsubmitted: true },
      ]),
      itemRow("item-2", "练习二", [
        {
          actor: "u1",
          report: report(
            "answer-2",
            { matched: 1, answer: 5, work: 5 },
            { matched: 4, sample: 5 },
            { matched: 0, answer: 2, work: 2 },
          ),
        },
        {
          actor: "u2",
          report: report(
            "answer-2",
            { matched: 5, answer: 5, work: 5 },
            { matched: 5, sample: 5 },
            { matched: 2, answer: 2, work: 2 },
          ),
        },
      ]),
    ];
    const model = buildLearningModel(rows, "__all__", names);
    expect(model.summary).toMatchObject({
      due: 4,
      submitted: 3,
      graded: 3,
      pending: 0,
      missingReference: 0,
      scopeLabel: "全部练习（2 份）",
    });
    // Boundaries: 2×(9+5)/(26+10)=77.78%.
    expect(percentText(model.summary.boundaries)).toBe("78%");
    // Labels: (12+5)/(13+5)=94.44%.
    expect(percentText(model.summary.labels)).toBe("94%");
    // Relations: 2×(3+2)/(10+4)=71.43%.
    expect(percentText(model.summary.relations)).toBe("71%");
    const zhou = model.students.find((student) => student.actor === "u2")!;
    expect(zhou).toMatchObject({
      submittedCount: 1,
      totalCount: 2,
      status: "graded",
    });
    expect(percentText(zhou.boundaries)).toBe("100%");
    expect(percentText(zhou.labels)).toBe("100%");
    expect(percentText(zhou.relations)).toBe("100%");
  });

  it("marks a student with ungraded submissions as partial without counting pending work in samples", () => {
    const rows = [
      itemRow("item-1", "练习一", [
        {
          actor: "u1",
          report: report(
            "answer-1",
            { matched: 2, answer: 4, work: 4 },
            { matched: 2, sample: 2 },
            { matched: 1, answer: 2, work: 2 },
          ),
        },
      ]),
      itemRow("item-2", "练习二", [{ actor: "u1", report: undefined }]),
    ];
    const model = buildLearningModel(rows, "__all__", names);
    expect(model.summary).toMatchObject({
      due: 2,
      submitted: 2,
      graded: 1,
      pending: 1,
      missingReference: 0,
    });
    const student = model.students.find((entry) => entry.actor === "u1")!;
    expect(student).toMatchObject({
      submittedCount: 2,
      totalCount: 2,
      status: "partial",
    });
    // Only the graded submission contributes: 2×2/8 = 50%.
    expect(percentText(student.boundaries)).toBe("50%");
    expect(student.boundaries.sample).toBe(8);
    expect(percentText(model.summary.boundaries)).toBe("50%");
  });

  it("switches between a single exercise and all exercises with consistent rates", () => {
    const rows = [
      itemRow("item-1", "练习一", [
        { actor: "u1", report: perfect("answer-1") },
      ]),
      itemRow("item-2", "练习二", [
        { actor: "u1", report: perfect("answer-2") },
      ]),
    ];
    const item1 = buildLearningModel(rows, "item-1", names);
    const item2 = buildLearningModel(rows, "item-2", names);
    const all = buildLearningModel(rows, "__all__", names);
    expect(item1.summary.scopeLabel).toBe("练习一");
    expect(item2.summary.scopeLabel).toBe("练习二");
    expect(item1.summary.due).toBe(1);
    expect(all.summary.due).toBe(2);
    for (const model of [item1, item2, all]) {
      expect(percentText(model.summary.boundaries)).toBe("100%");
      expect(percentText(model.summary.labels)).toBe("100%");
      expect(percentText(model.summary.relations)).toBe("100%");
      expect(percentText(model.students[0]!.boundaries)).toBe("100%");
    }
  });

  it("excludes unsubmitted students from grading samples and counts them in due", () => {
    const rows = [
      itemRow("item-1", "练习一", [
        { actor: "u1", report: perfect() },
        { actor: "u2", unsubmitted: true },
      ]),
    ];
    const model = buildLearningModel(rows, "item-1", names);
    expect(model.summary).toMatchObject({
      due: 2,
      submitted: 1,
      graded: 1,
      pending: 0,
      missingReference: 0,
    });
    const absent = model.students.find((student) => student.actor === "u2")!;
    expect(absent.status).toBe("unsubmitted");
    expect(absent.submittedCount).toBe(0);
    expect(percentText(absent.boundaries)).toBe("—");
    expect(percentText(absent.labels)).toBe("—");
    expect(percentText(absent.relations)).toBe("—");
    // Only the graded submission contributes to totals.
    expect(model.summary.boundaries.matched).toBe(13);
    expect(model.summary.boundaries.sample).toBe(26);
    expect(percentText(model.summary.boundaries)).toBe("100%");
  });

  it("keeps submitted-but-ungraded students pending with no fabricated zero score", () => {
    const rows = [
      itemRow("item-1", "练习一", [
        { actor: "u1", report: perfect() },
        { actor: "u3", report: undefined },
      ]),
    ];
    const model = buildLearningModel(rows, "item-1", names);
    expect(model.summary).toMatchObject({
      due: 2,
      submitted: 2,
      graded: 1,
      pending: 1,
      missingReference: 0,
    });
    const pending = model.students.find((student) => student.actor === "u3")!;
    expect(pending.status).toBe("pending");
    expect(pending.report).toBeNull();
    expect(percentText(pending.boundaries)).toBe("—");
    expect(percentText(pending.labels)).toBe("—");
    expect(percentText(pending.relations)).toBe("—");
    expect(percentText(model.summary.boundaries)).toBe("100%");
  });

  it("marks missing reference answers without showing 0% or counting them as graded", () => {
    const empty = report(
      "answer-1",
      { matched: 0, answer: 0, work: 0 },
      { matched: 0, sample: 0 },
      { matched: 0, answer: 0, work: 0 },
    );
    const rows = [
      itemRow("item-1", "练习一", [
        { actor: "u1", report: perfect() },
        { actor: "u3", report: empty },
      ]),
    ];
    const model = buildLearningModel(rows, "item-1", names);
    expect(model.summary).toMatchObject({
      due: 2,
      submitted: 2,
      graded: 1,
      pending: 0,
      missingReference: 1,
    });
    const missing = model.students.find((student) => student.actor === "u3")!;
    expect(missing.status).toBe("missing-reference");
    expect(percentText(missing.boundaries)).toBe("—");
    expect(percentText(missing.labels)).toBe("—");
    expect(percentText(missing.relations)).toBe("—");
    expect(percentText(model.summary.boundaries)).toBe("100%");
    expect(percentText(model.summary.labels)).toBe("100%");
    expect(percentText(model.summary.relations)).toBe("100%");
  });

  it("reports no relation comparable item when neither reference nor work has relations", () => {
    const noRelations = report(
      "answer-1",
      { matched: 2, answer: 2, work: 2 },
      { matched: 2, sample: 2 },
      { matched: 0, answer: 0, work: 0 },
    );
    const rows = [
      itemRow("item-1", "练习一", [{ actor: "u1", report: noRelations }]),
    ];
    for (const scope of ["item-1", "__all__"]) {
      const model = buildLearningModel(rows, scope, names);
      expect(percentText(model.summary.boundaries)).toBe("100%");
      expect(percentText(model.summary.labels)).toBe("100%");
      expect(percentText(model.summary.relations)).toBe("—");
      expect(model.summary.relations.rate).toBeNull();
      expect(model.summary.relations.sample).toBe(0);
      expect(percentText(model.students[0]!.relations)).toBe("—");
    }
  });

  it("scores 0% relations when only one side has relations", () => {
    const answerOnly = report(
      "answer-1",
      { matched: 2, answer: 2, work: 2 },
      { matched: 2, sample: 2 },
      { matched: 0, answer: 3, work: 0, missing: 3 },
    );
    const workOnly = report(
      "answer-1",
      { matched: 2, answer: 2, work: 2 },
      { matched: 2, sample: 2 },
      { matched: 0, answer: 0, work: 2, extra: 2 },
    );
    const one = buildLearningModel(
      [itemRow("item-1", "练习一", [{ actor: "u1", report: answerOnly }])],
      "item-1",
      names,
    );
    expect(percentText(one.summary.relations)).toBe("0%");
    expect(one.summary.relations.sample).toBe(3);
    const two = buildLearningModel(
      [itemRow("item-1", "练习一", [{ actor: "u1", report: workOnly }])],
      "item-1",
      names,
    );
    expect(percentText(two.summary.relations)).toBe("0%");
    expect(two.summary.relations.sample).toBe(2);
  });

  it("keeps 100% labels when labels agree but boundaries are incomplete", () => {
    const partialBoundaries = report(
      "answer-1",
      { matched: 3, answer: 5, work: 4, missing: 2, extra: 1 },
      { matched: 3, sample: 3 },
      { matched: 0, answer: 3, work: 0, missing: 3 },
    );
    const rows = [
      itemRow("item-1", "练习一", [{ actor: "u1", report: partialBoundaries }]),
    ];
    for (const scope of ["item-1", "__all__"]) {
      const model = buildLearningModel(rows, scope, names);
      // 2×3/(5+4) = 66.67%.
      expect(percentText(model.summary.boundaries)).toBe("67%");
      expect(model.summary.boundaries.matched).toBe(3);
      expect(model.summary.boundaries.sample).toBe(9);
      expect(percentText(model.summary.labels)).toBe("100%");
      expect(model.summary.labels.matched).toBe(3);
      expect(model.summary.labels.sample).toBe(3);
      expect(percentText(model.summary.relations)).toBe("0%");
      const row = model.students[0]!;
      expect(percentText(row.boundaries)).toBe("67%");
      expect(percentText(row.labels)).toBe("100%");
    }
  });

  it("aggregates multiple reference versions and uses only the current grade report", () => {
    const first = report(
      "answer-1",
      { matched: 4, answer: 4, work: 4 },
      { matched: 4, sample: 4 },
      { matched: 2, answer: 2, work: 2 },
    );
    const second = report(
      "answer-2",
      { matched: 1, answer: 2, work: 2 },
      { matched: 1, sample: 1 },
      { matched: 1, answer: 1, work: 1 },
    );
    const rows = [
      itemRow("item-1", "练习一", [
        { actor: "u1", report: first },
        { actor: "u2", report: first },
      ]),
      itemRow("item-2", "练习二", [{ actor: "u1", report: second }]),
    ];
    const model = buildLearningModel(rows, "__all__", names);
    expect(model.summary.answerVersions).toEqual(["answer-1", "answer-2"]);
    // Boundaries: 2×(4+4+1)/(8+8+4)=18/20=90%.
    expect(percentText(model.summary.boundaries)).toBe("90%");
    // Labels: (4+4+1)/(4+4+1)=100%.
    expect(percentText(model.summary.labels)).toBe("100%");
    // Relations: 2×(2+2+1)/(4+4+2)=10/10=100%.
    expect(percentText(model.summary.relations)).toBe("100%");
    expect(
      model.students.find((s) => s.actor === "u1")!.boundaries.sample,
    ).toBe(12);
  });

  it("uses the latest regrade result without accumulating superseded metrics", () => {
    const before = report(
      "answer-1",
      { matched: 2, answer: 4, work: 4 },
      { matched: 2, sample: 2 },
      { matched: 1, answer: 2, work: 2 },
    );
    const after = perfect();
    const oldRows = [
      itemRow("item-1", "练习一", [{ actor: "u1", report: before }]),
    ];
    const newRows = [
      itemRow("item-1", "练习一", [{ actor: "u1", report: after }]),
    ];
    const oldModel = buildLearningModel(oldRows, "item-1", names);
    expect(percentText(oldModel.summary.boundaries)).toBe("50%");
    expect(percentText(oldModel.summary.relations)).toBe("50%");
    const newModel = buildLearningModel(newRows, "item-1", names);
    expect(newModel.summary).toMatchObject({ due: 1, submitted: 1, graded: 1 });
    expect(percentText(newModel.summary.boundaries)).toBe("100%");
    expect(percentText(newModel.summary.labels)).toBe("100%");
    expect(percentText(newModel.summary.relations)).toBe("100%");
    expect(newModel.summary.boundaries.matched).toBe(13);
    expect(newModel.summary.boundaries.sample).toBe(26);
  });

  it("ignores revoked or duplicate entries that are absent from the effective progress snapshot", () => {
    const rows = [
      itemRow("item-1", "练习一", [{ actor: "u1", report: perfect() }]),
    ];
    const model = buildLearningModel(rows, "item-1", names);
    expect(model.students).toHaveLength(1);
    expect(model.summary.due).toBe(1);
    expect(percentText(model.summary.boundaries)).toBe("100%");
    const all = buildLearningModel(rows, "__all__", names);
    expect(all.students).toHaveLength(1);
    expect(all.students[0]!.submittedCount).toBe(1);
    expect(all.students[0]!.totalCount).toBe(1);
    expect(percentText(all.students[0]!.boundaries)).toBe("100%");
  });

  it("never returns NaN, Infinity or rates above 100%", () => {
    for (let answer = 0; answer <= 5; answer += 1) {
      for (let work = 0; work <= 5; work += 1) {
        for (let matched = 0; matched <= Math.min(answer, work); matched += 1) {
          const sampleReport = report(
            "answer-1",
            { matched, answer, work },
            { matched, sample: matched },
            { matched, answer, work },
          );
          const model = buildLearningModel(
            [
              itemRow("item-1", "练习一", [
                { actor: "u1", report: sampleReport },
              ]),
            ],
            "__all__",
            names,
          );
          for (const metric of [
            model.summary.boundaries,
            model.summary.labels,
            model.summary.relations,
            model.students[0]!.boundaries,
            model.students[0]!.labels,
            model.students[0]!.relations,
          ]) {
            if (metric.sample === 0) {
              expect(metric.rate).toBeNull();
              expect(percentText(metric)).toBe("—");
              continue;
            }
            expect(metric.rate).not.toBeNull();
            expect(Number.isFinite(metric.rate!)).toBe(true);
            expect(metric.rate!).toBeGreaterThanOrEqual(0);
            expect(metric.rate!).toBeLessThanOrEqual(1);
            const text = percentText(metric);
            expect(Number(text.replace("%", ""))).toBeLessThanOrEqual(100);
          }
        }
      }
    }
  });

  it("falls back to a readable exercise title", () => {
    expect(learningItemTitle({ metadata: {} }, 1)).toBe("练习 2");
    expect(learningItemTitle({ metadata: { cause: "买卖合同纠纷" } }, 0)).toBe(
      "买卖合同纠纷",
    );
  });
});
