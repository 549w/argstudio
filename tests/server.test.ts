import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { test, expect } from "vitest";
import { fixture } from "../scripts/server-fixture.mts";
import { createApp } from "../apps/server/src/app.ts";
import { handoff } from "./handoff.ts";
import sample from "../docs/design/examples/labor.json";
const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");
async function setup() {
  const schema = "arg_" + randomUUID().replaceAll("-", "");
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
      expect(status, path).toContain(res.status);
      return res.status;
    }
    expect(res.status, path + " " + JSON.stringify(data).slice(0, 200)).toBe(
      status,
    );
    return data;
  };
  return {
    call,
    pool,
    url,
    close: async () => {
      await app.close();
      await pool.query("drop schema " + schema + " cascade");
      await pool.end();
    },
  };
}
pg("same handoff contract on Nest + PostgreSQL", async ({ onTestFinished }) => {
  const { url, close } = await setup();
  onTestFinished(close);
  await handoff(url);
});
pg(
  "two connections race one save, sessions and receipts survive retries only for their actor",
  async ({ onTestFinished }) => {
    const { call, close, pool } = await setup();
    onTestFinished(close);
    const user = "demo-student";
    await call("/invitations/demo/accept", user, {});
    const write = (operationId: string) =>
      call(
        "/assignments/a1/versions",
        user,
        { operationId, document: sample },
        [200, 409],
      );
    expect((await Promise.all([write("one"), write("two")])).sort()).toEqual([
      200, 409,
    ]);
    expect(
      (await pool.query("select count(*)::int n from revisions")).rows[0].n,
    ).toBe(2);
    await call("/assignments/a1", "other", undefined, 403);
    await call("/sessions/logout", user, {});
    await call("/me", user, undefined, 401);
  },
);

type Call = Awaited<ReturnType<typeof setup>>["call"];
async function publish(
  call: Call,
  options: Record<string, unknown> = {},
  actors = ["demo-student", "reviewer", "reviewer2"],
) {
  const result = await call("/tasks", "teacher", {
    title: "劳务案",
    materials: [
      {
        from: { document: sample },
        ...(options.teaching ? { answer: { document: sample } } : {}),
      },
    ],
    targets: actors.map((actor) => ({
      actor,
      duty: actor.startsWith("reviewer")
        ? "reviewer"
        : options.teaching
          ? "student"
          : "annotator",
    })),
    ...options,
  });
  const paths: string[] = [];
  for (const { id, actor } of result.invitations) {
    const a = await call("/invitations/" + id + "/accept", actor, {});
    paths.push("/assignments/" + a.id);
  }
  return { result, paths, item: "/items/" + result.items[0] };
}
pg(
  "two reviewers cannot both commit the same decision and a correction preserves the old one",
  async ({ onTestFinished }) => {
    const { call, pool, close } = await setup();
    onTestFinished(close);
    const { paths, item } = await publish(call);
    const [student, first, second] = paths;
    const submit = { operationId: "first", versionId: sample.versionId };
    const receipt = await call(
      student + "/submissions",
      "demo-student",
      submit,
    );
    const versions: string[] = [];
    for (const [path, user] of [
      [first, "reviewer"],
      [second, "reviewer2"],
    ] as const) {
      const saved = await call(path + "/versions", user, {
        operationId: "draft",
        document: sample,
      });
      versions.push(saved.document.versionId);
    }
    const schedule = item + "/schedule";
    await call(schedule, "teacher", { action: "close", epoch: 0 });
    expect(
      await call(student + "/submissions", "demo-student", submit),
    ).toEqual(receipt);
    await call(
      student + "/submissions",
      "demo-student",
      { ...submit, operationId: "late" },
      409,
    );
    const decide = {
      epoch: 1,
      targets: [receipt.id],
      expectedFinal: null,
      reason: "review",
    };
    const statuses = await Promise.all(
      [first, second].map((path, i) =>
        call(
          path + "/decisions",
          i ? "reviewer2" : "reviewer",
          { ...decide, version: versions[i] },
          [200, 409],
        ),
      ),
    );
    expect(statuses.sort()).toEqual([200, 409]);
    const state = await call(first + "/comparison", "reviewer");
    expect(state.decisions).toHaveLength(1);
    await call(first + "/decisions", "reviewer", {
      ...decide,
      epoch: 2,
      expectedFinal: state.current,
      version: versions[0],
    });
    expect(
      (await pool.query("select count(*)::int n from decisions")).rows[0].n,
    ).toBe(2);
    await call(schedule, "teacher", { action: "reopen", epoch: 3 });
    await call(schedule, "teacher", { action: "close", epoch: 1 }, 409);
  },
);
pg(
  "revocation and delivery serialize; replay cannot bypass permission",
  async ({ onTestFinished }) => {
    const { call, pool, close } = await setup();
    onTestFinished(close);
    const { paths, item, result } = await publish(call, {}, ["other"]);
    const b = { operationId: "race", versionId: sample.versionId };
    const path = paths[0] + "/submissions";
    const [status] = await Promise.all([
      call(path, "other", b, [200, 403]),
      call(item + "/revoke", "teacher", { actor: "other" }),
    ]);
    expect(
      (await pool.query("select count(*)::int n from submissions")).rows[0].n,
    ).toBe(status === 200 ? 1 : 0);
    await call(path, "other", b, 403);
    await call(
      "/invitations/" + result.invitations[0].id + "/accept",
      "other",
      {},
      410,
    );
  },
);
pg(
  "cut alignment starts fresh; an old cut version is not an annotation submission",
  async ({ onTestFinished }) => {
    const { call, close } = await setup();
    onTestFinished(close);
    const { paths, item } = await publish(call, { workflow: true }, [
      "demo-student",
      "other",
      "reviewer",
    ]);
    for (const [i, u] of ["demo-student", "other", "reviewer"].entries()) {
      const d = await call(paths[i] + "/versions", u, {
        operationId: "draft",
        document: sample,
      });
      if (i < 2)
        await call(paths[i] + "/submissions", u, {
          operationId: "cut",
          versionId: d.document.versionId,
        });
    }
    await call(item + "/schedule", "teacher", { epoch: 0, action: "close" });
    const state = await call(paths[2] + "/comparison", "reviewer");
    expect(state.agreement[0].ratio).toBe(1);
    await call(paths[2] + "/decisions", "reviewer", {
      version: (await call(paths[2]!, "reviewer")).document.versionId,
      epoch: 1,
      expectedFinal: null,
      targets: state.rows.map((x: { id: string }) => x.id),
      reason: "align",
    });
    const next = await call(paths[0]!, "demo-student");
    expect(next.document.relations).toEqual([]);
    expect(next.document.annotations[0].label).toBeNull();
    await call(
      paths[0] + "/submissions",
      "demo-student",
      { operationId: "new", versionId: sample.versionId },
      409,
    );
  },
);
