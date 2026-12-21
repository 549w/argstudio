import phaseTwo from "../packages/contracts/examples/phase-two.json";
import exportLog from "../packages/contracts/examples/export-status.json";
import clients from "../packages/contracts/examples/clients.json";
import workflow from "../packages/contracts/examples/workflow.json";
import captured from "../packages/contracts/examples/review.json";
import examples from "../packages/contracts/examples/handoff.json";
import { handoff, subscriptionCases } from "./handoff.ts";
import { once } from "node:events";
import { expect, test } from "vitest";
import Ajv from "ajv/dist/2020.js";
import api from "../packages/contracts/openapi.json";
import schema from "../packages/contracts/document.schema.json";
import example from "../packages/contracts/examples/labor.json";
import { createMock } from "../scripts/mock.mts";

const ajv = new Ajv({ strict: false })
  .addSchema(schema, "document.schema.json")
  .addSchema(api, "arg");

test("labor fixture preserves the R3 → R2 → R1 chain and source positions", () => {
  expect(ajv.validate("document.schema.json", example)).toBe(true);
  const chars = Array.from(example.source.text);
  expect(
    example.annotations.map((a) => chars.slice(...a.span).join("")).join(""),
  ).toBe(chars.slice(...example.source.reasoningSpan).join(""));
  expect(example.relations.slice(0, 3)).toEqual([
    { id: "r201", kind: "J", args: ["p122", "p129"] },
    { id: "r206", kind: "M", args: ["r201", "p108"] },
    { id: "r211", kind: "S", args: ["r206", "p136"] },
  ]);
  expect(
    ajv.validate("document.schema.json", { ...example, answer: example }),
  ).toBe(false);
});

