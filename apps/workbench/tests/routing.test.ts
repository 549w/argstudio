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
] as const)("round-trips %o", (route) => {
  expect(parseRoute(hashForRoute(route))).toEqual(route);
});
