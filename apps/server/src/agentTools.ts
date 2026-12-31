import {
  defaultNotation,
  diagnose,
  removeElements,
  reviseTextTo,
} from "@arg/annotation-engine";
import type { Pool } from "pg";
import { z } from "zod";
import {
  type Db,
  type Doc,
  Failure,
  canonical,
  current,
  digest,
  requireThat,
  transaction,
  uid,
  valid,
} from "./db.ts";
import {
  OutsideTransaction,
  id,
  title,
  versionId,
  type Context,
  type Providers,
} from "./http.ts";
import { routes } from "./routes.ts";
import { library, revision, append } from "./documents.ts";
import { owned } from "./access.ts";
import { validate, diagnostics, documentInput } from "./validation.ts";
import { missingScopes, requireGrant } from "./oauth.ts";
import {
  listBatches,
  recordAgentEditEvent,
  undoAgentBatch,
} from "./agentBatches.ts";
import {
  confirmationStatus,
  requestSensitiveAction,
} from "./sensitiveActions.ts";

export type ToolBase = {
  pool: Pool;
  user: string;
  client: string;
  grant: string;
  token: string;
  origin: string;
  providers: Providers;
  scope: string;
};

function baseContext(
  db: Db,
  base: ToolBase,
  params: Record<string, string> = {},
): Context {
  return {
    db,
    user: base.user,
    token: base.token,
    params,
    providers: base.providers,
    origin: base.origin,
  };
}

export async function runDomain(
  base: ToolBase,
  name: string,
  params: Record<string, string>,
  body: unknown,
  required: readonly ("arg:read" | "arg:write")[] = ["arg:read"],
) {
  const route = routes.find((item) => item.name === name);
  if (!route) throw new Error("Missing domain route: " + name);
  const action = await transaction(base.pool, async (db) => {
    await ensureGrant(db, base, [...required]);
    return route.run(baseContext(db, base, params), body);
  });
  if (!(action instanceof OutsideTransaction)) return action;
  const result = await action.perform();
  let completed: unknown;
  try {
    completed = await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, [...required]);
      return action.finish(db, result);
    });
  } catch (error) {
    if (action.abandon) {
      try {
        await transaction(base.pool, (db) => action.abandon!(db, result));
      } catch {
        console.error("Request cleanup failed");
      }
    }
    throw error;
  }
  if (completed instanceof Failure) throw completed;
  return completed;
}

async function writeDomain(
  base: ToolBase,
  name: string,
  params: Record<string, string>,
  body: unknown,
) {
  return runDomain(base, name, params, body, ["arg:write"]);
}

type Target = { kind: "library" | "assignment"; id: string };
function parseTarget(input: { library?: string; assignment?: string }): Target {
  if (Boolean(input.library) === Boolean(input.assignment))
    throw new Failure(400, "INVALID_REQUEST", [
      "provide exactly one of library or assignment",
    ]);
  return input.library
    ? { kind: "library", id: input.library }
    : { kind: "assignment", id: input.assignment! };
}

async function resolveDocument(
  db: Db,
  user: string,
  input: { library?: string; assignment?: string; version?: string },
) {
  const target = parseTarget(input);
  if (target.kind === "library") {
    const l = await library(db, user, target.id);
    if (input.version)
      return {
        target,
        doc: await revision(db, l.id, input.version),
        head: l.head,
      };
    return { target, doc: await revision(db, l.id, l.head), head: l.head };
  }
  const { a } = await owned(db, user, target.id);
  if (input.version)
    return {
      target,
      doc: await revision(db, a.id, input.version),
      head: a.head,
    };
  return { target, doc: await revision(db, a.id, a.head), head: a.head };
}

function issueList(doc: Doc) {
  return diagnose(doc).map((issue) => ({
    id: issue.id,
    level: issue.level,
    message: issue.message,
  }));
}

const spanSchema = z
  .tuple([z.int().nonnegative(), z.int().nonnegative()])
  .refine(
    (span) => span[0] < span[1],
    "span must be a non-empty half-open range",
  );

const annotationSchema = z.strictObject({
  id: id.optional(),
  span: spanSchema.optional(),
  text: z.string().min(1).max(2000).optional(),
  occurrence: z.int().min(1).optional(),
  label: z.string().min(1).max(80).nullable().default(null),
});

const relationSchema = z.strictObject({
  id: id.optional(),
  kind: z.string().min(1).max(40),
  args: z.array(z.string().min(1).max(200).nullable()).min(1).max(20),
});

const editOp = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("add_annotation"),
    ...annotationSchema.shape,
  }),
  z.strictObject({
    op: z.literal("update_annotation"),
    id,
    span: spanSchema.optional(),
    text: z.string().min(1).max(2000).optional(),
    occurrence: z.int().min(1).optional(),
    label: z.string().min(1).max(80).nullable().optional(),
  }),
  z.strictObject({ op: z.literal("remove_annotation"), id }),
  z.strictObject({ op: z.literal("add_relation"), ...relationSchema.shape }),
  z.strictObject({
    op: z.literal("update_relation"),
    id,
    kind: z.string().min(1).max(40).optional(),
    args: z
      .array(z.string().min(1).max(200).nullable())
      .min(1)
      .max(20)
      .optional(),
  }),
  z.strictObject({ op: z.literal("remove_relation"), id }),
  z.strictObject({
    op: z.literal("set_layout"),
    positions: z.record(
      z.string().min(1).max(200),
      z.tuple([z.number().finite(), z.number().finite()]),
    ),
    replace: z.boolean().default(false),
  }),
  z.strictObject({
    op: z.literal("update_metadata"),
    metadata: z.record(
      z.string().min(1).max(200),
      z.union([
        z.string().max(4000),
        z.array(z.string().min(1).max(4000)).max(200),
      ]),
    ),
    replace: z.boolean().default(false),
  }),
  z.strictObject({
    op: z.literal("revise_source"),
    text: z.string().min(1).max(500_000),
    reasoningSpan: z
      .tuple([z.int().nonnegative(), z.int().nonnegative()])
      .optional(),
  }),
]);
type EditOp = z.output<typeof editOp>;

function quoteMatches(sourceText: string, text: string) {
  const points = Array.from(sourceText);
  const query = Array.from(text);
  const matches: number[] = [];
  for (let index = 0; index + query.length <= points.length; index += 1) {
    let equal = true;
    for (let offset = 0; offset < query.length; offset += 1) {
      if (points[index + offset] !== query[offset]) {
        equal = false;
        break;
      }
    }
    if (equal) matches.push(index);
  }
  return { points, query, matches };
}

function resolveOpSpan(
  sourceText: string,
  target: { span?: [number, number]; text?: string; occurrence?: number },
  label: string,
): [number, number] {
  const { points, query, matches } = target.text
    ? quoteMatches(sourceText, target.text)
    : { points: Array.from(sourceText), query: [], matches: [] };
  if (target.span !== undefined && target.text !== undefined)
    throw new Failure(400, "INVALID_REQUEST", [
      `${label}: use either span or text, not both`,
    ]);
  if (target.text !== undefined) {
    if (!matches.length)
      throw new Failure(400, "INVALID_REQUEST", [
        `${label}: text not found in current source`,
      ]);
    if (matches.length > 1) {
      if (target.occurrence === undefined)
        throw new Failure(400, "INVALID_REQUEST", [
          `${label}: text appears ${matches.length} times at code point offsets ${matches.join(", ")}; specify occurrence (1-based) or an explicit span`,
        ]);
      const start = matches[target.occurrence - 1];
      if (start === undefined)
        throw new Failure(400, "INVALID_REQUEST", [
          `${label}: occurrence must be between 1 and ${matches.length}`,
        ]);
      return [start, start + query.length];
    }
    if (target.occurrence !== undefined && target.occurrence !== 1)
      throw new Failure(400, "INVALID_REQUEST", [
        `${label}: occurrence must be 1 for a unique text match`,
      ]);
    return [matches[0]!, matches[0]! + query.length];
  }
  if (target.occurrence !== undefined)
    throw new Failure(400, "INVALID_REQUEST", [
      `${label}: occurrence requires text`,
    ]);
  if (!target.span)
    throw new Failure(400, "INVALID_REQUEST", [
      `${label}: span or text is required`,
    ]);
  const [start, end] = target.span;
  if (start < 0 || end <= start || end > points.length)
    throw new Failure(400, "INVALID_REQUEST", [
      `${label}: span must be within source text length ${points.length}`,
    ]);
  return [start, end];
}

