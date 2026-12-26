import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, test } from "vitest";
import { createApp } from "../apps/server/src/app.ts";
import type { Doc } from "../apps/server/src/db.ts";
import { fixture } from "../scripts/server-fixture.mts";
import sample from "../packages/contracts/examples/labor.json";

const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");
const labor = sample as unknown as Doc;
let seq = 0;
const nextOp = (label: string) => `${label}-${++seq}`;

async function setup() {
  const schema = "arg_review_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ options: "-c search_path=" + schema });
  if (
    process.env.PGDATABASE !== "arg_test" ||
    (await pool.query("select current_database() db")).rows[0].db !== "arg_test"
  )
    throw Error("arg_test only");
  await pool.query("create schema " + schema);
  const app = await createApp(pool);
  await fixture(pool);
  await app.listen(0, "127.0.0.1");
  const url = await app.getUrl();
  const call = async (
    path: string,
    user = "teacher",
    body?: unknown,
    status: number | number[] = 200,
  ) => {
    const res = await fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: "Bearer " + user,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (Array.isArray(status)) {
      expect(status, path + " " + JSON.stringify(data).slice(0, 200)).toContain(
        res.status,
      );
      return data;
    }
    expect(res.status, path + " " + JSON.stringify(data).slice(0, 200)).toBe(
      status,
    );
    return data;
  };
  return {
    pool,
    url,
    call,
    close: async () => {
      await app.close();
      await pool.query("drop schema " + schema + " cascade");
      await pool.end();
    },
  };
}

type Call = Awaited<ReturnType<typeof setup>>["call"];

async function makeTask(
  call: Call,
  options: {
    actors: string[];
    workflow?: boolean;
    teaching?: { feedback: "manual" } | null;
    title?: string;
    duty?: "annotator" | "student";
  },
) {
  const task = await call("/tasks", "teacher", {
    title: options.title ?? "裁定反例任务",
    workflow: options.workflow ?? false,
    ...(options.teaching ? { teaching: options.teaching } : {}),
    materials: [{ from: { document: sample } }],
  });
  const duty = options.duty ?? (options.teaching ? "student" : "annotator");
  const invite = await call(`/tasks/${task.id}/invitations`, "teacher", {
    items: task.items,
    targets: options.actors.map((actor) => ({ actor, duty })),
  });
  const copies = new Map<string, string>();
  for (const row of invite) {
    const accepted = await call(`/invitations/${row.id}/accept`, row.actor, {});
    copies.set(row.actor, accepted.assignments[0].id);
  }
  return { taskId: task.id as string, item: task.items[0] as string, copies };
}

async function addReviewer(
  call: Call,
  taskId: string,
  item: string,
  actor = "reviewer",
) {
  const invite = await call(`/tasks/${taskId}/invitations`, "teacher", {
    items: [item],
    targets: [{ actor, duty: "reviewer" }],
  });
  const accepted = await call(`/invitations/${invite[0].id}/accept`, actor, {});
  return accepted.assignments[0].id as string;
}

async function opened(call: Call, actor: string, copy: string) {
  const workspace = await call(`/assignments/${copy}`, actor);
  return workspace as {
    assignment: { epoch: number; head: string; versionId: string };
    document: Doc;
  };
}

async function submitDoc(
  call: Call,
  actor: string,
  copy: string,
  document: Doc,
  submit = true,
) {
  const saved = await call(`/assignments/${copy}/versions`, actor, {
    operationId: nextOp("save"),
    document,
  });
  if (!submit) return { saved, receipt: null };
  const receipt = await call(`/assignments/${copy}/submissions`, actor, {
    operationId: nextOp("submit"),
    versionId: saved.document.versionId,
  });
  return { saved, receipt };
}

function withSample(
  base: Doc,
  options: {
    annotations?: Doc["annotations"];
    relations?: Doc["relations"];
    layout?: Doc["layout"];
  } = {},
): Doc {
  const annotations = options.annotations ?? labor.annotations;
  const relations = options.relations ?? labor.relations;
  const ids = new Set([...annotations, ...relations].map((item) => item.id));
  const layout =
    options.layout ??
    Object.fromEntries(
      Object.entries(labor.layout).filter(([key]) => ids.has(key)),
    );
  return {
    ...base,
    annotations,
    relations,
    layout,
  };
}

