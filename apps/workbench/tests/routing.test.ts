import { expect, it } from "vitest";
import { hashForRoute, parseRoute } from "../src/routing";

it.each([
  ["", { name: "welcome" }],
  ["#/", { name: "welcome" }],
  ["#/library", { name: "library" }],
  ["#/notifications", { name: "notifications" }],
  ["#/experience", { name: "experience" }],
  ["#/tasks", { name: "tasks", view: "assigned" }],
  ["#/tasks/created", { name: "tasks", view: "created" }],
  ["#/tasks/local", { name: "tasks", view: "assigned" }],
  ["#/tasks/unknown", { name: "tasks", view: "assigned" }],
  ["#/documents/assignment-42", { name: "document", id: "assignment-42" }],
  ["#/documents/a%2Fb", { name: "document", id: "a/b" }],
  [
    "#/tasks/created/t1/review/item-1/sub-1",
    {
      name: "teaching-review",
      taskId: "t1",
      itemId: "item-1",
      submission: "sub-1",
    },
  ],
  [
    "#/tasks/created/t1/review/item-1/sub-1?ignored=1",
    {
      name: "teaching-review",
      taskId: "t1",
      itemId: "item-1",
      submission: "sub-1",
    },
  ],
  [
    "#/tasks/created/t%2F1/review/item%2F1/sub%2F1",
    {
      name: "teaching-review",
      taskId: "t/1",
      itemId: "item/1",
      submission: "sub/1",
    },
  ],
  ["#/tasks/created/t1/review", { name: "tasks", view: "created", id: "t1" }],
  [
    "#/tasks/created/t1/review/item-1",
    { name: "tasks", view: "created", id: "t1" },
  ],
  ["#/feedback/assignment-42", { name: "feedback", id: "assignment-42" }],
  ["#/feedback/a%2Fb", { name: "feedback", id: "a/b" }],
  ["#/unknown/path", { name: "welcome" }],
] as const)("parses %s", (hash, route) => {
  expect(parseRoute(hash)).toEqual(route);
});

it.each([
  { name: "welcome" },
  { name: "library" },
  { name: "notifications" },
  { name: "experience" },
  { name: "tasks", view: "assigned" },
  { name: "tasks", view: "created" },
  { name: "document", id: "assignment-42" },
  { name: "document", id: "a/b" },
  {
    name: "teaching-review",
    taskId: "t1",
    itemId: "item-1",
    submission: "sub-1",
  },
  {
    name: "teaching-review",
    taskId: "t/1",
    itemId: "item/1",
    submission: "sub/1",
  },
  { name: "feedback", id: "assignment-42" },
  { name: "feedback", id: "a/b" },
] as const)("round-trips %o", (route) => {
  expect(parseRoute(hashForRoute(route))).toEqual(route);
});
