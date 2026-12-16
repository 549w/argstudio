import { documents } from "./documents.ts";
import { identity } from "./identity.ts";
export const routes = [...identity, ...documents];
