import examples from "../packages/contracts/examples/handoff.json";
import { handoff } from "./handoff.ts";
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
  const waiting = await post("/invitations/group/accept");
  expect(waiting.body).toMatchObject({
    status: "accepted",
    allocation: "waiting",
    assignments: [],
  });
  expect(ajv.validate("arg#/components/schemas/Invitation", waiting.body)).toBe(
    true,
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