function remapIds(base: Doc, prefix: string): Doc {
  const ids = new Map<string, string>();
  for (const item of [...labor.annotations, ...labor.relations])
    ids.set(item.id, prefix + item.id);
  const remap = (id: string | null) =>
    id === null ? null : (ids.get(id) ?? id);
  return withSample(base, {
    annotations: labor.annotations.map((item) => ({
      ...item,
      id: ids.get(item.id)!,
    })),
    relations: labor.relations.map((item) => ({
      ...item,
      id: ids.get(item.id)!,
      args: item.args.map(remap),
    })),
    layout: Object.fromEntries(
      Object.entries(labor.layout).map(([key, position]) => [
        ids.get(key) ?? key,
        [position[0] + 13, position[1] + 7],
      ]),
    ),
  });
}

async function closeCase(call: Call, item: string, epoch: number) {
  return call(`/items/${item}/schedule`, "teacher", {
    epoch,
    action: "close",
  });
}

async function decideAsReviewer(
  call: Call,
  reviewerCopy: string,
  targets: string[],
  documentFor: (base: Doc) => Doc,
  reason = "人工核对",
  expected?: { epoch?: number; expectedFinal?: string | null },
) {
  const comparison = await call(
    `/assignments/${reviewerCopy}/comparison`,
    "reviewer",
  );
  const current = await opened(call, "reviewer", reviewerCopy);
  const doc = documentFor(current.document);
  const saved = await call(
    `/assignments/${reviewerCopy}/versions`,
    "reviewer",
    {
      operationId: nextOp("reviewer-draft"),
      document: doc,
    },
  );
  return call(`/assignments/${reviewerCopy}/decisions`, "reviewer", {
    epoch: expected?.epoch ?? comparison.epoch,
    targets,
    expectedFinal:
      expected?.expectedFinal !== undefined
        ? expected.expectedFinal
        : comparison.current,
    version: saved.document.versionId,
    reason,
  });
}

async function submitSample(
  call: Call,
  actor: string,
  copy: string,
  variant?: (base: Doc) => Doc,
) {
  const current = await opened(call, actor, copy);
  const doc = variant
    ? variant(current.document)
    : withSample(current.document);
  const { receipt } = await submitDoc(call, actor, copy, doc);
  return {
    submission: receipt.id as string,
    version: receipt.versionId as string,
    doc,
  };
}

