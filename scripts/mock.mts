import { createServer } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import api from "../packages/contracts/openapi.json" with { type: "json" };
import schema from "../packages/contracts/document.schema.json" with { type: "json" };
import sample from "../packages/contracts/examples/labor.json" with { type: "json" };
import type { components, operations } from "../packages/contracts/api.d.ts";

type Model = components["schemas"];
type Write<K extends "saveVersion" | "submitVersion"> =
  operations[K]["requestBody"]["content"]["application/json"];
const ajv = new Ajv2020({ strict: false });
ajv.addSchema(schema, "document.schema.json");
ajv.addSchema(api, "arg");
const validateWrite = <T,>(kind: string) =>
  ajv.compile<T>({
    $ref:
      "arg#/paths/~1assignments~1{id}~1" +
      kind +
      "/post/requestBody/content/application~1json/schema",
  });
const save = validateWrite<Write<"saveVersion">>("versions");
const submit = validateWrite<Write<"submitVersion">>("submissions");
const documentValid = ajv.compile<Model["Document"]>({
  $ref: "document.schema.json",
});

function validReferences(d: Model["Document"]) {
  const size = Array.from(d.source.text).length;
  const ranges = [d.source.reasoningSpan, ...d.annotations.map((a) => a.span)];
  const all = [...d.annotations, ...d.relations];
  const ids = new Set(all.map((item) => item.id));
  return (
    ids.size === all.length &&
    ranges.every(([a, b]) => a < b && b <= size) &&
    d.relations.every((r) =>
      r.args.every((id) => id === null || ids.has(id)),
    ) &&
    Object.keys(d.layout).every((id) => ids.has(id))
  );
}

type DeadlineCopy = {
  // Delivery of the due notice for this epoch, if one exists.
  delivery?: "pending" | "sent" | "failed";
  actor: string;
  epoch: number;
  deadline: string | null;
  reviewer?: boolean;
  closed?: boolean;
  submitted?: boolean;
};
type Subscription =
  operations["subscription"]["requestBody"]["content"]["application/json"];
const validSubscription = ajv.compile<Subscription>({
  $ref: "arg#/paths/~1subscriptions/post/requestBody/content/application~1json/schema",
});

