// @vitest-environment happy-dom
import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultNotation } from "../../../packages/annotation-engine/src/index";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { chooseByLabel } from "./selectHelpers";

vi.mock("../src/features/documents/DocumentEditor", () => ({
  DocumentEditor: (props: {
    doc: ArgumentDocument;
    title: string;
    focusTarget?: { id: string; token: number } | null;
    readonly?: boolean;
    locked?: boolean;
    disableExport?: boolean;
  }) => (
    <div
      className="editor-stub"
      data-focus={props.focusTarget?.id ?? ""}
      data-doc={props.doc.source.text}
      data-readonly={String(props.readonly ?? false)}
      data-locked={String(props.locked ?? false)}
      data-export-disabled={String(props.disableExport ?? false)}
    >
      <span className="stub-title">{props.title}</span>
      <span className="stub-text">{props.doc.source.text}</span>
    </div>
  ),
}));

import { TeachingReviewWorkspace } from "../src/features/teaching/TeachingReviewWorkspace";
import {
  buildReviewPeers,
  peerEntriesForStudent,
  peerForStudent,
} from "../src/features/teaching/teachingPeers";
import {
  buildTeachingDiffItems,
  teachingElementText,
  teachingLabelName,
} from "../src/features/teaching/teachingDiff";
import { clearTeacherDraft } from "../src/features/teaching/teachingSession";

const { Response } = globalThis;

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  for (const id of ["sub-1", "sub-2", "sub-3"]) {
    clearTeacherDraft(id);
  }
  vi.unstubAllGlobals();
});

