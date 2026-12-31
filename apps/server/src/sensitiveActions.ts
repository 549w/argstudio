import { isDeepStrictEqual as same } from "node:util";
import {
  type Db,
  type Doc,
  Failure,
  canonical,
  current,
  digest,
  requireThat,
  uid,
  valid,
} from "./db.ts";
import { OutsideTransaction } from "./http.ts";
import { missingScopes, requireGrant, SENSITIVE_SCOPES } from "./oauth.ts";
import { checkNotation, library, revision } from "./documents.ts";
import { itemAccess } from "./access.ts";
import { distribute, taskOwner } from "./invitations.ts";
import {
  ensureRemovableParticipant,
  publishTask,
  removeParticipant,
  resolve,
} from "./tasks.ts";
import {
  configurePolicy,
  currentLessonAnswer,
  gradeSubmission,
  releaseLessonFeedback,
  replaceLessonAnswer,
} from "./teaching.ts";
import { decideCase, decisionInput, prepareDecision } from "./review.ts";
import { publishable } from "./validation.ts";
import type { TeachingPolicy } from "@arg/domain";

export type AgentAuthContext = {
  actor: string;
  client: string;
  grant: string;
  clientName: string;
};

export type ConfirmationSummary = {
  app: string;
  heading: string;
  lines: string[];
};

type Payload = Record<string, unknown>;

export type SensitiveOutcome =
  | {
      status: "applied";
      result: Record<string, unknown>;
      replayed: boolean;
      confirmationId: string;
    }
  | {
      status: "confirmation_required";
      confirmationId: string;
      summary: ConfirmationSummary;
      expiresAt: string;
    }
  | { status: "denied"; confirmationId: string };

function docTitle(doc: Doc) {
  const value = doc.metadata.title;
  return typeof value === "string" && value.trim()
    ? value.trim()
    : "未命名文书";
}

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function feedbackLabel(value: string) {
  return value === "live"
    ? "实时反馈"
    : value === "manual"
      ? "教师手动发布反馈"
      : "提交后立即反馈";
}

async function personDisplays(db: Db, actors: string[]) {
  const rows = (
    await db.query<{ id: string; display: string }>(
      "select id,display from people where id=any($1::text[]) for share",
      [[...new Set(actors)]],
    )
  ).rows;
  const found = new Map(rows.map((row) => [row.id, row.display]));
  for (const actor of actors) valid(found.has(actor), "targets.actor");
  return found;
}

type Builder<P extends Payload> = (
  db: Db,
  actor: string,
  payload: P,
) => Promise<{
  action: string;
  target: string;
  contentDigest: string;
  summary: Omit<ConfirmationSummary, "app">;
}>;

type Executor<P extends Payload> = (
  db: Db,
  actor: string,
  payload: P,
) => Promise<Record<string, unknown>>;

function createTaskBody(payload: Payload) {
  const type = payload.type as "research" | "teaching";
  const materials = payload.materials as { library: string; version: string }[];
  return {
    title: payload.title as string,
    workflow: type === "research" ? Boolean(payload.workflow) : false,
    ...(payload.deadline ? { deadline: payload.deadline as string } : {}),
    ...(type === "teaching"
      ? {
          teaching: {
            feedback: payload.feedback as "live" | "submitted" | "manual",
            record: Boolean(payload.record),
          },
        }
      : {}),
    materials: materials.map((item) => ({
      from: { library: item.library, version: item.version },
    })),
  };
}

const createTaskBuilder: Builder<Payload> = async (db, actor, payload) => {
  const type = payload.type as "research" | "teaching";
  const deadline = payload.deadline as string | null;
  if (deadline) valid(Date.parse(deadline) > Date.now(), "deadline");
  const materials = payload.materials as {
    library: string;
    version: string;
  }[];
  const resolved: { library: string; version: string; title: string }[] = [];
  let notation: Doc["notation"] | undefined;
  for (const material of materials) {
    const l = await library(db, actor, material.library, true);
    const doc = await revision(db, l.id, material.version);
    await checkNotation(db, doc.notation);
    if (notation && !same(notation, doc.notation)) valid(false, "notation");
    notation = doc.notation;
    if (type === "teaching") {
      valid(doc.annotations.length > 0, "materials");
      publishable(doc);
    }
    resolved.push({
      library: l.id,
      version: material.version,
      title: docTitle(doc),
    });
  }
  const body = createTaskBody(payload);
  const contentDigest = digest(
    JSON.stringify(
      canonical({
        action: "create_task",
        body,
        materials: resolved,
      }),
    ),
  );
  const lines = [
    `任务类型：${type === "teaching" ? "教学" : "科研"}${payload.workflow ? "（启用工作流）" : ""}`,
    `任务名称：${payload.title as string}`,
    `文书：${resolved.map((item) => `《${item.title}》`).join("、")}（固定所选版本）`,
  ];
  if (deadline) lines.push(`截止时间：${formatTime(deadline)}`);
  if (type === "teaching") {
    lines.push(
      `反馈时机：${feedbackLabel(payload.feedback as string)}`,
      `过程记录：${payload.record ? "开启" : "关闭"}`,
    );
  }
  lines.push("确认后才会创建任务；本操作不会自动发送邀请。");
  return {
    action: "create_task",
    target: "new-task",
    contentDigest,
    summary: { heading: `创建任务《${payload.title as string}》`, lines },
  };
};

