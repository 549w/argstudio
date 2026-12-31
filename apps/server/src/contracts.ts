import { versionSchema } from "./validation.ts";
import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { routes, isPublic } from "./routes.ts";
const url = new URL(
  "../../../packages/contracts/openapi.json",
  import.meta.url,
);
const api = JSON.parse(await readFile(url, "utf8"));
api.info = { title: "ARG 协作与教学 API", version: "0.24.0" };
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
const reviewAnchor = {
  type: "object",
  properties: {
    submission: str,
    element: str,
    start: num,
    end: num,
    quote: str,
  },
  required: ["submission"],
};
const doc = ref("Document"),
  ok = shape({ ok: bool }),
  key = shape({ id: str }),
  epoch = shape({ epoch: num });
const role = { type: "string", enum: ["reviewer", "annotator"] };
const invites = arr(
  shape({ item: nullable, actor: nullable, id: str, role, restricted: bool }),
);
const policies = shape({
  feedback: str,
  record: bool,
});
const history = arr(
  shape({ id: str, parent: nullable, author: str, created: str }),
);
const deviceLoginStart = shape({
  requestId: str,
  pollToken: str,
  client: { type: "string", enum: ["web", "electron"] },
  expiresAt: str,
  qrImage: str,
});
const devicePoll = {
  oneOf: [
    shape({ status: { type: "string", enum: ["pending"] } }),
    shape({
      status: { type: "string", enum: ["approved"] },
      session: ref("WechatSession"),
    }),
  ],
};
const person = shape({ actor: str, display: str, avatar: nullable });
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
  workflow: bool,
  finalized: bool,
  reviewReady: bool,
  assignedCount: num,
  submittedCount: num,
  effectiveSubmittedCount: num,
  exported: bool,
};
const pair = { answer: str, work: str };
const label = shape({ ...pair, label: bool });
const ratio = { type: ["number", "null"] };
Object.assign(api.components.schemas, {
  Error: {
    ...shape({
      code: {
        type: "string",
        enum: [
          "UNAUTHENTICATED",
          "FORBIDDEN",
          "UNAVAILABLE",
          "NOT_FOUND",
          "INVALID_REQUEST",
          "VERSION_CONFLICT",
          "OPERATION_CONFLICT",
          "CLOSED",
          "INVALID_SYNTAX",
          "PROVIDER_UNAVAILABLE",
          "INTERNAL_ERROR",
          "LIMIT_EXCEEDED",
        ],
      },
      issues: arr(str),
    }),
    required: ["code"],
  },
  Identity: shape({ id: str, displayName: str, avatar: nullable }),
  DeviceLoginStart: deviceLoginStart,
  DeviceLoginPoll: devicePoll,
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
          "agent",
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
  Submission: {
    type: "object",
    properties: {
      id: str,
      assignmentId: str,
      versionId: versionSchema,
      number: num,
      created: str,
    },
    required: ["id", "assignmentId", "versionId"],
  },
  Assignment: { ...shape(assignment), additionalProperties: false },
  Invitation: {
    ...shape({
      ...common,
      item: nullable,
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
    taskTitle: str,
    assignmentId: nullable,
    invitationId: nullable,
    read: bool,
    count: num,
    initiator: { anyOf: [ref("NoticeInitiator"), { type: "null" }] },
    deadline: nullable,
    resolved: bool,
    createdAt: str,
    updatedAt: str,
    target: shape({
      type: { type: "string", enum: ["task", "assignment", "invitation"] },
      id: str,
    }),
  }),
  Participant: shape({ ...assignment, actor: str }),
  AcceptedParticipant: shape({
    invitation: str,
    actor: str,
    display: str,
    avatar: nullable,
    taskReviewer: bool,
    reviewer: bool,
    manager: bool,
    creator: bool,
    annotator: bool,
    roles: arr({ type: "string", enum: ["manager", "annotator", "reviewer"] }),
    role: {
      type: ["string", "null"],
      enum: ["manager", "reviewer", "annotator", null],
    },
    assignments: arr(str),
    canToggleManager: bool,
    canToggleReviewer: bool,
    canRemove: bool,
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
    method: { type: "string", enum: ["manual", "automatic"] },
    epoch: { type: ["integer", "null"] },
  }),
  Review: shape({
    feedback: nullable,
    stage: str,
    current: bool,
    anchors: arr(reviewAnchor),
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
    metrics: shape({
      boundaries: shape({
        rate: ratio,
        matched: num,
        answerCount: num,
        workCount: num,
        sampleSize: num,
        missing: num,
        extra: num,
        review: num,
        basis: str,
      }),
      labels: shape({
        rate: ratio,
        matched: num,
        different: num,
        sampleSize: num,
        basis: str,
      }),
      relations: shape({
        rate: ratio,
        matched: num,
        answerCount: num,
        workCount: num,
        sampleSize: num,
        missing: num,
        extra: num,
        unresolved: num,
        basis: str,
      }),
      assumptions: arr(str),
    }),
    assumptions: arr(str),
  }),
  GradeReport: {
    ...shape({
      method: { type: "string", enum: ["rules"] },
      reference: doc,
      answerVersion: str,
      answerRef: str,
      workVersion: str,
      differences: ref("Differences"),
      review: str,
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
  AgentBatch: shape({
    id: str,
    clientName: str,
    createdAt: str,
    previousVersion: str,
    resultVersion: str,
    undoneAt: { anyOf: [str, { type: "null" }] },
    undoVersion: nullable,
    summary: shape({
      annotations: shape({ added: num, updated: num, removed: num }),
      relations: shape({ added: num, updated: num, removed: num }),
      layoutChanged: bool,
    }),
    changes: arr(str),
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
  TaskCapabilities: shape({
    isCreator: bool,
    manage: bool,
    manageManagers: bool,
    invite: bool,
    addDocuments: bool,
    allocate: bool,
    manageReviewers: bool,
    manageSchedule: bool,
    manageSubmissions: bool,
    removeParticipants: bool,
    review: bool,
  }),
  NoticeInitiator: shape({
    id: str,
    displayName: str,
    avatar: nullable,
  }),
  DocumentProgress: shape({
    phase: str,
    detail: str,
    detailLabel: str,
    statusText: str,
    steps: arr(shape({ key: str, label: str, state: str })),
    activeStep: { type: ["integer", "null"] },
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
const createdAssignment = arr(shape({ actor: str, item: str, copy: str }));
const assignedPlan = arr(shape({ actor: str, item: str }));
const skippedItem = arr(shape({ item: str, reason: str }));
const actorCounts = arr(
  shape({ actor: str, before: num, added: num, total: num }),
);
const allocationTotals = shape({
  items: num,
  slots: num,
  additions: num,
  skippedItems: num,
  preview: bool,
});
const taskSchedule = shape({
  taskId: str,
  deadline: nullable,
  submissionClosed: bool,
  expired: bool,
  open: bool,
  epoch: num,
  counts: shape({
    items: num,
    openItems: num,
    closedItems: num,
    finalizedItems: num,
    exportedItems: num,
  }),
  capabilities: ref("TaskCapabilities"),
});
const responses: Record<string, unknown> = {
  compareLearning: arr(ref("LearningObservation")),
  removeParticipant: ok,
  currentUser: ref("Identity"),
  updateProfile: ref("Identity"),
  connectedApps: arr(
    shape({
      id: str,
      clientName: str,
      scope: str,
      scopes: arr(str),
      resource: str,
      createdAt: str,
    }),
  ),
  revokeConnection: ok,
  pendingConfirmations: arr(
    shape({
      id: str,
      action: str,
      summary: obj,
      status: str,
      expiresAt: str,
      createdAt: str,
      clientName: str,
    }),
  ),
  decideConfirmation: {
    type: "object",
    properties: {
      id: str,
      status: str,
      result: { type: ["object", "null"] },
      replayed: bool,
    },
    required: ["id", "status"],
  },
  historyMembers: shape({
    tasks: arr(
      shape({
        id: str,
        title: str,
        members: arr(person),
      }),
    ),
    people: arr(
      shape({
        ...person.properties,
        tasks: arr(shape({ id: str, title: str })),
      }),
    ),
  }),
  registerOAuthClient: shape({
    client_id: str,
    client_name: str,
    redirect_uris: arr(str),
    grant_types: arr(str),
    response_types: arr(str),
    token_endpoint_auth_method: str,
    client_id_issued_at: num,
  }),
  oauthConsent: shape({ redirectUrl: str }),
  oauthToken: shape({
    access_token: str,
    token_type: str,
    expires_in: num,
    refresh_token: str,
    scope: str,
  }),
  oauthRevoke: obj,
  oauthDeviceStart: ref("DeviceLoginStart"),
  oauthDevicePoll: ref("DeviceLoginPoll"),
  oauthDeviceCancel: ok,
  oauthAccount: ref("Identity"),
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
  assignAnnotators: shape({
    ok: bool,
    created: createdAssignment,
    skipped: skippedItem,
    counts: actorCounts,
    totals: allocationTotals,
  }),
  allocateBatch: shape({
    mode: { type: "string", enum: ["all", "balanced"] },
    preview: bool,
    created: createdAssignment,
    planned: assignedPlan,
    skipped: skippedItem,
    counts: actorCounts,
    totals: allocationTotals,
  }),
  balancedAllocation: shape({
    created: createdAssignment,
    planned: assignedPlan,
    skipped: arr(str),
    skippedDetails: skippedItem,
    counts: actorCounts,
    totals: allocationTotals,
    preview: bool,
  }),
  assignMemberRole: ok,
  listManagers: arr(
    shape({
      actor: str,
      display: str,
      avatar: nullable,
      taskReviewer: bool,
      creator: bool,
    }),
  ),
  setManager: ok,
  withdrawInvitation: ok,
  participants: arr(ref("AcceptedParticipant")),
  batchAllocate: arr(shape({ actor: str, item: str, id: str })),
  uploadMaterials: arr(shape({ id: str, name: str })),
  readMaterial: shape({ name: str, base64: str }),
  wechatLogin: shape({ token: str, id: str, needsProfile: bool }),
  startDeviceLogin: ref("DeviceLoginStart"),
  inspectDeviceLogin: shape({
    client: { type: "string", enum: ["web", "electron"] },
    expiresAt: str,
  }),
  decideDeviceLogin: ok,
  cancelDeviceLogin: ok,
  pollDeviceLogin: ref("DeviceLoginPoll"),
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
  taskShareCode: shape({
    task: str,
    scene: str,
    qrImage: nullable,
    link: nullable,
    expiresAt: str,
  }),
  renameDocument: shape({ ok: bool, title: str }),
  renameTask: shape({ ok: bool, title: str }),
  resolveShare: shape({
    task: str,
    title: str,
    teaching: bool,
    creator: str,
    inviter: str,
    deadline: nullable,
    closed: bool,
    targeted: bool,
    expiresAt: str,
  }),
  documentAgentBatches: arr(ref("AgentBatch")),
  assignmentAgentBatches: arr(ref("AgentBatch")),
  undoAgentBatch: shape({
    batchId: str,
    undone: bool,
    restoredVersion: str,
    replayed: bool,
  }),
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
  taskPrivateShare: shape({
    id: str,
    task: str,
    item: nullable,
    actor: nullable,
    role,
    restricted: bool,
    expiresAt: str,
  }),
  myTasks: arr({
    type: "object",
    properties: {
      id: str,
      title: str,
      creatorId: str,
      creator: str,
      creatorAvatar: nullable,
      participating: bool,
      canManage: bool,
      created: bool,
      teaching: bool,
      workflow: bool,
      targeted: bool,
      deadline: nullable,
      submissionClosed: bool,
      expired: bool,
      capabilities: ref("TaskCapabilities"),
    },
    required: [
      "id",
      "title",
      "creatorId",
      "creator",
      "creatorAvatar",
      "participating",
      "canManage",
      "created",
      "teaching",
      "workflow",
    ],
  }),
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
      metadata: obj,
      assigned: num,
      submitted: num,
      effectiveSubmitted: num,
      reviewers: num,
      reviewReady: bool,
      progress: ref("DocumentProgress"),
      exported: bool,
      lesson: {
        anyOf: [
          shape({ feedback: str, released: bool, graded: num }),
          { type: "null" },
        ],
      },
    }),
  ),

  pendingInvitations: arr(ref("PendingInvitation")),
  revokeAccess: ok,
  changeSchedule: epoch,
  readTaskSchedule: taskSchedule,
  setTaskSchedule: taskSchedule,
  readTaskShare: shape({
    taskId: str,
    title: str,
    teaching: bool,
    creator: str,
    creatorAvatar: nullable,
    inviter: str,
    inviterAvatar: nullable,
    deadline: nullable,
    closed: bool,
    targeted: bool,
    privateInvitation: {
      anyOf: [shape({ id: str, expiresAt: str }), { type: "null" }],
    },
    shareActive: bool,
  }),
  stopTaskShare: shape({ ok: bool, revoked: num }),
  collaborators: shape({
    people: arr(
      shape({
        actor: str,
        display: str,
        avatar: nullable,
        lastCollaboratedAt: str,
        sharedTaskCount: num,
      }),
    ),
    nextCursor: nullable,
  }),
  markAllRead: shape({ ok: bool, count: num }),
  itemDocument: shape({
    itemId: str,
    taskId: str,
    taskTitle: str,
    stage: str,
    closed: bool,
    document: doc,
    final: {
      anyOf: [
        shape({
          id: str,
          reason: str,
          created: str,
          result: doc,
        }),
        { type: "null" },
      ],
    },
  }),
  itemFinalResult: shape({
    itemId: str,
    taskId: str,
    stage: str,
    final: shape({
      id: str,
      method: { type: "string", enum: ["manual", "automatic"] },
      reviewer: str,
      reason: str,
      created: str,
    }),
    result: doc,
    exported: bool,
    exportedFinal: nullable,
  }),
  listExports: arr(
    shape({
      id: str,
      format: { type: "string", enum: ["json", "zip"] },
      state: str,
      failureCode: nullable,
      createdAt: str,
      entries: arr(shape({ name: str, source: obj })),
      downloads: arr(shape({ actor: str, created: str })),
    }),
  ),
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
    ready: bool,
    assigned: num,
    submitted: num,
    epoch: num,
    stage: str,
    current: nullable,
    rows: arr(
      shape({ id: str, actor: str, display: str, version: str, body: doc }),
    ),
    agreement: arr(ref("Agreement")),
    decisions: arr(ref("Decision")),
    notes: arr(ref("Review")),
  }),
  teachingSubmission: shape({
    id: str,
    stage: str,
    version: str,
    actor: str,
    copy: str,
    body: doc,
    created: str,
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
  currentAnswer: shape({ answerRef: str, answer: doc }),
  replaceAnswer: shape({ version: str, answerRef: str }),
  readPolicy: shape({ policy: policies, released: bool }),
  readItemPolicy: shape({ policy: policies, released: bool }),
  configureLesson: policies,
  releaseLesson: shape({ released: bool }),
  feedback: shape({ answer: doc, report: ref("GradeReport") }),
  gradeSubmission: shape({ id: str, report: ref("GradeReport") }),
  gradeHistory: shape({ answer: doc, work: doc, grades: arr(ref("Grade")) }),
  captureEvents: shape({ accepted: num, discarded: num }),
  readEvents: shape({ events: arr(ref("Event")), nextSeq: num }),
  replay: shape({
    events: arr(ref("Event")),
    gaps: arr(arr(num)),
    paused: arr(shape({ from: num, to: num })),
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
      [r.name === "registerOAuthClient" ? "201" : "200"]: {
        description: "成功",
        ...json(responses[r.name]),
      },
      default: { description: "业务错误", ...json(ref("Error")) },
    },
  };
}
api.paths = paths;
await writeFile(url, JSON.stringify(api, null, 2) + "\n");