function response(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDoc(
  text: string,
  versionId: string,
  annotations: ArgumentDocument["annotations"],
  relations: ArgumentDocument["relations"] = [],
): ArgumentDocument {
  return {
    formatVersion: "draft-02",
    documentId: "doc-1",
    versionId,
    source: { revisionId: "rev", text, reasoningSpan: [0, text.length] },
    metadata: { kind: "原始判决书" },
    notation: defaultNotation,
    annotations,
    relations,
    layout: {},
  } as unknown as ArgumentDocument;
}

const workDocA = makeDoc("甲乙丙丁", "work-1", [
  { id: "w1", span: [0, 2], label: "SF" },
  { id: "w2", span: [2, 4], label: "SM" },
]);
const workDocB = makeDoc("戊己庚辛", "work-2", [
  { id: "w1", span: [0, 2], label: "SF" },
]);
const workDocC = makeDoc("子丑寅卯", "work-3", [
  { id: "w1", span: [0, 2], label: "SF" },
]);
const answerDoc = makeDoc("甲乙丙丁", "answer-1", [
  { id: "a1", span: [0, 2], label: "SF" },
  { id: "a2", span: [2, 4], label: "SM" },
]);

function gradeReport(review?: string) {
  return {
    method: "rules",
    answerVersion: "answer-1",
    answerRef: "ref-1",
    workVersion: "work-1",
    reference: answerDoc,
    differences: {
      boundaries: { matched: [], missing: ["a1"], review: [], extra: ["w1"] },
      labels: {
        matched: 0,
        different: [{ answer: "a1", work: "w2", label: false }],
      },
      relations: { matched: [], missing: [], extra: ["r1"], unresolved: [] },
      metrics: {
        boundaries: {
          rate: 0.5,
          matched: 1,
          answerCount: 2,
          workCount: 2,
          sampleSize: 4,
          missing: 1,
          extra: 1,
          review: 0,
          basis: "2×精确区间匹配数/(参考命题数+提交命题数)",
        },
        labels: {
          rate: 0.5,
          matched: 1,
          different: 1,
          sampleSize: 2,
          basis: "标签一致数/已匹配命题数",
        },
        relations: {
          rate: 0.5,
          matched: 1,
          answerCount: 2,
          workCount: 2,
          sampleSize: 4,
          missing: 1,
          extra: 1,
          unresolved: 0,
          basis: "2×唯一匹配关系数/(参考关系数+提交关系数)",
        },
        assumptions: ["按参考答案版本比对"],
      },
      assumptions: [],
    },
    ...(review ? { review } : {}),
  };
}

const people = [
  { actor: "u1", display: "小陈" },
  { actor: "u2", display: "小何" },
];

function learningRows() {
  return [
    {
      item: "item-1",
      stage: "annotation",
      metadata: { title: "练习一" },
      students: [
        {
          actor: "u1",
          copy: "copy-1",
          submission: "sub-1",
          version: "work-1",
          report: gradeReport("A评语"),
        },
        {
          actor: "u2",
          copy: "copy-2",
          submission: "sub-2",
          version: "work-2",
          report: null,
        },
      ],
    },
  ];
}

type TeacherServerConfig = {
  rows?: ReturnType<typeof learningRows>;
  people?: { actor: string; display: string }[];
  submissions?: Record<string, unknown>;
  grades?: Record<string, unknown[]>;
  policies?: Record<string, unknown>;
  replays?: Record<string, unknown>;
  delays?: Record<string, Promise<void>>;
  onGrade?: (item: string, body: Record<string, unknown>) => void;
};

function teacherServer(config: TeacherServerConfig = {}) {
  const state = {
    requests: [] as { url: string; method: string; body: any }[],
    grades: {
      "item-1:sub-1": [
        {
          id: "g1",
          submission: "sub-1",
          report: gradeReport("A评语"),
          by_actor: "teacher",
          created: "2026-01-01T11:00:00Z",
        },
      ],
      "item-1:sub-2": [],
      ...(config.grades ?? {}),
    } as Record<string, any[]>,
    submissions: {
      "item-1:sub-1": {
        id: "sub-1",
        stage: "annotation",
        version: "work-1",
        actor: "u1",
        copy: "copy-1",
        body: workDocA,
        created: "2026-01-01T10:00:00Z",
      },
      "item-1:sub-2": {
        id: "sub-2",
        stage: "annotation",
        version: "work-2",
        actor: "u2",
        copy: "copy-2",
        body: workDocB,
        created: "2026-01-01T10:05:00Z",
      },
      ...(config.submissions ?? {}),
    } as Record<string, any>,
    workDocs: {
      "item-1:sub-1": workDocA,
      "item-1:sub-2": workDocB,
    } as Record<string, ArgumentDocument>,
  };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    state.requests.push({ url, method, body });
    const delay = config.delays?.[`${method} ${url}`];
    if (delay) await delay;
    if (url === "/api/tasks/t1/learning/query")
      return response(config.rows ?? learningRows());
    if (url === "/api/tasks/t1/participants")
      return response(config.people ?? people);
    const submissionMatch = url.match(
      /^\/api\/items\/([^/]+)\/submissions\/([^/]+)$/,
    );
    if (submissionMatch) {
      const key = `${submissionMatch[1]}:${submissionMatch[2]}`;
      const entry = state.submissions[key];
      return entry ? response(entry) : response({}, 404);
    }
    const gradeHistoryMatch = url.match(
      /^\/api\/items\/([^/]+)\/grades\/([^/]+)$/,
    );
    if (gradeHistoryMatch) {
      const key = `${gradeHistoryMatch[1]}:${gradeHistoryMatch[2]}`;
      return response({
        work: state.workDocs[key] ?? state.submissions[key]?.body ?? workDocA,
        answer: answerDoc,
        grades: state.grades[key] ?? [],
      });
    }
    const policyMatch = url.match(/^\/api\/items\/([^/]+)\/policy$/);
    if (policyMatch && method === "GET") {
      return response(
        config.policies?.[policyMatch[1]!] ?? {
          policy: { feedback: "manual", record: true },
          released: false,
        },
      );
    }
    const gradeMatch = url.match(/^\/api\/items\/([^/]+)\/grade$/);
    if (gradeMatch && method === "POST") {
      const item = gradeMatch[1]!;
      const key = `${item}:${body.submission}`;
      const list = state.grades[key] ?? (state.grades[key] = []);
      const grade = {
        id: `g-${list.length + 1}`,
        submission: body.submission,
        report: gradeReport(body.review),
        by_actor: "teacher",
        created: "2026-01-01T12:00:00Z",
      };
      list.push(grade);
      config.onGrade?.(item, body);
      return response(grade);
    }
    const releaseMatch = url.match(/^\/api\/items\/([^/]+)\/release$/);
    if (releaseMatch && method === "POST") return response({ released: true });
    const replayMatch = url.match(/^\/api\/items\/([^/]+)\/replay\/([^/]+)$/);
    if (replayMatch) {
      const key = `${replayMatch[1]}:${replayMatch[2]}`;
      return response(
        config.replays?.[key] ?? {
          events: [],
          gaps: [],
          paused: [],
          versions: [],
        },
      );
    }
    return response([]);
  });
  return { state, fetchMock };
}