// Development fixture only. Start with the question, never the annotated answer.
export function createMock(
  options: {
    templateId?: string;
    copies?: ReadonlyMap<string, DeadlineCopy>;
    manageableTask?: boolean;
    dueInvitation?: boolean;
    deviceLogin?: boolean;
  } = {},
) {
  const initial: unknown = {
    ...sample,
    annotations: [],
    relations: [],
    layout: {},
  };
  if (!documentValid(initial)) throw Error("Invalid question fixture");
  let document: Model["Document"] = initial;
  const task = {
    taskId: "t1",
    title: "劳务合同案练习",
    creator: "teacher",
    creatorId: "teacher",
    role: "annotator" as const,
    inviter: "teacher",
    stage: "annotation",
    closed: false,

    deadline: null,
  };
  let submittedVersionId: string | null = null;
  const assignment = () => ({
    ...task,
    id: "a1",
    taskDocumentId: "td1",
    epoch: 0,
    actions: { save: true, submit: true, compare: false, decide: false },
    submittedVersionId,
    documentId: document.documentId,
    versionId: document.versionId,
    workflow: false,
    finalized: false,
    reviewReady: false,
    assignedCount: 1,
    submittedCount: submittedVersionId ? 1 : 0,
    effectiveSubmittedCount: submittedVersionId ? 1 : 0,
    exported: false,
  });
  const dueTask = {
    taskId: "t4",
    title: "截止提醒练习",
    creator: "teacher",
    creatorId: "teacher",
    role: "annotator" as const,
    inviter: "teacher",
    stage: "annotation",
    closed: false,
    deadline: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
  };
  const dueAssignment = () => ({
    ...dueTask,
    id: "d1",
    taskDocumentId: "td4",
    epoch: 2,
    actions: { save: true, submit: true, compare: false, decide: false },
    submittedVersionId: null,
    documentId: document.documentId,
    versionId: document.versionId,
    workflow: false,
    finalized: false,
    reviewReady: false,
    assignedCount: 1,
    submittedCount: submittedVersionId ? 1 : 0,
    effectiveSubmittedCount: submittedVersionId ? 1 : 0,
    exported: false,
  });
  const dueItem = () => ({
    item: null,
    taskId: dueTask.taskId,
    title: dueTask.title,
    creatorId: dueTask.creatorId,
    creator: dueTask.creator,
    inviter: dueTask.inviter,
    role: dueTask.role,
    deadline: dueTask.deadline,
    stage: dueTask.stage,
    closed: dueTask.closed,
    status: dueAccepted ? "accepted" : "pending",
    allocation: dueAccepted ? "assigned" : "pending",
    assignments: dueAccepted ? [dueAssignment()] : [],
    canAccept: !dueAccepted,
    restricted: false,
    expiresAt: "2099-01-01T00:00:00Z",
  });
  const shareable = () => [
    {
      id: "task-open",
      task: "t9",
      item: null,
      actor: null,
      role: "annotator" as const,
      restricted: false,
      expiresAt: "2099-01-01T00:00:00Z",
    },
    {
      id: "task-doc",
      task: "t9",
      item: "td9",
      actor: "student-b",
      role: "annotator" as const,
      restricted: false,
      expiresAt: "2099-01-01T00:00:00Z",
    },
    {
      id: "restricted-ok",
      task: "t9",
      item: "td9",
      actor: null,
      role: "annotator" as const,
      restricted: true,
      expiresAt: "2099-01-01T00:00:00Z",
    },
    {
      id: "restricted-fail",
      task: "t9",
      item: "td9",
      actor: "student-b",
      role: "annotator" as const,
      restricted: true,
      expiresAt: "2099-01-01T00:00:00Z",
    },
  ];
  let read = false;
  const preferences = new Map<string, boolean>();
  const copies = new Map(options.copies ?? []);
  if (options.dueInvitation && !copies.has("d1"))
    copies.set("d1", {
      actor: "demo-student",
      epoch: 2,
      deadline: dueTask.deadline,
    });
  // Only explicit fixtures extend the default single-user subscription API.
  const subscribers = new Set(["demo-student"]);
  for (const copy of copies.values()) subscribers.add(copy.actor);
  let accepted = false,
    waiting = false,
    multiple = false,
    dueAccepted = false,
    active = true;
  let emptyShareOpen = false;
  let taskShareInvitation: string | null = null;
  let taskShareSerial = 0;
  const emptyShareInvite = {
    id: "t10-open",
    task: "t10",
    item: null,
    actor: null,
    role: "annotator" as const,
    restricted: false,
    expiresAt: "2099-01-01T00:00:00Z",
  };
  const declined = new Set<string>();
  const versions = new Map([[document.versionId, document]]);
  const libraryCopies: Array<{
    id: string;
    head: string;
    origin: Record<string, string>;
    metadata: Record<string, unknown>;
  }> = [];
  type CloudHistory = {
    id: string;
    parent: string | null;
    author: string;
    created: string;
  };
  const cloudDocuments = new Map<
    string,
    {
      document: Model["Document"];
      revisions: Map<string, Model["Document"]>;
      history: CloudHistory[];
      origin: Record<string, string> | null;
      metadata: Record<string, unknown>;
    }
  >();
  const cloudOperations = new Map<
    string,
    { request: string; result: Model["Document"] }
  >();
  let librarySeq = 0;
  let cloudSeq = 0;
  let taskSeq = 0;
  const shareScenes = new Map<
    string,
    { taskId: string; invitation: string | null }
  >();
  const mockProfile: { displayName: string; avatar: string | null } = {
    displayName: "学生",
    avatar: null,
  };
  const publishedTasks: Array<{
    task: {
      id: string;
      title: string;
      creatorId: string;
      creator: string;
      creatorAvatar: string | null;
      participating: boolean;
      canManage: boolean;
      created: boolean;
      teaching: boolean;
      workflow: boolean;
      targeted: boolean;
      deadline: string | null;
      submissionClosed: boolean;
      expired: boolean;
      capabilities: Model["TaskCapabilities"];
    };
    items: Array<{
      id: string;
      stage: string;
      epoch: number;
      deadline: string | null;
      closed: boolean;
      final: string | null;
      participants: unknown[];
      documentId: string;
      kind: string;
      assigned: number;
      submitted: number;
      effectiveSubmitted: number;
      reviewers: number;
      reviewReady: boolean;
      progress: Model["DocumentProgress"];
      exported: boolean;
      lesson: unknown;
    }>;
  }> = [];
  function cloudTimestamp() {
    return new Date(Date.now() + cloudSeq++).toISOString();
  }
  function putCloud(
    doc: Model["Document"],
    origin: Record<string, string> | null,
  ) {
    const id = "lib-" + ++librarySeq;
    const versionId = "lib-ver-" + librarySeq;
    const stored: Model["Document"] = { ...doc, documentId: id, versionId };
    const created = cloudTimestamp();
    cloudDocuments.set(id, {
      document: stored,
      revisions: new Map([[versionId, stored]]),
      history: [
        { id: versionId, parent: null, author: "demo-student", created },
      ],
      origin,
      metadata: stored.metadata as Record<string, unknown>,
    });
    libraryCopies.push({
      id,
      head: versionId,
      origin: origin ?? {},
      metadata: stored.metadata as Record<string, unknown>,
    });
    return stored;
  }
  function findCloud(id: string) {
    return cloudDocuments.get(id);
  }
  const deviceRequests = new Map<
    string,
    { secret: string; polls: number; cancelled: boolean }
  >();
  let deviceSeq = 0;
  const approveDevice = () => ({
    status: "approved" as const,
    session: { id: "demo-student", token: "demo-student" },
  });
  const choices = () =>
    ["b1", "b2"].map((id, index) => ({
      ...assignment(),
      taskId: "t3",
      id,
      taskDocumentId: "part" + index,
      versionId: sample.versionId,
      submittedVersionId: null,
    }));
  const capabilities = {
    isCreator: false,
    manage: false,
    manageManagers: false,
    invite: false,
    addDocuments: false,
    allocate: false,
    manageReviewers: false,
    manageSchedule: false,
    manageSubmissions: false,
    removeParticipants: false,
    review: false,
  };
  const participation = (id: string) => ({
    id,
    title: task.title,
    creator: task.creator,
    creatorId: task.creatorId,
    created: false,
    canManage: false,
    teaching: false,
    workflow: false,
    targeted: false,
    deadline: null as string | null,
    submissionClosed: false,
    expired: false,
    creatorAvatar: null,
    participating: true,
    capabilities,
  });
  const receipts = new Map<string, { request: unknown; result: unknown }>();
  return createServer(async (req, res) => {
    const reply = (status: number, data: unknown) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(data));
    };
    const error = (status: number, code: Model["Error"]["code"]) =>
      reply(status, { code });
    const readBody = async () => {
      let raw = "";
      for await (const part of req) raw += part;
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return undefined;
      }
    };
    const route = req.method + " " + req.url;
    if (route === "POST /sessions/wechat") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      try {
        const code = JSON.parse(raw).code;
        if (code === "demo-code") {
          active = true;
          return reply(200, { id: "demo-student", token: "demo-student" });
        }
        if (code === "unverified") return error(503, "PROVIDER_UNAVAILABLE");
      } catch {
        return error(400, "INVALID_REQUEST");
      }
      return error(401, "UNAUTHENTICATED");
    }
    if (options.deviceLogin && req.url?.startsWith("/sessions/device")) {
      if (route === "POST /sessions/device") {
        const body = (await readBody()) as { client?: unknown } | undefined;
        if (!body || !["web", "electron"].includes(String(body.client)))
          return error(400, "INVALID_REQUEST");
        const seq = ++deviceSeq;
        const requestId = seq.toString(16).padStart(32, "0");
        const pollToken = (seq * 7919).toString(16).padStart(64, "a");
        const expiresAt = new Date(Date.now() + 120_000).toISOString();
        deviceRequests.set(requestId, {
          secret: pollToken,
          polls: 0,
          cancelled: false,
        });
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><rect width="180" height="180" fill="#ffffff"/><rect x="16" y="16" width="148" height="148" rx="12" fill="none" stroke="#101010" stroke-width="6"/><text x="90" y="82" text-anchor="middle" font-family="sans-serif" font-size="15" fill="#101010">ARG 体验登录</text></svg>`;
        return reply(200, {
          requestId,
          pollToken,
          client: body.client,
          expiresAt,
          qrImage:
            "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64"),
        });
      }
      if (route === "POST /sessions/device/poll") {
        const body = (await readBody()) as
          { requestId?: unknown; pollToken?: unknown } | undefined;
        const request =
          typeof body?.requestId === "string"
            ? deviceRequests.get(body.requestId)
            : undefined;
        if (!request || request.cancelled || request.secret !== body?.pollToken)
          return error(410, "UNAVAILABLE");
        request.polls++;
        return reply(
          200,
          request.polls < 2 ? { status: "pending" } : approveDevice(),
        );
      }
      if (route === "POST /sessions/device/cancel") {
        const body = (await readBody()) as
          { requestId?: unknown; pollToken?: unknown } | undefined;
        const request =
          typeof body?.requestId === "string"
            ? deviceRequests.get(body.requestId)
            : undefined;
        if (request && request.secret === body?.pollToken)
          request.cancelled = true;
        return reply(200, { ok: true });
      }
    }
    if (
      route.startsWith("POST /sessions/device") ||
      route.startsWith("GET /sessions/device/")
    )
      return error(503, "PROVIDER_UNAVAILABLE");
    if (
      req.headers.authorization === "Bearer teacher" &&
      route === "GET /tasks/t1/invitations"
    ) {
      const common = {
        task: "t1",
        item: "td1",
        role: "annotator",
        expiresAt: "2099-01-01T00:00:00Z",
      };
      return reply(200, [
        ...(accepted
          ? []
          : [
              {
                ...common,
                id: "demo",
                actor: "demo-student",
                restricted: false,
              },
            ]),
        { ...common, id: "restricted", actor: null, restricted: true },
      ]);
    }
    if (
      route === "GET /tasks/t1/invitations" &&
      req.headers.authorization === "Bearer demo-student" &&
      active
    )
      return error(403, "FORBIDDEN");
    const actor = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    if (
      actor &&
      subscribers.has(actor) &&
      (actor !== "demo-student" || active)
    ) {
      if (route === "GET /subscriptions/config")
        return reply(
          200,
          options.templateId
            ? { templateId: options.templateId, field: "thing1" }
            : { templateId: null, field: null },
        );
      if (route === "GET /subscriptions")
        return reply(200, { allowed: preferences.get(actor) ?? false });
      if (route === "POST /subscriptions") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          return error(400, "INVALID_REQUEST");
        }
        if (!validSubscription(body) || (!body.allowed && body.deadline))
          return error(400, "INVALID_REQUEST");
        if (body.deadline) {
          const { assignmentId, epoch, templateId } = body.deadline;
          const copy: DeadlineCopy | undefined =
            copies.get(assignmentId) ??
            (actor === "demo-student" &&
            ((assignmentId === "a1" && accepted) ||
              (multiple && choices().some((x) => x.id === assignmentId)))
              ? { actor, deadline: null, epoch: 0 }
              : undefined);
          if (!copy || copy.actor !== actor || copy.reviewer)
            return error(403, "FORBIDDEN");
          if (
            copy.epoch !== epoch ||
            !copy.deadline ||
            Date.parse(copy.deadline) <= Date.now() ||
            copy.closed ||
            copy.submitted ||
            (copy.delivery !== undefined && copy.delivery !== "pending") ||
            templateId !== options.templateId
          )
            return error(409, "VERSION_CONFLICT");
        }
        preferences.set(actor, body.allowed);
        return reply(200, { allowed: body.allowed });
      }
    }
    if (!active || !req.headers.authorization)
      return error(401, "UNAUTHENTICATED");
    if (req.headers.authorization !== "Bearer demo-student")
      return error(403, "FORBIDDEN");
    const declinedRoute =
      /^(?:GET \/invitations\/([^/?]+)|POST \/invitations\/([^/?]+)\/(?:accept|decline))$/.exec(
        route,
      );
    const declinedId =
      declinedRoute &&
      decodeURIComponent(declinedRoute[1] ?? declinedRoute[2]!);
    if (declinedId && declined.has(declinedId)) {
      if (route.endsWith("/decline")) return reply(200, { ok: true });
      return error(410, "UNAVAILABLE");
    }
    if (/^POST \/invitations\/[^/]+\/decline$/.test(route)) {
      const id = decodeURIComponent(
        route.slice("POST /invitations/".length, -"/decline".length),
      );
      const already =
        (id === "demo" && accepted) ||
        (id === "multi" && multiple) ||
        (id === "group" && waiting) ||
        (id === "due" && dueAccepted);
      if (already) return error(409, "VERSION_CONFLICT");
      if (
        !["demo", "multi", "group", "due", "closed", "restricted"].includes(id)
      )
        return error(410, "UNAVAILABLE");
      declined.add(id);
      return reply(200, { ok: true });
    }
    if (/^GET \/(?:documents|assignments)\/[^/]+\/agent-batches$/.test(route))
      return reply(200, []);
    if (/^POST \/agent-batches\/[^/]+\/undo$/.test(route))
      return error(404, "NOT_FOUND");
    if (route === "GET /documents") return reply(200, libraryCopies);
    const docRead = /^(GET|DELETE) \/documents\/([^/]+)$/.exec(route);
    if (docRead) {
      const id = decodeURIComponent(docRead[2]!);
      const stored = findCloud(id);
      if (!stored) return error(403, "FORBIDDEN");
      if (docRead[1] === "DELETE") {
        cloudDocuments.delete(id);
        const rowIndex = libraryCopies.findIndex((row) => row.id === id);
        if (rowIndex >= 0) libraryCopies.splice(rowIndex, 1);
        return reply(200, { ok: true });
      }
      return reply(200, {
        document: stored.document,
        history: stored.history,
      });
    }
    const docReadVersion = /^GET \/documents\/([^/]+)\/versions\/([^/]+)$/.exec(
      route,
    );
    if (docReadVersion) {
      const id = decodeURIComponent(docReadVersion[1]!);
      const version = decodeURIComponent(docReadVersion[2]!);
      const stored = findCloud(id);
      if (!stored) return error(403, "FORBIDDEN");
      const revision = stored.revisions.get(version);
      return revision ? reply(200, revision) : error(409, "VERSION_CONFLICT");
    }
    const docOperation = /^GET \/documents\/([^/]+)\/operations\/([^/]+)$/.exec(
      route,
    );
    if (docOperation) {
      const id = decodeURIComponent(docOperation[1]!);
      const op = decodeURIComponent(docOperation[2]!);
      const stored = findCloud(id);
      if (!stored) return error(403, "FORBIDDEN");
      const record = cloudOperations.get(`save:${id}:${op}`);
      if (!record) return error(404, "NOT_FOUND");
      return reply(200, {
        operationId: op,
        expectedHead: record.result.versionId,
        head: stored.document.versionId,
        document: record.result,
        preservedBranch: false,
      });
    }
    if (route === "POST /documents") {
      const body = (await readBody()) as
        { operationId?: unknown; document?: unknown } | undefined;
      if (
        !body?.document ||
        !documentValid(body.document) ||
        !validReferences(body.document)
      )
        return error(400, "INVALID_REQUEST");
      const op =
        typeof body.operationId === "string" ? body.operationId : undefined;
      const key = op ? `create:${op}` : undefined;
      if (key) {
        const known = cloudOperations.get(key);
        if (known) {
          if (known.request !== JSON.stringify(body.document))
            return error(409, "OPERATION_CONFLICT");
          return reply(200, known.result);
        }
      }
      const created = putCloud(body.document, null);
      if (key)
        cloudOperations.set(key, {
          request: JSON.stringify(body.document),
          result: created,
        });
      return reply(200, created);
    }
    const docSave = /^POST \/documents\/([^/]+)\/versions$/.exec(route);
    if (docSave) {
      const id = decodeURIComponent(docSave[1]!);
      const stored = findCloud(id);
      if (!stored) return error(403, "FORBIDDEN");
      const body = (await readBody()) as
        | {
            operationId?: unknown;
            expectedHead?: unknown;
            preserveBranch?: unknown;
            document?: unknown;
          }
        | undefined;
      if (
        !body ||
        typeof body.operationId !== "string" ||
        typeof body.expectedHead !== "string" ||
        !body.document ||
        !documentValid(body.document) ||
        !validReferences(body.document)
      )
        return error(400, "INVALID_REQUEST");
      const request = JSON.stringify(body);
      const key = `save:${id}:${body.operationId}`;
      const known = cloudOperations.get(key);
      if (known) {
        if (known.request !== request) return error(409, "OPERATION_CONFLICT");
        return reply(200, known.result);
      }
      const preserveBranch = body.preserveBranch === true;
      if (!preserveBranch && stored.document.versionId !== body.expectedHead)
        return error(409, "VERSION_CONFLICT");
      if (body.document.documentId !== id) return error(400, "INVALID_REQUEST");
      if (preserveBranch && body.expectedHead !== body.document.versionId)
        return error(400, "INVALID_REQUEST");
      const prior = stored.revisions.get(body.document.versionId);
      if (!prior) return error(409, "VERSION_CONFLICT");
      const next: Model["Document"] = {
        ...body.document,
        versionId: "lib-ver-" + ++librarySeq + "-" + ++cloudSeq,
        source: {
          ...body.document.source,
          revisionId:
            prior.source.text !== body.document.source.text
              ? "rev-" + cloudSeq
              : prior.source.revisionId,
        },
      };
      if (!documentValid(next) || !validReferences(next))
        return error(400, "INVALID_REQUEST");
      stored.revisions.set(next.versionId, next);
      stored.history.push({
        id: next.versionId,
        parent: body.document.versionId,
        author: "demo-student",
        created: cloudTimestamp(),
      });
      if (!preserveBranch) stored.document = next;
      stored.metadata = next.metadata as Record<string, unknown>;
      const row = libraryCopies.find((entry) => entry.id === id);
      if (row) {
        if (!preserveBranch) row.head = next.versionId;
        row.metadata = next.metadata as Record<string, unknown>;
      }
      cloudOperations.set(key, { request, result: next });
      return reply(200, next);
    }
    const docCopy = /^POST \/documents\/([^/]+)\/copy$/.exec(route);
    if (docCopy) {
      const id = decodeURIComponent(docCopy[1]!);
      const stored = findCloud(id);
      if (!stored) return error(403, "FORBIDDEN");
      const body = (await readBody()) as
        | {
            version?: unknown;
            title?: unknown;
            includeAnnotations?: unknown;
            notation?: unknown;
          }
        | undefined;
      if (!body || typeof body.version !== "string")
        return error(400, "INVALID_REQUEST");
      const source = stored.revisions.get(body.version);
      if (!source) return error(409, "VERSION_CONFLICT");
      const copied = structuredClone(source);
      if (body.includeAnnotations === false) {
        copied.annotations = [];
        copied.relations = [];
        copied.layout = {};
        if (body.notation && typeof body.notation === "object")
          copied.notation = body.notation as Model["Document"]["notation"];
      } else {
        const ids = new Map<string, string>();
        for (const item of [...copied.annotations, ...copied.relations])
          ids.set(item.id, "copy-" + crypto.randomUUID());
        const remap = (key: string | null) =>
          key === null ? null : (ids.get(key) ?? key);
        copied.annotations = copied.annotations.map((item) => ({
          ...item,
          id: ids.get(item.id)!,
        }));
        copied.relations = copied.relations.map((item) => ({
          ...item,
          id: ids.get(item.id)!,
          args: item.args.map(remap),
        }));
        copied.layout = Object.fromEntries(
          Object.entries(copied.layout).flatMap(([key, value]) =>
            ids.has(key) ? [[ids.get(key)!, value]] : [],
          ),
        );
      }
      if (typeof body.title === "string" && body.title.trim())
        copied.metadata = { ...copied.metadata, title: body.title.trim() };
      const created = putCloud(copied, {
        copy: id,
        version: body.version,
      });
      return reply(200, created);
    }
    if (/^POST \/assignments\/[^/]+\/save-as$/.test(route)) {
      const id = decodeURIComponent(
        route.slice("POST /assignments/".length, -"/save-as".length),
      );
      if (id !== "a1" || !accepted) return error(403, "FORBIDDEN");
      const body = (await readBody()) as { version?: unknown } | undefined;
      if (!body || typeof body.version !== "string")
        return error(400, "INVALID_REQUEST");
      const existing = libraryCopies.find(
        (row) => row.origin?.assignment === id,
      );
      if (existing) {
        const stored = findCloud(existing.id);
        return stored ? reply(200, stored.document) : error(404, "NOT_FOUND");
      }
      const source = versions.get(body.version);
      if (!source) return error(404, "NOT_FOUND");
      const copied = putCloud(structuredClone(source), {
        task: "t1",
        assignment: id,
        inviter: "teacher",
      });
      return reply(200, copied);
    }
    const shareCodeMatch = /^POST \/tasks\/(task-\d+)\/share-code$/.exec(route);
    if (shareCodeMatch) {
      const taskId = shareCodeMatch[1]!;
      const entry = publishedTasks.find((item) => item.task.id === taskId);
      if (!entry) return error(403, "FORBIDDEN");
      const body = (await readBody()) as { open?: unknown } | undefined;
      const open = body?.open === true;
      const invitation = open ? "share-" + taskId : null;
      const scene = "scene" + taskId.replace("task-", "");
      shareScenes.set(scene, { taskId, invitation });
      return reply(200, {
        task: taskId,
        invitation,
        scene,
        qrImage:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        link: open ? "https://wxaurl.cn/mock-" + taskId : null,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    }
    const resolveShareMatch = /^GET \/shares\/([^/?]+)$/.exec(route);
    if (resolveShareMatch) {
      const scene = decodeURIComponent(resolveShareMatch[1]!);
      const saved = shareScenes.get(scene);
      const entry = saved
        ? publishedTasks.find((item) => item.task.id === saved.taskId)
        : undefined;
      if (!entry || !saved) return error(410, "UNAVAILABLE");
      return reply(200, {
        task: entry.task.id,
        title: entry.task.title,
        creator: "teacher",
        inviter: "teacher",
        deadline: "deadline" in entry.task ? entry.task.deadline : null,
        closed: false,
        targeted:
          "targeted" in entry.task ? Boolean(entry.task.targeted) : false,
        invitation: saved.invitation,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    }
    const shareReadMatch = /^GET \/tasks\/([^/]+)\/share$/.exec(route);
    if (shareReadMatch) {
      const taskId = shareReadMatch[1]!;
      const entry = publishedTasks.find((item) => item.task.id === taskId);
      const known = entry
        ? entry.task
        : taskId === "t9"
          ? {
              title: task.title,
              deadline: null as string | null,
              targeted: false,
            }
          : null;
      if (!known) return error(403, "FORBIDDEN");
      if (!taskShareInvitation)
        taskShareInvitation = "open-" + ++taskShareSerial;
      return reply(200, {
        taskId,
        title: known.title,
        creator: "teacher",
        deadline: "deadline" in known ? known.deadline : null,
        closed: false,
        targeted: "targeted" in known ? Boolean(known.targeted) : false,
        openInvitation: {
          id: taskShareInvitation,
          expiresAt: "2099-01-01T00:00:00Z",
        },
        shareActive: true,
      });
    }
    const shareStopMatch = /^POST \/tasks\/([^/]+)\/share\/stop$/.exec(route);
    if (shareStopMatch) {
      const revoked = taskShareInvitation ? 1 : 0;
      taskShareInvitation = null;
      return reply(200, { ok: true, revoked });
    }
    const openInvitationMatch = /^POST \/tasks\/([^/]+)\/open-invitation$/.exec(
      route,
    );
    if (openInvitationMatch) {
      const taskId = openInvitationMatch[1]!;
      const entry = publishedTasks.find((item) => item.task.id === taskId);
      if (!entry && !options.manageableTask && taskId !== "t9")
        return error(403, "FORBIDDEN");
      const body = (await readBody()) as { rotate?: unknown } | undefined;
      if (body?.rotate === true || !taskShareInvitation)
        taskShareInvitation = "open-" + ++taskShareSerial;
      return reply(200, {
        id: taskShareInvitation,
        task: taskId,
        item: null,
        actor: null,
        role: "annotator",
        restricted: false,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    }
    const manageRoute =
      /^POST \/tasks\/([^/]+)\/(managers|roles|annotators|allocations\/balanced|allocations\/batch)$/.exec(
        route,
      );
    if (manageRoute) {
      if (!publishedTasks.some((entry) => entry.task.id === manageRoute[1]))
        return error(403, "FORBIDDEN");
      const body = (await readBody()) as Record<string, unknown> | undefined;
      if (manageRoute[2] === "allocations/batch") {
        const body2 = body as
          | {
              mode?: unknown;
              items?: unknown;
              actors?: unknown;
              preview?: unknown;
            }
          | undefined;
        const actors = Array.isArray(body2?.actors) ? body2.actors : [];
        const items = Array.isArray(body2?.items) ? body2.items : [];
        const mode = body2?.mode === "balanced" ? "balanced" : "all";
        return reply(200, {
          mode,
          preview: body2?.preview === true,
          created: [],
          planned: [],
          skipped: items.map((item) => ({ item, reason: "alreadyAssigned" })),
          counts: actors.map((actor) => ({
            actor,
            before: 0,
            added: 0,
            total: 0,
          })),
          totals: {
            items: items.length,
            slots: 1,
            additions: 0,
            skippedItems: items.length,
            preview: body2?.preview === true,
          },
        });
      }
      if (manageRoute[2] === "allocations/balanced") {
        const actors = Array.isArray(body?.actors) ? body.actors : [];
        return reply(200, {
          created: [],
          skipped: Array.isArray(body?.items) ? body.items : [],
          counts: actors.map((actor) => ({
            actor,
            before: 0,
            added: 0,
            total: 0,
          })),
        });
      }
      return reply(200, { ok: true });
    }
    const managersRoute = /^GET \/tasks\/([^/]+)\/managers$/.exec(route);
    if (managersRoute) {
      const entry = publishedTasks.find(
        (item) => item.task.id === managersRoute[1],
      );
      if (!entry) return error(403, "FORBIDDEN");
      return reply(200, [
        {
          actor: entry.task.creatorId,
          display: entry.task.creator,
          avatar: entry.task.creatorAvatar,
          taskReviewer: false,
          creator: true,
        },
      ]);
    }
    if (route === "POST /tasks") {
      const body = (await readBody()) as
        | {
            title?: unknown;
            workflow?: unknown;
            teaching?: unknown;
            targeted?: unknown;
            deadline?: unknown;
            materials?: unknown;
          }
        | undefined;
      if (
        !body ||
        typeof body.title !== "string" ||
        !body.title.trim() ||
        (body.materials !== undefined && !Array.isArray(body.materials))
      )
        return error(400, "INVALID_REQUEST");
      const materials = Array.isArray(body.materials) ? body.materials : [];
      const id = "task-" + ++taskSeq;
      const workflow = body.workflow === true;
      if (materials.some((m) => m && typeof m === "object" && "deadline" in m))
        return error(400, "INVALID_REQUEST");
      const items = materials.map((_, index: number) => {
        return {
          id: id + "-item-" + (index + 1),
          stage: workflow ? "cut" : "annotation",
          epoch: 0,
          deadline: typeof body.deadline === "string" ? body.deadline : null,
          closed: false,
          final: null,
          participants: [],
          documentId: id + "-doc-" + (index + 1),
          kind: "原始判决书",
          metadata: { kind: "原始判决书" },
          assigned: 0,
          submitted: 0,
          effectiveSubmitted: 0,
          reviewers: 0,
          reviewReady: false,
          progress: {
            phase: "annotate",
            detail: workflow ? "cutting" : "annotating",
            detailLabel: workflow ? "文本切割" : "结构化标注",
            statusText: workflow ? "文本切割 0/0" : "结构化标注 0/0",
            steps: [],
            activeStep: 0,
          },
          exported: false,
          lesson: null,
        };
      });
      publishedTasks.push({
        task: {
          id,
          title: body.title.trim(),
          creatorId: "demo-student",
          creator: "学生",
          creatorAvatar: null,
          participating: false,
          canManage: true,
          created: true,
          teaching: body.teaching !== undefined,
          workflow,
          targeted: body.targeted === true,
          deadline: typeof body.deadline === "string" ? body.deadline : null,
          submissionClosed: false,
          expired: false,
          capabilities: {
            ...capabilities,
            isCreator: true,
            manage: true,
            manageManagers: true,
            invite: true,
            addDocuments: true,
            allocate: true,
            manageReviewers: true,
            manageSchedule: true,
            manageSubmissions: true,
            removeParticipants: true,
          },
        },
        items,
      });
      return reply(200, {
        id,
        items: items.map((item) => item.id),
        invitations: [],
      });
    }
    const schedule = /^POST \/items\/(task-\d+-item-\d+)\/schedule$/.exec(
      route,
    );
    if (schedule) {
      const entry = publishedTasks.find((t) =>
        t.items.some((i) => i.id === schedule[1]),
      );
      const anchor = entry?.items.find((i) => i.id === schedule[1]);
      if (!anchor || !entry) return error(403, "FORBIDDEN");
      const b = (await readBody()) as {
        epoch: number;
        action: string;
        deadline?: string | null;
      };
      if (b.epoch !== anchor.epoch) return error(409, "VERSION_CONFLICT");
      if (
        b.action === "reschedule" ||
        (b.action === "reopen" && b.deadline !== undefined)
      ) {
        for (const row of entry.items) {
          row.deadline = b.deadline ?? null;
          row.epoch++;
        }
      } else anchor.epoch++;
      anchor.closed = b.action === "close";
      return reply(200, { epoch: anchor.epoch });
    }
    const ownTask =
      /^GET \/tasks\/(task-\d+)\/(progress|participants|invitations)$/.exec(
        route,
      );
    if (ownTask) {
      const entry = publishedTasks.find((item) => item.task.id === ownTask[1]);
      if (!entry) return error(403, "FORBIDDEN");
      if (ownTask[2] === "progress") return reply(200, entry.items);
      return reply(200, []);
    }
    if (options.manageableTask && route === "GET /tasks/t9/progress") {
      const deadline = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
      return reply(200, [
        {
          id: "td9",
          stage: "annotation",
          epoch: 0,
          deadline,
          closed: false,
          final: null,
          participants: [
            {
              taskId: "t9",
              title: "邀请分享练习",
              creatorId: "teacher",
              creator: "teacher",
              inviter: "teacher",
              role: "annotator",
              deadline,
              stage: "annotation",
              closed: false,
              id: "copy-9b",
              documentId: document.documentId,
              taskDocumentId: "td9",
              versionId: document.versionId,
              submittedVersionId: null,
              epoch: 0,
              actions: {
                save: true,
                submit: true,
                compare: false,
                decide: false,
              },
              actor: "student-b",
              workflow: false,
              finalized: false,
              reviewReady: false,
              assignedCount: 1,
              submittedCount: 0,
              effectiveSubmittedCount: 0,
              exported: false,
            },
          ],
          documentId: document.documentId,
          kind: "原始判决书",
          metadata: { kind: "原始判决书" },
          assigned: 1,
          submitted: 0,
          effectiveSubmitted: 0,
          reviewers: 0,
          reviewReady: false,
          progress: {
            phase: "annotate",
            detail: "annotating",
            detailLabel: "结构化标注",
            statusText: "结构化标注 0/1",
            steps: [],
            activeStep: 0,
          },
          exported: false,
          lesson: null,
        },
      ]);
    }
    if (options.manageableTask && route === "GET /tasks/t9/participants") {
      return reply(200, [
        {
          invitation: "task-doc",
          actor: "student-b",
          display: "学生乙",
          avatar: null,
          taskReviewer: false,
          reviewer: false,
          manager: false,
          creator: false,
          annotator: true,
          roles: ["annotator"],
          role: "annotator",
          assignments: ["copy-9b"],
          canToggleManager: true,
          canToggleReviewer: true,
          canRemove: true,
        },
        {
          invitation: "task-open",
          actor: "student-c",
          display: "学生丙",
          avatar: null,
          taskReviewer: false,
          reviewer: false,
          manager: false,
          creator: false,
          annotator: false,
          roles: [],
          role: "annotator",
          assignments: [],
          canToggleManager: true,
          canToggleReviewer: true,
          canRemove: true,
        },
      ]);
    }
    if (route === "GET /rosters") return reply(200, []);
    if (route === "POST /rosters") {
      const body = (await readBody()) as Record<string, unknown> | undefined;
      return reply(200, { id: "roster-1", ...(body ?? {}) });
    }
    if (route === "POST /sessions/logout") {
      active = false;
      return reply(200, { ok: true });
    }
    if (options.manageableTask && route === "GET /tasks/t9/invitations")
      return reply(200, shareable());
    if (options.manageableTask && route === "POST /tasks/t9/open-invitation")
      return reply(200, shareable()[0]);
    if (route === "GET /tasks/t10/invitations")
      return reply(200, emptyShareOpen ? [emptyShareInvite] : []);
    if (route === "POST /tasks/t10/open-invitation") {
      emptyShareOpen = true;
      return reply(200, emptyShareInvite);
    }
    if (route === "GET /tasks/t10/progress") return reply(200, []);
    if (
      options.manageableTask &&
      route === "POST /invitations/restricted-ok/private-activity"
    )
      return reply(200, {
        activityId: "private-1",
        expiresAt: "2099-01-01T00:00:00Z",
      });
    if (
      options.manageableTask &&
      route === "POST /invitations/restricted-fail/private-activity"
    )
      return error(503, "PROVIDER_UNAVAILABLE");
    if (
      options.manageableTask &&
      (route === "POST /invitations/task-open/private-activity" ||
        route === "POST /invitations/task-doc/private-activity")
    )
      return error(400, "INVALID_REQUEST");
    if (route === "GET /invitations") {
      const pending: Model["PendingInvitation"][] =
        accepted || declined.has("demo")
          ? []
          : [
              {
                id: "demo",
                task: task.taskId,
                item: "td1",
                title: task.title,
                creatorId: task.creatorId,
                inviter: task.inviter,
                role: task.role,
                restricted: false,
                expiresAt: "2099-01-01T00:00:00Z",
              },
            ];
      return reply(200, pending);
    }
    if (route === "GET /invitations/restricted")
      return reply(200, {
        ...task,
        item: null,
        status: "pending",
        allocation: "pending",
        assignments: [],
        restricted: true,
        canAccept: true,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    if (route === "POST /invitations/restricted/private-activity")
      return error(403, "FORBIDDEN");
    if (route === "POST /invitations/restricted/accept")
      return error(503, "PROVIDER_UNAVAILABLE");
    if (route === "GET /tasks")
      return reply(200, [
        ...publishedTasks.map((entry) => entry.task),
        ...(accepted ? [participation("t1")] : []),
        ...(waiting ? [participation("t2")] : []),
        ...(multiple ? [participation("t3")] : []),
        ...(dueAccepted
          ? [
              {
                ...participation("t4"),
                title: dueTask.title,
                creator: dueTask.creator,
                creatorId: dueTask.creatorId,
              },
            ]
          : []),
        ...(options.manageableTask
          ? [
              {
                id: "t9",
                title: "邀请分享练习",
                creator: "teacher",
                creatorId: "teacher",
                created: false,
                canManage: true,
                teaching: false,
                workflow: false,
                targeted: false,
                deadline: null,
                submissionClosed: false,
                expired: false,
                creatorAvatar: null,
                participating: false,
                capabilities: {
                  ...capabilities,
                  isCreator: true,
                  manage: true,
                  manageManagers: true,
                  invite: true,
                  addDocuments: true,
                  allocate: true,
                  manageReviewers: true,
                  manageSchedule: true,
                  manageSubmissions: true,
                  removeParticipants: true,
                },
              },
            ]
          : []),
      ]);
    if (
      route === "GET /invitations/multi" ||
      route === "POST /invitations/multi/accept"
    ) {
      if (req.method === "POST") multiple = true;
      return reply(200, {
        ...task,
        item: null,
        taskId: "t3",
        stage: "task",
        status: multiple ? "accepted" : "pending",
        allocation: multiple ? "assigned" : "pending",
        assignments: multiple ? choices() : [],
        canAccept: !multiple,
        restricted: false,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    }
    if (
      route === "GET /invitations/group" ||
      route === "POST /invitations/group/accept"
    ) {
      if (req.method === "POST") waiting = true;
      return reply(200, {
        ...task,
        item: null,
        taskId: "t2",
        stage: "task",
        status: waiting ? "accepted" : "pending",
        allocation: waiting ? "waiting" : "pending",
        assignments: [],
        canAccept: !waiting,
        restricted: false,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    }
    if (route === "GET /invitations/closed")
      return reply(200, {
        ...task,
        item: null,
        closed: true,
        status: "pending",
        allocation: "pending",
        assignments: [],
        canAccept: false,
        restricted: false,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    if (
      options.dueInvitation &&
      (route === "GET /invitations/due" ||
        route === "POST /invitations/due/accept")
    ) {
      if (req.method === "POST") dueAccepted = true;
      return reply(200, dueItem());
    }
    if (route === "GET /me")
      return reply(200, {
        id: "demo-student",
        displayName: mockProfile.displayName,
        avatar: mockProfile.avatar,
      });
    if (route === "POST /me/profile") {
      const body = (await readBody()) as
        { displayName?: unknown; avatar?: unknown } | undefined;
      if (!body) return error(400, "INVALID_REQUEST");
      if (typeof body.displayName === "string" && body.displayName.trim())
        mockProfile.displayName = body.displayName.trim();
      if (body.avatar === null || typeof body.avatar === "string")
        mockProfile.avatar = body.avatar as string | null;
      return reply(200, {
        id: "demo-student",
        displayName: mockProfile.displayName,
        avatar: mockProfile.avatar,
      });
    }
    if (route === "GET /me/connections") return reply(200, []);
    if (route === "GET /me/confirmations") return reply(200, []);
    if (route === "GET /history-members")
      return reply(200, { tasks: [], people: [] });
    if (route === "POST /notifications/read-all") {
      read = true;
      return reply(200, { ok: true, count: accepted ? 1 : 0 });
    }
    if (route === "GET /collaborators")
      return reply(200, { people: [], nextCursor: null });
    if (route === "GET /exports") return reply(200, []);
    if (route === "POST /notifications/n1/read" && accepted) {
      read = true;
      return reply(200, { ok: true });
    }
    if (route === "GET /notifications/n1" && accepted)
      return reply(200, notice());
    if (req.url?.startsWith("/notifications/")) return error(403, "FORBIDDEN");
    function notice() {
      return {
        id: "n1",
        taskId: "t1",
        taskTitle: task.title,
        kind: "assigned",
        assignmentId: "a1",
        invitationId: null,
        count: 1,
        initiator: { id: "teacher", displayName: "teacher", avatar: null },
        deadline: null,
        resolved: false,
        createdAt: "2026-12-14T00:00:00Z",
        updatedAt: "2026-12-14T00:00:00Z",
        read,
        target: { type: "assignment", id: "a1" },
      };
    }
    if (route === "GET /notifications")
      return reply(200, accepted ? [notice()] : []);
    if (route === "POST /invitations/closed/accept")
      return error(409, "CLOSED");
    if (route === "POST /invitations/demo/accept") accepted = true;
    if (
      route === "GET /invitations/demo" ||
      route === "POST /invitations/demo/accept"
    )
      return reply(200, {
        ...task,
        item: null,
        assignments: accepted ? [assignment()] : [],
        allocation: accepted ? "assigned" : "pending",
        canAccept: !accepted,
        restricted: false,
        expiresAt: "2099-01-01T00:00:00Z",
        status: accepted ? "accepted" : "pending",
      });
    if (req.url?.startsWith("/invitations/")) return error(410, "UNAVAILABLE");
    if (route === "GET /assignments")
      return reply(200, [
        ...(accepted ? [assignment()] : []),
        ...(multiple ? choices() : []),
        ...(dueAccepted ? [dueAssignment()] : []),
      ]);
    if (multiple) {
      const selected = choices().find(
        (a) => route === "GET /assignments/" + a.id,
      );
      if (selected)
        return reply(200, { assignment: selected, document: initial });
    }
    if (dueAccepted && route === "GET /assignments/d1")
      return reply(200, { assignment: dueAssignment(), document: initial });
    if (!accepted) return error(403, "FORBIDDEN");
    if (route === "GET /assignments/a1/workflow")
      return reply(200, {
        workflow: false,
        stage: task.stage,
        versionId: document.versionId,
        alignedVersion: null,
        warnings: [],
        feedback: [],
      });
    if (route === "GET /assignments/a1/final") return error(404, "NOT_FOUND");
    if (
      route === "POST /assignments/a1/reviews" ||
      route.startsWith("GET /assignments/a1/review-sources/") ||
      route === "POST /tasks/t1/learning/query"
    )
      return error(403, "FORBIDDEN");
    if (route === "GET /assignments/a1/history") {
      const ids = [...versions.keys()];
      const created = "2026-01-01T00:00:00.000Z";
      return reply(200, {
        versions: ids.map((id, i) => ({
          id,
          parent: ids[i - 1] ?? null,
          author: "demo-student",
          created,
        })),
        submissions: [...receipts].flatMap(([operationId, receipt]) => {
          const result = receipt.result as
            Model["Workspace"] | Model["Submission"];
          return "assignmentId" in result
            ? [
                {
                  operationId,
                  id: result.id,
                  version: result.versionId,
                  stage: task.stage,
                  created,
                },
              ]
            : [];
        }),
      });
    }
    const prefix = "GET /assignments/a1/versions/";
    if (route.startsWith(prefix)) {
      let key: string;
      try {
        key = decodeURIComponent(route.slice(prefix.length));
      } catch {
        return error(400, "INVALID_REQUEST");
      }
      if (!ajv.validate(schema.properties.versionId, key))
        return error(400, "INVALID_REQUEST");
      const stored = versions.get(key);
      return stored ? reply(200, stored) : error(404, "NOT_FOUND");
    }
    if (route === "GET /assignments/a1")
      return reply(200, { assignment: assignment(), document });
    if (route.startsWith("GET /operations/")) {
      const r = receipts.get(route.slice("GET /operations/".length));
      return r ? reply(200, r.result) : error(404, "NOT_FOUND");
    }
    const isSave = route === "POST /assignments/a1/versions";
    if (!isSave && route !== "POST /assignments/a1/submissions")
      return error(404, "NOT_FOUND");
    let body: unknown;
    try {
      let raw = "";
      req.setEncoding("utf8");
      for await (const part of req) {
        raw += part;
        if (raw.length > 1_000_000) return error(413, "INVALID_REQUEST");
      }
      body = JSON.parse(raw);
    } catch {
      return error(400, "INVALID_REQUEST");
    }
    const request = { route, body };
    function replay(id: string) {
      const old = receipts.get(id);
      if (!old) return false;
      if (isDeepStrictEqual(old.request, request)) reply(200, old.result);
      else error(409, "OPERATION_CONFLICT");
      return true;
    }
    function record(
      id: string,
      result: Model["Workspace"] | Model["Submission"],
    ) {
      receipts.set(id, { request, result });
      reply(200, result);
    }
    if (isSave) {
      if (!save(body)) return error(400, "INVALID_REQUEST");
      if (replay(body.operationId)) return;
      const next = body.document;
      if (next.versionId !== document.versionId)
        return error(409, "VERSION_CONFLICT");
      if (
        next.documentId !== document.documentId ||
        !isDeepStrictEqual(next.source, document.source) ||
        !isDeepStrictEqual(next.metadata, document.metadata) ||
        !isDeepStrictEqual(next.notation, document.notation) ||
        !validReferences(next)
      )
        return error(400, "INVALID_REQUEST");
      document = {
        ...next,
        versionId: "ver-" + String(versions.size + 7).padStart(2, "0"),
      };
      versions.set(document.versionId, document);
      return record(body.operationId, { assignment: assignment(), document });
    }
    if (!submit(body)) return error(400, "INVALID_REQUEST");
    if (replay(body.operationId)) return;
    if (!versions.has(body.versionId)) return error(409, "VERSION_CONFLICT");
    submittedVersionId = body.versionId;
    record(body.operationId, {
      id: "s" + (receipts.size + 1),
      assignmentId: "a1",
      versionId: body.versionId,
    });
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const rawPort = process.env.MOCK_PORT;
  const requested =
    rawPort === undefined || rawPort === "" ? 4310 : Number(rawPort);
  if (!Number.isInteger(requested) || requested < 0 || requested > 65535) {
    console.error(`Invalid MOCK_PORT: ${String(rawPort)}`);
    process.exit(1);
  }
  const server = createMock({
    templateId:
      process.env.MOCK_TEMPLATE_ID &&
      process.env.MOCK_TEMPLATE_FIELD === "thing1"
        ? process.env.MOCK_TEMPLATE_ID
        : undefined,
    manageableTask: process.env.MOCK_MANAGER === "1",
    dueInvitation: process.env.MOCK_DUE === "1",
    deviceLogin: true,
  });
  server.on("error", (error: NodeJS.ErrnoException) => {
    console.error(`ARG Mock failed: ${error.message}`);
    process.exit(1);
  });
  server.listen(requested, "127.0.0.1", () => {
    const address = server.address();
    const port =
      address && typeof address === "object" ? address.port : requested;
    process.stdout.write(`ARG Mock http://127.0.0.1:${port}\n`);
  });
}
