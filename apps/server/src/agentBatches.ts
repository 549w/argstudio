import { expression, textAt } from "@arg/annotation-engine";
import { type Db, type Doc, current, requireThat, uid, valid } from "./db.ts";
import { append, library, revision } from "./documents.ts";
import { owned } from "./access.ts";
import { validate } from "./validation.ts";
import { empty, get, post, type Context } from "./http.ts";

type BatchRow = {
  id: string;
  actor: string;
  client: string | null;
  grant_id: string | null;
  operation: string;
  target_kind: "library" | "assignment";
  target: string;
  base_version: string;
  result_version: string;
  previous: Doc;
  created: Date;
  undone_at: Date | null;
  undo_version: string | null;
};

export type BatchChanges = {
  summary: {
    annotations: { added: number; updated: number; removed: number };
    relations: { added: number; updated: number; removed: number };
    layoutChanged: boolean;
  };
  changes: string[];
};

function snippet(text: string, max = 18) {
  const compact = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(compact);
  return chars.length > max ? chars.slice(0, max).join("") + "…" : compact;
}

export function describeBatchChanges(
  previous: Doc,
  currentDoc: Doc,
): BatchChanges {
  const summary = {
    annotations: { added: 0, updated: 0, removed: 0 },
    relations: { added: 0, updated: 0, removed: 0 },
    layoutChanged:
      JSON.stringify(previous.layout) !== JSON.stringify(currentDoc.layout),
  };
  const lines: string[] = [];
  const oldMarks = new Map(previous.annotations.map((item) => [item.id, item]));
  const newMarks = new Map(
    currentDoc.annotations.map((item) => [item.id, item]),
  );
  for (const mark of currentDoc.annotations) {
    const before = oldMarks.get(mark.id);
    if (!before) {
      summary.annotations.added += 1;
      lines.push(
        `新增命题：${mark.label ?? "未分类"}「${snippet(textAt(currentDoc.source.text, mark.span))}」`,
      );
      continue;
    }
    if (
      before.label !== mark.label ||
      before.span[0] !== mark.span[0] ||
      before.span[1] !== mark.span[1]
    ) {
      summary.annotations.updated += 1;
      if (before.label !== mark.label)
        lines.push(
          `修改命题标签：${before.label ?? "未分类"} → ${mark.label ?? "未分类"}「${snippet(textAt(currentDoc.source.text, mark.span))}」`,
        );
      else
        lines.push(
          `调整命题范围：「${snippet(textAt(previous.source.text, before.span))}」→「${snippet(textAt(currentDoc.source.text, mark.span))}」`,
        );
    }
  }
  for (const mark of previous.annotations) {
    if (newMarks.has(mark.id)) continue;
    summary.annotations.removed += 1;
    lines.push(
      `删除命题：${mark.label ?? "未分类"}「${snippet(textAt(previous.source.text, mark.span))}」`,
    );
  }
  const oldRelations = new Map(
    previous.relations.map((item) => [item.id, item]),
  );
  const newRelations = new Map(
    currentDoc.relations.map((item) => [item.id, item]),
  );
  for (const relation of currentDoc.relations) {
    const before = oldRelations.get(relation.id);
    if (!before) {
      summary.relations.added += 1;
      lines.push(`新增关系：${expression(currentDoc, relation.id)}`);
      continue;
    }
    if (
      before.kind !== relation.kind ||
      JSON.stringify(before.args) !== JSON.stringify(relation.args)
    ) {
      summary.relations.updated += 1;
      lines.push(
        `修改关系：${expression(previous, relation.id)} → ${expression(currentDoc, relation.id)}`,
      );
    }
  }
  for (const relation of previous.relations) {
    if (newRelations.has(relation.id)) continue;
    summary.relations.removed += 1;
    lines.push(`删除关系：${expression(previous, relation.id)}`);
  }
  if (summary.layoutChanged) lines.push("调整了图示布局");
  const changes =
    lines.length > 40
      ? [...lines.slice(0, 40), `以及另外 ${lines.length - 40} 项修改`]
      : lines;
  return { summary, changes };
}

export async function listBatches(
  db: Db,
  actor: string,
  target: { kind: "library" | "assignment"; id: string },
  app?: { client: string; grant: string },
) {
  const rows = (
    await db.query<BatchRow & { client_name: string; result_body: Doc | null }>(
      `select b.*,coalesce(c.name,'外部应用') client_name,r.body result_body
       from agent_batches b
       left join oauth_clients c on c.id=b.client
       left join revisions r on r.copy=b.target and r.id=b.result_version
       where b.actor=$1 and b.target_kind=$2 and b.target=$3
         and ($4::text is null or b.client=$4)
         and ($5::text is null or b.grant_id=$5)
       order by b.created desc,b.id`,
      [actor, target.kind, target.id, app?.client ?? null, app?.grant ?? null],
    )
  ).rows;
  return rows.map((row) => {
    const diff = row.result_body
      ? describeBatchChanges(row.previous, row.result_body)
      : {
          summary: {
            annotations: { added: 0, updated: 0, removed: 0 },
            relations: { added: 0, updated: 0, removed: 0 },
            layoutChanged: false,
          },
          changes: [],
        };
    return {
      id: row.id,
      clientName: row.client_name,
      createdAt: row.created,
      previousVersion: row.base_version,
      resultVersion: row.result_version,
      undoneAt: row.undone_at,
      undoVersion: row.undo_version,
      ...diff,
    };
  });
}

