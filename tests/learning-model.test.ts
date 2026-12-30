import { describe, expect, it } from "vitest";
import {
  buildLearningModel,
  learningItemTitle,
  percentText,
} from "../apps/workbench/src/features/teaching/learningModel";

function report(
  answerVersion: string,
  boundaries: [number, number],
  labels: [number, number],
  relations: [number, number],
) {
  return {
    method: "rules" as const,
    answerVersion,
    answerRef: "ref-1",
    workVersion: "work-1",
    reference: {} as never,
    differences: {
      boundaries: { matched: [], missing: [], review: [], extra: [] },
      labels: { matched: 0, different: [] },
      relations: { matched: [], missing: [], extra: [], unresolved: [] },
      metrics: {
        boundaries: {
          rate: boundaries[1] ? boundaries[0] / boundaries[1] : null,
          matched: boundaries[0],
          answerCount: boundaries[1],
          workCount: boundaries[1],
          sampleSize: boundaries[1],
          missing: 0,
          extra: 0,
          review: 0,
          basis: "按文本区间",
        },
        labels: {
          rate: labels[1] ? labels[0] / labels[1] : null,
          matched: labels[0],
          different: labels[1] - labels[0],
          sampleSize: labels[1],
          basis: "按标签一致",
        },
        relations: {
          rate: relations[1] ? relations[0] / relations[1] : null,
          matched: relations[0],
          answerCount: relations[1],
          workCount: relations[1],
          sampleSize: relations[1],
          missing: 0,
          extra: 0,
          unresolved: 0,
          basis: "按关系结构",
        },
        assumptions: [],
      },
      assumptions: [],
    },
  };
}

function rows() {
  return [
    {
      item: "item-1",
      stage: "annotation",
      metadata: { title: "练习一" },
      submitted: 2,
      graded: 1,
      students: [
        {
          actor: "u1",
          copy: "copy-1",
          submission: "sub-1",
          version: "v1",
          report: report("answer-1", [2, 2], [1, 2], [1, 1]),
        },
        {
          actor: "u2",
          copy: "copy-2",
          submission: null,
          version: null,
          report: null,
        },
        {
          actor: "u3",
          copy: "copy-3",
          submission: "sub-3",
          version: "v3",
          report: null,
        },
      ],
    },
  ];
}

const names = new Map([
  ["u1", "小陈"],
  ["u2", "小周"],
  ["u3", "小吴"],
]);

describe("teaching learning model", () => {
  it("summarizes submission, pending review, graded counts and metrics", () => {
    const model = buildLearningModel(rows() as never, "item-1", names);
    expect(model.summary).toMatchObject({
      due: 3,
      submitted: 2,
      graded: 1,
      pending: 1,
      scopeLabel: "练习一",
    });
    expect(percentText(model.summary.boundaries)).toBe("100%");
    expect(percentText(model.summary.labels)).toBe("50%");
    expect(percentText(model.summary.relations)).toBe("100%");
    expect(model.summary.answerVersions).toEqual(["answer-1"]);
    expect(
      model.students.map((student) => [
        student.name,
        student.status,
        percentText(student.boundaries),
        percentText(student.labels),
      ]),
    ).toEqual([
      ["小陈", "graded", "100%", "50%"],
      ["小吴", "pending", "—", "—"],
      ["小周", "unsubmitted", "—", "—"],
    ]);
  });

  it("distinguishes missing reference answers from pending review", () => {
    const missing = rows();
    missing[0]!.students[2] = {
      actor: "u3",
      copy: "copy-3",
      submission: "sub-3",
      version: "v3",
      report: report("answer-1", [0, 0], [0, 0], [0, 0]) as never,
    };
    const model = buildLearningModel(missing as never, "item-1", names);
    expect(
      model.students.find((student) => student.actor === "u3")?.status,
    ).toBe("missing-reference");
    expect(model.summary.graded).toBe(2);
  });

  it("aggregates multiple exercises per student with explicit totals", () => {
    const multi = [
      ...rows(),
      {
        item: "item-2",
        stage: "annotation",
        metadata: { title: "练习二" },
        submitted: 1,
        graded: 1,
        students: [
          {
            actor: "u1",
            copy: "copy-1b",
            submission: "sub-1b",
            version: "v1b",
            report: report("answer-2", [1, 2], [1, 1], [0, 1]),
          },
          {
            actor: "u4",
            copy: "copy-4",
            submission: null,
            version: null,
            report: null,
          },
        ],
      },
    ];
    const model = buildLearningModel(multi as never, "__all__", names);
    expect(model.summary).toMatchObject({
      due: 5,
      submitted: 3,
      graded: 2,
      pending: 1,
      scopeLabel: "全部练习（2 份）",
    });
    expect(percentText(model.summary.boundaries)).toBe("75%");
    const chen = model.students.find((student) => student.actor === "u1")!;
    expect(chen).toMatchObject({
      submittedCount: 2,
      totalCount: 2,
      status: "graded",
    });
    expect(percentText(chen.boundaries)).toBe("75%");
    expect(percentText(chen.labels)).toBe("67%");
    expect(percentText(chen.relations)).toBe("50%");
    expect(model.summary.answerVersions).toEqual(["answer-1", "answer-2"]);
  });

  it("falls back to a readable exercise title", () => {
    expect(learningItemTitle({ metadata: {} }, 1)).toBe("练习 2");
    expect(learningItemTitle({ metadata: { cause: "买卖合同纠纷" } }, 0)).toBe(
      "买卖合同纠纷",
    );
  });
});
