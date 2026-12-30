import { rosters } from "./rosters.ts";
import { invitations } from "./invitations.ts";
import { uploads } from "./uploads.ts";
import { exchange } from "./exchange.ts";
import { teaching } from "./teaching.ts";
import { review } from "./review.ts";
import { tasks } from "./tasks.ts";
import { assignments } from "./assignments.ts";
import { documents } from "./documents.ts";
import { deviceLogin } from "./device-login.ts";
import { identity } from "./identity.ts";
import { profile } from "./profile.ts";
import { collaborators, members } from "./members.ts";
import { oauth } from "./oauth.ts";
import { agentBatches } from "./agentBatches.ts";
export const routes = [
  ...identity,
  ...profile,
  ...members,
  ...collaborators,
  ...oauth,
  ...agentBatches,
  ...deviceLogin,
  ...rosters,
  ...invitations,
  ...documents,
  ...assignments,
  ...tasks,
  ...review,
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
    "oauthDeviceStart",
    "oauthDevicePoll",
    "oauthDeviceCancel",
    "registerOAuthClient",
    "oauthToken",
    "oauthRevoke",
  ].includes(name);
}