pg(
  "PostgreSQL review effective submissions, manual single-submission confirmation and stale/revoked guards",
  async () => {
    const server = await setup();
    try {
      const { call, pool } = server;

      // 1. Two identical active submissions auto-finalize once.
      const auto = await makeTask(call, {
        actors: ["demo-student", "other"],
        title: "两人一致",
      });
      const autoSubs = [];
      for (const actor of ["demo-student", "other"]) {
        autoSubs.push(await submitSample(call, actor, auto.copies.get(actor)!));
      }
      await closeCase(call, auto.item, 0);
      const autoDecision = (
        await pool.query("select * from decisions where item=$1", [auto.item])
      ).rows;
      expect(autoDecision).toHaveLength(1);
      expect(autoDecision[0]).toMatchObject({
        method: "automatic",
        reviewer: "system",
      });
      expect(autoDecision[0].reason).toContain("完全一致 · 自动入库");
      expect(new Set(autoDecision[0].reviewed)).toEqual(
        new Set(autoSubs.map((row) => row.submission)),
      );
      expect(autoDecision[0].result.annotations).toHaveLength(
        labor.annotations.length,
      );

      // 2. One person submitting repeatedly cannot impersonate multiple annotators
      // and a single effective submission can be manually confirmed.
      const single = await makeTask(call, {
        actors: ["demo-student"],
        title: "同一人重复提交",
      });
      const copy = single.copies.get("demo-student")!;
      const first = await submitSample(call, "demo-student", copy, (base) =>
        withSample(base, {
          annotations: labor.annotations.slice(0, 3),
          relations: [],
        }),
      );
      const second = await submitSample(call, "demo-student", copy);
      await closeCase(call, single.item, 0);
      expect(
        (
          await pool.query(
            "select count(*)::int n from decisions where item=$1",
            [single.item],
          )
        ).rows[0].n,
      ).toBe(0);
      const reviewerCopy = await addReviewer(call, single.taskId, single.item);
      const comparison = await call(
        `/assignments/${reviewerCopy}/comparison`,
        "reviewer",
      );
      expect(comparison.rows).toHaveLength(1);
      expect(comparison.rows[0].id).toBe(second.submission);
      expect(comparison.rows[0].id).not.toBe(first.submission);
      // Stale targets and stale epoch are rejected without finalizing.
      await call(
        `/assignments/${reviewerCopy}/decisions`,
        "reviewer",
        {
          epoch: comparison.epoch,
          targets: [first.submission],
          expectedFinal: null,
          version: second.version,
          reason: "old",
        },
        409,
      );
      const manual = await decideAsReviewer(
        call,
        reviewerCopy,
        [second.submission],
        (base) => withSample(base),
        "人工核对单份提交",
      );
      const manualRow = (
        await pool.query("select * from decisions where id=$1", [manual.id])
      ).rows[0];
      expect(manualRow).toMatchObject({
        method: "manual",
        reviewer: "reviewer",
        stage: "annotation",
        reason: "人工核对单份提交",
      });
      expect(manualRow.epoch).toBe(comparison.epoch);
      expect(manualRow.reviewed).toEqual([second.submission]);
      expect(manual.result.annotations).toHaveLength(labor.annotations.length);

      // 3. Three submissions with two identical still require manual confirmation.
      const three = await makeTask(call, {
        actors: ["demo-student", "other", "unrelated"],
        title: "三人两同一异",
      });
      const threeTargets: string[] = [];
      for (const actor of ["demo-student", "other", "unrelated"]) {
        const result = await submitSample(
          call,
          actor,
          three.copies.get(actor)!,
          actor === "unrelated"
            ? (base) =>
                withSample(base, {
                  annotations: labor.annotations.map((item, index) =>
                    index === 0
                      ? { ...item, label: item.label === "SF" ? "GF" : "SF" }
                      : item,
                  ),
                  relations: labor.relations,
                })
            : undefined,
        );
        threeTargets.push(result.submission);
      }
      await closeCase(call, three.item, 0);
      expect(
        (
          await pool.query(
            "select count(*)::int n from decisions where item=$1",
            [three.item],
          )
        ).rows[0].n,
      ).toBe(0);
      const threeReviewer = await addReviewer(call, three.taskId, three.item);
      const threeComparison = await call(
        `/assignments/${threeReviewer}/comparison`,
        "reviewer",
      );
      expect(threeComparison.rows).toHaveLength(3);
      const threeDecision = await decideAsReviewer(
        call,
        threeReviewer,
        threeTargets,
        (base) => withSample(base),
      );
      expect(
        (
          await pool.query("select * from decisions where id=$1", [
            threeDecision.id,
          ])
        ).rows[0].reviewed,
      ).toHaveLength(3);

      // 4. Revoking one of two submissions excludes it and blocks auto finalization.
      const revokedOne = await makeTask(call, {
        actors: ["demo-student", "other"],
        title: "撤销一人",
      });
      const kept = await submitSample(
        call,
        "demo-student",
        revokedOne.copies.get("demo-student")!,
      );
      const revoked = await submitSample(
        call,
        "other",
        revokedOne.copies.get("other")!,
      );
      await call(`/items/${revokedOne.item}/revoke`, "teacher", {
        actor: "other",
      });
      await closeCase(call, revokedOne.item, 0);
      expect(
        (
          await pool.query(
            "select count(*)::int n from decisions where item=$1",
            [revokedOne.item],
          )
        ).rows[0].n,
      ).toBe(0);
      // Revoked submission remains in history but cannot be read as current evidence.
      expect(
        (await call("/assignments", "other")).filter(
          (row: { taskId: string }) => row.taskId === revokedOne.taskId,
        ),
      ).toEqual([]);
      expect(
        (
          await pool.query(
            "select count(*)::int n from submissions where id=$1",
            [revoked.submission],
          )
        ).rows[0].n,
      ).toBe(1);
      const revokedReviewer = await addReviewer(
        call,
        revokedOne.taskId,
        revokedOne.item,
      );
      await call(
        `/assignments/${revokedReviewer}/review-sources/${revoked.submission}`,
        "reviewer",
        undefined,
        404,
      );
      const revokedComparison = await call(
        `/assignments/${revokedReviewer}/comparison`,
        "reviewer",
      );
      expect(revokedComparison.rows).toHaveLength(1);
      expect(revokedComparison.rows[0].id).toBe(kept.submission);
      const revokedDecision = await decideAsReviewer(
        call,
        revokedReviewer,
        [revoked.submission],
        (base) => withSample(base),
      ).catch((error) => error);
      // The first attempt used a target missing from the effective set.
      expect(revokedDecision).toBeInstanceOf(Error);
      const keptDecision = await decideAsReviewer(
        call,
        revokedReviewer,
        [kept.submission],
        (base) => withSample(base),
      );
      expect(
        (
          await pool.query("select reviewed from decisions where id=$1", [
            keptDecision.id,
          ])
        ).rows[0].reviewed,
      ).toEqual([kept.submission]);

      // 5. Revoking the odd differing submission allows the remaining pair to auto-finalize.
      const revokedDiffer = await makeTask(call, {
        actors: ["demo-student", "other", "unrelated"],
        title: "撤销差异者",
      });
      const differTargets = new Map<string, string>();
      for (const actor of ["demo-student", "other", "unrelated"]) {
        const result = await submitSample(
          call,
          actor,
          revokedDiffer.copies.get(actor)!,
          actor === "unrelated"
            ? (base) =>
                withSample(base, {
                  annotations: labor.annotations.slice(1),
                  relations: [],
                })
            : undefined,
        );
        differTargets.set(actor, result.submission);
      }
      await call(`/items/${revokedDiffer.item}/revoke`, "teacher", {
        actor: "unrelated",
      });
      await closeCase(call, revokedDiffer.item, 0);
      const differDecision = (
        await pool.query("select * from decisions where item=$1", [
          revokedDiffer.item,
        ])
      ).rows;
      expect(differDecision).toHaveLength(1);
      expect(differDecision[0].method).toBe("automatic");
      expect(new Set(differDecision[0].reviewed)).toEqual(
        new Set([
          differTargets.get("demo-student")!,
          differTargets.get("other")!,
        ]),
      );
      expect(differDecision[0].reviewed).not.toContain(
        differTargets.get("unrelated"),
      );

      // 6. Revoking and re-inviting creates a fresh assignment; only the new submission counts.
      const reinvite = await makeTask(call, {
        actors: ["demo-student", "other"],
        title: "撤销后重新分派",
      });
      await submitSample(
        call,
        "demo-student",
        reinvite.copies.get("demo-student")!,
        (base) =>
          withSample(base, {
            annotations: labor.annotations.slice(0, 2),
            relations: [],
          }),
      );
      const otherSubmission = await submitSample(
        call,
        "other",
        reinvite.copies.get("other")!,
      );
      await call(`/items/${reinvite.item}/revoke`, "teacher", {
        actor: "demo-student",
      });
      const reinviteAgain = await call(
        `/tasks/${reinvite.taskId}/invitations`,
        "teacher",
        {
          items: [reinvite.item],
          targets: [{ actor: "demo-student", duty: "annotator" }],
        },
      );
      const acceptedAgain = await call(
        `/invitations/${reinviteAgain[0].id}/accept`,
        "demo-student",
        {},
      );
      const freshCopy = acceptedAgain.assignments[0].id as string;
      expect(freshCopy).not.toBe(reinvite.copies.get("demo-student"));
      const freshSubmission = await submitSample(
        call,
        "demo-student",
        freshCopy,
      );
      await closeCase(call, reinvite.item, 0);
      const reinviteDecision = (
        await pool.query("select * from decisions where item=$1", [
          reinvite.item,
        ])
      ).rows;
      expect(reinviteDecision).toHaveLength(1);
      expect(reinviteDecision[0].method).toBe("automatic");
      expect(new Set(reinviteDecision[0].reviewed)).toEqual(
        new Set([otherSubmission.submission, freshSubmission.submission]),
      );

      // 7. Revoking every assignment leaves no effective submission and blocks finalization.
      const allRevoked = await makeTask(call, {
        actors: ["demo-student"],
        title: "全部撤销",
      });
      const oldSubmission = await submitSample(
        call,
        "demo-student",
        allRevoked.copies.get("demo-student")!,
      );
      await call(`/items/${allRevoked.item}/revoke`, "teacher", {
        actor: "demo-student",
      });
      await closeCase(call, allRevoked.item, 0);
      const allRevokedReviewer = await addReviewer(
        call,
        allRevoked.taskId,
        allRevoked.item,
      );
      const emptyComparison = await call(
        `/assignments/${allRevokedReviewer}/comparison`,
        "reviewer",
      );
      expect(emptyComparison.rows).toEqual([]);
      await call(
        `/assignments/${allRevokedReviewer}/decisions`,
        "reviewer",
        {
          epoch: emptyComparison.epoch,
          targets: [oldSubmission.submission],
          expectedFinal: null,
          version: oldSubmission.version,
          reason: "无有效提交",
        },
        409,
      );

      // 8. Historical decisions keep their references after revocation; repeated
      // close and stale epoch retries stay idempotent.
      const history = await makeTask(call, {
        actors: ["demo-student", "other"],
        title: "历史引用",
      });
      const historyA = await submitSample(
        call,
        "demo-student",
        history.copies.get("demo-student")!,
      );
      const historyB = await submitSample(
        call,
        "other",
        history.copies.get("other")!,
      );
      await closeCase(call, history.item, 0);
      const autoHistory = (
        await pool.query("select * from decisions where item=$1", [
          history.item,
        ])
      ).rows[0];
      await call(`/items/${history.item}/revoke`, "teacher", {
        actor: "demo-student",
      });
      const historyReviewer = await addReviewer(
        call,
        history.taskId,
        history.item,
      );
      const historyComparison = await call(
        `/assignments/${historyReviewer}/comparison`,
        "reviewer",
      );
      expect(historyComparison.decisions).toHaveLength(1);
      expect(historyComparison.decisions[0].id).toBe(autoHistory.id);
      await call(
        `/assignments/${historyReviewer}/review-sources/${historyA.submission}`,
        "reviewer",
      );
      await call(
        `/assignments/${historyReviewer}/review-sources/${historyB.submission}`,
        "reviewer",
      );
      // Re-close/reopen races keep one decision for the same epoch.
      const repeat = await makeTask(call, {
        actors: ["demo-student", "other"],
        title: "重复关闭",
      });
      for (const actor of ["demo-student", "other"])
        await submitSample(call, actor, repeat.copies.get(actor)!);
      const closeResults = await Promise.all([
        call(`/items/${repeat.item}/schedule`, "teacher", {
          epoch: 0,
          action: "close",
        }),
        call(`/items/${repeat.item}/schedule`, "teacher", {
          epoch: 0,
          action: "close",
        }),
      ]);
      expect(closeResults.length).toBe(2);
      const repeatDecisions = (
        await pool.query("select * from decisions where item=$1", [repeat.item])
      ).rows;
      expect(repeatDecisions).toHaveLength(1);

      // 9. Layout and internal identifiers do not block auto agreement, while
      // boundary/label/relation direction/nested reference differences do.
      const layoutOnly = await makeTask(call, {
        actors: ["demo-student", "other"],
        title: "仅布局与内部标识不同",
      });
      await submitSample(
        call,
        "demo-student",
        layoutOnly.copies.get("demo-student")!,
        (base) => withSample(base),
      );
      await submitSample(
        call,
        "other",
        layoutOnly.copies.get("other")!,
        (base) => remapIds(base, "q-"),
      );
      await closeCase(call, layoutOnly.item, 0);
      expect(
        (
          await pool.query("select method from decisions where item=$1", [
            layoutOnly.item,
          ])
        ).rows,
      ).toEqual([{ method: "automatic" }]);

      const variants: {
        name: string;
        variant: (base: Doc) => Doc;
      }[] = [
        {
          name: "boundary",
          variant: (base) =>
            withSample(base, {
              annotations: labor.annotations.map((item, index) =>
                index === 0
                  ? { ...item, span: [item.span[0], item.span[1] - 1] }
                  : item,
              ),
              relations: labor.relations.filter(
                (relation) => !relation.args.includes(labor.annotations[0]!.id),
              ),
            }),
        },
        {
          name: "label",
          variant: (base) =>
            withSample(base, {
              annotations: labor.annotations.map((item, index) =>
                index === 0
                  ? { ...item, label: item.label === "SF" ? "GF" : "SF" }
                  : item,
              ),
            }),
        },
        {
          name: "direction",
          variant: (base) =>
            withSample(base, {
              relations: labor.relations.map((relation) =>
                relation.kind === "S" &&
                relation.args.every((arg) => arg && !arg.startsWith("r"))
                  ? {
                      ...relation,
                      args: [relation.args[1]!, relation.args[0]!],
                    }
                  : relation,
              ),
            }),
        },
        {
          name: "nested",
          variant: (base) =>
            withSample(base, {
              relations: labor.relations.map((relation) =>
                relation.id === "r206"
                  ? { ...relation, args: ["r201", "p115"] }
                  : relation,
              ),
            }),
        },
      ];
      for (const { name, variant } of variants) {
        const task = await makeTask(call, {
          actors: ["demo-student", "other"],
          title: "差异-" + name,
        });
        await submitSample(
          call,
          "demo-student",
          task.copies.get("demo-student")!,
        );
        await submitSample(call, "other", task.copies.get("other")!, variant);
        await closeCase(call, task.item, 0);
        expect(
          (
            await pool.query(
              "select count(*)::int n from decisions where item=$1",
              [task.item],
            )
          ).rows[0].n,
          name,
        ).toBe(0);
      }

      // 10. Teaching tasks never enter research automatic finalization.
      const teaching = await makeTask(call, {
        actors: ["demo-student", "other"],
        teaching: { feedback: "manual" },
        title: "教学不定稿",
      });
      for (const actor of ["demo-student", "other"])
        await submitSample(call, actor, teaching.copies.get(actor)!);
      await closeCase(call, teaching.item, 0);
      expect(
        (
          await pool.query(
            "select count(*)::int n from decisions where item=$1",
            [teaching.item],
          )
        ).rows[0].n,
      ).toBe(0);
    } finally {
      await server.close();
    }
  },
  60000,
);