function TeacherHarness({
  initial = { itemId: "item-1", submission: "sub-1" },
  onClose = vi.fn(),
  onNewTask = vi.fn(),
}: {
  initial?: { itemId: string; submission: string };
  onClose?: () => void;
  onNewTask?: (preset: unknown) => void;
}) {
  const [target, setTarget] = useState({
    taskId: "t1",
    ...initial,
  });
  return (
    <TeachingReviewWorkspace
      token="teacher"
      taskId="t1"
      taskTitle="教学任务"
      itemId={target.itemId}
      submission={target.submission}
      onNavigate={(next) =>
        setTarget((current) => ({
          taskId: current.taskId,
          itemId: next.itemId,
          submission: next.submission,
        }))
      }
      onClose={onClose}
      onNewTask={onNewTask}
      onChanged={() => undefined}
      onUnauthorized={() => undefined}
    />
  );
}

describe("teaching peers helpers", () => {
  it("orders filtered peers by the learning table and selects the latest exercise in all scope", () => {
    const rows = [
      {
        item: "item-1",
        stage: "annotation",
        metadata: { title: "练习一" },
        students: [
          {
            actor: "u1",
            copy: "copy-1",
            submission: "sub-1",
            version: "work-1",
            report: gradeReport(),
          },
        ],
      },
      {
        item: "item-2",
        stage: "annotation",
        metadata: { title: "练习二" },
        students: [
          {
            actor: "u1",
            copy: "copy-12",
            submission: "sub-12",
            version: "work-12",
            report: gradeReport(),
          },
        ],
      },
    ];
    const names = new Map([["u1", "小陈"]]);
    expect(peerEntriesForStudent(rows as never, "u1", names)).toHaveLength(2);
    expect(peerForStudent(rows as never, "__all__", "u1", names)).toMatchObject(
      { itemId: "item-2", submission: "sub-12", itemTitle: "练习二" },
    );
    expect(
      buildReviewPeers(rows as never, "__all__", names, "", "all"),
    ).toEqual([
      expect.objectContaining({
        itemId: "item-2",
        submission: "sub-12",
        actor: "u1",
      }),
    ]);
    expect(
      buildReviewPeers(rows as never, "__all__", names, "不存在", "all"),
    ).toEqual([]);
  });
});

describe("teacher review workspace races", () => {
  it("ignores late responses from a previous student after switching", async () => {
    const slowLoadA = deferred();
    const { state, fetchMock } = teacherServer({
      delays: {
        "GET /api/items/item-1/submissions/sub-1": slowLoadA.promise,
      },
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<TeacherHarness />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /下一位/ })).not.toBeDisabled(),
    );
    expect(
      state.requests.some((r) => r.url.includes("/submissions/sub-1")),
    ).toBe(true);
    // Switch before the first student's requests resolve.
    fireEvent.click(screen.getByRole("button", { name: /下一位/ }));
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小何",
      ),
    );
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.doc,
    ).toBe("戊己庚辛");
    const readOnlyEditor = container.querySelector(
      ".editor-stub",
    ) as HTMLElement;
    expect(readOnlyEditor.dataset.readonly).toBe("true");
    expect(readOnlyEditor.dataset.locked).toBe("true");
    expect(readOnlyEditor.dataset.exportDisabled).toBe("true");
    slowLoadA.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "小何",
    );
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.doc,
    ).toBe("戊己庚辛");
    expect(container.textContent).not.toContain("A评语");
    // Returning reloads the first student's real submission.
    fireEvent.click(screen.getByRole("button", { name: /上一位/ }));
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小陈",
      ),
    );
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.doc,
    ).toBe("甲乙丙丁");
  });

  it("stops replay on student switch and ignores a late replay response", async () => {
    const slowReplay = deferred();
    const { fetchMock } = teacherServer({
      delays: {
        "GET /api/items/item-1/replay/copy-1": slowReplay.promise,
      },
      replays: {
        "item-1:copy-1": {
          events: [
            {
              seq: 1,
              atMs: 1767225600000,
              action: { kind: "checkpoint", version: "work-1", changes: {} },
            },
          ],
          gaps: [],
          paused: [],
          versions: [workDocA],
        },
      },
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<TeacherHarness />);
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小陈",
      ),
    );
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "回放",
      )!,
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url).includes("/replay/copy-1"),
        ),
      ).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: /下一位/ }));
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小何",
      ),
    );
    slowReplay.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector(".replay-badge")).toBeNull();
    expect(container.querySelector(".stub-title")?.textContent).not.toContain(
      "版本回放",
    );
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.doc,
    ).toBe("戊己庚辛");
  });
});