const createTaskExecutor: Executor<Payload> = async (db, actor, payload) =>
  (await publishTask(
    db,
    actor,
    createTaskBody(payload) as Parameters<typeof publishTask>[2],
  )) as Record<string, unknown>;

const targetedBuilder: Builder<Payload> = async (db, actor, payload) => {
  const deadline = payload.deadline as string | null;
  if (deadline) valid(Date.parse(deadline) > Date.now(), "deadline");
  const material = payload.material as { library: string; version: string };
  const l = await library(db, actor, material.library, true);
  const doc = await revision(db, l.id, material.version);
  await checkNotation(db, doc.notation);
  valid(doc.annotations.length > 0, "material");
  publishable(doc);
  const learners = payload.learners as string[];
  const displays = await personDisplays(db, learners);
  const title = docTitle(doc);
  const body = {
    title: payload.title as string,
    workflow: false,
    teaching: {
      feedback: payload.feedback as "live" | "submitted" | "manual",
      record: Boolean(payload.record),
    },
    ...(deadline ? { deadline } : {}),
    materials: [{ from: { library: l.id, version: material.version } }],
  };
  const contentDigest = digest(
    JSON.stringify(
      canonical({
        action: "create_targeted_exercise",
        body,
        material: { ...material, title },
        targets: learners.map((learner) => ({
          actor: learner,
          display: displays.get(learner)!,
        })),
      }),
    ),
  );
  const lines = [
    "任务类型：教学",
    `任务名称：${payload.title as string}`,
    `反馈时机：${feedbackLabel(payload.feedback as string)}`,
    `过程记录：${payload.record ? "开启" : "关闭"}`,
    `文书：《${title}》（固定所选版本）`,
    `邀请学生：${learners.map((learner) => displays.get(learner)).join("、")}`,
  ];
  if (deadline) lines.push(`截止时间：${formatTime(deadline)}`);
  lines.push(
    "确认后才会创建教学任务并向上述学生发送邀请；拒绝或过期不会创建任务。",
  );
  return {
    action: "create_targeted_exercise",
    target: "new-targeted-exercise",
    contentDigest,
    summary: {
      heading: `创建教学任务并向 ${learners.length} 位学生发送邀请`,
      lines,
    },
  };
};

const targetedExecutor: Executor<Payload> = async (db, actor, payload) => {
  const deadline = payload.deadline as string | null;
  const material = payload.material as { library: string; version: string };
  const body = {
    title: payload.title as string,
    workflow: false,
    teaching: {
      feedback: payload.feedback as "live" | "submitted" | "manual",
      record: Boolean(payload.record),
    },
    ...(deadline ? { deadline } : {}),
    materials: [
      { from: { library: material.library, version: material.version } },
    ],
  };
  const created = (await publishTask(
    db,
    actor,
    body as Parameters<typeof publishTask>[2],
  )) as { id: string; items: string[] };
  const targets = (payload.learners as string[]).map((learner) => ({
    actor: learner,
    duty: "annotator" as const,
    restricted: false,
  }));
  const invitations = await distribute(
    db,
    created.id,
    actor,
    created.items,
    targets,
  );
  return { taskId: created.id, items: created.items, invitations };
};

