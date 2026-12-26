import { versionSchema } from "./validation.ts";
import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { routes, isPublic } from "./routes.ts";
const url = new URL(
  "../../../packages/contracts/openapi.json",
  import.meta.url,
);
const api = JSON.parse(await readFile(url, "utf8"));
api.info = { title: "ARG 协作与教学 API", version: "0.12.0" };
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
const role = { type: "string", enum: ["student", "reviewer", "annotator"] };
const invites = arr(
  shape({ item: nullable, actor: nullable, id: str, role, restricted: bool }),
);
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
const common = {
  taskId: str,
  title: str,
  creatorId: str,
  creator: str,
  inviter: str,
  role,
  deadline: nullable,
  stage: str,
  closed: bool,
};
const assignment = {
  ...common,
  id: str,
  documentId: str,
  taskDocumentId: str,
  versionId: versionSchema,
  submittedVersionId: { ...versionSchema, type: ["string", "null"] },
  epoch: num,
  actions: ref("AllowedActions"),
};
const pair = { answer: str, work: str };
const label = shape({ ...pair, label: bool });
const ratio = { type: ["number", "null"] };
const rosterRow = { name: str, number: str, actor: str };
Object.assign(api.components.schemas, {
  RosterEntry: { ...shape(rosterRow), required: ["name", "number"] },
  Reconciliation: {
    ...shape({
      ...rosterRow,
      status: {
        type: "string",
        enum: ["notAccepted", "accepted", "submitted", "check"],
      },
      issues: arr(str),
    }),
    required: ["name", "number", "status", "issues"],
  },
  WechatSession: shape({ token: str, id: str }),
  PendingInvitation: shape({
    id: str,
    item: nullable,
    task: str,
    title: str,
    creatorId: str,
    inviter: str,
    role,
    restricted: bool,
    expiresAt: str,
  }),
  Event: shape({
    seq: num,
    atMs: num,
    action: shape({
      kind: {
        type: "string",
        enum: [
          "mark",
          "link",
          "delete",
          "undo",
          "redo",
          "checkpoint",
          "move",
          "edit",
        ],
      },
      version: str,
      changes: obj,
    }),
  }),
  AllowedActions: shape({
    save: bool,
    submit: bool,
    compare: bool,
    decide: bool,
  }),
  Submission: shape({ id: str, assignmentId: str, versionId: versionSchema }),
  Assignment: { ...shape(assignment), additionalProperties: false },
  Invitation: {
    ...shape({
      ...common,
      status: { type: "string", enum: ["accepted", "pending"] },
      allocation: { type: "string", enum: ["pending", "waiting", "assigned"] },
      assignments: arr(ref("Assignment")),
      canAccept: bool,
      restricted: bool,
      expiresAt: str,
    }),
    additionalProperties: false,
  },
  Notification: shape({
    id: str,
    kind: str,
    taskId: str,
    assignmentId: nullable,
    invitationId: nullable,
    read: bool,
    createdAt: str,
  }),
  Participant: shape({ ...assignment, actor: str }),
  AcceptedParticipant: shape({
    invitation: str,
    actor: str,
    display: str,
    role,
    assignments: arr(str),
  }),
  Agreement: shape({ actors: arr(str), ratio, warn: bool }),
  Decision: shape({
    id: str,
    item: str,
    stage: str,
    reviewer: str,
    reviewed: arr(str),
    result: doc,
    reason: str,
    previous: nullable,
    created: str,
    agreement: { anyOf: [arr(ref("Agreement")), { type: "null" }] },
  }),
  Review: shape({
    feedback: nullable,
    stage: str,
    current: bool,
    anchors: arr(shape({ submission: str, element: str })),
    outcome: {
      type: "string",
      enum: ["comment", "approved", "changes", "disputed", "resolved"],
    },
    resolves: nullable,
    id: str,
    item: str,
    actor: str,
    category: str,
    reason: str,
    targets: arr(str),
    created: str,
  }),
  Differences: shape({
    boundaries: shape({
      matched: arr(label),
      missing: arr(str),
      review: arr(str),
      extra: arr(str),
    }),
    labels: shape({ matched: num, different: arr(label) }),
    relations: shape({
      matched: arr(shape(pair)),
      missing: arr(str),
      extra: arr(str),
      unresolved: arr(str),
    }),
  }),
  GradeReport: {
    ...shape({
      method: { type: "string", enum: ["rules", "ai"] },
      reference: doc,
      answerVersion: str,
      answerRef: str,
      workVersion: str,
      differences: ref("Differences"),
      review: str,
      evaluation: shape({
        model: str,
        comments: arr(shape({ target: str, text: str })),
      }),
    }),
    required: [
      "method",
      "reference",
      "answerVersion",
      "workVersion",
      "differences",
    ],
  },
  Grade: shape({
    id: str,
    submission: str,
    report: ref("GradeReport"),
    by_actor: str,
    created: str,
  }),
  LearningObservation: shape({
    stage: str,
    task: str,
    item: str,
    participating: bool,
    copy: nullable,
    submission: nullable,
    version: nullable,
    hasRecording: bool,
    report: { anyOf: [ref("GradeReport"), { type: "null" }] },
  }),
  Student: shape({
    actor: str,
    copy: str,
    submission: nullable,
    version: nullable,
    report: { anyOf: [ref("GradeReport"), { type: "null" }] },
  }),
});
const learning = arr(
  shape({
    item: str,
    stage: str,
    metadata: obj,
    students: arr(ref("Student")),
    submitted: num,
    graded: num,
  }),
);
const responses: Record<string, unknown> = {
  compareLearning: arr(ref("LearningObservation")),
  saveRoster: key,
  listRosters: arr(
    shape({ id: str, title: str, entries: arr(ref("RosterEntry")) }),
  ),
  checkRoster: shape({
    rows: arr(ref("Reconciliation")),
    unmatched: arr(shape({ actor: str, submitted: bool })),
  }),
  removeParticipant: ok,
  currentUser: ref("Identity"),
  documentReceipt: shape({
    operationId: str,
    expectedHead: str,
    head: str,
    document: doc,
    preservedBranch: bool,
  }),
  openNotice: ref("Notification"),
  nextAssignment: shape({
    assignment: { anyOf: [ref("Assignment"), { type: "null" }] },
  }),
  listNotifications: arr(ref("Notification")),
  previewInvitation: ref("Invitation"),
  privateActivity: shape({ activityId: str, expiresAt: str }),
  acceptInvitation: ref("Invitation"),
  declineInvitation: ok,
  listMyAssignments: arr(ref("Assignment")),
  openAssignment: ref("Workspace"),
  saveVersion: ref("Workspace"),
  submitVersion: ref("Submission"),
  delegate: ok,
  withdrawInvitation: ok,
  participants: arr(ref("AcceptedParticipant")),
  batchAllocate: arr(shape({ actor: str, item: str, id: str })),
  uploadMaterials: arr(shape({ id: str, name: str })),
  readMaterial: shape({ name: str, base64: str }),
  wechatLogin: ref("WechatSession"),
  startDeviceLogin: shape({
    requestId: str,
    pollToken: str,
    client: { type: "string", enum: ["web", "electron"] },
    code: str,
    expiresAt: str,
    qrImage: str,
  }),
  inspectDeviceLogin: shape({
    client: { type: "string", enum: ["web", "electron"] },
    code: str,
    expiresAt: str,
  }),
  decideDeviceLogin: ok,
  cancelDeviceLogin: ok,
  pollDeviceLogin: {
    oneOf: [
      shape({ status: { type: "string", enum: ["pending"] } }),
      shape({
        status: { type: "string", enum: ["approved"] },
        session: ref("WechatSession"),
      }),
    ],
  },
  logout: ok,
  listDocuments: arr(
    shape({
      id: str,

      head: str,
      origin: { type: ["object", "null"] },
      metadata: obj,
    }),
  ),
  createDocument: doc,
  readDocument: shape({ document: doc, history }),
  readRevision: doc,
  saveDocument: doc,
  copyDocument: doc,
  deleteDocument: ok,
  publishNotation: shape({ labels: obj, relations: obj, version: str }),
  notations: arr(obj),
  assignmentHistory: shape({
    versions: history,
    submissions: arr(
      shape({
        id: str,
        version: str,
        stage: str,
        created: str,
        operationId: nullable,
      }),
    ),
  }),
  assignmentVersion: doc,
  retainCopy: doc,
  receipt: { oneOf: [ref("Workspace"), ref("Submission")] },
  markRead: ok,
  subscription: shape({ allowed: bool }),
  subscriptionConfig: shape({ templateId: nullable, field: nullable }),
  readSubscription: shape({ allowed: bool }),
  publishTask: shape({ id: str, items: arr(str), invitations: invites }),
  addTaskItem: key,
  allocate: invites,
  shareableInvitations: arr(
    shape({
      id: str,
      task: str,
      item: nullable,
      actor: nullable,
      role,
      restricted: bool,
      expiresAt: str,
    }),
  ),
  myTasks: arr(
    shape({
      id: str,
      title: str,
      creatorId: str,
      creator: str,
      participating: bool,
      canManage: bool,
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
      participants: arr(ref("Participant")),
      documentId: str,
      kind: str,
      assigned: num,
      submitted: num,
      reviewers: num,
    }),
  ),

  pendingInvitations: arr(ref("PendingInvitation")),
  revokeAccess: ok,
  changeSchedule: epoch,
  assignmentWorkflow: shape({
    workflow: bool,
    stage: str,
    versionId: versionSchema,
    alignedVersion: nullable,
    warnings: arr({
      type: "string",
      enum: ["EARLY_ANNOTATIONS", "BOUNDARIES_CHANGED"],
    }),
    feedback: arr(
      shape({
        id: str,
        created: str,
        category: str,
        feedback: str,
        submission: str,
        version: str,
        stage: str,
        elements: arr(str),
      }),
    ),
  }),
  readFinal: shape({
    decision: str,
    result: doc,
    submission: nullable,
    work: { anyOf: [doc, { type: "null" }] },
    differences: { anyOf: [ref("Differences"), { type: "null" }] },
  }),
  compareSubmissions: shape({
    closed: bool,
    epoch: num,
    stage: str,
    current: nullable,
    rows: arr(shape({ id: str, actor: str, version: str, body: doc })),
    agreement: arr(ref("Agreement")),
    decisions: arr(ref("Decision")),
    notes: arr(ref("Review")),
  }),
  reviewSource: shape({
    id: str,
    stage: str,
    version: str,
    actor: str,
    body: doc,
    created: str,
  }),
  recordReview: key,
  decideCase: shape({ id: str, result: doc, epoch: num }),
  suggestAnnotation: suggestion,
  suggestLibraryAnnotation: suggestion,
  currentAnswer: shape({ answerRef: str, answer: doc }),
  replaceAnswer: shape({ version: str, answerRef: str }),
  readPolicy: shape({ policy: policies, released: bool }),
  readItemPolicy: shape({ policy: policies, released: bool }),
  configureLesson: policies,
  releaseLesson: shape({ released: bool }),
  feedback: shape({ answer: doc, report: ref("GradeReport") }),
  gradeSubmission: shape({ id: str, report: ref("GradeReport") }),
  gradeHistory: shape({ answer: doc, work: doc, grades: arr(ref("Grade")) }),
  captureEvents: shape({ accepted: num }),
  readEvents: shape({ events: arr(ref("Event")), nextSeq: num }),
  replay: shape({
    events: arr(ref("Event")),
    gaps: arr(arr(num)),
    versions: arr(doc),
  }),
  classLearning: learning,
  filterLearning: learning,
  requestExport: shape({ id: str, state: str }),
  buildExport: shape({ state: str, progress: num }),
  exportStatus: shape({
    state: { type: "string", enum: ["queued", "ready", "failed"] },
    failureCode: nullable,
    retryable: bool,
    progress: num,
    downloads: arr(obj),
  }),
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
      ? {
          requestBody: {
            required: r.name !== "acceptInvitation",
            ...json(input),
          },
        }
      : {};
  verbs[r.method] = {
    operationId: r.name,
    ...(isPublic(r.name) ? { security: [] } : {}),
    parameters: [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
      name,
      in: "path",
      required: true,
      schema: name === "version" ? versionSchema : str,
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