function applyEdits(doc: Doc, ops: EditOp[]) {
  let next = JSON.parse(JSON.stringify(doc)) as Doc;
  const ids = () =>
    new Set([...next.annotations, ...next.relations].map((item) => item.id));
  for (const op of ops) {
    if (op.op === "add_annotation") {
      const key = op.id ?? uid();
      if (ids().has(key))
        throw new Failure(400, "INVALID_REQUEST", [
          "annotation id already exists: " + key,
        ]);
      const span = resolveOpSpan(next.source.text, op, "add_annotation");
      next.annotations.push({
        id: key,
        span: [span[0], span[1]],
        label: op.label,
      });
    } else if (op.op === "update_annotation") {
      const index = next.annotations.findIndex((item) => item.id === op.id);
      if (index < 0)
        throw new Failure(404, "NOT_FOUND", ["annotation not found: " + op.id]);
      const current = next.annotations[index]!;
      const changesRange =
        op.span !== undefined ||
        op.text !== undefined ||
        op.occurrence !== undefined;
      const span = changesRange
        ? resolveOpSpan(next.source.text, op, "update_annotation")
        : undefined;
      next.annotations[index] = {
        ...current,
        ...(span ? { span: [span[0], span[1]] as [number, number] } : {}),
        ...(op.label !== undefined ? { label: op.label } : {}),
      };
    } else if (op.op === "remove_annotation") {
      if (!next.annotations.some((item) => item.id === op.id))
        throw new Failure(404, "NOT_FOUND", ["annotation not found: " + op.id]);
      next = removeElements(next, new Set([op.id]));
    } else if (op.op === "add_relation") {
      const key = op.id ?? uid();
      if (ids().has(key))
        throw new Failure(400, "INVALID_REQUEST", [
          "relation id already exists: " + key,
        ]);
      next.relations.push({ id: key, kind: op.kind, args: [...op.args] });
    } else if (op.op === "update_relation") {
      const index = next.relations.findIndex((item) => item.id === op.id);
      if (index < 0)
        throw new Failure(404, "NOT_FOUND", ["relation not found: " + op.id]);
      const current = next.relations[index]!;
      next.relations[index] = {
        ...current,
        ...(op.kind ? { kind: op.kind } : {}),
        ...(op.args ? { args: [...op.args] } : {}),
      };
    } else if (op.op === "remove_relation") {
      if (!next.relations.some((item) => item.id === op.id))
        throw new Failure(404, "NOT_FOUND", ["relation not found: " + op.id]);
      next = removeElements(next, new Set([op.id]));
    } else if (op.op === "set_layout") {
      next.layout = op.replace
        ? { ...op.positions }
        : { ...next.layout, ...op.positions };
    } else if (op.op === "update_metadata") {
      next.metadata = (
        op.replace ? { ...op.metadata } : { ...next.metadata, ...op.metadata }
      ) as Doc["metadata"];
    } else {
      const revised = reviseTextTo(next, op.text, uid());
      const length = Array.from(op.text).length;
      const reasoning = op.reasoningSpan ?? revised.source.reasoningSpan;
      if (
        reasoning[0] < 0 ||
        reasoning[1] <= reasoning[0] ||
        reasoning[1] > length
      )
        throw new Failure(400, "INVALID_REQUEST", [
          "reasoningSpan must be a non-empty range within the revised text",
        ]);
      next = {
        ...revised,
        source: { ...revised.source, reasoningSpan: reasoning },
      };
    }
  }
  return next;
}

function summarizeChanges(before: Doc, after: Doc) {
  const count = (left: { id: string }[], right: { id: string }[]) => {
    const old = new Map(left.map((item) => [item.id, JSON.stringify(item)]));
    const next = new Map(right.map((item) => [item.id, JSON.stringify(item)]));
    let added = 0,
      updated = 0,
      removed = 0;
    for (const [key, value] of next) {
      const previous = old.get(key);
      if (previous === undefined) added++;
      else if (previous !== value) updated++;
    }
    for (const key of old.keys()) if (!next.has(key)) removed++;
    return { added, updated, removed };
  };
  return {
    annotations: count(before.annotations, after.annotations),
    relations: count(before.relations, after.relations),
    layoutChanged:
      JSON.stringify(before.layout) !== JSON.stringify(after.layout),
    metadataChanged:
      JSON.stringify(before.metadata) !== JSON.stringify(after.metadata),
    sourceChanged:
      JSON.stringify(before.source) !== JSON.stringify(after.source),
  };
}

const dateInput = z.iso.datetime();
const taskTitle = title;

const toolsInput = {
  get_account: z.strictObject({}),
  list_documents: z.strictObject({
    query: z.string().trim().max(200).optional(),
    limit: z.int().min(1).max(100).default(20),
    offset: z.int().min(0).default(0),
  }),
  get_document: z.strictObject({
    library: id.optional(),
    assignment: id.optional(),
    version: versionId.optional(),
    history: z.boolean().default(false),
  }),
  list_document_versions: z.strictObject({
    library: id.optional(),
    assignment: id.optional(),
  }),
  diagnose_document: z.strictObject({
    library: id.optional(),
    assignment: id.optional(),
    version: versionId.optional(),
  }),
  locate_text: z.strictObject({
    library: id.optional(),
    assignment: id.optional(),
    version: versionId.optional(),
    text: z.string().min(1).max(2000),
    limit: z.int().min(1).max(50).default(20),
  }),
  list_notations: z.strictObject({}),
  list_tasks: z.strictObject({}),
  get_task_progress: z.strictObject({ task: id }),
  list_learning: z.strictObject({
    task: id,
    actor: id.optional(),
    metadata: z
      .record(
        z.string().min(1),
        z.union([z.string(), z.array(z.string()).min(1)]),
      )
      .optional(),
  }),
  get_grade_history: z.strictObject({ item: id, submission: id }),
  export_document: z.strictObject({
    library: id.optional(),
    assignment: id.optional(),
    version: versionId,
    name: z.string().regex(/^[\p{L}\p{N}_-]{1,80}$/u),
    format: z.enum(["json", "zip"]),
  }),
  download_export: z.strictObject({ jobId: id }),
  list_history_members: z.strictObject({}),
  list_edit_batches: z.strictObject({
    library: id.optional(),
    assignment: id.optional(),
  }),
  get_confirmation_status: z.strictObject({ operationId: id }),
  create_document: z.strictObject({
    operationId: id,
    title: taskTitle,
    text: z.string().min(1).max(500_000),
    kind: z.string().trim().min(1).max(80).optional(),
  }),
  import_document: z.strictObject({
    operationId: id,
    document: documentInput.describe(
      "Single ARG draft-02 document object including source, metadata, notation, annotations, relations and layout",
    ),
  }),
  copy_document: z.strictObject({
    operationId: id,
    library: id,
    version: versionId,
    title: taskTitle.optional(),
    includeAnnotations: z.boolean().optional(),
  }),
  preview_document_edits: z.strictObject({
    library: id.optional(),
    assignment: id.optional(),
    baseVersion: versionId.optional(),
    operations: z.array(editOp).min(1).max(200),
  }),
  apply_document_edits: z.strictObject({
    previewId: id,
    operationId: id,
  }),
  undo_edit_batch: z.strictObject({ batchId: id }),
  create_task: z.strictObject({
    operationId: id,
    title: taskTitle,
    type: z.enum(["research", "teaching"]),
    workflow: z.boolean().optional(),
    deadline: dateInput.optional(),
    feedback: z.enum(["live", "submitted", "manual"]).optional(),
    record: z.boolean().optional(),
    materials: z
      .array(z.strictObject({ library: id, version: versionId }))
      .min(1)
      .max(50),
  }),
  invite_participants: z.strictObject({
    operationId: id,
    task: id,
    items: z.array(id).max(100).default([]),
    targets: z
      .array(
        z.strictObject({
          actor: id,
          duty: z.enum(["annotator", "reviewer"]),
          restricted: z.boolean().default(false),
        }),
      )
      .min(1)
      .max(100),
    expires: dateInput.optional(),
  }),
  delete_document: z.strictObject({
    operationId: id,
    documentId: id,
  }),
  release_feedback: z.strictObject({
    operationId: id,
    item: id,
  }),
  configure_lesson: z.strictObject({
    operationId: id,
    item: id,
    feedback: z.enum(["live", "submitted", "manual"]),
    record: z.boolean(),
  }),
  grade_submission: z.strictObject({
    operationId: id,
    item: id,
    submission: id,
    review: z.string().trim().min(1).max(4000).optional(),
  }),
  create_targeted_exercise: z.strictObject({
    operationId: id,
    title: taskTitle,
    material: z.strictObject({ library: id, version: versionId }),
    learners: z.array(id).min(1).max(100),
    feedback: z.enum(["live", "submitted", "manual"]).optional(),
    record: z.boolean().optional(),
    deadline: dateInput.optional(),
  }),
  get_comparison: z.strictObject({ assignment: id }),
  get_replay: z.strictObject({ item: id, copy: id }),
  get_lesson_feedback: z.strictObject({
    assignment: id,
    submission: id.optional(),
  }),
  list_notifications: z.strictObject({
    unreadOnly: z.boolean().default(false),
    unresolvedOnly: z.boolean().default(false),
    limit: z.int().min(1).max(100).default(50),
  }),
  list_pending_invitations: z.strictObject({}),
  get_task_schedule: z.strictObject({ task: id }),
  rename_document: z.strictObject({ library: id, title }),
  rename_task: z.strictObject({ task: id, title: taskTitle }),
  submit_assignment: z.strictObject({
    assignment: id,
    versionId,
    operationId: id,
  }),
  respond_invitation: z.strictObject({
    invitation: id,
    decision: z.enum(["accept", "decline"]),
    proof: z.string().min(1).max(4096).optional(),
  }),
  mark_notifications_read: z.strictObject({ id: id.optional() }),
  add_task_document: z.strictObject({
    task: id,
    library: id,
    version: versionId,
  }),
  change_task_schedule: z.strictObject({
    task: id,
    expectedEpoch: z.int().min(0),
    action: z.enum(["close", "reopen", "reschedule"]),
    deadline: dateInput.nullable().optional(),
  }),
  set_task_role: z.strictObject({
    task: id,
    actor: id,
    item: id.optional(),
    duty: z.enum(["annotator", "reviewer"]),
    enabled: z.boolean(),
  }),
  set_task_manager: z.strictObject({
    task: id,
    actor: id,
    enabled: z.boolean(),
  }),
  allocate_documents: z.strictObject({
    task: id,
    items: z.array(id).min(1).max(2000),
    actors: z.array(id).min(1).max(100),
    mode: z.enum(["all", "balanced"]).default("all"),
    perItem: z.int().min(1).max(50).optional(),
    preview: z.boolean().default(false),
  }),
  remove_participant: z.strictObject({
    operationId: id,
    task: id,
    actor: id,
  }),
  get_lesson_answer: z.strictObject({ item: id }),
  replace_lesson_answer: z.strictObject({
    operationId: id,
    item: id,
    expectedAnswerRef: id,
    answer: z.strictObject({ library: id, version: versionId }),
  }),
  record_case_review: z.strictObject({
    assignment: id,
    category: z.enum(["cut", "label", "relation", "graph", "expert"]),
    reason: z.string().trim().min(1).max(4000),
    targets: z.array(id).min(1).max(100),
    outcome: z
      .enum(["comment", "approved", "changes", "disputed", "resolved"])
      .default("comment"),
    anchors: z
      .array(
        z.strictObject({
          submission: id,
          element: z.string().min(1).max(200).optional(),
          start: z.int().min(0).optional(),
          end: z.int().min(0).optional(),
          quote: z.string().min(1).max(4000).optional(),
          occurrence: z.int().min(1).optional(),
        }),
      )
      .max(1000)
      .default([]),
    resolves: id.optional(),
  }),
  get_assignment_workflow: z.strictObject({ assignment: id }),
  get_assignment_final: z.strictObject({ assignment: id }),
  get_case_final: z.strictObject({ item: id }),
  get_review_source: z.strictObject({ assignment: id, submission: id }),
  list_exports: z.strictObject({}),
  export_case_result: z.strictObject({
    item: id,
    decision: id.optional(),
    name: z.string().regex(/^[\p{L}\p{N}_-]{1,80}$/u),
    format: z.enum(["json", "zip"]),
  }),
  decide_case: z.strictObject({
    operationId: id,
    assignment: id,
    epoch: z.int().min(0),
    targets: z.array(id).min(1).max(100),
    expectedFinal: id.nullable(),
    version: versionId,
    reason: z.string().trim().min(1).max(4000),
  }),
};