const lessonAnswerBuilder: Builder<Payload> = async (db, actor, payload) => {
  const item = payload.item as string;
  const itemRow = (
    await db.query<{ id: string; task: string; question: Doc }>(
      "select id,task,question from cases where id=$1",
      [item],
    )
  ).rows[0];
  requireThat(itemRow, 404, "NOT_FOUND");
  const currentAnswer = await currentLessonAnswer(db, actor, item);
  current(currentAnswer.answerRef === payload.expectedAnswerRef);
  const source = payload.answer as { library: string; version: string };
  const next = await resolve(db, actor, source);
  valid(next.annotations.length > 0, "answer.annotations");
  const contentDigest = digest(
    JSON.stringify(
      canonical({
        action: "replace_lesson_answer",
        item,
        expected: payload.expectedAnswerRef,
        library: source.library,
        version: source.version,
        title: docTitle(next),
      }),
    ),
  );
  return {
    action: "replace_lesson_answer",
    target: item,
    contentDigest,
    summary: {
      heading: "更换教学参考答案",
      lines: [
        `练习：${docTitle(itemRow.question)}`,
        `新的参考答案：${docTitle(next)}`,
        "更换后该练习的手动反馈发布状态会重置为未发布。",
        "已有评价不会自动重批，需要时请另行重新批改。",
        "需由有权教师在 ARG 中确认后才会生效。",
      ],
    },
  };
};

const lessonAnswerExecutor: Executor<Payload> = async (db, actor, payload) =>
  replaceLessonAnswer(
    db,
    actor,
    payload.item as string,
    payload.expectedAnswerRef as string,
    payload.answer as { library: string; version: string },
  ) as Promise<Record<string, unknown>>;

const participantBuilder: Builder<Payload> = async (db, actor, payload) => {
  const task = (await taskOwner(db, payload.task as string, actor)) as {
    id: string;
    title: string;
    owner_id: string;
  };
  const member = payload.actor as string;
  await ensureRemovableParticipant(db, task, actor, member);
  const display =
    (
      await db.query<{ display: string }>(
        "select display from people where id=$1",
        [member],
      )
    ).rows[0]?.display ?? "成员";
  const contentDigest = digest(
    JSON.stringify(
      canonical({ action: "remove_participant", task: task.id, actor: member }),
    ),
  );
  return {
    action: "remove_participant",
    target: task.id,
    contentDigest,
    summary: {
      heading: "从任务中移除成员",
      lines: [
        `任务：${task.title}`,
        `成员：${display}`,
        "移除后该成员失去任务访问、未接受邀请与未完成分派；历史提交、裁定与版本保留。",
        "需由有权管理者在 ARG 中确认后才会执行。",
      ],
    },
  };
};

const participantExecutor: Executor<Payload> = async (db, actor, payload) =>
  removeParticipant(
    db,
    actor,
    payload.task as string,
    payload.actor as string,
  ) as Promise<Record<string, unknown>>;

const inviteBuilder: Builder<Payload> = async (db, actor, payload) => {
  const task = (await taskOwner(db, payload.task as string, actor)) as {
    id: string;
    title: string;
    teaching: boolean;
  };
  const items = (
    await db.query<{ id: string; title: string }>(
      "select c.id,coalesce(c.question->'metadata'->>'title','未命名文书') title from cases c where c.task=$1 order by c.id",
      [task.id],
    )
  ).rows;
  const itemMap = new Map(items.map((item) => [item.id, item.title]));
  const requestedItems = payload.items as string[];
  for (const key of requestedItems) valid(itemMap.has(key), "items");
  const scope = requestedItems.length
    ? [...new Set(requestedItems)].sort().map((key) => ({
        id: key,
        title: itemMap.get(key)!,
      }))
    : items.map((item) => ({ id: item.id, title: item.title }));
  const targets = payload.targets as {
    actor: string;
    duty: "annotator" | "reviewer";
    restricted: boolean;
  }[];
  const expires = payload.expires as string | null;
  if (expires) valid(Date.parse(expires) > Date.now(), "expires");
  const displays = await personDisplays(
    db,
    targets.map((target) => target.actor),
  );
  for (const target of targets)
    valid(target.duty === "reviewer" || target.duty === "annotator", "targets");
  const withNames = targets.map((target) => ({
    ...target,
    display: displays.get(target.actor)!,
  }));
  const contentDigest = digest(
    JSON.stringify(
      canonical({
        action: "invite",
        task: { id: task.id, title: task.title },
        items: scope,
        targets: withNames,
        expires,
      }),
    ),
  );
  const roleLabels: Record<string, string> = {
    annotator: "标注者",

    reviewer: "裁定者",
  };
  const lines = [
    `任务：${task.title}`,
    `成员：${withNames.map((target) => target.display).join("、")}`,
    `范围：${requestedItems.length ? scope.map((item) => `《${item.title}》`).join("、") : "整个任务"}`,
    `职责：${[...new Set(withNames.map((target) => target.duty))].map((duty) => roleLabels[duty] ?? duty).join("、")}`,
  ];
  if (expires) lines.push(`有效期至：${formatTime(expires)}`);
  if (withNames.some((target) => target.restricted))
    lines.push("部分邀请仅限私密分享，不会改为公开转发。");
  lines.push("确认后才会发送邀请；对方接受后才会获得任务访问权限。");
  return {
    action: "invite",
    target: task.id,
    contentDigest,
    summary: {
      heading: `向 ${withNames.length} 位成员发送任务邀请`,
      lines,
    },
  };
};

