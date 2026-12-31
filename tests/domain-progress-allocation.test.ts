import { describe, expect, it } from "vitest";
import {
  BalancedAllocationError,
  minimumSubmissionCount,
  planBalancedAllocation,
  researchDocumentProgress,
  reviewReadiness,
  summarizeResearchProgress,
  teachingTeacherProgress,
} from "../packages/domain/index.ts";

const base = {
  teaching: false,
  workflow: true,
  stage: "cut",
  closed: false,
  final: null,
  assigned: 2,
  submitted: 0,
  effectiveSubmitted: 0,
  exported: false,
};

describe("a document belongs to one primary macro phase", () => {
  it("keeps unified-cut review inside independent annotation and distinguishes output states", () => {
    expect(researchDocumentProgress(base)).toMatchObject({
      phase: "annotate",
      detail: "cutting",
      statusText: "命题划分 0/2",
    });
    expect(
      researchDocumentProgress({
        ...base,
        closed: true,
        submitted: 2,
        effectiveSubmitted: 2,
      }),
    ).toMatchObject({ phase: "annotate", detail: "unifying" });
    expect(
      researchDocumentProgress({
        ...base,
        stage: "annotation",
        submitted: 1,
        effectiveSubmitted: 1,
      }),
    ).toMatchObject({
      phase: "annotate",
      detail: "annotating",
      statusText: "结构化标注 1/2",
    });
    const reviewing = researchDocumentProgress({
      ...base,
      stage: "annotation",
      closed: true,
      submitted: 2,
      effectiveSubmitted: 2,
    });
    expect(reviewing).toMatchObject({ phase: "review", detail: "reviewing" });
    expect(
      reviewing.steps.filter((step) => step.state === "done"),
    ).toHaveLength(3);
    const finalized = researchDocumentProgress({
      ...base,
      stage: "annotation",
      closed: true,
      final: "d1",
    });
    expect(finalized).toMatchObject({
      phase: "output",
      detail: "finalized",
      statusText: "已定稿 · 待导出",
    });
    expect(
      researchDocumentProgress({
        ...base,
        stage: "annotation",
        closed: true,
        final: "d1",
        exported: true,
      }),
    ).toMatchObject({
      phase: "output",
      detail: "exported",
      statusText: "已导出",
    });
    expect(
      researchDocumentProgress({ ...base, assigned: 0, submitted: 0 }),
    ).toMatchObject({ phase: "prepare", detail: "unassigned" });
  });

  it("omits cutting steps for direct annotation workflows and reports a natural empty task", () => {
    const direct = researchDocumentProgress({
      ...base,
      workflow: false,
      stage: "annotation",
    });
    expect(direct.steps.map((step) => step.label)).toEqual([
      "结构化标注",
      "审核定稿",
      "成果输出",
    ]);
    expect(summarizeResearchProgress(false, [])).toMatchObject({
      empty: true,
      counts: { prepare: 0, annotate: 0, review: 0, output: 0 },
    });
    expect(summarizeResearchProgress(false, [])?.phases[0]).toMatchObject({
      key: "prepare",
      state: "active",
      hint: "尚未添加文书",
    });
  });

  it("summarizes mixed asynchronous documents without double counting", () => {
    const summary = summarizeResearchProgress(true, [
      { ...base, assigned: 0 }, // prepare
      { ...base, submitted: 1, effectiveSubmitted: 1 }, // annotate (cut)
      {
        ...base,
        stage: "annotation",
        closed: true,
        submitted: 2,
        effectiveSubmitted: 2,
      }, // review
      {
        ...base,
        stage: "annotation",
        closed: true,
        final: "d1",
        assigned: 2,
      }, // output finalized
      {
        ...base,
        stage: "annotation",
        closed: true,
        final: "d2",
        assigned: 2,
        exported: true,
      }, // output exported
    ]);
    expect(summary.counts).toEqual({
      prepare: 1,
      annotate: 1,
      review: 1,
      output: 2,
      finalized: 1,
      exported: 1,
    });
    expect(summary.phases.reduce((n, p) => n + p.count, 0)).toBe(5);
    expect(summary.phases.find((p) => p.key === "output")?.hint).toContain(
      "待导出 1",
    );
  });

  it("uses one readiness rule for open all-submitted, insufficient cuts and finalized documents", () => {
    // All assigned cut submissions are in while the task is still open.
    expect(
      researchDocumentProgress({
        ...base,
        closed: false,
        submitted: 2,
        effectiveSubmitted: 2,
      }),
    ).toMatchObject({
      phase: "annotate",
      detail: "unifying",
      statusText: "待确认命题划分 · 2 份有效提交",
    });
    // Closed with only one effective cut submission is not ready to unify.
    expect(
      researchDocumentProgress({
        ...base,
        closed: true,
        submitted: 1,
        effectiveSubmitted: 1,
      }),
    ).toMatchObject({
      phase: "annotate",
      detail: "cutting",
      statusText: "命题划分 1/2 · 提交已结束，有效提交不足",
    });
    expect(
      researchDocumentProgress({
        ...base,
        stage: "annotation",
        closed: false,
        submitted: 2,
        effectiveSubmitted: 2,
      }),
    ).toMatchObject({ phase: "review", detail: "reviewing" });
    // A finalized document stays in output even after annotators are removed.
    expect(
      researchDocumentProgress({
        ...base,
        stage: "annotation",
        closed: true,
        assigned: 0,
        submitted: 0,
        effectiveSubmitted: 0,
        final: "d1",
      }),
    ).toMatchObject({ phase: "output", detail: "finalized" });
    expect(minimumSubmissionCount("cut")).toBe(2);
    expect(minimumSubmissionCount("annotation")).toBe(1);
    expect(minimumSubmissionCount("cut", true)).toBe(1);
    const ready = {
      teaching: false,
      stage: "cut",
      final: null,
      closed: false,
      assigned: 2,
      submitted: 2,
      effectiveSubmitted: 2,
    };
    expect(reviewReadiness(ready)).toBe(true);
    expect(reviewReadiness({ ...ready, effectiveSubmitted: 1 })).toBe(false);
    expect(reviewReadiness({ ...ready, final: "d1" })).toBe(false);
    expect(reviewReadiness({ ...ready, final: "d1" }, true)).toBe(true);
    expect(reviewReadiness({ ...ready, teaching: true })).toBe(false);
  });

  it("derives teaching progress from real answer, grading and release state", () => {
    const teacher = teachingTeacherProgress([
      {
        assigned: 2,
        submitted: 1,
        feedback: "manual",
        released: false,
        graded: 1,
      },
      {
        assigned: 2,
        submitted: 0,
        feedback: "manual",
        released: false,
        graded: 0,
      },
    ]);
    expect(teacher.phases.map((phase) => phase.state)).toEqual([
      "done",
      "active",
      "active",
      "active",
    ]);
    expect(teacher.phases[2]!.hint).toContain("待发布");
    const released = teachingTeacherProgress([
      {
        assigned: 2,
        submitted: 2,
        feedback: "manual",
        released: true,
        graded: 2,
      },
    ]);
    expect(released.phases.map((phase) => phase.state)).toEqual([
      "done",
      "done",
      "done",
      "active",
    ]);
  });
});

