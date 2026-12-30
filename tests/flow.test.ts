import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, test } from "vitest";
import { createApp } from "../apps/server/src/app.ts";
import { fixture } from "../scripts/server-fixture.mts";
import labor from "../packages/contracts/examples/labor.json";

const pg = test.skipIf(process.env.ARG_TEST_PG !== "1");

async function setup() {
  const schema = "arg_flow_" + randomUUID().replaceAll("-", "");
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
    user: string,
    body?: unknown,
    status = 200,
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

pg(
  "two accounts complete the cloud document, decline/re-invite, library, annotation, feedback and targeted exercise flow",
  async () => {
    const server = await setup();
    try {
      const { call } = server;
      const teacher = "teacher";
      const student = "other";
      // 1. Computer creates a cloud document with annotations as the reference.
      const reference = await call("/documents", teacher, { document: labor });
      expect(reference.documentId).toBeTruthy();
      // 2. Computer creates a teaching task and invites the student.
      const task = await call("/tasks", teacher, {
        title: "劳务合同案练习",
        teaching: { feedback: "manual", record: true },
        materials: [
          {
            from: {
              library: reference.documentId,
              version: reference.versionId,
            },
          },
        ],
      });
      const taskId = task.id as string;
      const itemId = task.items[0] as string;
      const firstInvite = await call(`/tasks/${taskId}/invitations`, teacher, {
        items: [itemId],
        targets: [{ actor: student, duty: "annotator" }],
      });
      expect(firstInvite).toHaveLength(1);
      // 3. Phone declines the invitation; no task access or assignment is created.
      expect(
        await call(`/invitations/${firstInvite[0].id}/decline`, student, {}),
      ).toEqual({ ok: true });
      expect(
        (await call(`/tasks/${taskId}/participants`, teacher)).length,
      ).toBe(0);
      expect(
        (await call("/assignments", student)).filter(
          (row: { taskId: string }) => row.taskId === taskId,
        ),
      ).toHaveLength(0);
      // 4. Teacher re-invites; a new invitation is issued and the student accepts.
      const secondInvite = await call(`/tasks/${taskId}/invitations`, teacher, {
        items: [itemId],
        targets: [{ actor: student, duty: "annotator" }],
      });
      expect(secondInvite[0].id).not.toBe(firstInvite[0].id);
      const accepted = await call(
        `/invitations/${secondInvite[0].id}/accept`,
        student,
        {},
      );
      expect(accepted.assignments).toHaveLength(1);
      const copy = accepted.assignments[0];
      expect(copy.documentId).not.toBe(reference.documentId);
      // 5. Student explicitly puts the task copy into their personal library.
      const retained = await call(`/assignments/${copy.id}/save-as`, student, {
        version: copy.versionId,
      });
      expect(retained.documentId).not.toBe(reference.documentId);
      expect(retained.documentId).not.toBe(copy.id);
      expect(retained.annotations).toEqual([]);
      const studentLibrary = await call("/documents", student);
      expect(
        studentLibrary.find(
          (row: { id: string }) => row.id === retained.documentId,
        ).origin,
      ).toMatchObject({ task: taskId, assignment: copy.id, inviter: teacher });
      // Personal copy and task copy evolve independently.
      const editedPersonal = await call(
        `/documents/${retained.documentId}/versions`,
        student,
        {
          operationId: "personal-edit",
          expectedHead: retained.versionId,
          document: {
            ...retained,
            annotations: [{ id: "p1", span: [0, 1], label: "SF" }],
            relations: [],
            layout: {},
          },
        },
      );
      expect(editedPersonal.versionId).not.toBe(retained.versionId);
      const stillClean = await call(`/assignments/${copy.id}`, student);
      expect(stillClean.document.annotations).toEqual([]);
      // 6. Computer opens the assignment, annotates and submits while the
      // reference source document later changes.
      await call(`/documents/${reference.documentId}/versions`, teacher, {
        operationId: "reference-edit",
        expectedHead: reference.versionId,
        document: {
          ...reference,
          annotations: [],
          relations: [],
          layout: {},
        },
      });
      const workspace = await call(`/assignments/${copy.id}`, student);
      const workDoc = {
        ...workspace.document,
        annotations: labor.annotations.slice(0, 2),
        relations: [],
        layout: {},
      };
      const saved = await call(`/assignments/${copy.id}/versions`, student, {
        operationId: "student-save",
        document: workDoc,
      });
      const submitted = await call(
        `/assignments/${copy.id}/submissions`,
        student,
        { operationId: "student-submit", versionId: saved.document.versionId },
      );
      expect(submitted.versionId).toBe(saved.document.versionId);
      // 7. Teacher views deterministic learning metrics, then releases feedback.
      const learning = await call(`/tasks/${taskId}/learning`, teacher);
      expect(learning).toHaveLength(1);
      expect(learning[0].students).toHaveLength(1);
      const report = learning[0].students[0].report;
      expect(report.method).toBe("rules");
      expect(report.differences.metrics.boundaries.sampleSize).toBe(
        labor.annotations.length + 2,
      );
      expect(report.differences.metrics.assumptions.length).toBeGreaterThan(0);
      expect(report.reference).toEqual(reference);
      await call(
        `/assignments/${copy.id}/feedback`,
        student,
        {
          submission: submitted.id,
        },
        403,
      );
      await call(`/items/${itemId}/release`, teacher, {});
      const feedback = await call(`/assignments/${copy.id}/feedback`, student, {
        submission: submitted.id,
      });
      expect(feedback.answer).toEqual(reference);
      expect(feedback.report.differences.metrics.labels.rate).toBe(1);
      // 8. Teacher targets the same student with a new exercise from the same
      // annotated reference; the new task and copies are independent.
      const secondTask = await call("/tasks", teacher, {
        title: "劳务合同案再练习",
        teaching: { feedback: "submitted", record: true },
        materials: [
          {
            from: {
              library: reference.documentId,
              version: reference.versionId,
            },
          },
        ],
      });
      const exerciseInvite = await call(
        `/tasks/${secondTask.id}/invitations`,
        teacher,
        {
          items: secondTask.items,
          targets: [{ actor: student, duty: "annotator" }],
        },
      );
      const secondAccepted = await call(
        `/invitations/${exerciseInvite[0].id}/accept`,
        student,
        {},
      );
      const secondCopy = secondAccepted.assignments[0];
      expect(secondCopy.id).not.toBe(copy.id);
      expect(secondCopy.documentId).not.toBe(copy.documentId);
      // Original submission is unchanged and the new copy is clean.
      expect(
        (await call(`/assignments/${copy.id}`, student)).assignment
          .submittedVersionId,
      ).toBe(submitted.versionId);
      const secondWorkspace = await call(
        `/assignments/${secondCopy.id}`,
        student,
      );
      expect(secondWorkspace.document.annotations).toEqual([]);
      // The old task still has one final-eligible recorded submission; the new
      // task has none until the student submits.
      const secondLearning = await call(
        `/tasks/${secondTask.id}/learning`,
        teacher,
      );
      expect(secondLearning[0].students[0].submission).toBeNull();
    } finally {
      await server.close();
    }
  },
  30000,
);
