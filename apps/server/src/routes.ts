import { review } from "./review.ts";
import { tasks } from "./tasks.ts";
import { assignments } from "./assignments.ts";
import { documents } from "./documents.ts";
import { identity } from "./identity.ts";
export const routes = [
  ...identity,
  ...documents,
  ...assignments,
  ...tasks,
  ...review,
];
