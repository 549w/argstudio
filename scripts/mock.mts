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
  });
  const dueItem = () => ({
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
  const versions = new Map([[document.versionId, document]]);
  const choices = () =>
    ["b1", "b2"].map((id, index) => ({
      ...assignment(),
      taskId: "t3",
      id,
      taskDocumentId: "part" + index,
      versionId: sample.versionId,
      submittedVersionId: null,
    }));
  const participation = (id: string) => ({
    id,
    title: task.title,
    creator: task.creator,
    creatorId: task.creatorId,
    created: false,
    canManage: false,
    teaching: false,
    workflow: false,
    participating: true,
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
    if (route === "POST /sessions/logout") {
      active = false;
      return reply(200, { ok: true });
    }
    if (options.manageableTask && route === "GET /tasks/t9/invitations")
      return reply(200, shareable());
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
      const pending: Model["PendingInvitation"][] = accepted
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
                participating: false,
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
      return reply(200, { id: "demo-student", displayName: "学生" });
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
        kind: "assigned",
        assignmentId: "a1",
        invitationId: null,
        createdAt: "2026-12-14T00:00:00Z",
        read,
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
  createMock({
    templateId:
      process.env.MOCK_TEMPLATE_ID &&
      process.env.MOCK_TEMPLATE_FIELD === "thing1"
        ? process.env.MOCK_TEMPLATE_ID
        : undefined,
    manageableTask: process.env.MOCK_MANAGER === "1",
    dueInvitation: process.env.MOCK_DUE === "1",
  }).listen(4310, "127.0.0.1", () =>
    process.stdout.write("ARG Mock http://127.0.0.1:4310\n"),
  );
}