type ToolName = keyof typeof toolsInput;
type ToolScope = "arg:read" | "arg:write";

async function ensureGrant(
  db: Db,
  base: ToolBase,
  required: readonly ToolScope[],
) {
  return requireGrant(
    db,
    { actor: base.user, client: base.client, grant: base.grant },
    required,
    { lock: "share", tokenScope: base.scope },
  );
}

// Server-derived operation identity for MCP business operations. It binds the
// caller account, OAuth client, grant and client-supplied operation id so two
// independently connected apps can both use "create-1" safely. A refresh keeps
// the same grant; re-authorizing creates a new grant and therefore a new scope.
function agentOperationId(
  base: ToolBase,
  operation: string,
  operationId: string,
) {
  return (
    "mcp_" +
    digest(
      JSON.stringify([
        base.user,
        base.client,
        base.grant,
        operation,
        operationId,
      ]),
    ).slice(0, 120)
  );
}

type ToolSpec = {
  name: ToolName;
  scopes: readonly ToolScope[];
  title: string;
  description: string;
  schema: z.ZodType;
  dangerous?: boolean;
};

const readWrite: ToolScope[] = ["arg:read", "arg:write"];

export const toolSpecs: ToolSpec[] = [
  {
    name: "get_account",
    scopes: ["arg:read"],
    title: "Account summary",
    description:
      "Return the connected account display name and granted scopes.",
    schema: toolsInput.get_account,
  },
  {
    name: "list_documents",
    scopes: ["arg:read"],
    title: "List documents",
    description:
      "List the account's personal cloud documents with version, notation and counts.",
    schema: toolsInput.list_documents,
  },
  {
    name: "get_document",
    scopes: ["arg:read"],
    title: "Read document",
    description:
      "Read a personal library document or the caller's assignment copy, optionally a fixed version and history.",
    schema: toolsInput.get_document,
  },
  {
    name: "list_document_versions",
    scopes: ["arg:read"],
    title: "List versions",
    description:
      "List version history for a library document or assignment copy.",
    schema: toolsInput.list_document_versions,
  },
  {
    name: "diagnose_document",
    scopes: ["arg:read"],
    title: "Diagnose document",
    description:
      "Run structural syntax diagnostics on a document version without modifying it.",
    schema: toolsInput.diagnose_document,
  },
  {
    name: "locate_text",
    scopes: ["arg:read"],
    title: "Locate text in document",
    description:
      "Read-only: find exact occurrences of a text snippet in a document's source using Unicode code point (half-open) spans with nearby context. Multiple matches are reported as ambiguous instead of guessing; pass occurrence (1-based) with text-based annotation edits or use a unique quote or explicit span.",
    schema: toolsInput.locate_text,
  },
  {
    name: "list_notations",
    scopes: ["arg:read"],
    title: "List notations",
    description: "List built-in and published annotation notations.",
    schema: toolsInput.list_notations,
  },
  {
    name: "list_tasks",
    scopes: ["arg:read"],
    title: "List tasks",
    description:
      "List tasks the account participates in or manages, with role flags.",
    schema: toolsInput.list_tasks,
  },
  {
    name: "get_task_progress",
    scopes: ["arg:read"],
    title: "Task progress",
    description:
      "Read progress, item document titles and participants for a managed task, or own assignments for a participant.",
    schema: toolsInput.get_task_progress,
  },
  {
    name: "list_learning",
    scopes: ["arg:read"],
    title: "Learning overview",
    description:
      "Teacher only: read per-student learning records and deterministic comparison reports for a teaching task.",
    schema: toolsInput.list_learning,
  },
  {
    name: "get_grade_history",
    scopes: ["arg:read"],
    title: "Grade history",
    description:
      "Teacher only: read grade history and matching assumptions for one submission.",
    schema: toolsInput.get_grade_history,
  },
  {
    name: "export_document",
    scopes: ["arg:read"],
    title: "Create export",
    description:
      "Create and build an authorized export job for a fixed document version (json or zip).",
    schema: toolsInput.export_document,
  },
  {
    name: "download_export",
    scopes: ["arg:read"],
    title: "Download export",
    description: "Download a ready export job as base64 content.",
    schema: toolsInput.download_export,
  },
  {
    name: "list_history_members",
    scopes: ["arg:read"],
    title: "List history members",
    description:
      "List people from tasks the account can view, grouped by task and deduplicated, with readable names for invites and learner selection.",
    schema: toolsInput.list_history_members,
  },
  {
    name: "list_edit_batches",
    scopes: ["arg:read"],
    title: "List edit batches",
    description:
      "List this connected app's applied edit batches for a library document or assignment copy, including readable changes and whether each batch is still the latest undoable state.",
    schema: toolsInput.list_edit_batches,
  },
  {
    name: "get_confirmation_status",
    scopes: ["arg:read"],
    title: "Confirmation status",
    description:
      "Check whether an operation requested with this connected app is pending confirmation, applied, denied or expired. Never substitutes for user approval in ARG.",
    schema: toolsInput.get_confirmation_status,
  },
  {
    name: "create_document",
    scopes: ["arg:write"],
    title: "Create document",
    description:
      "Create a new personal cloud document with source text and the built-in notation. Idempotent by operationId.",
    schema: toolsInput.create_document,
  },
  {
    name: "import_document",
    scopes: ["arg:write"],
    title: "Import ARG document",
    description:
      "Import one ARG draft-02 JSON document as a new personal cloud copy with new document and version IDs. Reuse operationId only for identical retries. No ZIP or file paths.",
    schema: toolsInput.import_document,
  },
  {
    name: "copy_document",
    scopes: readWrite,
    title: "Copy document",
    description:
      "Copy a fixed version of a personal library document into a new independent cloud document. Idempotent by operationId.",
    schema: toolsInput.copy_document,
  },
  {
    name: "preview_document_edits",
    scopes: readWrite,
    title: "Preview document edits",
    description:
      "Preview a batch of proposition, nested relation and layout edits bound to target and base version. Nothing is saved. Annotation add/update accepts either a Unicode code point span or an exact text quote (with occurrence when the quote appears multiple times); ambiguity fails instead of guessing.",
    schema: toolsInput.preview_document_edits,
  },
  {
    name: "apply_document_edits",
    scopes: ["arg:write"],
    title: "Apply document edits",
    description:
      "Atomically apply this app's previewed batch as one traceable, undoable revision. Fails on base version conflict.",
    schema: toolsInput.apply_document_edits,
  },
  {
    name: "undo_edit_batch",
    scopes: ["arg:write"],
    title: "Undo edit batch",
    description:
      "Undo one applied batch created by this app as a single new revision when no later edits exist.",
    schema: toolsInput.undo_edit_batch,
  },
  {
    name: "create_task",
    scopes: readWrite,
    title: "Create task",
    description:
      "Create a research or teaching task from library document versions. Nothing is published and no invitations are sent until the account holder confirms the exact content inside ARG.",
    schema: toolsInput.create_task,
    dangerous: true,
  },
  {
    name: "invite_participants",
    scopes: readWrite,
    title: "Invite participants",
    description:
      "Invite selected accounts to a task. Requires explicit confirmation of the exact content inside ARG; expires or content changes require new confirmation.",
    schema: toolsInput.invite_participants,
    dangerous: true,
  },
  {
    name: "delete_document",
    scopes: readWrite,
    title: "Delete document",
    description:
      "Soft-delete a personal document. Requires explicit confirmation inside ARG; agent arguments cannot authorize deletion.",
    schema: toolsInput.delete_document,
    dangerous: true,
  },
  {
    name: "release_feedback",
    scopes: readWrite,
    title: "Release feedback",
    description:
      "Publish feedback for a manual-release teaching item. Requires explicit confirmation inside ARG.",
    schema: toolsInput.release_feedback,
    dangerous: true,
  },
  {
    name: "configure_lesson",
    scopes: readWrite,
    title: "Configure lesson",
    description:
      "Change feedback timing or process recording for a teaching item. Requires explicit confirmation inside ARG and never triggers automatic regrading.",
    schema: toolsInput.configure_lesson,
    dangerous: true,
  },
  {
    name: "grade_submission",
    scopes: readWrite,
    title: "Grade submission",
    description:
      "Teacher only: deterministically grade or review a submission using the fixed reference. Requires explicit confirmation inside ARG and never releases feedback to students.",
    schema: toolsInput.grade_submission,
    dangerous: true,
  },
  {
    name: "create_targeted_exercise",
    scopes: readWrite,
    title: "Create targeted exercise",
    description:
      "Teacher only: create a teaching task from an annotated reference version and invite selected learners. Nothing is created or sent until the account holder confirms the exact content inside ARG.",
    schema: toolsInput.create_targeted_exercise,
    dangerous: true,
  },
  {
    name: "get_comparison",
    scopes: ["arg:read"],
    title: "Compare submissions",
    description:
      "Reviewer only: read effective submissions, agreement and stage readiness for an assignment copy.",
    schema: toolsInput.get_comparison,
  },
  {
    name: "get_replay",
    scopes: ["arg:read"],
    title: "Read teaching replay",
    description:
      "Teacher only: read authorized recording events, gaps and referenced versions for one student copy.",
    schema: toolsInput.get_replay,
  },
  {
    name: "get_lesson_feedback",
    scopes: ["arg:read"],
    title: "Read lesson feedback",
    description:
      "Student role: read feedback for an own teaching assignment only when the feedback policy allows it; never bypasses live/submitted/manual release rules.",
    schema: toolsInput.get_lesson_feedback,
  },
  {
    name: "list_notifications",
    scopes: ["arg:read"],
    title: "List notifications",
    description:
      "List the account's in-app notifications with task title, actor, count, resolved state and navigation target.",
    schema: toolsInput.list_notifications,
  },
  {
    name: "list_pending_invitations",
    scopes: ["arg:read"],
    title: "List pending invitations",
    description:
      "List valid pending invitations addressed to the current account.",
    schema: toolsInput.list_pending_invitations,
  },
  {
    name: "get_task_schedule",
    scopes: ["arg:read"],
    title: "Read task schedule",
    description:
      "Read task deadline, submission state, epoch and capabilities for a participating account.",
    schema: toolsInput.get_task_schedule,
  },
  {
    name: "rename_document",
    scopes: ["arg:write"],
    title: "Rename document",
    description:
      "Rename an owned personal cloud document. Source text, annotations and version head remain unchanged.",
    schema: toolsInput.rename_document,
  },
  {
    name: "rename_task",
    scopes: ["arg:write"],
    title: "Rename task",
    description:
      "Rename a task for a manager without changing participants, documents, schedule or historical records.",
    schema: toolsInput.rename_task,
  },
  {
    name: "submit_assignment",
    scopes: ["arg:write"],
    title: "Submit assignment",
    description:
      "Submit an existing saved version of an own assignment copy with version check and idempotent operationId. Respects closed stages, independent submission rules and reviewer restrictions.",
    schema: toolsInput.submit_assignment,
  },
  {
    name: "respond_invitation",
    scopes: ["arg:write"],
    title: "Respond to invitation",
    description:
      "Accept or decline a pending invitation addressed to the current account. Accepting grants only the invitation-defined task access.",
    schema: toolsInput.respond_invitation,
  },
  {
    name: "mark_notifications_read",
    scopes: ["arg:write"],
    title: "Mark notifications read",
    description: "Mark one notification or all visible notifications as read.",
    schema: toolsInput.mark_notifications_read,
    dangerous: true,
  },
  {
    name: "add_task_document",
    scopes: ["arg:write"],
    title: "Add task document",
    description:
      "Task manager only: add a fixed library document version as an independent task copy. Respects task notation locks and teaching reference requirements.",
    schema: toolsInput.add_task_document,
  },
  {
    name: "change_task_schedule",
    scopes: ["arg:write"],
    title: "Change task schedule",
    description:
      "Task manager only: reschedule, close or reopen task submissions with epoch concurrency checks and all existing finalization protections.",
    schema: toolsInput.change_task_schedule,
    dangerous: true,
  },
  {
    name: "set_task_role",
    scopes: ["arg:write"],
    title: "Set task role",
    description:
      "Task manager only: grant or revoke task-level reviewer or item annotator work through the same permission rules as the web client.",
    schema: toolsInput.set_task_role,
    dangerous: true,
  },
  {
    name: "set_task_manager",
    scopes: ["arg:write"],
    title: "Set task manager",
    description:
      "Creator only: grant or revoke task manager status. Creator cannot be removed.",
    schema: toolsInput.set_task_manager,
    dangerous: true,
  },
  {
    name: "allocate_documents",
    scopes: readWrite,
    title: "Allocate task documents",
    description:
      "Task manager only: allocate selected task documents to accepted annotators in all or balanced mode, with optional preview and the same permissions, locks, idempotency and closed/finalized skips as the web workbench.",
    schema: toolsInput.allocate_documents,
  },
  {
    name: "remove_participant",
    scopes: readWrite,
    title: "Remove task participant",
    description:
      "Task manager (creator for managers): prepare removal of one participant from a task. Requires explicit confirmation in ARG; history submissions, decisions and versions are preserved.",
    schema: toolsInput.remove_participant,
    dangerous: true,
  },
  {
    name: "get_lesson_answer",
    scopes: ["arg:read"],
    title: "Read lesson reference answer",
    description:
      "Teacher only: read the current reference answer document and its answerRef for one teaching exercise before replacing it.",
    schema: toolsInput.get_lesson_answer,
  },
  {
    name: "replace_lesson_answer",
    scopes: readWrite,
    title: "Replace lesson reference answer",
    description:
      "Teacher only: prepare replacing a teaching exercise reference answer with another annotated library version. Requires explicit confirmation in ARG; resets manual feedback release and does not auto-regrade.",
    schema: toolsInput.replace_lesson_answer,
    dangerous: true,
  },
  {
    name: "record_case_review",
    scopes: ["arg:write"],
    title: "Record case review",
    description:
      "Reviewer only: record categorized review comments or dispute resolutions for authorized submissions. Anchors reference a proposition/relation element or a source text range by span or exact quote (ambiguous quotes require occurrence). Formal unified cut or finalization uses decide_case with ARG confirmation.",
    schema: toolsInput.record_case_review,
  },
  {
    name: "get_assignment_workflow",
    scopes: ["arg:read"],
    title: "Read assignment workflow",
    description:
      "Read stage, workflow, aligned cut version, warnings and reviewer feedback for the caller's own assignment copy.",
    schema: toolsInput.get_assignment_workflow,
  },
  {
    name: "get_assignment_final",
    scopes: ["arg:read"],
    title: "Read own final version",
    description:
      "Annotator only: read the current final annotation result for the caller's own submission, with differences to the submitted work when available.",
    schema: toolsInput.get_assignment_final,
  },
  {
    name: "get_case_final",
    scopes: ["arg:read"],
    title: "Read case final result",
    description:
      "Manager, task reviewer or active participant with permitted item access: read the current finalized result, reviewer, reason and exported state of one case.",
    schema: toolsInput.get_case_final,
  },
  {
    name: "get_review_source",
    scopes: ["arg:read"],
    title: "Read review source submission",
    description:
      "Reviewer only: read one authorized effective submission body for comparison or decision, with independent submission protection.",
    schema: toolsInput.get_review_source,
  },
  {
    name: "list_exports",
    scopes: ["arg:read"],
    title: "List export jobs",
    description:
      "List the account's export jobs with format, state, fixed source references and download history.",
    schema: toolsInput.list_exports,
  },
  {
    name: "export_case_result",
    scopes: ["arg:read"],
    title: "Export case final result",
    description:
      "Create and build an authorized export job from a finalized case result (current final or an explicit authorized decision), json or zip.",
    schema: toolsInput.export_case_result,
  },
  {
    name: "decide_case",
    scopes: readWrite,
    title: "Decide unified cut or finalize case",
    description:
      "Reviewer only: request a formal unified cut (when stage is cut) or final annotation decision. The request is prepared and recorded as pending; a human reviewer must explicitly approve it in ARG before the formal service executes, and the agent polls get_confirmation_status for the final state. Never bypasses human confirmation or reviewer permissions.",
    schema: toolsInput.decide_case,
    dangerous: true,
  },
];