pg(
  "PostgreSQL workflow cut keeps headcount rules while final annotation accepts one submission",
  async () => {
    const server = await setup();
    try {
      const { call, pool } = server;
      const cutDoc = (base: Doc): Doc => ({
        ...base,
        annotations: labor.annotations.map((item) => ({
          ...item,
          label: null,
        })),
        relations: [],
        layout: {},
      });

      // Cut stage still requires at least two effective submissions.
      const loneWorkflow = await makeTask(call, {
        actors: ["demo-student"],
        workflow: true,
        title: "单人切割",
      });
      const loneReviewer = await addReviewer(
        call,
        loneWorkflow.taskId,
        loneWorkflow.item,
      );
      const loneCut = await submitSample(
        call,
        "demo-student",
        loneWorkflow.copies.get("demo-student")!,
        cutDoc,
      );
      await closeCase(call, loneWorkflow.item, 0);
      await expect(
        decideAsReviewer(call, loneReviewer, [loneCut.submission], cutDoc),
      ).rejects.toThrow();
      expect(
        (
          await pool.query(
            "select count(*)::int n from decisions where item=$1",
            [loneWorkflow.item],
          )
        ).rows[0].n,
      ).toBe(0);

      // A full workflow can align the cut and manually confirm a single final submission.
      const workflow = await makeTask(call, {
        actors: ["demo-student", "other"],
        workflow: true,
        title: "工作流单份定稿",
      });
      const workflowReviewer = await addReviewer(
        call,
        workflow.taskId,
        workflow.item,
      );
      const cutTargets: string[] = [];
      for (const actor of ["demo-student", "other"]) {
        const cut = await submitSample(
          call,
          actor,
          workflow.copies.get(actor)!,
          cutDoc,
        );
        cutTargets.push(cut.submission);
      }
      await closeCase(call, workflow.item, 0);
      const aligned = await decideAsReviewer(
        call,
        workflowReviewer,
        cutTargets,
        cutDoc,
        "统一官员切割",
      );
      expect(
        aligned.result.annotations.every(
          (a: { label: null | string }) => a.label === null,
        ),
      ).toBe(true);
      const alignedState = await opened(
        call,
        "demo-student",
        workflow.copies.get("demo-student")!,
      );
      expect(alignedState.assignment.epoch).toBe(2);
      // Only one participant submits the final annotation.
      const finalDoc = withSample(alignedState.document);
      const submitted = await submitDoc(
        call,
        "demo-student",
        workflow.copies.get("demo-student")!,
        finalDoc,
      );
      await closeCase(call, workflow.item, alignedState.assignment.epoch);
      const comparison = await call(
        `/assignments/${workflowReviewer}/comparison`,
        "reviewer",
      );
      expect(comparison.stage).toBe("annotation");
      expect(comparison.rows).toHaveLength(1);
      expect(comparison.rows[0].id).toBe(submitted.receipt.id);
      const finalDecision = await decideAsReviewer(
        call,
        workflowReviewer,
        [submitted.receipt.id],
        (base) => ({
          ...finalDoc,
          documentId: base.documentId,
          versionId: base.versionId,
        }),
        "工作流人工确认单份提交",
      );
      const recorded = (
        await pool.query("select * from decisions where id=$1", [
          finalDecision.id,
        ])
      ).rows[0];
      expect(recorded).toMatchObject({
        method: "manual",
        stage: "annotation",
        reviewer: "reviewer",
      });
      expect(recorded.reviewed).toEqual([submitted.receipt.id]);
    } finally {
      await server.close();
    }
  },
  60000,
);
