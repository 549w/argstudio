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

// Development fixture only. Start with the question, never the annotated answer.
export function createMock() {
  const initial: unknown = {
    ...sample,
    annotations: [],
    relations: [],
    layout: {},
  };
  if (!documentValid(initial)) throw Error("Invalid question fixture");
  let document: Model["Document"] = initial;
  const question = document;
  const documentAt = (versionId: string): Model["Document"] => ({
    ...question,
    versionId,
  });
  const task = {
    taskId: "t1",
    title: "劳务合同案练习",
    space: "个人",
    role: "student" as const,
    inviter: "demo-teacher",
    stage: "annotation",
    closed: false,
    organizationId: null,
    deadline: null,
  };
  const seededAssignments = [
    {
      taskId: "t2",
      title: "劳务合同案复核",
      space: "团队",
      role: "reviewer" as const,
      inviter: "demo-teacher",
      stage: "review",
      closed: false,
      organizationId: null,
      deadline: "2026-12-24T10:00:00Z",
      id: "a2",
      taskDocumentId: "td2",
      submittedVersionId: "ver-09",
      documentId: question.documentId,
      versionId: "ver-09",
    },
    {
      taskId: "t3",
      title: "劳务合同案论证图",
      space: "个人",
      role: "annotator" as const,
      inviter: "demo-reviewer",
      stage: "graph",
      closed: true,
      organizationId: null,
      deadline: null,
      id: "a3",
      taskDocumentId: "td3",
      submittedVersionId: null,
      documentId: question.documentId,
      versionId: "ver-11",
    },
  ];
  const seededNotices = [
    {
      id: "n2",
      taskId: "t2",
      kind: "review-ready",
      assignmentId: "a2",
      createdAt: "2026-12-15T02:30:00Z",
    },
    {
      id: "n3",
      taskId: "t3",
      kind: "closed",
      assignmentId: "a3",
      createdAt: "2026-12-13T09:15:00Z",
    },
  ];
  let submittedVersionId: string | null = null;
  const assignment = () => ({
    ...task,
    id: "a1",
    taskDocumentId: "td1",
    submittedVersionId,
    documentId: document.documentId,
    versionId: document.versionId,
  });
  let accepted = false;
  const noticeRead = new Set(["n3"]);
  const notifications = (): Model["Notification"][] => [
    ...(accepted
      ? [
          {
            id: "n1",
            taskId: "t1",
            kind: "assigned",
            assignmentId: "a1",
            createdAt: "2026-12-14T00:00:00Z",
            read: noticeRead.has("n1"),
          },
        ]
      : []),
    ...seededNotices.map((notice) => ({
      ...notice,
      read: noticeRead.has(notice.id),
    })),
  ];
  const versions = new Set([document.versionId]);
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
    if (!req.headers.authorization) return error(401, "UNAUTHENTICATED");
    if (req.headers.authorization !== "Bearer demo-student")
      return error(403, "FORBIDDEN");
    if (route === "GET /me")
      return reply(200, { id: "demo-student", displayName: "学生" });
    if (route === "POST /subscriptions") {
      let raw = "";
      try {
        req.setEncoding("utf8");
        for await (const part of req) raw += part;
      } catch {
        return error(400, "INVALID_REQUEST");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return error(400, "INVALID_REQUEST");
      }
      const allowed = (parsed as { allowed?: unknown } | null)?.allowed;
      if (typeof allowed !== "boolean") return error(400, "INVALID_REQUEST");
      return reply(200, { allowed });
    }
    if (route === "GET /notifications") return reply(200, notifications());
    const readMatch = route.match(/^POST \/notifications\/([^/]+)\/read$/);
    if (readMatch) {
      const id = decodeURIComponent(readMatch[1] ?? "");
      const exists = accepted
        ? id === "n1" || seededNotices.some((notice) => notice.id === id)
        : seededNotices.some((notice) => notice.id === id);
      if (!exists) return error(404, "NOT_FOUND");
      noticeRead.add(id);
      return reply(200, { ok: true });
    }
    if (route === "GET /invitations")
      return reply(200, accepted ? [] : [{ id: "demo", item: "td1" }]);
    if (route === "GET /invitations/demo")
      return reply(200, { ...task, status: accepted ? "accepted" : "pending" });
    if (route === "POST /invitations/demo/accept") {
      accepted = true;
      return reply(200, assignment());
    }
    if (req.url?.startsWith("/invitations/")) return error(410, "UNAVAILABLE");
    if (route === "GET /assignments")
      return reply(
        200,
        accepted ? [assignment(), ...seededAssignments] : seededAssignments,
      );
    if (route === "GET /assignments/a1") {
      if (!accepted) return error(403, "FORBIDDEN");
      return reply(200, { assignment: assignment(), document });
    }
    const seeded = seededAssignments.find(
      (item) => route === "GET /assignments/" + item.id,
    );
    if (seeded)
      return reply(200, {
        assignment: seeded,
        document: documentAt(seeded.versionId),
      });
    if (!accepted) return error(403, "FORBIDDEN");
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
        !isDeepStrictEqual(next.notation, document.notation) ||
        !validReferences(next)
      )
        return error(400, "INVALID_REQUEST");
      document = {
        ...next,
        versionId: "ver-" + String(versions.size + 7).padStart(2, "0"),
      };
      versions.add(document.versionId);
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
  createMock().listen(4310, "127.0.0.1", () =>
    process.stdout.write("ARG Mock http://127.0.0.1:4310\n"),
  );
}