export function toolDefinitions(scope: string) {
  return toolSpecs
    .filter((spec) =>
      spec.scopes.every((required) => scope.split(/\s+/).includes(required)),
    )
    .map((spec) => {
      const schema = z.toJSONSchema(spec.schema, {
        io: "input",
        unrepresentable: "any",
      }) as Record<string, unknown>;
      delete schema.$schema;
      return {
        name: spec.name,
        title: spec.title,
        description: spec.description,
        inputSchema: schema,
        annotations: {
          readOnlyHint:
            spec.scopes.length === 1 && spec.scopes[0] === "arg:read",
          destructiveHint: Boolean(spec.dangerous),
        },
      };
    });
}

export function toolScopes(name: string): ToolScope[] | null {
  const spec = toolSpecs.find((item) => item.name === name);
  return spec ? [...spec.scopes] : null;
}

const handlers: Record<
  ToolName,
  (base: ToolBase, input: never) => Promise<Record<string, unknown>>
> = {
  async get_account(base) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
      const row = (
        await db.query(
          'select display as "displayName",avatar is not null as "hasAvatar" from people where id=$1',
          [base.user],
        )
      ).rows[0];
      return { ...row, scopes: base.scope.split(" ") };
    });
  },
  async list_documents(
    base,
    input: { query?: string; limit: number; offset: number },
  ) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
      const keyword = input.query
        ? "%" +
          input.query
            .replaceAll("\\", "\\\\")
            .replaceAll("%", "\\%")
            .replaceAll("_", "\\_") +
          "%"
        : null;
      const total = (
        await db.query<{ n: number }>(
          `select count(*)::int as n
           from library l join revisions r on r.copy=l.id and r.id=l.head
           where l.owner_id=$1 and l.legacy_collection is null and l.archived_at is null
             and ($2::text is null or coalesce(r.body->'metadata'->>'title','未命名文书') ilike $2 escape '\\')`,
          [base.user, keyword],
        )
      ).rows[0]!.n;
      const rows = (
        await db.query(
          `select l.id,
                  coalesce(r.body->'metadata'->>'title','未命名文书') as title,
                  l.head as version, r.created as updated,
                  l.origin,
                  jsonb_array_length(r.body->'annotations') as "propositionCount",
                  jsonb_array_length(r.body->'relations') as "relationCount",
                  r.body->'notation'->>'version' as "notationVersion"
           from library l join revisions r on r.copy=l.id and r.id=l.head
           where l.owner_id=$1 and l.legacy_collection is null and l.archived_at is null
             and ($2::text is null or coalesce(r.body->'metadata'->>'title','未命名文书') ilike $2 escape '\\')
           order by r.created desc, l.id
           limit $3 offset $4`,
          [base.user, keyword, input.limit, input.offset],
        )
      ).rows;
      return {
        documents: rows,
        total,
        limit: input.limit,
        offset: input.offset,
      };
    });
  },
  async get_document(
    base,
    input: {
      library?: string;
      assignment?: string;
      version?: string;
      history?: boolean;
    },
  ) {
    const result = (await runDomain(
      base,
      input.assignment
        ? input.version
          ? "assignmentVersion"
          : "openAssignment"
        : input.version
          ? "readRevision"
          : "readDocument",
      input.assignment
        ? {
            id: input.assignment,
            ...(input.version ? { version: input.version } : {}),
          }
        : {
            copy: input.library!,
            ...(input.version ? { version: input.version } : {}),
          },
      {},
    )) as Record<string, unknown>;
    if (input.history && !input.version) {
      const list = (await runDomain(
        base,
        input.assignment ? "assignmentHistory" : "readDocument",
        input.assignment ? { id: input.assignment } : { copy: input.library! },
        {},
      )) as Record<string, unknown>;
      return {
        ...result,
        history: input.assignment ? list.versions : list.history,
      };
    }
    return result;
  },
  async list_document_versions(
    base,
    input: { library?: string; assignment?: string },
  ) {
    const target = parseTarget(input);
    const result = (await runDomain(
      base,
      target.kind === "assignment" ? "assignmentHistory" : "readDocument",
      target.kind === "assignment" ? { id: target.id } : { copy: target.id },
      {},
    )) as Record<string, unknown>;
    return {
      versions: target.kind === "assignment" ? result.versions : result.history,
    };
  },
  async diagnose_document(
    base,
    input: { library?: string; assignment?: string; version?: string },
  ) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
      const { doc } = await resolveDocument(db, base.user, input);
      let issues: { id: string; level: string; message: string }[];
      let validDocument: boolean;
      try {
        validate(doc);
        issues = issueList(doc);
        validDocument = diagnostics(doc).length === 0;
      } catch {
        validDocument = false;
        issues = [
          { id: doc.documentId, level: "error", message: "文书引用或范围无效" },
        ];
      }
      return { valid: validDocument, diagnostics: issues };
    });
  },
  async locate_text(
    base,
    input: {
      library?: string;
      assignment?: string;
      version?: string;
      text: string;
      limit: number;
    },
  ) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
      const { doc } = await resolveDocument(db, base.user, input);
      const { points, query, matches } = quoteMatches(
        doc.source.text,
        input.text,
      );
      return {
        sourceLength: points.length,
        total: matches.length,
        ambiguous: matches.length > 1,
        matches: matches.slice(0, input.limit).map((start) => ({
          span: [start, start + query.length],
          text: input.text,
          context: {
            before: points.slice(Math.max(0, start - 24), start).join(""),
            after: points
              .slice(start + query.length, start + query.length + 24)
              .join(""),
          },
        })),
      };
    });
  },
  async list_notations(base) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
      const rows = (
        await db.query<{ spec: Doc["notation"] }>(
          "select spec from notations order by id",
        )
      ).rows.map((row) => row.spec);
      const seen = new Set([defaultNotation.version]);
      const notations = [defaultNotation];
      for (const spec of rows)
        if (!seen.has(spec.version)) {
          seen.add(spec.version);
          notations.push(spec);
        }
      return { notations };
    });
  },
  async list_tasks(base) {
    const tasks = await runDomain(base, "myTasks", {}, {});
    return { tasks };
  },
  async get_task_progress(base, input: { task: string }) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
      const task = (
        await db.query<{
          id: string;
          owner_id: string;
          manager: boolean;
          teacher: string | null;
        }>(
          "select id,owner_id,task_manager(tasks,$2) manager,teacher from tasks where id=$1 and not archived",
          [input.task, base.user],
        )
      ).rows[0];
      requireThat(task, 404, "NOT_FOUND");
      const manager = task.manager;
      if (manager) {
        const rows = (await runDomain(
          base,
          "taskProgress",
          { task: input.task },
          {},
        )) as Array<Record<string, unknown>>;
        const titles = new Map(
          (
            await db.query<{ id: string; title: string }>(
              "select c.id,coalesce(c.question->'metadata'->>'title','未命名文书') title from cases c where c.task=$1",
              [input.task],
            )
          ).rows.map((row) => [row.id, row.title]),
        );
        return {
          progress: rows.map((row) => ({
            ...row,
            title: titles.get(row.id as string) ?? "未命名文书",
          })),
        };
      }
      const accepted = (
        await db.query(
          "select 1 from acceptances b join invitations i on i.id=b.invitation where i.task=$1 and b.actor=$2 and not b.revoked limit 1",
          [input.task, base.user],
        )
      ).rowCount;
      requireThat(accepted, 403, "FORBIDDEN");
      const assignments = (
        (await runDomain(base, "listMyAssignments", {}, {})) as {
          taskId: string;
        }[]
      ).filter((row) => row.taskId === input.task);
      return { participating: true, assignments };
    });
  },
  async list_learning(
    base,
    input: {
      task: string;
      actor?: string;
      metadata?: Record<string, string | string[]>;
    },
  ) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
      const rows = await runDomain(
        base,
        input.actor || input.metadata ? "filterLearning" : "classLearning",
        { task: input.task },
        {
          ...(input.actor ? { actor: input.actor } : {}),
          ...(input.metadata ? { metadata: input.metadata } : {}),
        },
      );
      return { items: rows };
    });
  },
  async get_grade_history(base, input: { item: string; submission: string }) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
      return (await runDomain(
        base,
        "gradeHistory",
        { item: input.item, submission: input.submission },
        {},
      )) as Record<string, unknown>;
    });
  },
  async export_document(
    base,
    input: {
      library?: string;
      assignment?: string;
      version: string;
      name: string;
      format: "json" | "zip";
    },
  ) {
    const target = parseTarget(input);
    const source =
      target.kind === "library"
        ? { library: target.id, version: input.version }
        : { assignment: target.id, version: input.version };
    const requested = (await runDomain(
      base,
      "requestExport",
      {},
      { format: input.format, entries: [{ name: input.name, source }] },
    )) as { id: string; state: string };
    try {
      await runDomain(base, "buildExport", { job: requested.id }, {});
    } catch {
      /* The export job records its own failure state for retrieval. */
    }
    const status = (await runDomain(
      base,
      "exportStatus",
      { job: requested.id },
      {},
    )) as {
      state: string;
      progress: number;
      failureCode: string | null;
      retryable: boolean;
    };
    return { jobId: requested.id, ...status };
  },
  async download_export(base, input: { jobId: string }) {
    try {
      await runDomain(base, "buildExport", { job: input.jobId }, {});
    } catch {
      /* report status below */
    }
    const status = (await runDomain(
      base,
      "exportStatus",
      { job: input.jobId },
      {},
    )) as { state: string; failureCode: string | null };
    requireThat(status.state === "ready", 409, "UNAVAILABLE", [
      status.failureCode ?? status.state,
    ]);
    return (await runDomain(
      base,
      "downloadExport",
      { job: input.jobId },
      {},
    )) as Record<string, unknown>;
  },
  async preview_document_edits(
    base,
    input: {
      library?: string;
      assignment?: string;
      baseVersion?: string;
      operations: EditOp[];
    },
  ) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read", "arg:write"]);
      const target = parseTarget(input);
      let currentDoc: Doc;
      let head: string;
      let locked: Doc;
      if (target.kind === "library") {
        const l = await library(db, base.user, target.id);
        currentDoc = await revision(db, l.id, l.head);
        head = l.head;
        locked = currentDoc;
      } else {
        const { a, item } = await owned(db, base.user, target.id);
        currentDoc = await revision(db, a.id, a.head);
        head = a.head;
        locked = item.question;
      }
      if (input.baseVersion && input.baseVersion !== head) current(false);
      const baseVersion = input.baseVersion ?? head;
      const result = applyEdits(currentDoc, input.operations);
      if (target.kind === "library") validate(result);
      else validate(result, locked);
      const issues = issueList(result);
      const key = uid();
      const expires = new Date(Date.now() + 15 * 60 * 1000);
      const requestDigest = digest(
        JSON.stringify(
          canonical({
            target,
            baseVersion,
            operations: input.operations,
          }),
        ),
      );
      await db.query(
        `insert into agent_previews(id,actor,client,grant_id,target_kind,target,base_version,request,result,diagnostics,expires)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          key,
          base.user,
          base.client,
          base.grant,
          target.kind,
          target.id,
          baseVersion,
          requestDigest,
          result,
          JSON.stringify(issues),
          expires,
        ],
      );
      return {
        previewId: key,
        target,
        baseVersion,
        summary: summarizeChanges(currentDoc, result),
        diagnostics: issues,
        valid: diagnostics(result).length === 0,
        result: {
          annotations: result.annotations,
          relations: result.relations,
          layout: result.layout,
          metadata: result.metadata,
          source: result.source,
        },
        expiresAt: expires.toISOString(),
      };
    });
  },
  async apply_document_edits(
    base,
    input: { previewId: string; operationId: string },
  ) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:write"]);
      const lockKey = `${base.user}:${base.client}:${base.grant}:${input.operationId}`;
      await db.query("select pg_advisory_xact_lock(hashtextextended($1,1))", [
        lockKey,
      ]);
      const prior = (
        await db.query(
          "select * from agent_batches where actor=$1 and client=$2 and grant_id=$3 and operation=$4",
          [base.user, base.client, base.grant, input.operationId],
        )
      ).rows[0];
      if (prior) {
        if (prior.preview !== input.previewId)
          throw new Failure(409, "OPERATION_CONFLICT");
        return {
          batchId: prior.id as string,
          target: { kind: prior.target_kind, id: prior.target },
          resultVersion: prior.result_version as string,
          applied: true,
          replayed: true,
        };
      }
      const preview = (
        await db.query(
          "select * from agent_previews where id=$1 and actor=$2 and client=$3 and grant_id=$4 for update",
          [input.previewId, base.user, base.client, base.grant],
        )
      ).rows[0];
      requireThat(preview, 404, "NOT_FOUND");
      const clientName =
        (
          await db.query<{ name: string }>(
            "select name from oauth_clients where id=$1",
            [base.client],
          )
        ).rows[0]?.name ?? "";
      if (preview.consumed || new Date(preview.expires).getTime() <= Date.now())
        throw new Failure(410, "UNAVAILABLE", [
          "preview expired or already used",
        ]);
      const target: Target = {
        kind: preview.target_kind,
        id: preview.target,
      };
      const result = preview.result as Doc;
      const batchId = uid();
      let nextVersion: string;
      let previous: Doc;
      if (target.kind === "library") {
        const l = await library(db, base.user, target.id, true);
        if (l.head !== preview.base_version) current(false);
        previous = await revision(db, l.id, l.head);
        validate(result);
        valid(result.documentId === l.id, "documentId");
        const next = { ...result, documentId: l.id, versionId: uid() };
        await append(db, l.id, base.user, next, l.head);
        await db.query("update library set head=$1 where id=$2", [
          next.versionId,
          l.id,
        ]);
        nextVersion = next.versionId;
      } else {
        const { a, item } = await owned(db, base.user, target.id);
        const lockedHead = (
          await db.query<{ head: string }>(
            "select head from assignments where id=$1 for update",
            [a.id],
          )
        ).rows[0]!.head;
        if (lockedHead !== preview.base_version) current(false);
        previous = await revision(db, a.id, a.head);
        validate(result, item.question);
        const next = { ...result, versionId: uid() };
        await append(db, a.id, base.user, next, lockedHead, item.stage);
        await db.query("update assignments set head=$1 where id=$2", [
          next.versionId,
          a.id,
        ]);
        await recordAgentEditEvent(db, {
          itemId: item.id,
          assignmentId: a.id,
          duty: a.duty,
          teaching: item.teaching,
          version: next.versionId,
          changes: { batchId, applied: true, clientName },
        });
        nextVersion = next.versionId;
      }
      await db.query("update agent_previews set consumed=true where id=$1", [
        preview.id,
      ]);
      await db.query(
        `insert into agent_batches(id,actor,client,grant_id,operation,preview,target_kind,target,base_version,result_version,previous)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          batchId,
          base.user,
          base.client,
          base.grant,
          input.operationId,
          preview.id,
          target.kind,
          target.id,
          preview.base_version,
          nextVersion,
          previous,
        ],
      );
      return {
        batchId,
        target,
        previousVersion: preview.base_version as string,
        resultVersion: nextVersion,
        applied: true,
        replayed: false,
      };
    });
  },
  async undo_edit_batch(base, input: { batchId: string }) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:write"]);
      return undoAgentBatch(db, base.user, input.batchId, {
        client: base.client,
        grant: base.grant,
      });
    });
  },
  async create_task(
    base,
    input: {
      operationId: string;
      title: string;
      type: "research" | "teaching";
      workflow?: boolean;
      deadline?: string;
      feedback?: "live" | "submitted" | "manual";
      record?: boolean;
      materials: { library: string; version: string }[];
    },
  ) {
    return transaction(base.pool, async (db) => {
      const outcome = await requestSensitiveAction(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
          tokenScope: base.scope,
        },
        "create_task",
        input.operationId,
        input as unknown as Record<string, unknown>,
      );
      if (outcome.status === "applied")
        return {
          status: "applied",
          ...outcome.result,
          replayed: outcome.replayed,
        };
      return outcome as unknown as Record<string, unknown>;
    });
  },
  async invite_participants(
    base,
    input: {
      operationId: string;
      task: string;
      items: string[];
      targets: {
        actor: string;
        duty: "annotator" | "reviewer";
        restricted: boolean;
      }[];
      expires?: string;
    },
  ) {
    return transaction(base.pool, async (db) => {
      const outcome = await requestSensitiveAction(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
          tokenScope: base.scope,
        },
        "invite",
        input.operationId,
        input as unknown as Record<string, unknown>,
      );
      if (outcome.status === "applied")
        return {
          status: "applied",
          ...outcome.result,
          replayed: outcome.replayed,
        };
      return outcome as unknown as Record<string, unknown>;
    });
  },
  async delete_document(
    base,
    input: { operationId: string; documentId: string },
  ) {
    return transaction(base.pool, async (db) => {
      const outcome = await requestSensitiveAction(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
          tokenScope: base.scope,
        },
        "delete",
        input.operationId,
        input as unknown as Record<string, unknown>,
      );
      if (outcome.status === "applied")
        return {
          status: "applied",
          ...outcome.result,
          replayed: outcome.replayed,
        };
      return outcome as unknown as Record<string, unknown>;
    });
  },
  async release_feedback(base, input: { operationId: string; item: string }) {
    return transaction(base.pool, async (db) => {
      const outcome = await requestSensitiveAction(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
          tokenScope: base.scope,
        },
        "release_feedback",
        input.operationId,
        input as unknown as Record<string, unknown>,
      );
      if (outcome.status === "applied")
        return {
          status: "applied",
          ...outcome.result,
          replayed: outcome.replayed,
        };
      return outcome as unknown as Record<string, unknown>;
    });
  },
  async configure_lesson(
    base,
    input: {
      operationId: string;
      item: string;
      feedback: "live" | "submitted" | "manual";
      record: boolean;
    },
  ) {
    return transaction(base.pool, async (db) => {
      const outcome = await requestSensitiveAction(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
          tokenScope: base.scope,
        },
        "configure_lesson",
        input.operationId,
        input as unknown as Record<string, unknown>,
      );
      if (outcome.status === "applied")
        return {
          status: "applied",
          ...outcome.result,
          replayed: outcome.replayed,
        };
      return outcome as unknown as Record<string, unknown>;
    });
  },
  async grade_submission(
    base,
    input: {
      operationId: string;
      item: string;
      submission: string;
      review?: string;
    },
  ) {
    return transaction(base.pool, async (db) => {
      const outcome = await requestSensitiveAction(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
          tokenScope: base.scope,
        },
        "grade_submission",
        input.operationId,
        input as unknown as Record<string, unknown>,
      );
      if (outcome.status === "applied")
        return {
          status: "applied",
          ...outcome.result,
          replayed: outcome.replayed,
        };
      return outcome as unknown as Record<string, unknown>;
    });
  },
  async create_targeted_exercise(
    base,
    input: {
      operationId: string;
      title: string;
      material: { library: string; version: string };
      learners: string[];
      feedback?: "live" | "submitted" | "manual";
      record?: boolean;
      deadline?: string;
    },
  ) {
    return transaction(base.pool, async (db) => {
      const outcome = await requestSensitiveAction(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
          tokenScope: base.scope,
        },
        "create_targeted_exercise",
        input.operationId,
        input as unknown as Record<string, unknown>,
      );
      if (outcome.status === "applied")
        return {
          status: "applied",
          ...outcome.result,
          replayed: outcome.replayed,
        };
      return outcome as unknown as Record<string, unknown>;
    });
  },
  async list_history_members(base) {
    return (await runDomain(base, "historyMembers", {}, {})) as Record<
      string,
      unknown
    >;
  },
  async list_edit_batches(
    base,
    input: { library?: string; assignment?: string },
  ) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
      const target = parseTarget(input);
      if (target.kind === "library") await library(db, base.user, target.id);
      else await owned(db, base.user, target.id);
      const batches = await listBatches(db, base.user, target, {
        client: base.client,
        grant: base.grant,
      });
      return { batches };
    });
  },
  async get_confirmation_status(base, input: { operationId: string }) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
      return (await confirmationStatus(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
        },
        input.operationId,
      )) as unknown as Record<string, unknown>;
    });
  },
  async create_document(
    base,
    input: { operationId: string; title: string; text: string; kind?: string },
  ) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:write"]);
      const length = Array.from(input.text).length;
      valid(length > 0, "text");
      const operationId = agentOperationId(
        base,
        "create_document",
        input.operationId,
      );
      const seed = digest(
        [operationId, input.title, input.kind ?? "", input.text].join("\u0000"),
      );
      const document: Doc = {
        formatVersion: "draft-02",
        documentId: "pending-" + seed.slice(0, 32),
        versionId: "pending-" + seed.slice(0, 32),
        source: {
          revisionId: "rev-" + seed.slice(0, 32),
          text: input.text,
          reasoningSpan: [0, length],
        },
        metadata: {
          kind: input.kind ?? "原始判决书",
          title: input.title,
        },
        notation: JSON.parse(
          JSON.stringify(defaultNotation),
        ) as Doc["notation"],
        annotations: [],
        relations: [],
        layout: {},
      };
      const route = routes.find((item) => item.name === "createDocument")!;
      return (await route.run(baseContext(db, base, {}), {
        operationId,
        document,
      })) as Record<string, unknown>;
    });
  },
  async import_document(base, input: { operationId: string; document: Doc }) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:write"]);
      validate(input.document);
      const route = routes.find((item) => item.name === "createDocument")!;
      return (await route.run(baseContext(db, base, {}), {
        operationId: agentOperationId(
          base,
          "import_document",
          input.operationId,
        ),
        document: input.document,
      })) as Record<string, unknown>;
    });
  },
  async copy_document(
    base,
    input: {
      operationId: string;
      library: string;
      version: string;
      title?: string;
      includeAnnotations?: boolean;
    },
  ) {
    return transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read", "arg:write"]);
      const operationId = agentOperationId(
        base,
        "copy_document",
        input.operationId,
      );
      await db.query("select pg_advisory_xact_lock(hashtextextended($1,1))", [
        base.user + ":" + operationId,
      ]);
      const request = digest(
        JSON.stringify(
          canonical({
            library: input.library,
            version: input.version,
            title: input.title ?? null,
            includeAnnotations: input.includeAnnotations ?? true,
          }),
        ),
      );
      const prior = (
        await db.query(
          "select request,result from document_creates where actor=$1 and id=$2",
          [base.user, operationId],
        )
      ).rows[0];
      if (prior) {
        requireThat(prior.request === request, 409, "OPERATION_CONFLICT");
        return prior.result as Record<string, unknown>;
      }
      const route = routes.find((item) => item.name === "copyDocument")!;
      const result = (await route.run(
        baseContext(db, base, { copy: input.library }),
        {
          version: input.version,
          ...(input.title ? { title: input.title } : {}),
          ...(input.includeAnnotations !== undefined
            ? { includeAnnotations: input.includeAnnotations }
            : {}),
        },
      )) as Doc & Record<string, unknown>;
      await db.query("insert into document_creates values($1,$2,$3,$4,$5)", [
        base.user,
        operationId,
        request,
        result.documentId,
        result,
      ]);
      return result;
    });
  },
  async get_comparison(base, input: { assignment: string }) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return (await runDomain(
      base,
      "compareSubmissions",
      { id: input.assignment },
      {},
    )) as Record<string, unknown>;
  },
  async get_replay(base, input: { item: string; copy: string }) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return (await runDomain(
      base,
      "replay",
      { item: input.item, copy: input.copy },
      {},
    )) as Record<string, unknown>;
  },
  async get_lesson_feedback(
    base,
    input: { assignment: string; submission?: string },
  ) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return (await runDomain(
      base,
      "feedback",
      { id: input.assignment },
      input.submission ? { submission: input.submission } : {},
    )) as Record<string, unknown>;
  },
  async list_notifications(
    base,
    input: { unreadOnly: boolean; unresolvedOnly: boolean; limit: number },
  ) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    const rows = (await runDomain(base, "listNotifications", {}, {})) as Array<
      Record<string, unknown>
    >;
    return {
      notifications: rows
        .filter(
          (row) =>
            (!input.unreadOnly || row.read === false) &&
            (!input.unresolvedOnly || row.resolved === false),
        )
        .slice(0, input.limit),
    };
  },
  async list_pending_invitations(base) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return {
      invitations: await runDomain(base, "pendingInvitations", {}, {}),
    };
  },
  async get_task_schedule(base, input: { task: string }) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return (await runDomain(
      base,
      "readTaskSchedule",
      { task: input.task },
      {},
    )) as Record<string, unknown>;
  },
  async rename_document(base, input: { library: string; title: string }) {
    return (await writeDomain(
      base,
      "renameDocument",
      { copy: input.library },
      { title: input.title },
    )) as Record<string, unknown>;
  },
  async rename_task(base, input: { task: string; title: string }) {
    return (await writeDomain(
      base,
      "renameTask",
      { task: input.task },
      { title: input.title },
    )) as Record<string, unknown>;
  },
  async submit_assignment(
    base,
    input: { assignment: string; versionId: string; operationId: string },
  ) {
    const operationId = agentOperationId(
      base,
      "submit_assignment",
      input.operationId,
    );
    return (await writeDomain(
      base,
      "submitVersion",
      { id: input.assignment },
      { operationId, versionId: input.versionId },
    )) as Record<string, unknown>;
  },
  async respond_invitation(
    base,
    input: {
      invitation: string;
      decision: "accept" | "decline";
      proof?: string;
    },
  ) {
    if (input.decision === "decline")
      return (await writeDomain(
        base,
        "declineInvitation",
        { id: input.invitation },
        {},
      )) as Record<string, unknown>;
    return (await writeDomain(
      base,
      "acceptInvitation",
      { id: input.invitation },
      input.proof ? { proof: input.proof } : {},
    )) as Record<string, unknown>;
  },
  async mark_notifications_read(base, input: { id?: string }) {
    return (await (input.id
      ? writeDomain(base, "markRead", { id: input.id }, {})
      : writeDomain(base, "markAllRead", {}, {}))) as Record<string, unknown>;
  },
  async add_task_document(
    base,
    input: { task: string; library: string; version: string },
  ) {
    return (await writeDomain(
      base,
      "addTaskItem",
      { task: input.task },
      { from: { library: input.library, version: input.version } },
    )) as Record<string, unknown>;
  },
  async change_task_schedule(
    base,
    input: {
      task: string;
      expectedEpoch: number;
      action: "close" | "reopen" | "reschedule";
      deadline?: string | null;
    },
  ) {
    return (await writeDomain(
      base,
      "setTaskSchedule",
      { task: input.task },
      {
        expectedEpoch: input.expectedEpoch,
        action: input.action,
        ...(input.deadline !== undefined ? { deadline: input.deadline } : {}),
      },
    )) as Record<string, unknown>;
  },
  async get_lesson_answer(base, input: { item: string }) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return (await runDomain(
      base,
      "currentAnswer",
      { item: input.item },
      {},
    )) as Record<string, unknown>;
  },
  async replace_lesson_answer(
    base,
    input: {
      operationId: string;
      item: string;
      expectedAnswerRef: string;
      answer: { library: string; version: string };
    },
  ) {
    return transaction(base.pool, async (db) => {
      const outcome = await requestSensitiveAction(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
          tokenScope: base.scope,
        },
        "replace_lesson_answer",
        input.operationId,
        input as unknown as Record<string, unknown>,
      );
      if (outcome.status === "applied")
        return {
          status: "applied",
          ...outcome.result,
          replayed: outcome.replayed,
        };
      return outcome as unknown as Record<string, unknown>;
    });
  },
  async allocate_documents(
    base,
    input: {
      task: string;
      items: string[];
      actors: string[];
      mode: "all" | "balanced";
      perItem?: number;
      preview: boolean;
    },
  ) {
    return (await writeDomain(
      base,
      "allocateBatch",
      { task: input.task },
      {
        mode: input.mode,
        items: input.items,
        actors: input.actors,
        ...(input.perItem !== undefined ? { perItem: input.perItem } : {}),
        preview: input.preview,
      },
    )) as Record<string, unknown>;
  },
  async remove_participant(
    base,
    input: { operationId: string; task: string; actor: string },
  ) {
    return transaction(base.pool, async (db) => {
      const outcome = await requestSensitiveAction(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
          tokenScope: base.scope,
        },
        "remove_participant",
        input.operationId,
        input as unknown as Record<string, unknown>,
      );
      if (outcome.status === "applied")
        return {
          status: "applied",
          ...outcome.result,
          replayed: outcome.replayed,
        };
      return outcome as unknown as Record<string, unknown>;
    });
  },
  async set_task_role(
    base,
    input: {
      task: string;
      actor: string;
      item?: string;
      duty: "annotator" | "reviewer";
      enabled: boolean;
    },
  ) {
    return (await writeDomain(
      base,
      "assignMemberRole",
      { task: input.task },
      {
        actor: input.actor,
        ...(input.item ? { item: input.item } : {}),
        duty: input.duty,
        enabled: input.enabled,
      },
    )) as Record<string, unknown>;
  },
  async set_task_manager(
    base,
    input: { task: string; actor: string; enabled: boolean },
  ) {
    return (await writeDomain(
      base,
      "setManager",
      { task: input.task },
      { actor: input.actor, enabled: input.enabled },
    )) as Record<string, unknown>;
  },
  async get_assignment_workflow(base, input: { assignment: string }) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return (await runDomain(
      base,
      "assignmentWorkflow",
      { id: input.assignment },
      {},
    )) as Record<string, unknown>;
  },
  async get_assignment_final(base, input: { assignment: string }) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return (await runDomain(
      base,
      "readFinal",
      { id: input.assignment },
      {},
    )) as Record<string, unknown>;
  },
  async get_case_final(base, input: { item: string }) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return (await runDomain(
      base,
      "itemFinalResult",
      { item: input.item },
      {},
    )) as Record<string, unknown>;
  },
  async get_review_source(
    base,
    input: { assignment: string; submission: string },
  ) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return (await runDomain(
      base,
      "reviewSource",
      { id: input.assignment, submission: input.submission },
      {},
    )) as Record<string, unknown>;
  },
  async list_exports(base) {
    await transaction(base.pool, async (db) => {
      await ensureGrant(db, base, ["arg:read"]);
    });
    return {
      exports: await runDomain(base, "listExports", {}, {}),
    };
  },
  async export_case_result(
    base,
    input: {
      item: string;
      decision?: string;
      name: string;
      format: "json" | "zip";
    },
  ) {
    const requested = (await runDomain(
      base,
      "requestExport",
      {},
      {
        format: input.format,
        entries: [
          {
            name: input.name,
            source: {
              item: input.item,
              ...(input.decision ? { decision: input.decision } : {}),
            },
          },
        ],
      },
    )) as { id: string; state: string };
    try {
      await runDomain(base, "buildExport", { job: requested.id }, {});
    } catch {
      /* The export job records its own failure state for retrieval. */
    }
    const status = (await runDomain(
      base,
      "exportStatus",
      { job: requested.id },
      {},
    )) as {
      state: string;
      progress: number;
      failureCode: string | null;
      retryable: boolean;
    };
    return { jobId: requested.id, ...status };
  },
  async decide_case(
    base,
    input: {
      operationId: string;
      assignment: string;
      epoch: number;
      targets: string[];
      expectedFinal: string | null;
      version: string;
      reason: string;
    },
  ) {
    return transaction(base.pool, async (db) => {
      const outcome = await requestSensitiveAction(
        db,
        {
          actor: base.user,
          client: base.client,
          grant: base.grant,
          tokenScope: base.scope,
        },
        "decide_case",
        input.operationId,
        input as unknown as Record<string, unknown>,
      );
      if (outcome.status === "applied")
        return {
          status: "applied",
          ...outcome.result,
          replayed: outcome.replayed,
        };
      return outcome as unknown as Record<string, unknown>;
    });
  },
  async record_case_review(
    base,
    input: {
      assignment: string;
      category: "cut" | "label" | "relation" | "graph" | "expert";
      reason: string;
      targets: string[];
      outcome: "comment" | "approved" | "changes" | "disputed" | "resolved";
      anchors: {
        submission: string;
        element?: string;
        start?: number;
        end?: number;
        quote?: string;
        occurrence?: number;
      }[];
      resolves?: string;
    },
  ) {
    return (await writeDomain(
      base,
      "recordReview",
      { id: input.assignment },
      {
        category: input.category,
        reason: input.reason,
        targets: input.targets,
        outcome: input.outcome,
        anchors: input.anchors,
        ...(input.resolves ? { resolves: input.resolves } : {}),
      },
    )) as Record<string, unknown>;
  },
};

export async function callTool(
  base: ToolBase,
  name: string,
  args: unknown,
): Promise<Record<string, unknown>> {
  const spec = toolSpecs.find((item) => item.name === name);
  if (!spec) throw new Failure(400, "INVALID_REQUEST", ["unknown tool"]);
  if (missingScopes(base.scope, spec.scopes).length)
    throw new Failure(403, "FORBIDDEN", ["insufficient_scope"]);
  const parsed = toolsInput[spec.name].safeParse(args ?? {});
  if (!parsed.success)
    throw new Failure(
      400,
      "INVALID_REQUEST",
      parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`,
      ),
    );
  const handler = handlers[spec.name] as (
    base: ToolBase,
    input: unknown,
  ) => Promise<Record<string, unknown>>;
  return handler(base, parsed.data);
}
