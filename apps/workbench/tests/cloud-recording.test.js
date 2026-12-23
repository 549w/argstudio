// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { workbenchApi } from "../src/api";
import { recordCheckpoint } from "../src/cloudRecording";

afterEach(() => {
  vi.unstubAllGlobals();
});

const { Response } = globalThis;

const policy = {
  policy: {
    mode: "practice",
    feedback: "manual",
    grading: "rules",
    studentAI: false,
    record: true,
  },
  released: false,
};

function memoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
}

function locks() {
  return {
    locks: { request: (_name, run) => run() },
  };
}

function liveness() {
  return () => true;
}

it("starts a new device from the server next sequence", async () => {
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("navigator", locks());
  const posted = [];
  vi.stubGlobal("fetch", async (url, init) => {
    if (url.endsWith("/assignments/a1/policy")) return Response.json(policy);
    if (url.endsWith("/assignments/a1/events") && init.method === "GET")
      return Response.json({
        events: [
          {
            seq: 1,
            atMs: 5,
            action: { kind: "checkpoint", version: "V1", changes: {} },
          },
        ],
        nextSeq: 2,
      });
    if (url.endsWith("/assignments/a1/events") && init.method === "POST") {
      posted.push(JSON.parse(init.body));
      return Response.json({ accepted: 1 });
    }
    throw new Error("Unexpected " + url);
  });
  await recordCheckpoint(
    workbenchApi("token"),
    "owner",
    "a1",
    liveness(),
    "V2",
  );
  expect(posted).toEqual([
    {
      events: [
        {
          seq: 2,
          atMs: expect.any(Number),
          action: { kind: "checkpoint", version: "V2", changes: {} },
        },
      ],
    },
  ]);
  const saved = JSON.parse(storage.getItem('arg.cloud-replay:["owner","a1"]'));
  expect(saved).toMatchObject({ next: 3, pending: [] });
});

it("moves pending events after a sequence conflict and retries once from nextSeq", async () => {
  const storage = memoryStorage();
  storage.setItem(
    'arg.cloud-replay:["owner","a1"]',
    JSON.stringify({ next: 2, pending: [], last: "V1" }),
  );
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("navigator", locks());
  const posted = [];
  let conflict = true;
  vi.stubGlobal("fetch", async (url, init) => {
    if (url.endsWith("/assignments/a1/policy")) return Response.json(policy);
    if (url.endsWith("/assignments/a1/events") && init.method === "GET")
      return Response.json({
        events: [
          {
            seq: 1,
            atMs: 1,
            action: { kind: "checkpoint", version: "V1", changes: {} },
          },
          {
            seq: 2,
            atMs: 2,
            action: { kind: "checkpoint", version: "V9", changes: {} },
          },
        ],
        nextSeq: 3,
      });
    if (url.endsWith("/assignments/a1/events") && init.method === "POST") {
      posted.push(JSON.parse(init.body));
      if (conflict) {
        conflict = false;
        return Response.json({ code: "VERSION_CONFLICT" }, { status: 409 });
      }
      return Response.json({ accepted: 1 });
    }
    throw new Error("Unexpected " + url);
  });
  await recordCheckpoint(
    workbenchApi("token"),
    "owner",
    "a1",
    liveness(),
    "V2",
  );
  expect(posted.map(({ events }) => events[0].seq)).toEqual([2, 3]);
  expect(posted[1].events[0].action).toEqual({
    kind: "checkpoint",
    version: "V2",
    changes: {},
  });
  const saved = JSON.parse(storage.getItem('arg.cloud-replay:["owner","a1"]'));
  expect(saved).toMatchObject({ next: 4, pending: [] });
});