describe("teacher review write isolation", () => {
  it("never writes a pending comment to the newly selected student", async () => {
    const slowGrade = deferred();
    const { state, fetchMock } = teacherServer({
      delays: { "POST /api/items/item-1/grade": slowGrade.promise },
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<TeacherHarness />);
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小陈",
      ),
    );
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "批阅",
      )!,
    );
    const textarea = (await waitFor(
      () => container.querySelector("textarea") as HTMLTextAreaElement,
    ))!;
    fireEvent.change(textarea, { target: { value: "给A的评语" } });
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "保存评语",
      )!,
    );
    await waitFor(() =>
      expect(
        state.requests.some(
          (request) =>
            request.url === "/api/items/item-1/grade" &&
            request.method === "POST",
        ),
      ).toBe(true),
    );
    // Switch to another student while the write is still pending.
    fireEvent.click(screen.getByRole("button", { name: /下一位/ }));
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小何",
      ),
    );
    const nextTextarea = (await waitFor(
      () => container.querySelector("textarea") as HTMLTextAreaElement,
    ))!;
    expect(nextTextarea.value).toBe("");
    slowGrade.resolve();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const posts = state.requests.filter(
      (request) =>
        request.url === "/api/items/item-1/grade" && request.method === "POST",
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({
      submission: "sub-1",
      review: "给A的评语",
    });
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "小何",
    );
    expect(container.textContent).not.toContain("已保存教师评语");
    expect(nextTextarea.value).toBe("");
    // Going back shows the saved comment for the first student only.
    fireEvent.click(screen.getByRole("button", { name: /上一位/ }));
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小陈",
      ),
    );
    await waitFor(() =>
      expect(container.textContent).toContain("当前评语：给A的评语"),
    );
    expect(
      (container.querySelector("textarea") as HTMLTextAreaElement).value,
    ).toBe("");
  });

  it("keeps unsaved drafts per student and preserves the active exercise while switching", async () => {
    const rows = [
      {
        item: "item-1",
        stage: "annotation",
        metadata: { title: "练习一" },
        students: [
          {
            actor: "u1",
            copy: "copy-1",
            submission: "sub-1",
            version: "work-1",
            report: gradeReport(),
          },
        ],
      },
      {
        item: "item-2",
        stage: "annotation",
        metadata: { title: "练习二" },
        students: [
          {
            actor: "u1",
            copy: "copy-12",
            submission: "sub-3",
            version: "work-3",
            report: null,
          },
        ],
      },
    ];
    const { fetchMock } = teacherServer({
      rows,
      submissions: {
        "item-2:sub-3": {
          id: "sub-3",
          stage: "annotation",
          version: "work-3",
          actor: "u1",
          copy: "copy-12",
          body: workDocC,
          created: "2026-01-01T10:10:00Z",
        },
      },
      grades: { "item-2:sub-3": [] },
      replays: {},
    });
    vi.stubGlobal("fetch", fetchMock);
    sessionStorage.setItem(
      "arg.teaching.view.t1",
      JSON.stringify({ scopeItem: "item-1", query: "", statusFilter: "all" }),
    );
    const { container } = render(<TeacherHarness />);
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小陈 · 练习一",
      ),
    );
    const trigger = container.querySelector(
      '[role="combobox"][aria-label="当前练习"]',
    );
    expect(trigger).not.toBeNull();
    chooseByLabel(container, "当前练习", "练习二");
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小陈 · 练习二",
      ),
    );
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.doc,
    ).toBe("子丑寅卯");
    expect(container.textContent).toContain("练习二");
  });
});

