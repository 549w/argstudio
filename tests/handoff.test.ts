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
  await handoff("http://127.0.0.1:" + port);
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
