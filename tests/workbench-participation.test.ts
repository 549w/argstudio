import { expect, test } from "vitest";
import {
  groupParticipatingTasks,
  readAssignment,
} from "../apps/workbench/src/taskParticipation";

test("groups by task id, preserves every assignment, and keeps explicit pending tasks", () => {
  const earlier = {
    id: "a1",
    taskId: "t1",
    title: "同名任务",
    documentId: "doc",
    versionId: "v1",
  };
  const later = { ...earlier, id: "a2", versionId: "v2" };
  const other = { ...earlier, id: "b1", taskId: "t2", versionId: "v3" };
  const groups = groupParticipatingTasks(
    [earlier, later, later, other],
    [
      { id: "t1", title: "同名任务" },
      { id: "t3", title: "已接受待分派" },
    ],
  );
  expect(
    groups.map((task) => [task.id, task.assignments.map(({ id }) => id)]),
  ).toEqual([
    ["t1", ["a1", "a2"]],
    ["t3", []],
    ["t2", ["b1"]],
  ]);
});

test("projects legacy assignment payloads without storing the removed space field", () => {
  const assignment = {
    id: "a1",
    taskId: "t1",
    title: "练习",
    documentId: "doc",
    versionId: "v1",
  };
  const legacy = { ...assignment, space: "旧空间" };
  expect(readAssignment(legacy)).toEqual(assignment);
});
