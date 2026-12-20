import { rosters } from "./rosters.ts";
import { invitations } from "./invitations.ts";
import { uploads } from "./uploads.ts";
import { exchange } from "./exchange.ts";
import { ai } from "./ai.ts";
import { teaching } from "./teaching.ts";
import { review } from "./review.ts";
import { tasks } from "./tasks.ts";
import { assignments } from "./assignments.ts";
import { documents } from "./documents.ts";
import { deviceLogin } from "./device-login.ts";
import { identity } from "./identity.ts";
export const routes = [
  ...identity,
  ...deviceLogin,
  ...rosters,
  ...invitations,
  ...documents,
  ...assignments,
  ...tasks,
  ...review,
  ...ai,
  ...teaching,
  ...exchange,
  ...uploads,
];

export function isPublic(name: string) {
  return [
    "wechatLogin",
    "startDeviceLogin",
    "pollDeviceLogin",
    "cancelDeviceLogin",
  ].includes(name);
}