export async function recordAgentEditEvent(
  db: Db,
  input: {
    itemId: string;
    assignmentId: string;
    duty: string;
    teaching: boolean;
    version: string;
    changes: Record<string, unknown>;
  },
) {
  if (!input.teaching || input.duty !== "annotator") return;
  const allowed = (
    await db.query<{ allowed: boolean }>(
      `select coalesce((
         select h.record from lesson_policy_history h
         join revisions r on r.copy=$2 and r.id=$3
         where h.item=$1 and h.changed <= r.created
         order by h.changed desc limit 1
       ),false) as allowed`,
      [input.itemId, input.assignmentId, input.version],
    )
  ).rows[0]?.allowed;
  if (!allowed) return;
  const seq = (
    await db.query(
      "select coalesce(max(seq),0)+1 seq from events where copy=$1",
      [input.assignmentId],
    )
  ).rows[0].seq as number;
  await db.query("insert into events values($1,$2,$3,$4)", [
    input.assignmentId,
    seq,
    Date.now(),
    {
      kind: "agent",
      version: input.version,
      changes: input.changes,
    },
  ]);
}

export async function undoAgentBatch(
  db: Db,
  actor: string,
  batchId: string,
  app?: { client: string; grant: string },
) {
  const batch = (
    await db.query<BatchRow>(
      `select b.*,coalesce(c.name,'外部应用') client_name
       from agent_batches b left join oauth_clients c on c.id=b.client
       where b.id=$1 and b.actor=$2 for update of b`,
      [batchId, actor],
    )
  ).rows[0] as (BatchRow & { client_name: string }) | undefined;
  requireThat(batch, 404, "NOT_FOUND");
  if (app)
    requireThat(
      batch.client === app.client && batch.grant_id === app.grant,
      404,
      "NOT_FOUND",
    );
  if (batch.undone_at)
    return {
      batchId: batch.id,
      undone: true,
      restoredVersion: batch.undo_version as string,
      replayed: true,
    };
  const target = { kind: batch.target_kind, id: batch.target };
  const previous = batch.previous;
  let restoredVersion: string;
  if (target.kind === "library") {
    const l = await library(db, actor, target.id, true);
    if (l.head !== batch.result_version) current(false);
    const restored = { ...previous, documentId: l.id, versionId: uid() };
    validate(restored, await revision(db, l.id, l.head));
    valid(restored.documentId === l.id, "documentId");
    await append(db, l.id, actor, restored, l.head);
    await db.query("update library set head=$1 where id=$2", [
      restored.versionId,
      l.id,
    ]);
    restoredVersion = restored.versionId;
  } else {
    const { a, item } = await owned(db, actor, target.id);
    const head = (
      await db.query<{ head: string }>(
        "select head from assignments where id=$1 for update",
        [target.id],
      )
    ).rows[0]!.head;
    if (head !== batch.result_version) current(false);
    const restored = { ...previous, versionId: uid() };
    validate(restored, item.question);
    await append(db, target.id, actor, restored, head, item.stage);
    await db.query("update assignments set head=$1 where id=$2", [
      restored.versionId,
      target.id,
    ]);
    await recordAgentEditEvent(db, {
      itemId: item.id,
      assignmentId: target.id,
      duty: a.duty,
      teaching: item.teaching,
      version: restored.versionId,
      changes: {
        batchId: batch.id,
        undone: true,
        clientName: batch.client_name,
      },
    });
    restoredVersion = restored.versionId;
  }
  await db.query(
    "update agent_batches set undone_at=clock_timestamp(),undo_version=$2 where id=$1",
    [batch.id, restoredVersion],
  );
  return {
    batchId: batch.id,
    undone: true,
    restoredVersion,
    replayed: false,
  };
}

export const agentBatches = [
  get(
    "/documents/:copy/agent-batches",
    "documentAgentBatches",
    async ({ db, user, params: p }) => {
      const l = await library(db, user, p.copy!);
      return listBatches(db, user, { kind: "library", id: l.id });
    },
  ),
  get(
    "/assignments/:id/agent-batches",
    "assignmentAgentBatches",
    async ({ db, user, params: p }) => {
      const { a } = await owned(db, user, p.id!);
      return listBatches(db, user, { kind: "assignment", id: a.id });
    },
  ),
  post(
    "/agent-batches/:batch/undo",
    "undoAgentBatch",
    empty,
    async ({ db, user, params: p }: Context) => {
      return undoAgentBatch(db, user, p.batch!);
    },
  ),
];
