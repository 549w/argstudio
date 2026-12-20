import { expect } from "vitest";
import Ajv from "ajv/dist/2020.js";
import api from "../packages/contracts/openapi.json";
import schema from "../packages/contracts/document.schema.json";
import example from "../packages/contracts/examples/labor.json";

const ajv = new Ajv({ strict: false })
  .addSchema(schema, "document.schema.json")
  .addSchema(api, "arg");

export async function handoff(url: string) {
  async function call(
    path: string,
    method = "GET",
    body?: unknown,
    status = 200,
    token = "demo-student",
  ) {
    const r = await fetch(url + path, {
      method,
      headers: token
        ? {
            authorization: "Bearer " + token,
            "Content-Type": "application/json",
          }
        : { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await r.json();
    expect(r.status, JSON.stringify(payload)).toBe(status);
    const route = Object.keys(api.paths).find((k) =>
      new RegExp("^" + k.replace(/\{\w+\}/g, "[^/]+") + "$").test(path),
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
  await call("/sessions/device", "POST", { client: "web" }, 503, "");
  await call("/tasks/t1/invitations", "GET", undefined, 403);
  expect(
    await call("/tasks/t1/invitations", "GET", undefined, 200, "teacher"),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: "demo",
        actor: "demo-student",
        restricted: false,
      }),
    ]),
  );
  await call("/invitations", "GET", undefined, 401, "");
  expect(await call("/invitations")).toMatchObject([
    {
      id: "demo",
      item: "td1",
      task: "t1",
      inviter: "teacher",
      role: "annotator",
      restricted: false,
    },
  ]);
  expect(await call("/subscriptions/config")).toEqual({
    templateId: null,
    field: null,
  });
  expect(await call("/subscriptions")).toEqual({ allowed: false });
  for (const allowed of [true, false]) {
    await call("/subscriptions", "POST", { allowed });
    expect(await call("/subscriptions")).toEqual({ allowed });
  }
  await call("/subscriptions", "POST", { allowed: "false" }, 400);
  const invitation = "/invitations/demo",
    accept = invitation + "/accept",
    item = "/assignments/a1";
  await call(invitation, "GET", undefined, 401, "");
  await call("/invitations/expired/accept", "POST", undefined, 410);
  await call(accept, "POST", undefined, 403, "other");
  await call(item, "GET", undefined, 403);
  expect(await call("/assignments")).toEqual([]);
  expect(await call(invitation)).toMatchObject({ status: "pending" });
  const [accepted, two] = await Promise.all([
    call(accept, "POST"),
    call(accept, "POST"),
  ]);
  expect(accepted).toEqual(two);
  expect(await call("/invitations")).toEqual([]);
  const [notice] = await call("/notifications");
  const noticePath = "/notifications/" + notice.id;
  expect(await call(noticePath)).toMatchObject({
    assignmentId: "a1",
    read: false,
  });
  await call(noticePath + "/read", "POST", {});
  expect(await call(noticePath)).toMatchObject({ read: true });
  expect(await call(invitation)).toEqual(accepted);
  const [one] = accepted.assignments;
  expect(one.id).toBe("a1");
  expect(await call("/tasks")).toMatchObject([
    { id: one.taskId, participating: true },
  ]);
  expect(await call(invitation)).toMatchObject({
    status: "accepted",
    allocation: "assigned",
    canAccept: false,
    assignments: [one],
  });
  for (const field of [
    "creatorId",
    "inviter",
    "role",
    "stage",
    "actions",
    "deadline",
    "versionId",
    "submittedVersionId",
    "taskDocumentId",
  ]) {
    const broken = { ...one };
    delete broken[field];
    expect(ajv.validate("arg#/components/schemas/Assignment", broken)).toBe(
      false,
    );
  }
  expect(await call("/notifications")).toMatchObject([
    { taskId: "t1", assignmentId: "a1" },
  ]);
  expect(await call("/assignments")).toEqual([one]);
  expect(await call(item + "/workflow")).toEqual({
    workflow: false,
    stage: "annotation",
    versionId: one.versionId,
    alignedVersion: null,
    warnings: [],
    feedback: [],
  });
  await call(item + "/final", "GET", undefined, 404);
  const first = await call(item);
  expect(first.document).toMatchObject({
    versionId: "ver-07",
    annotations: [],
    relations: [],
    layout: {},
  });
  const submit = { operationId: "submit7", versionId: "ver-07" };
  const receipt = await call(item + "/submissions", "POST", submit);
  expect(await call("/operations/submit7")).toEqual(receipt);
  expect((await call(item + "/history")).submissions).toMatchObject([
    { id: receipt.id, version: "ver-07", operationId: "submit7" },
  ]);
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
  expect(second.document.versionId).not.toBe("ver-07");
  expect((await call(item + "/workflow")).versionId).toBe(
    second.document.versionId,
  );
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
}
