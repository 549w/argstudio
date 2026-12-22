import { expect, test } from "vitest";
import { compare } from "../apps/server/src/matching.ts";
import type { Doc } from "../apps/server/src/db.ts";
import example from "../packages/contracts/examples/labor.json";

const labor = example as unknown as Doc;
const notation = labor.notation;

function fixture(
  annotations: Doc["annotations"],
  relations: Doc["relations"],
): Doc {
  return {
    ...labor,
    documentId: "matching-fixture",
    versionId: "matching-version",
    source: {
      revisionId: "matching-source",
      text: "甲乙丙丁",
      reasoningSpan: [0, 4],
    },
    metadata: { kind: "原始判决书" },
    notation,
    annotations,
    relations,
    layout: {},
  };
}

function marks(
  prefix: string,
  values: readonly [span: [number, number], label: string][],
): Doc["annotations"] {
  return values.map(([span, label], index) => ({
    id: prefix + (index + 1),
    span,
    label,
  }));
}

test("identical documents match every proposition, label and relation", () => {
  const result = compare(labor, labor);
  expect(result.boundaries.matched).toHaveLength(labor.annotations.length);
  expect(result.boundaries.missing).toEqual([]);
  expect(result.boundaries.review).toEqual([]);
  expect(result.boundaries.extra).toEqual([]);
  expect(result.labels.matched).toBe(labor.annotations.length);
  expect(result.labels.different).toEqual([]);
  expect(result.relations.matched).toHaveLength(labor.relations.length);
  expect(result.relations.missing).toEqual([]);
  expect(result.relations.extra).toEqual([]);
  expect(result.relations.unresolved).toEqual([]);
});

test("nested relations match inner to outer while J and I ignore operand order", () => {
  const answer = fixture(
    marks("a", [
      [[0, 1], "SM"],
      [[1, 2], "SF"],
      [[2, 3], "SM"],
      [[3, 4], "SF"],
    ]),
    [
      { id: "r1", kind: "J", args: ["a1", "a2"] },
      { id: "r2", kind: "I", args: ["a3", "a4"] },
      { id: "r3", kind: "S", args: ["r1", "a3"] },
    ],
  );
  const work = fixture(
    marks("w", [
      [[0, 1], "SM"],
      [[1, 2], "GF"],
      [[2, 3], "SM"],
      [[3, 4], "SF"],
    ]),
    [
      { id: "wr1", kind: "J", args: ["w2", "w1"] },
      { id: "wr2", kind: "I", args: ["w4", "w3"] },
      { id: "wr3", kind: "S", args: ["wr1", "w3"] },
    ],
  );
  const result = compare(answer, work);
  expect(result.boundaries.matched).toHaveLength(4);
  expect(result.labels).toEqual({
    matched: 3,
    different: [{ answer: "a2", work: "w2", label: false }],
  });
  expect(result.relations.matched).toEqual(
    expect.arrayContaining([
      { answer: "r1", work: "wr1" },
      { answer: "r2", work: "wr2" },
      { answer: "r3", work: "wr3" },
    ]),
  );
  expect(result.relations.matched).toHaveLength(3);
  expect(result.relations.missing).toEqual([]);
  expect(result.relations.extra).toEqual([]);
  expect(result.relations.unresolved).toEqual([]);
});

test("ordered relation kinds preserve direction", () => {
  const answer = fixture(
    marks("a", [
      [[0, 1], "SM"],
      [[1, 2], "SM"],
    ]),
    [{ id: "r1", kind: "S", args: ["a1", "a2"] }],
  );
  const reversed = fixture(
    marks("w", [
      [[0, 1], "SM"],
      [[1, 2], "SM"],
    ]),
    [{ id: "wr1", kind: "S", args: ["w2", "w1"] }],
  );
  const result = compare(answer, reversed);
  expect(result.boundaries.matched).toHaveLength(2);
  expect(result.relations.matched).toEqual([]);
  expect(result.relations.missing).toEqual(["r1"]);
  expect(result.relations.extra).toEqual(["wr1"]);
  expect(result.relations.unresolved).toEqual([]);
});

test("ambiguous spans stay for review and relations with unmapped operands stay unresolved", () => {
  const answer = fixture(
    marks("a", [
      [[0, 1], "SM"],
      [[1, 2], "SF"],
    ]),
    [{ id: "r1", kind: "J", args: ["a1", "a2"] }],
  );
  const work = fixture(
    marks("w", [
      [[0, 1], "SM"],
      [[0, 1], "SM"],
      [[1, 2], "SF"],
    ]),
    [{ id: "wr1", kind: "J", args: ["w1", "w3"] }],
  );
  const result = compare(answer, work);
  expect(result.boundaries.matched).toEqual([
    { answer: "a2", work: "w3", label: true },
  ]);
  expect(result.boundaries.review).toEqual(["a1"]);
  expect(result.boundaries.extra).toEqual(expect.arrayContaining(["w1", "w2"]));
  expect(result.relations.matched).toEqual([]);
  expect(result.relations.missing).toEqual(["r1"]);
  expect(result.relations.extra).toEqual([]);
  expect(result.relations.unresolved).toEqual(["wr1"]);
});