const inviteExecutor: Executor<Payload> = async (db, actor, payload) => {
  const invitations = await distribute(
    db,
    payload.task as string,
    actor,
    payload.items as string[],
    payload.targets as Parameters<typeof distribute>[4],
    (payload.expires as string | null) ?? undefined,
  );
  return { invitations };
};

const deleteBuilder: Builder<Payload> = async (db, actor, payload) => {
  const l = await library(db, actor, payload.documentId as string, true);
  const doc = await revision(db, l.id, l.head);
  const title = docTitle(doc);
  const contentDigest = digest(
    JSON.stringify(
      canonical({
        action: "delete",
        documentId: l.id,
        title,
        head: l.head,
        annotations: doc.annotations.length,
        relations: doc.relations.length,
      }),
    ),
  );
  return {
    action: "delete",
    target: l.id,
    contentDigest,
    summary: {
      heading: `删除文书《${title}》`,
      lines: [
        `命题 ${doc.annotations.length} 个 · 关系 ${doc.relations.length} 个`,
        "删除后从我的文书移除，不影响任务提交、他人成果或历史修订。",
      ],
    },
  };
};

const deleteExecutor: Executor<Payload> = async (db, _actor, payload) => {
  const updated = await db.query(
    "update library set archived_at=clock_timestamp() where id=$1 and archived_at is null",
    [payload.documentId as string],
  );
  requireThat(updated.rowCount);
  return { ok: true, documentId: payload.documentId as string };
};

const releaseBuilder: Builder<Payload> = async (db, actor, payload) => {
  const item = await itemAccess(db, payload.item as string, actor, "teacher");
  const lesson = (
    await db.query<{
      answer_ref: string;
      policy: TeachingPolicy;
      released: boolean;
    }>("select answer_ref,policy,released from lessons where item=$1", [
      item.id,
    ])
  ).rows[0];
  requireThat(lesson, 404, "NOT_FOUND");
  valid(lesson.policy.feedback === "manual", "feedback");
  const title = docTitle(item.question);
  const contentDigest = digest(
    JSON.stringify(
      canonical({
        action: "release_feedback",
        item: item.id,
        taskTitle: item.title,
        documentTitle: title,
        answerRef: lesson.answer_ref,
        released: lesson.released,
      }),
    ),
  );
  return {
    action: "release_feedback",
    target: item.id,
    contentDigest,
    summary: {
      heading: `发布《${title}》的反馈`,
      lines: [
        `任务：${item.title}`,
        "发布后已提交的学生将可查看参考答案与完整比对，已展示内容无法收回。",
        "当前参考答案版本已固定，后续更换需要教师主动操作。",
      ],
    },
  };
};

const releaseExecutor: Executor<Payload> = async (db, actor, payload) => {
  const result = await releaseLessonFeedback(db, actor, payload.item as string);
  return { ...result, item: payload.item as string };
};

const configureBuilder: Builder<Payload> = async (db, actor, payload) => {
  const item = await itemAccess(db, payload.item as string, actor, "teacher");
  const lesson = (
    await db.query<{ policy: TeachingPolicy; released: boolean }>(
      "select policy,released from lessons where item=$1",
      [item.id],
    )
  ).rows[0];
  requireThat(lesson, 404, "NOT_FOUND");
  const title = docTitle(item.question);
  const next = {
    feedback: payload.feedback as TeachingPolicy["feedback"],
    record: Boolean(payload.record),
  };
  const contentDigest = digest(
    JSON.stringify(
      canonical({
        action: "configure_lesson",
        item: item.id,
        taskTitle: item.title,
        documentTitle: title,
        current: lesson.policy,
        released: lesson.released,
        next,
      }),
    ),
  );
  const lines = [
    `任务：${item.title}`,
    `文书：《${title}》`,
    `反馈时机：${feedbackLabel(lesson.policy.feedback)} → ${feedbackLabel(next.feedback)}`,
    `过程记录：${lesson.policy.record ? "开启" : "关闭"} → ${next.record ? "开启" : "关闭"}`,
    "更改设置不会自动重新批改已提交的作答。",
  ];
  if (lesson.released && lesson.policy.feedback !== next.feedback)
    lines.push("更改反馈时机后，需要按新的时机重新发布反馈。");
  return {
    action: "configure_lesson",
    target: item.id,
    contentDigest,
    summary: { heading: `调整《${title}》的教学设置`, lines },
  };
};

