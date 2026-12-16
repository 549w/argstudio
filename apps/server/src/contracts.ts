import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { routes } from "./routes.ts";
const url = new URL(
  "../../../packages/contracts/openapi.json",
  import.meta.url,
);
const api = JSON.parse(await readFile(url, "utf8"));
api.info = { title: "ARG 协作与教学 API", version: "0.2.0" };
const preserved = new Set([
  "previewInvitation",
  "acceptInvitation",
  "listMyAssignments",
  "openAssignment",
  "submitVersion",
  "saveVersion",
  "listNotifications",
  "currentUser",
]);
const ref = (name: string) => ({ $ref: "#/components/schemas/" + name });
const arr = (items: unknown) => ({ type: "array", items });
const str = { type: "string" },
  num = { type: "integer" },
  bool = { type: "boolean" },
  obj = { type: "object", additionalProperties: true },
  nullable = { type: ["string", "null"] };
const shape = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
});
const doc = ref("Document"),
  ok = shape({ ok: bool }),
  key = shape({ id: str }),
  epoch = shape({ epoch: num });
const invites = arr(shape({ item: str, actor: str, id: str }));
const policies = shape({
  mode: str,
  feedback: str,
  grading: str,
  studentAI: bool,
  record: bool,
});
const history = arr(
  shape({ id: str, parent: nullable, author: str, created: str }),
);
const suggestion = shape({
  baseVersion: str,
  annotations: arr(obj),
  relations: arr(obj),
  model: str,
});
const responses: Record<string, unknown> = {
  uploadMaterials: arr(shape({ id: str, name: str })),
  readMaterial: shape({ name: str, base64: str }),
  wechatLogin: shape({ token: str, id: str }),
  logout: ok,
  spaces: arr(
    shape({ id: str, title: str, owner_id: str, admin: bool, rights: obj }),
  ),
  memberDefaults: ok,
  createSpace: key,
  listMembers: arr(
    shape({ actor: str, display: str, admin: bool, rights: obj }),
  ),
  inviteMember: shape({ code: str }),
  joinSpace: key,
  changeMembership: ok,
  listDocuments: arr(
    shape({
      id: str,
      space: nullable,
      head: str,
      origin: { type: ["object", "null"] },
      metadata: obj,
    }),
  ),
  createDocument: doc,
  readDocument: shape({ document: doc, history }),
  readRevision: doc,
  saveDocument: doc,
  transferDocument: { anyOf: [key, doc] },
  publishNotation: shape({ labels: obj, relations: obj, version: str }),
  notations: arr(obj),
  assignmentHistory: shape({
    versions: history,
    submissions: arr(
      shape({ id: str, version: str, stage: str, created: str }),
    ),
  }),
  assignmentVersion: doc,
  retainCopy: doc,
  receipt: { oneOf: [ref("Workspace"), ref("Submission")] },
  markRead: ok,
  subscription: shape({ allowed: bool }),
  publishTask: shape({ id: str, items: arr(str), invitations: invites }),
  addTaskItem: key,
  allocate: invites,
  myTasks: arr(
    shape({
      id: str,
      title: str,
      space: nullable,
      created: bool,
      teaching: bool,
      workflow: bool,
    }),
  ),
  taskProgress: arr(
    shape({
      id: str,
      stage: str,
      epoch: num,
      deadline: nullable,
      closed: bool,
      final: nullable,
      participants: arr(obj),
    }),
  ),
  delegateTask: ok,
  pendingInvitations: arr(shape({ id: str, item: str })),
  revokeAccess: ok,
  changeSchedule: epoch,
  compareSubmissions: shape({
    closed: bool,
    epoch: num,
    stage: str,
    current: nullable,
    rows: arr(shape({ id: str, actor: str, version: str, body: doc })),
    agreement: arr(obj),
    decisions: arr(obj),
    notes: arr(obj),
  }),
  recordReview: key,
  decideCase: shape({ id: str, result: doc, epoch: num }),
  suggestAnnotation: suggestion,
  suggestLibraryAnnotation: suggestion,
  replaceAnswer: shape({ version: str }),
  readPolicy: shape({ policy: policies, released: bool }),
  configureLesson: policies,
  releaseLesson: shape({ released: bool }),
  feedback: shape({ answer: doc, report: obj }),
  gradeSubmission: shape({ id: str, report: obj }),
  gradeHistory: shape({ answer: doc, work: doc, grades: arr(obj) }),
  captureEvents: shape({ accepted: num }),
  replay: shape({ events: arr(obj), gaps: arr(arr(num)), versions: arr(doc) }),
  classLearning: arr(
    shape({
      item: str,
      metadata: obj,
      students: arr(obj),
      submitted: num,
      graded: num,
    }),
  ),
  requestExport: shape({ id: str, state: str }),
  buildExport: shape({ state: str, progress: num }),
  exportStatus: shape({ state: str, progress: num, downloads: arr(obj) }),
  downloadExport: shape({ filename: str, base64: str }),
  importResults: arr(doc),
};
const json = (schema: unknown) => ({
  content: { "application/json": { schema } },
});
const paths: Record<string, Record<string, unknown>> = {};
for (const r of routes) {
  const path = r.path.replace(/:(\w+)/g, "{$1}");
  const verbs = (paths[path] ??= {});
  if (preserved.has(r.name)) {
    verbs[r.method] = api.paths[path][r.method];
    continue;
  }
  if (!responses[r.name]) throw Error("Missing response: " + r.name);
  const input = z.toJSONSchema(r.schema, {
    io: "input",
    unrepresentable: "any",
    override: (ctx) => {
      if (ctx.jsonSchema.description === "ARG_DOCUMENT_INPUT") {
        delete ctx.jsonSchema.description;
        ctx.jsonSchema.$ref = "#/components/schemas/Document";
      }
    },
  });
  delete input.$schema;
  const body =
    r.method === "post" &&
    (!input.properties || Object.keys(input.properties).length)
      ? { requestBody: { required: true, ...json(input) } }
      : {};
  verbs[r.method] = {
    operationId: r.name,
    ...(r.name === "wechatLogin" ? { security: [] } : {}),
    parameters: [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
      name,
      in: "path",
      required: true,
      schema: str,
    })),
    ...body,
    responses: {
      "200": { description: "成功", ...json(responses[r.name]) },
      default: { description: "业务错误", ...json(ref("Error")) },
    },
  };
}
api.paths = paths;
await writeFile(url, JSON.stringify(api, null, 2) + "\n");