test("mobile invitation and desktop handoff use one assignment; retries preserve V7", async ({
  onTestFinished,
}) => {
  const app = createMock().listen(0, "127.0.0.1");
  onTestFinished(() => {
    app.close();
  });
  await once(app, "listening");
  const addr = app.address();
  if (!addr || typeof addr === "string") throw Error("missing port");
  const port = addr.port;
  const url = "http://127.0.0.1:" + port;
  await handoff(url);
  const post = async (path: string, body: unknown = {}) => {
    const r = await fetch(url + path, {
      method: "POST",
      headers: {
        authorization: "Bearer demo-student",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  const { wechat, closed } = examples;
  expect(await post(closed.path)).toMatchObject({
    status: closed.status,
    body: closed.body,
  });
  expect(await post(wechat.path, { code: "unverified" })).toEqual(
    wechat.unverified,
  );
  expect(await post(wechat.path, wechat.body)).toEqual(wechat.success);
  expect(
    await post("/invitations/restricted/accept", { proof: "unverified" }),
  ).toEqual({ status: 503, body: { code: "PROVIDER_UNAVAILABLE" } });
  const waiting = await post("/invitations/group/accept");
  expect(waiting.body).toMatchObject({
    status: "accepted",
    allocation: "waiting",
    assignments: [],
  });
  expect(ajv.validate("arg#/components/schemas/Invitation", waiting.body)).toBe(
    true,
  );
  const read = async (path: string) =>
    (
      await fetch(url + path, {
        headers: { authorization: "Bearer demo-student" },
      })
    ).json();
  expect(await read("/invitations/group")).toEqual(waiting.body);
  const multi = await post("/invitations/multi/accept");
  expect(await read("/invitations/multi")).toEqual(multi.body);
  expect(multi.body.assignments).toHaveLength(2);
  expect((await read("/assignments/b2")).assignment).toEqual(
    multi.body.assignments[1],
  );
  expect(await read("/tasks")).toMatchObject([
    { id: "t1", participating: true },
    { id: "t2", participating: true },
    { id: "t3", participating: true },
  ]);
  expect(await read("/assignments")).toMatchObject([
    { id: "a1" },
    { id: "b1" },
    { id: "b2" },
  ]);
  expect((await read("/assignments/a1/versions/ver-07")).versionId).toBe(
    "ver-07",
  );
  await post("/sessions/logout");
  expect(
    (
      await fetch(url + "/me", {
        headers: { authorization: "Bearer demo-student" },
      })
    ).status,
  ).toBe(401);
});
test("consumer contract requires progress, decisions, grades and notification fields", () => {
  for (const [name, fields] of Object.entries({
    Participant: ["actor", "actions", "taskDocumentId"],
    Decision: ["result", "reviewer", "reviewed", "previous"],
    GradeReport: ["answerVersion", "workVersion", "differences", "reference"],
    Student: ["actor", "copy", "report", "submission"],
    Notification: ["taskId", "assignmentId", "invitationId"],
    Invitation: ["assignments", "canAccept", "inviter", "role", "allocation"],
  })) {
    const schema =
      api.components.schemas[name as keyof typeof api.components.schemas];
    expect("required" in schema && schema.required).toEqual(
      expect.arrayContaining(fields),
    );
  }
});
test("recorded Nest responses cover waiting, direct opening, choice and answer conflicts", () => {
  const check = (
    path: string,
    method: string,
    data: unknown,
    status = "200",
  ) => {
    const ref =
      "arg#/paths/" +
      path.replaceAll("/", "~1") +
      "/" +
      method +
      "/responses/" +
      status +
      "/content/application~1json/schema";
    expect(ajv.validate(ref, data), JSON.stringify(ajv.errors)).toBe(true);
  };
  for (const key of ["waiting", "single"] as const)
    check("/invitations/{id}/accept", "post", captured[key].body);
  check("/invitations/{id}", "get", captured.multi.body);
  for (const row of [captured.tasks, captured.assignments])
    check(row.path, "get", row.body);
  const { answer, single, waiting, multi, tasks, assignments } = captured;
  expect(tasks.body.filter((t) => t.participating)).toHaveLength(2);
  expect(single.body.assignments).toEqual(assignments.body);
  expect(
    assignments.body.filter((a) => a.taskId === waiting.body.taskId),
  ).toEqual([]);
  expect(waiting.body.taskId).toBe(multi.body.taskId);
  expect(multi.body.assignments).toHaveLength(2);
  const path = "/items/{item}/answer";
  check(path, "get", answer.current);
  check(path, "post", answer.success);
  check(path, "post", answer.stale.body, "default");
  expect(
    ajv.validate(
      "arg#/paths/~1items~1{item}~1answer/post/requestBody/content/application~1json/schema",
      answer.body,
    ),
  ).toBe(true);
  expect(answer.body.expected).toBe(answer.current.answerRef);
  expect(answer.success.answerRef).not.toBe(answer.current.answerRef);
});
test("review and learning examples keep private rationale out of author feedback", () => {
  const check = (
    path: string,
    method: string,
    data: unknown,
    part = "responses/200",
  ) => {
    const ref =
      "arg#/paths/" +
      path.replaceAll("/", "~1") +
      "/" +
      method +
      "/" +
      part +
      "/content/application~1json/schema";
    expect(
      ajv.validate(ref, data),
      ref + " " + JSON.stringify(ajv.errors),
    ).toBe(true);
  };
  const copy = "/assignments/{id}/";
  for (const request of [workflow.note, workflow.reply])
    check(copy + "reviews", "post", request, "requestBody");
  for (const result of [workflow.first, workflow.closed])
    check(copy + "reviews", "post", result);
  check(copy + "reviews", "post", workflow.conflict, "responses/default");
  check(copy + "workflow", "get", workflow.workflow);
  check(copy + "review-sources/{submission}", "get", workflow.source);
  check(
    copy + "review-sources/{submission}",
    "get",
    workflow.privateOnly,
    "responses/default",
  );
  check(copy + "final", "get", workflow.final);
  check(copy + "final", "get", workflow.missing, "responses/default");
  check("/tasks/{task}/learning/query", "post", workflow.query, "requestBody");
  check("/tasks/{task}/learning/query", "post", workflow.learning);
  expect(workflow.workflow.feedback[0]?.submission).toBe(workflow.source.id);
  expect(workflow.source.body).toEqual(workflow.final.work);
  expect(workflow.final.differences.labels.different).toHaveLength(1);
  expect(JSON.stringify(workflow.workflow)).not.toContain(workflow.note.reason);
});

test("both clients can replay the recorded request and response shapes", () => {
  for (const row of [...Object.values(clients), ...Object.values(exportLog)]) {
    const path = Object.keys(api.paths).find((k) =>
      new RegExp("^" + k.replace(/\{\w+\}/g, "[^/]+") + "$").test(row.path),
    );
    if (!path) throw Error(row.path);
    const operation =
      "arg#/paths/" +
      path.replaceAll("/", "~1") +
      "/" +
      row.method.toLowerCase();
    const check = (key: string, data: unknown) => {
      const pointer =
        operation + "/" + key + "/content/application~1json/schema";
      expect(
        ajv.validate(pointer, data),
        row.path + " " + JSON.stringify(ajv.errors),
      ).toBe(true);
    };
    if ("body" in row && Object.keys(row.body).length)
      check("requestBody", row.body);
    check(
      row.status === 200 ? "responses/200" : "responses/default",
      row.response,
    );
  }
  const { waiting, single, multi, assignments, recover } = clients;
  expect(waiting.response.assignments).toHaveLength(0);
  expect(single.response.assignments).toHaveLength(1);
  expect(multi.response.assignments).toHaveLength(2);
  expect(recover.response).toEqual(multi.response);
  expect(assignments.response).toEqual(
    expect.arrayContaining([
      ...single.response.assignments,
      ...multi.response.assignments,
    ]),
  );
});

test("export response examples distinguish replacement from retrying the same job", () => {
  const failedPath = "/exports/" + exportLog.invalidCreated.response.id;
  const retryPath = "/exports/" + exportLog.created.response.id;
  expect(failedPath).not.toEqual(retryPath);
  expect(exportLog.invalidStatus.path).toBe(failedPath);
  expect(exportLog.invalidBuild.path).toBe(failedPath + "/build");
  expect(exportLog.notReady.path).toBe(failedPath + "/download");
  expect(exportLog.invalidStatus.response).toMatchObject({
    state: "failed",
    failureCode: exportLog.invalidBuild.response.code,
    retryable: false,
  });
  for (const row of [exportLog.queued, exportLog.retryable, exportLog.ready])
    expect(row.path).toBe(retryPath);
  for (const row of [exportLog.missingGuide, exportLog.rebuilt])
    expect(row.path).toBe(retryPath + "/build");
  expect(exportLog.retryable.response).toMatchObject({
    state: "failed",
    failureCode: exportLog.missingGuide.response.code,
    retryable: true,
  });
  expect(exportLog.ready.response).toMatchObject({
    state: "ready",
    progress: 100,
    failureCode: null,
    retryable: false,
  });
});

test("phase two examples match the published request and response schemas", () => {
  for (const { path, method, body, response, status } of phaseTwo) {
    const base = "arg#/paths/" + path.replaceAll("/", "~1") + "/" + method;
    const json = "/content/application~1json/schema";
    if (body !== null) {
      expect(
        ajv.compile({ $ref: base + "/requestBody" + json })(body),
        path,
      ).toBe(true);
    }
    const schema =
      base + "/responses/" + (status === 200 ? "200" : "default") + json;
    expect(ajv.compile({ $ref: schema })(response), path).toBe(true);
  }
});

test("subscription contract on Mock with and without a configured template", async ({
  onTestFinished,
}) => {
  const ids = {
    mine: "a",
    other: "b",
    reviewer: "r",
    closed: "c",
    submitted: "s",
    undated: "u",
    epoch: 1,
  };
  for (const configured of [true, false]) {
    const mine = {
      actor: "demo-student",
      epoch: 0,
      deadline: "2099-12-31T00:00:00.000Z",
    };
    const current = {
      ...mine,
      epoch: ids.epoch,
      delivery: "pending" as "pending" | "sent" | "failed",
    };
    const app = createMock({
      templateId: configured ? "fixture-id" : undefined,
      copies: new Map(
        Object.entries({
          a: current,
          b: { ...mine, actor: "other", epoch: 1 },
          r: { ...mine, actor: "reviewer", reviewer: true, epoch: 1 },
          c: { ...mine, closed: true, epoch: 1 },
          s: { ...mine, submitted: true },
          u: { ...mine, deadline: null },
        }),
      ),
    }).listen(0, "127.0.0.1");
    onTestFinished(() => {
      app.close();
    });
    await once(app, "listening");
    const addr = app.address();
    if (!addr || typeof addr === "string") throw Error("missing port");
    await subscriptionCases(
      "http://127.0.0.1:" + addr.port,
      ids,
      configured,
      async (state) => {
        current.delivery = state;
      },
    );
  }
});