const configureExecutor: Executor<Payload> = async (db, actor, payload) => {
  const policy = await configurePolicy(db, actor, payload.item as string, {
    feedback: payload.feedback as TeachingPolicy["feedback"],
    record: Boolean(payload.record),
  });
  return { policy };
};

const gradeBuilder: Builder<Payload> = async (db, actor, payload) => {
  const item = await itemAccess(db, payload.item as string, actor, "teacher");
  const lesson = (
    await db.query<{ answer_ref: string; answer: Doc }>(
      "select answer_ref,answer from lessons where item=$1",
      [item.id],
    )
  ).rows[0];
  requireThat(lesson, 404, "NOT_FOUND");
  const submission = (
    await db.query<{
      id: string;
      copy: string;
      version: string;
      actor: string;
    }>(
      `select s.id,s.copy,s.version,a.actor from submissions s
       join assignments a on a.id=s.copy where s.id=$1 and a.item=$2`,
      [payload.submission as string, item.id],
    )
  ).rows[0];
  requireThat(submission, 404, "NOT_FOUND");
  const latest = (
    await db.query<{ id: string }>(
      "select id from grades where submission=$1 order by created desc limit 1",
      [submission.id],
    )
  ).rows[0];
  const review = (payload.review as string | null) ?? null;
  if (review) valid(latest);
  const title = docTitle(item.question);
  const contentDigest = digest(
    JSON.stringify(
      canonical({
        action: "grade_submission",
        item: item.id,
        taskTitle: item.title,
        documentTitle: title,
        answerRef: lesson.answer_ref,
        submission: submission.id,
        version: submission.version,
        latestGrade: latest?.id ?? null,
        review,
      }),
    ),
  );
  const lines = [
    `任务：${item.title}`,
    `文书：《${title}》`,
    review
      ? "为最新评价添加人工复核说明。"
      : "使用当前固定参考答案重新进行确定性批改。",
    "确认后将新增一条评价记录，历史评价保留。",
    "不会自动向学生发布反馈。",
  ];
  if (review) lines.push(`复核说明：${review}`);
  return {
    action: "grade_submission",
    target: submission.id,
    contentDigest,
    summary: {
      heading: review
        ? `为《${title}》的提交添加人工复核`
        : `重新批改《${title}》的提交`,
      lines,
    },
  };
};

const gradeExecutor: Executor<Payload> = async (db, actor, payload) => {
  return gradeSubmission(
    db,
    actor,
    payload.item as string,
    payload.submission as string,
    (payload.review as string | null) ?? undefined,
  );
};

async function decisionDisplays(db: Db, actors: string[]) {
  if (!actors.length) return new Map<string, string>();
  const rows = (
    await db.query<{ id: string; display: string }>(
      "select id,display from people where id=any($1::text[]) for share",
      [actors],
    )
  ).rows;
  return new Map(rows.map((row) => [row.id, row.display]));
}

function decisionPayload(payload: Payload) {
  return decisionInput.parse({
    epoch: payload.epoch,
    targets: payload.targets,
    expectedFinal: payload.expectedFinal ?? null,
    version: payload.version,
    reason: payload.reason,
  });
}

const decisionBuilder: Builder<Payload> = async (db, actor, payload) => {
  const input = decisionPayload(payload);
  const prepared = await prepareDecision(
    db,
    actor,
    payload.assignment as string,
    input,
  );
  const { item: c, assignment: a, rows, cut } = prepared;
  const title = docTitle(c.question);
  const displays = await decisionDisplays(
    db,
    rows.map((row) => row.actor),
  );
  const contentDigest = digest(
    JSON.stringify(
      canonical({
        action: "decide_case",
        assignment: a.id,
        epoch: input.epoch,
        targets: input.targets,
        expectedFinal: input.expectedFinal,
        version: input.version,
        reason: input.reason,
        item: {
          id: c.id,
          task: c.task,
          stage: c.stage,
          epoch: c.epoch,
          currentFinal: c.current_final,
        },
        submissions: rows
          .map((row) => ({
            id: row.id,
            actor: row.actor,
            version: row.body.versionId,
          }))
          .sort((left, right) => left.id.localeCompare(right.id)),
      }),
    ),
  );
  const stage = cut ? "确认命题划分" : "正式定稿";
  const lines = [
    `任务：${c.title}`,
    `文书：《${title}》`,
    `审核提交：${rows
      .map(
        (row) =>
          `${displays.get(row.actor) ?? row.actor}（${row.body.annotations.length} 项命题）`,
      )
      .join("、")}`,
    `裁定理由：${input.reason}`,
  ];
  if (cut)
    lines.push(
      "确认后进入结构化标注阶段：生成统一的命题划分版本，保留原提交历史并同步活跃成员副本。",
    );
  else
    lines.push(
      "确认后成为当前定稿并关闭本阶段提交；后续可在成果导出中获取当前定稿。",
    );
  lines.push(
    "需由有权裁定者本人在 ARG 中明确确认，智能体不能代为确认或跳过人工授权。",
  );
  return {
    action: "decide_case",
    target: a.id,
    contentDigest,
    summary: {
      heading: `${stage}《${title}》`,
      lines,
    },
  };
};