describe("teaching diff descriptions", () => {
  it("names both labels and relation expressions for student and teacher clarity", () => {
    const work = makeDoc(
      "甲乙丙丁",
      "work-1",
      [
        { id: "w1", span: [0, 2], label: "SF" },
        { id: "w2", span: [2, 4], label: "SM" },
      ],
      [{ id: "r1", kind: "S", args: ["w1", "w2"] }],
    );
    const reference = makeDoc(
      "甲乙丙丁",
      "answer-1",
      [
        { id: "a1", span: [0, 2], label: "SF" },
        { id: "a2", span: [2, 4], label: "SF" },
      ],
      [{ id: "ar1", kind: "S", args: ["a1", "a2"] }],
    );
    const report = {
      ...gradeReport(),
      workVersion: "work-1",
      differences: {
        ...gradeReport().differences,
        boundaries: { matched: [], missing: ["a1"], review: [], extra: ["w1"] },
        labels: {
          matched: 0,
          different: [{ answer: "a2", work: "w2", label: false }],
        },
        relations: {
          matched: [],
          missing: ["ar1"],
          extra: ["r1"],
          unresolved: [],
        },
      },
    };
    const items = buildTeachingDiffItems(report as never, work, reference);
    const labelItem = items.find((item) => item.group.startsWith("标签"));
    expect(labelItem?.text).toContain(teachingLabelName(work, "SM"));
    expect(labelItem?.text).toContain(teachingLabelName(reference, "SF"));
    expect(teachingElementText(work, "r1")).toContain("S(P1");
    expect(items.some((item) => item.side === "reference")).toBe(true);
    expect(items.some((item) => item.side === "work")).toBe(true);
  });
});
describe("teacher continuous review for a large class", () => {
  it("walks a 30-student class with previous and next from the first to the last student", async () => {
    const pad = (index: number) => String(index).padStart(2, "0");
    const students = Array.from({ length: 30 }, (_, index) => {
      const id = pad(index + 1);
      return {
        actor: "u" + id,
        copy: "copy-" + id,
        submission: "sub-" + id,
        version: "work-" + id,
        report: null,
      };
    });
    const submissions: Record<string, unknown> = {};
    const grades: Record<string, unknown[]> = {};
    for (let index = 1; index <= 30; index += 1) {
      const id = pad(index);
      submissions[`item-1:sub-${id}`] = {
        id: `sub-${id}`,
        stage: "annotation",
        version: `work-${id}`,
        actor: `u${id}`,
        copy: `copy-${id}`,
        body: workDocA,
        created: "2026-01-01T10:00:00Z",
      };
      grades[`item-1:sub-${id}`] = [];
    }
    const { fetchMock } = teacherServer({
      rows: [
        {
          item: "item-1",
          stage: "annotation",
          metadata: { title: "大班练习" },
          students,
        },
      ] as never,
      people: Array.from({ length: 30 }, (_, index) => ({
        actor: "u" + pad(index + 1),
        display: "学生" + pad(index + 1),
      })),
      submissions,
      grades,
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(
      <TeacherHarness initial={{ itemId: "item-1", submission: "sub-01" }} />,
    );
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "学生01",
      ),
    );
    expect(screen.getByRole("button", { name: /上一位/ })).toBeDisabled();
    for (let index = 2; index <= 30; index += 1) {
      fireEvent.click(screen.getByRole("button", { name: /下一位/ }));
      const name = "学生" + pad(index);
      await waitFor(() =>
        expect(container.querySelector(".stub-title")?.textContent).toContain(
          name,
        ),
      );
    }
    expect(screen.getByRole("button", { name: /下一位/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /上一位/ })).not.toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /上一位/ }));
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "学生29",
      ),
    );
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "大班练习",
    );
  });
});
describe("teacher replay stays read-only", () => {
  it("drives historical documents without issuing any write requests", async () => {
    const { state, fetchMock } = teacherServer({
      replays: {
        "item-1:copy-1": {
          events: [
            {
              seq: 1,
              atMs: 1767225600000,
              action: { kind: "checkpoint", version: "work-1", changes: {} },
            },
          ],
          gaps: [],
          paused: [],
          versions: [workDocA],
        },
      },
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<TeacherHarness />);
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "小陈",
      ),
    );
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "回放",
      )!,
    );
    await waitFor(() =>
      expect(container.querySelector(".replay-badge")).not.toBeNull(),
    );
    const replayEditor = container.querySelector(".editor-stub") as HTMLElement;
    expect(replayEditor.dataset.readonly).toBe("true");
    expect(replayEditor.dataset.locked).toBe("true");
    expect(replayEditor.dataset.exportDisabled).toBe("true");
    expect(replayEditor.dataset.doc).toBe("甲乙丙丁");
    expect(container.querySelector(".stub-title")?.textContent).toContain(
      "版本回放",
    );
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "版本回放",
      ),
    );
    const writes = state.requests.filter(
      (request) =>
        request.method !== "GET" && !request.url.endsWith("/learning/query"),
    );
    expect(writes).toEqual([]);
  });
});
