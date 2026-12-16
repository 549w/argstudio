import { once } from "node:events";
import { expect, test } from "vitest";
import Ajv from "ajv/dist/2020.js";
import api from "../packages/contracts/openapi.json";
import schema from "../packages/contracts/document.schema.json";
import example from "../docs/design/examples/labor.json";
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
  async function call(
    path: string,
    method = "GET",
    body?: unknown,
    status = 200,
    token = "demo-student",
  ) {
    const r = await fetch("http://127.0.0.1:" + port + path, {
      method,
      headers: token
        ? {
            authorization: "Bearer " + token,
            "Content-Type": "application/json",
          }
        : {},
      body: JSON.stringify(body),
    });
    const payload = await r.json();
    expect(r.status, JSON.stringify(payload)).toBe(status);
    const route = Object.keys(api.paths).find((k) =>
      new RegExp("^" + k.replace("{id}", "[^/]+") + "$").test(path),
    )!;
    const ref =
      "arg#/paths/" +
      route.replaceAll("/", "~1") +
      "/" +
      method.toLowerCase() +
      "/responses/" +
      (status === 200 ? "200" : "default") +
      "/content/application~1json/schema";
    const check = ajv.compile({ $ref: ref });
    expect(check(payload), JSON.stringify(check.errors)).toBe(true);
    return payload;
  }
  expect(await call("/me")).toMatchObject({ id: "demo-student" });
  const invitation = "/invitations/demo",
    accept = invitation + "/accept",
    item = "/assignments/a1";
  await call(invitation, "GET", undefined, 401, "");
  await call("/invitations/expired/accept", "POST", undefined, 410);
  await call(accept, "POST", undefined, 403, "other");
  await call(item, "GET", undefined, 403);
  expect(await call("/assignments")).toEqual([]);
  expect(await call(invitation)).toMatchObject({ status: "pending" });
  const [one, two] = await Promise.all([
    call(accept, "POST"),
    call(accept, "POST"),
  ]);
  expect(one).toEqual(two);
  expect(await call("/notifications")).toMatchObject([
    { taskId: "t1", assignmentId: "a1" },
  ]);
  expect(await call("/assignments")).toEqual([one]);
  const first = await call(item);
  expect(first.document).toMatchObject({
    versionId: "ver-07",
    annotations: [],
    relations: [],
    layout: {},
  });
  const submit = { operationId: "submit7", versionId: "ver-07" };
  const receipt = await call(item + "/submissions", "POST", submit);
  const data = structuredClone(example);
  const write = { operationId: "save8", document: data };
  data.relations[0]!.args[0] = "missing";
  await call(item + "/versions", "POST", write, 400);
  const draft = {
    ...data,
    annotations: data.annotations.map((a) => ({ ...a, label: null })),
    relations: [{ id: "r201", kind: "J", args: ["p122", null] }],
    layout: {},
  };
  const save = { ...write, document: draft };
  const second = await call(item + "/versions", "POST", save);
  expect(second.assignment.submittedVersionId).toBe("ver-07");
  expect(second.document.versionId).toBe("ver-08");
  expect(await call(item + "/versions", "POST", save)).toEqual(second);
  await call(
    item + "/versions",
    "POST",
    { ...save, operationId: "stale" },
    409,
  );
  expect(await call(item + "/submissions", "POST", submit)).toEqual(receipt);
  expect(receipt.versionId).toBe("ver-07");
  await call(
    item + "/submissions",
    "POST",
    { ...submit, versionId: "ver-08" },
    409,
  );
  expect(await call(item)).toEqual(second);
});