const decisionExecutor: Executor<Payload> = async (db, actor, payload) => {
  const input = decisionPayload(payload);
  return (await decideCase(
    db,
    actor,
    payload.assignment as string,
    input,
  )) as unknown as Record<string, unknown>;
};

type ActionDefinition = {
  normalize: (input: Payload) => Payload;
  builder: Builder<Payload>;
  executor: Executor<Payload>;
};

function normalizedTargets(input: unknown) {
  return (input as { actor: string; duty: string; restricted?: boolean }[]).map(
    (target) => ({
      actor: target.actor,
      duty: target.duty,
      restricted: Boolean(target.restricted),
    }),
  );
}

const actions: Record<string, ActionDefinition> = {
  create_task: {
    normalize: (input) => {
      const type = input.type as "research" | "teaching";
      return {
        title: input.title as string,
        type,
        workflow: type === "research" ? Boolean(input.workflow) : false,
        deadline: (input.deadline as string | undefined) ?? null,
        feedback: (input.feedback as string | undefined) ?? "submitted",
        record: input.record === undefined ? true : Boolean(input.record),
        materials: (
          input.materials as { library: string; version: string }[]
        ).map((item) => ({
          library: item.library,
          version: item.version,
        })),
      };
    },
    builder: createTaskBuilder,
    executor: createTaskExecutor,
  },
  create_targeted_exercise: {
    normalize: (input) => ({
      title: input.title as string,
      material: {
        library: (input.material as { library: string }).library,
        version: (input.material as { version: string }).version,
      },
      learners: [...new Set(input.learners as string[])].sort(),
      feedback: (input.feedback as string | undefined) ?? "submitted",
      record: input.record === undefined ? true : Boolean(input.record),
      deadline: (input.deadline as string | undefined) ?? null,
    }),
    builder: targetedBuilder,
    executor: targetedExecutor,
  },
  invite: {
    normalize: (input) => ({
      task: input.task as string,
      items: [...new Set((input.items as string[] | undefined) ?? [])].sort(),
      targets: normalizedTargets(input.targets ?? []),
      expires: (input.expires as string | undefined) ?? null,
    }),
    builder: inviteBuilder,
    executor: inviteExecutor,
  },
  delete: {
    normalize: (input) => ({ documentId: input.documentId as string }),
    builder: deleteBuilder,
    executor: deleteExecutor,
  },
  release_feedback: {
    normalize: (input) => ({ item: input.item as string }),
    builder: releaseBuilder,
    executor: releaseExecutor,
  },
  configure_lesson: {
    normalize: (input) => ({
      item: input.item as string,
      feedback: input.feedback as string,
      record: Boolean(input.record),
    }),
    builder: configureBuilder,
    executor: configureExecutor,
  },
  grade_submission: {
    normalize: (input) => ({
      item: input.item as string,
      submission: input.submission as string,
      review: (input.review as string | undefined) ?? null,
    }),
    builder: gradeBuilder,
    executor: gradeExecutor,
  },
  replace_lesson_answer: {
    normalize: (input) => ({
      item: input.item as string,
      expectedAnswerRef: (input.expectedAnswerRef ?? input.expected) as string,
      answer: input.answer as { library: string; version: string },
    }),
    builder: lessonAnswerBuilder,
    executor: lessonAnswerExecutor,
  },
  remove_participant: {
    normalize: (input) => ({
      task: input.task as string,
      actor: input.actor as string,
    }),
    builder: participantBuilder,
    executor: participantExecutor,
  },
  decide_case: {
    normalize: (input) => {
      const parsed = decisionInput.parse({
        epoch: input.epoch,
        targets: input.targets,
        expectedFinal: input.expectedFinal ?? null,
        version: input.version,
        reason: input.reason,
      });
      return {
        assignment: input.assignment as string,
        epoch: parsed.epoch,
        targets: [...new Set(parsed.targets)].sort(),
        expectedFinal: parsed.expectedFinal,
        version: parsed.version,
        reason: parsed.reason,
      };
    },
    builder: decisionBuilder,
    executor: decisionExecutor,
  },
};