describe("balanced allocation", () => {
  const items = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ id: `i${i}`, annotators: [] }));

  it("allocates 100 documents to 4 people with 2 annotators each as 50 slots per person", () => {
    const plan = planBalancedAllocation({
      actors: ["d", "b", "a", "c"],
      items: items(100),
      perItem: 2,
    });
    expect(plan.additions).toHaveLength(200);
    expect(plan.counts.map((entry) => entry.total)).toEqual([50, 50, 50, 50]);
    expect(plan.totals).toEqual({ items: 100, slots: 2, additions: 200 });
    // Each document gets two different annotators.
    for (let i = 0; i < 100; i += 1) {
      const assigned = plan.additions
        .filter((pair) => pair.item === `i${i}`)
        .map((pair) => pair.actor);
      expect(new Set(assigned).size).toBe(2);
    }
    const repeated = planBalancedAllocation({
      actors: ["a", "b", "c", "d"],
      items: items(100),
      perItem: 2,
    });
    expect(repeated).toEqual(plan);
  });

  it("handles 7 documents with 3 people and 2 annotators each", () => {
    const plan = planBalancedAllocation({
      actors: ["a", "b", "c"],
      items: items(7),
      perItem: 2,
    });
    expect(plan.additions).toHaveLength(14);
    expect(plan.counts.map((entry) => entry.total)).toEqual([5, 5, 4]);
  });

  it("keeps existing assignments and tops up only missing slots", () => {
    const plan = planBalancedAllocation({
      actors: ["a", "b", "c"],
      items: [
        { id: "i0", annotators: ["a"] },
        { id: "i1", annotators: ["a", "b"] },
        { id: "i2", annotators: ["x"] },
      ],
      perItem: 2,
    });
    expect(plan.skipped).toEqual(["i1"]);
    expect(plan.additions).toContainEqual({ actor: "c", item: "i0" });
    expect(plan.additions).toContainEqual({ actor: "b", item: "i2" });
    // Existing "a" on i0/i1 counts toward fairness (base load 2).
    const aAdds = plan.additions.filter((pair) => pair.actor === "a");
    expect(aAdds).toHaveLength(0);
    expect(plan.counts.find((entry) => entry.actor === "b")?.total).toBe(2);
    expect(plan.counts.find((entry) => entry.actor === "c")?.total).toBe(1);
    expect(plan.counts.find((entry) => entry.actor === "a")?.total).toBe(2);
  });

  it("uses provided task-wide loads and never duplicates a person on one document", () => {
    const plan = planBalancedAllocation({
      actors: ["a", "b"],
      items: [
        { id: "i0", annotators: ["a", "b"] },
        { id: "i1", annotators: ["a"] },
      ],
      perItem: 2,
      loads: { a: 10, b: 2 },
    });
    expect(plan.skipped).toEqual(["i0"]);
    expect(plan.additions).toEqual([{ actor: "b", item: "i1" }]);
    expect(plan.counts).toEqual([
      { actor: "a", before: 10, added: 0, total: 10 },
      { actor: "b", before: 2, added: 1, total: 3 },
    ]);
  });

  it("balances 500 documents across 20 annotators at two per document", () => {
    const plan = planBalancedAllocation({
      actors: Array.from(
        { length: 20 },
        (_, i) => `p${String(i).padStart(2, "0")}`,
      ),
      items: items(500),
      perItem: 2,
    });
    expect(plan.additions).toHaveLength(1000);
    expect(plan.counts).toHaveLength(20);
    expect(new Set(plan.counts.map((entry) => entry.total))).toEqual(
      new Set([50]),
    );
    expect(plan.skipped).toEqual([]);
  });

  it("reports insufficient people and invalid input instead of showing wrong averages", () => {
    expect(() =>
      planBalancedAllocation({
        actors: ["a", "b"],
        items: items(2),
        perItem: 3,
      }),
    ).toThrow(BalancedAllocationError);
    try {
      planBalancedAllocation({
        actors: ["a", "b"],
        items: [{ id: "i0", annotators: [] }],
        perItem: 3,
      });
    } catch (error) {
      expect(error).toMatchObject({
        issue: "INSUFFICIENT_ACTORS",
        item: "i0",
        required: 3,
        available: 2,
      });
    }
    expect(() =>
      planBalancedAllocation({ actors: [], items: items(1), perItem: 1 }),
    ).toThrow(BalancedAllocationError);
    expect(() =>
      planBalancedAllocation({ actors: ["a"], items: items(1), perItem: 0 }),
    ).toThrow(BalancedAllocationError);
    expect(() =>
      planBalancedAllocation({ actors: ["a"], items: [], perItem: 1 }),
    ).toThrow(BalancedAllocationError);
  });
});