function expiredConfirmation(
  user: string,
  id: string,
  failure: Failure,
): OutsideTransaction<null> {
  return new OutsideTransaction(
    user,
    async () => null,
    async (fresh) => {
      await fresh.query(
        "update agent_confirmations set status='expired' where id=$1 and actor=$2 and status='pending'",
        [id, user],
      );
      return failure;
    },
  );
}

export async function requestSensitiveAction(
  db: Db,
  ctx: Pick<AgentAuthContext, "actor" | "client" | "grant"> & {
    tokenScope?: string;
  },
  action: string,
  operationId: string,
  input: Payload,
): Promise<SensitiveOutcome> {
  const definition = actions[action];
  requireThat(definition, 400, "INVALID_REQUEST", ["unknown action"]);
  const grant = await requireGrant(db, ctx, SENSITIVE_SCOPES, {
    lock: "share",
    tokenScope: ctx.tokenScope,
  });
  const clientName = grant.clientName;
  const payload = definition.normalize(input);
  const requestHash = digest(JSON.stringify(canonical(payload)));
  const lockKey = `${ctx.actor}:${ctx.client}:${ctx.grant}:${operationId}`;
  await db.query("select pg_advisory_xact_lock(hashtextextended($1,1))", [
    lockKey,
  ]);
  await db.query(
    "update agent_confirmations set status='expired' where status='pending' and expires<=clock_timestamp()",
  );
  const existing = (
    await db.query<{
      id: string;
      action: string;
      target: string;
      content_digest: string;
      payload: Payload;
      summary: Omit<ConfirmationSummary, "app"> | ConfirmationSummary;
      status: string;
      expires: Date;
      created: Date;
      operation: string | null;
      result: Record<string, unknown> | null;
    }>(
      `select * from agent_confirmations
       where actor=$1 and client=$2 and grant_id=$3 and operation=$4
       order by created desc,id desc limit 1 for update`,
      [ctx.actor, ctx.client, ctx.grant, operationId],
    )
  ).rows[0];
  const now = Date.now();
  if (existing) {
    const existingHash = digest(JSON.stringify(canonical(existing.payload)));
    if (existingHash !== requestHash || existing.action !== action)
      throw new Failure(409, "OPERATION_CONFLICT");
    if (existing.status === "applied")
      return {
        status: "applied",
        result: existing.result ?? {},
        replayed: true,
        confirmationId: existing.id,
      };
    if (existing.status === "denied" && existing.expires.getTime() > now)
      return { status: "denied", confirmationId: existing.id };
  }
  const draft = await definition.builder(db, ctx.actor, payload);
  const summary: ConfirmationSummary = { app: clientName, ...draft.summary };
  if (
    existing &&
    existing.status === "pending" &&
    existing.expires.getTime() > now
  ) {
    if (existing.content_digest === draft.contentDigest)
      return {
        status: "confirmation_required",
        confirmationId: existing.id,
        summary: existing.summary as ConfirmationSummary,
        expiresAt: existing.expires.toISOString(),
      };
    await db.query(
      "update agent_confirmations set status='expired' where id=$1 and status='pending'",
      [existing.id],
    );
  }
  const expires = new Date(now + 10 * 60 * 1000);
  const key = uid();
  await db.query(
    `insert into agent_confirmations
       (id,actor,action,target,content_digest,payload,summary,summary_client,expires,operation,client,grant_id)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      key,
      ctx.actor,
      draft.action,
      draft.target,
      draft.contentDigest,
      payload,
      summary,
      clientName,
      expires,
      operationId,
      ctx.client,
      ctx.grant,
    ],
  );
  return {
    status: "confirmation_required",
    confirmationId: key,
    summary,
    expiresAt: expires.toISOString(),
  };
}

export async function decideConfirmation(
  db: Db,
  user: string,
  id: string,
  decision: "approve" | "deny",
) {
  await db.query(
    "update agent_confirmations set status='expired' where status='pending' and expires<=clock_timestamp()",
  );
  const preview = (
    await db.query<{
      status: string;
      client: string | null;
      grant_id: string | null;
    }>(
      "select status,client,grant_id from agent_confirmations where id=$1 and actor=$2",
      [id, user],
    )
  ).rows[0];
  requireThat(preview, 404, "NOT_FOUND");
  if (preview.status === "applied" || preview.status === "denied") {
    const replay = (
      await db.query<{
        id: string;
        status: string;
        result: Record<string, unknown> | null;
      }>(
        "select id,status,result from agent_confirmations where id=$1 and actor=$2",
        [id, user],
      )
    ).rows[0]!;
    return replay.status === "applied"
      ? {
          id: replay.id,
          status: "applied" as const,
          result: replay.result ?? {},
          replayed: true,
        }
      : { id: replay.id, status: "denied" as const, replayed: true };
  }
  if (preview.status !== "pending")
    return expiredConfirmation(
      user,
      id,
      new Failure(409, "VERSION_CONFLICT", ["confirmation expired"]),
    );
  if (!preview.client || !preview.grant_id)
    return expiredConfirmation(
      user,
      id,
      new Failure(403, "FORBIDDEN", ["authorization revoked"]),
    );
  // Lock the grant before the confirmation row so scope narrowing and
  // revocation can never interleave with an approval.
  const grant = (
    await db.query<{
      actor: string;
      client: string;
      scope: string;
      revoked_at: Date | null;
    }>(
      "select actor,client,scope,revoked_at from oauth_grants where id=$1 for update",
      [preview.grant_id],
    )
  ).rows[0];
  if (
    !grant ||
    grant.actor !== user ||
    grant.client !== preview.client ||
    grant.revoked_at ||
    missingScopes(grant.scope, SENSITIVE_SCOPES).length > 0
  )
    return expiredConfirmation(
      user,
      id,
      new Failure(403, "FORBIDDEN", ["authorization revoked"]),
    );
  const row = (
    await db.query<{
      id: string;
      actor: string;
      action: string;
      target: string;
      content_digest: string;
      payload: Payload;
      summary: ConfirmationSummary;
      status: string;
      expires: Date;
      client: string | null;
      grant_id: string | null;
      result: Record<string, unknown> | null;
    }>(
      "select * from agent_confirmations where id=$1 and actor=$2 for update",
      [id, user],
    )
  ).rows[0];
  requireThat(row, 404, "NOT_FOUND");
  if (row.status === "applied")
    return {
      id: row.id,
      status: "applied" as const,
      result: row.result ?? {},
      replayed: true,
    };
  if (row.status === "denied")
    return { id: row.id, status: "denied" as const, replayed: true };
  if (row.status !== "pending" || row.expires.getTime() <= Date.now())
    return expiredConfirmation(
      user,
      id,
      new Failure(409, "VERSION_CONFLICT", ["confirmation expired"]),
    );
  if (decision === "deny") {
    await db.query(
      "update agent_confirmations set status='denied',decided=clock_timestamp() where id=$1",
      [row.id],
    );
    return { id: row.id, status: "denied" as const, replayed: false };
  }
  const definition = actions[row.action];
  if (!definition)
    throw new Failure(409, "VERSION_CONFLICT", [
      "unsupported confirmation action",
    ]);
  const payload = definition.normalize(
    row.action === "invite" && !("task" in row.payload)
      ? { ...row.payload, task: row.target }
      : row.payload,
  );
  const draft = await definition.builder(db, user, payload);
  if (
    draft.action !== row.action ||
    draft.target !== row.target ||
    draft.contentDigest !== row.content_digest
  )
    throw new Failure(409, "VERSION_CONFLICT", [
      "confirmation content changed",
    ]);
  const result = await definition.executor(db, user, payload);
  await db.query(
    "update agent_confirmations set status='applied',decided=clock_timestamp(),result=$2 where id=$1",
    [row.id, result],
  );
  return {
    id: row.id,
    status: "applied" as const,
    result,
    replayed: false,
  };
}

export async function confirmationStatus(
  db: Db,
  ctx: Pick<AgentAuthContext, "actor" | "client" | "grant">,
  operationId: string,
) {
  await db.query(
    "update agent_confirmations set status='expired' where status='pending' and expires<=clock_timestamp()",
  );
  const row = (
    await db.query<{
      id: string;
      action: string;
      status: string;
      summary: ConfirmationSummary;
      expires: Date;
      result: Record<string, unknown> | null;
    }>(
      `select id,action,status,summary,expires,result from agent_confirmations
       where actor=$1 and client=$2 and grant_id=$3 and operation=$4
       order by created desc,id desc limit 1`,
      [ctx.actor, ctx.client, ctx.grant, operationId],
    )
  ).rows[0];
  if (!row) return { status: "none" as const };
  return {
    status: row.status,
    confirmationId: row.id,
    action: row.action,
    summary: row.summary,
    expiresAt: row.expires.toISOString(),
    ...(row.status === "applied" ? { result: row.result ?? {} } : {}),
  };
}
