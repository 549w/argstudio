// @vitest-environment happy-dom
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
  }) => (
    <div
      className="editor-stub"
      data-focus={props.focusTarget?.id ?? ""}
      data-doc={props.doc.source.text}
      data-readonly={String(props.readonly ?? false)}
      data-locked={String(props.locked ?? false)}
    >
      <span className="stub-title">{props.title}</span>
      <span className="stub-text">{props.doc.source.text}</span>
    </div>
  ),
}));

import { StudentFeedbackWorkspace } from "../src/features/teaching/StudentFeedbackWorkspace";
import { feedbackStateLabel } from "../src/features/teaching/teachingLabels";

const { Response } = globalThis;

afterEach(() => {
  cleanup();
  sessionStorage.clear();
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

const answerDoc = makeDoc(
  "参考答案原文",
  "answer-1",
  [
    { id: "a1", span: [0, 2], label: "SF" },
    { id: "a2", span: [2, 4], label: "SM" },
  ],
  [{ id: "ar1", kind: "S", args: ["a1", "a2"] }],
);
const workCurrent = makeDoc("当前作答原文", "work-current", [
  { id: "w1", span: [0, 2], label: "SF" },
  { id: "w2", span: [2, 4], label: "SX" as never },
]);
const workS1 = makeDoc("第一次提交原文", "work-1", [
  { id: "w1", span: [0, 2], label: "SF" },
  { id: "w2", span: [2, 4], label: "SM" },
]);
const workS2 = makeDoc("第二次提交原文", "work-2", [
  { id: "w1", span: [0, 2], label: "SF" },
]);

function gradeReport(workVersion: string, review?: string) {
  return {
    method: "rules",
    answerVersion: "answer-1",
    answerRef: "ref-1",
    workVersion,
    reference: answerDoc,
    differences: {
      boundaries: {
        matched: [],
        missing: ["a1"],
        review: [],
        extra: ["w1"],
      },
      labels: {
        matched: 1,
        different: [{ answer: "a1", work: "w1", label: false }],
      },
      relations: {
        matched: [],
        missing: ["ar1"],
        extra: [],
        unresolved: [],
      },
      metrics: {
        boundaries: {
          rate: 0.5,
          matched: 2,
          answerCount: 4,
          workCount: 4,
          sampleSize: 8,
          missing: 1,
          extra: 1,
          review: 0,
          basis: "2×精确区间匹配数/(参考命题数+提交命题数)",
        },
        labels: {
          rate: 1,
          matched: 2,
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

type FeedbackEntry = {
  report: ReturnType<typeof gradeReport>;
  answer?: ArgumentDocument;
  status?: number;
};

type StudentServerConfig = {
  policy?: { feedback: "live" | "submitted" | "manual"; record: boolean };
  released?: boolean;
  submissions?: {
    id: string;
    version: string;
    stage: string;
    created: string;
  }[];
  assignment?: Record<string, unknown>;
  openStatus?: number;
  document?: ArgumentDocument;
  feedback?: Record<string, FeedbackEntry>;
  versions?: Record<string, ArgumentDocument>;
  delays?: Record<string, Promise<void>>;
};

function studentServer(config: StudentServerConfig = {}) {
  const state = {
    policy: config.policy ?? { feedback: "submitted", record: true },
    released: config.released ?? false,
    requests: [] as { url: string; method: string; body: any }[],
  };
  const assignment = {
    id: "a1",
    taskId: "t1",
    title: "练习一",
    documentId: "doc-1",
    versionId: workCurrent.versionId,
    role: "annotator",
    stage: "annotation",
    closed: false,
    finalized: false,
    taskDocumentId: "item-1",
    submittedVersionId: config.submissions?.at(-1)?.version ?? null,
    actions: { save: true, submit: true, compare: false, decide: false },
    ...(config.assignment ?? {}),
  };
  const submissions = config.submissions ?? [];
  const versions = {
    [workCurrent.versionId]: config.document ?? workCurrent,
    [workS1.versionId]: workS1,
    [workS2.versionId]: workS2,
    ...(config.versions ?? {}),
  } as Record<string, ArgumentDocument>;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    state.requests.push({ url, method, body });
    const delay = config.delays?.[`${method} ${url}`];
    if (delay) await delay;
    if (url === "/api/assignments/a1" && method === "GET") {
      if (config.openStatus) return response({}, config.openStatus);
      return response({ assignment, document: config.document ?? workCurrent });
    }
    if (url === "/api/assignments/a1/policy" && method === "GET") {
      return response({ policy: state.policy, released: state.released });
    }
    if (url === "/api/assignments/a1/history" && method === "GET") {
      return response({ versions: [], submissions });
    }
    if (url === "/api/assignments/a1/feedback" && method === "POST") {
      const key = body?.submission ?? "live";
      const feedbackDelay = config.delays?.[`feedback:${key}`];
      if (feedbackDelay) await feedbackDelay;
      const entry = config.feedback?.[key];
      if (!entry) return response({ code: "FORBIDDEN" }, 403);
      if (entry.status && entry.status !== 200)
        return response({ code: "FORBIDDEN" }, entry.status);
      return response({
        answer: entry.answer ?? answerDoc,
        report: entry.report,
      });
    }
    const versionMatch = url.match(
      /^\/api\/assignments\/a1\/versions\/([^/]+)$/,
    );
    if (versionMatch && method === "GET") {
      const versionId = decodeURIComponent(versionMatch[1]!);
      const document = versions[versionId];
      return document ? response(document) : response({}, 404);
    }
    return response([]);
  });
  return { state, fetchMock, assignment, submissions };
}

function FeedbackHarness({
  onBack = vi.fn(),
  onTasks = vi.fn(),
}: {
  onBack?: (assignment: unknown) => void;
  onTasks?: () => void;
}) {
  return (
    <StudentFeedbackWorkspace
      token="student"
      assignmentId="a1"
      onBackToAssignment={onBack}
      onGoTasks={onTasks}
      onUnauthorized={() => undefined}
    />
  );
}

describe("student feedback workspace permissions", () => {
  it("shows submitted feedback read-only, scopes the teacher comment, locates differences and refreshes after a regrade", async () => {
    const report = gradeReport("work-1", "整体清楚，注意命题边界");
    const { state, fetchMock, assignment } = studentServer({
      policy: { feedback: "submitted", record: true },
      submissions: [
        {
          id: "s1",
          version: "work-1",
          stage: "annotation",
          created: "2026-01-01T10:00:00Z",
        },
      ],
      feedback: { s1: { report } },
    });
    const slowFeedback = deferred();
    const originalFetch = fetchMock.getMockImplementation()!;
    // Keep the feedback response pending to verify nothing leaks before it arrives.
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/assignments/a1/feedback") {
        state.requests.push({
          url,
          method: init?.method ?? "GET",
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        await slowFeedback.promise;
        return response({ answer: answerDoc, report });
      }
      return originalFetch(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onBack = vi.fn();
    const onTasks = vi.fn();
    const { container } = render(
      <FeedbackHarness onBack={onBack} onTasks={onTasks} />,
    );
    await waitFor(() =>
      expect(state.requests.some((r) => r.url.endsWith("/feedback"))).toBe(
        true,
      ),
    );
    expect(
      state.requests.find((r) => r.url.endsWith("/feedback"))?.body,
    ).toEqual({ submission: "s1" });
    // While feedback is pending no reference is exposed.
    expect(container.textContent).not.toContain("参考答案原文");
    expect(screen.queryByRole("tab", { name: "参考答案" })).toBeNull();
    slowFeedback.resolve();
    await waitFor(() =>
      expect(
        container.querySelector(".editor-stub")?.getAttribute("data-doc"),
      ).toBe("第一次提交原文"),
    );
    const editor = container.querySelector(".editor-stub") as HTMLElement;
    expect(editor.dataset.readonly).toBe("true");
    expect(editor.dataset.locked).toBe("true");
    expect(container.querySelector(".stub-title")?.textContent).toBe(
      "我的作答",
    );
    expect(screen.getByRole("tab", { name: "参考答案" })).toBeTruthy();
    expect(container.textContent).not.toContain("过程记录");
    // Open the feedback panel.
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "反馈",
      )!,
    );
    await waitFor(() =>
      expect(container.querySelector('[aria-label="教师评语"]')).not.toBeNull(),
    );
    const comment = container.querySelector('[aria-label="教师评语"]')!;
    expect(comment.textContent).toContain("整体清楚，注意命题边界");
    expect(comment.textContent).toContain("适用于本次提交整体");
    expect(container.textContent).toContain("命题边界 50%");
    expect(container.textContent).toContain("标签 100%");
    expect(container.textContent).toContain("关系 50%");
    expect(container.textContent).toContain("提交后立即反馈");
    // Continuing and tasks navigation are explicit.
    expect(container.textContent).toContain("仍可继续作答");
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "继续作答",
      )!,
    );
    expect(onBack).toHaveBeenCalledWith(
      expect.objectContaining({ id: assignment.id }),
    );
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "我的任务",
      )!,
    );
    expect(onTasks).toHaveBeenCalledTimes(1);
    // Differences locate objects in the right document and view.
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "差异",
      )!,
    );
    await waitFor(() =>
      expect(container.querySelectorAll(".diff-item").length).toBeGreaterThan(
        0,
      ),
    );
    const missing = [...container.querySelectorAll(".diff-item")].find(
      (button) =>
        button.textContent?.includes("参考答案有而作答缺少") &&
        button.textContent?.includes("P1"),
    ) as HTMLButtonElement;
    expect(missing).toBeTruthy();
    fireEvent.click(missing);
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toContain(
        "参考答案",
      ),
    );
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.focus,
    ).toBe("a1");
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.doc,
    ).toBe("参考答案原文");
    // Label differences explain both outcomes.
    const labelItem = [...container.querySelectorAll(".diff-item")].find(
      (button) => button.textContent?.includes("标签"),
    );
    expect(labelItem?.textContent).toContain("≠");
    // Refresh picks up a teacher regrade.
    report.review = "重新批改后的评语";
    fireEvent.click(
      [...container.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("刷新反馈"),
      )!,
    );
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "反馈",
      )!,
    );
    await waitFor(() =>
      expect(container.textContent).toContain("重新批改后的评语"),
    );
    expect(
      state.requests.filter((r) => r.url.endsWith("/feedback")).length,
    ).toBeGreaterThanOrEqual(2);
    // Never calls teacher-only endpoints or answer endpoints.
    expect(
      state.requests.some(
        (r) =>
          r.url.includes("/items/") ||
          r.url.includes("/grades/") ||
          r.url.includes("/replay/") ||
          r.url.includes("/answer"),
      ),
    ).toBe(false);
    expect(feedbackStateLabel("submitted", false)).toBe("提交后立即反馈");
  });

  it("hides unpublished manual feedback and all reference data until release", async () => {
    const report = gradeReport("work-1", "发布后的评语");
    const { state, fetchMock } = studentServer({
      policy: { feedback: "manual", record: true },
      released: false,
      submissions: [
        {
          id: "s1",
          version: "work-1",
          stage: "annotation",
          created: "2026-01-01T10:00:00Z",
        },
      ],
      feedback: { s1: { report } },
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<FeedbackHarness />);
    await waitFor(() =>
      expect(
        container.querySelector(".editor-stub")?.getAttribute("data-doc"),
      ).toBe("当前作答原文"),
    );
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "反馈",
      )!,
    );
    await waitFor(() =>
      expect(container.textContent).toContain("教师尚未发布反馈。"),
    );
    expect(container.querySelector(".stub-title")?.textContent).toBe(
      "我的当前作答",
    );
    expect(container.textContent).not.toContain("参考答案原文");
    expect(container.textContent).not.toContain("发布后的评语");
    expect(screen.queryByRole("tab", { name: "参考答案" })).toBeNull();
    expect(
      state.requests.some(
        (r) =>
          r.url.endsWith("/feedback") ||
          r.url.includes("/versions/") ||
          r.url.includes("/answer"),
      ),
    ).toBe(false);
    // Teacher releases the feedback; refresh reveals it.
    state.released = true;
    fireEvent.click(
      [...container.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("刷新反馈"),
      )!,
    );
    await waitFor(() =>
      expect(container.querySelector(".stub-title")?.textContent).toBe(
        "我的作答",
      ),
    );
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.doc,
    ).toBe("第一次提交原文");
    expect(container.textContent).toContain("发布后的评语");
    expect(container.textContent).toContain("教师手动发布反馈（已发布）");
    expect(screen.getByRole("tab", { name: "参考答案" })).toBeTruthy();
  });

  it("previews live feedback before submission without requiring a submission id", async () => {
    const report = gradeReport("work-current", "实时反馈评语");
    const { state, fetchMock } = studentServer({
      policy: { feedback: "live", record: true },
      submissions: [],
      feedback: { live: { report } },
      versions: { "work-current": workCurrent },
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<FeedbackHarness />);
    await waitFor(() =>
      expect(
        container.querySelector(".editor-stub")?.getAttribute("data-doc"),
      ).toBe("当前作答原文"),
    );
    const feedbackRequests = state.requests.filter((r) =>
      r.url.endsWith("/feedback"),
    );
    expect(feedbackRequests).toHaveLength(1);
    expect(feedbackRequests[0]!.body).toEqual({});
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "反馈",
      )!,
    );
    await waitFor(() =>
      expect(container.textContent).toContain("实时反馈评语"),
    );
    expect(container.textContent).toContain("实时反馈");
    expect(screen.getByRole("tab", { name: "参考答案" })).toBeTruthy();
  });

  it("ignores out-of-order responses when switching submission versions", async () => {
    const slowS1 = deferred();
    const reportS1 = gradeReport("work-1", "第一次评语");
    const reportS2 = gradeReport("work-2", "第二次评语");
    const { state, fetchMock } = studentServer({
      policy: { feedback: "submitted", record: true },
      submissions: [
        {
          id: "s1",
          version: "work-1",
          stage: "annotation",
          created: "2026-01-01T10:00:00Z",
        },
        {
          id: "s2",
          version: "work-2",
          stage: "annotation",
          created: "2026-01-02T10:00:00Z",
        },
      ],
      feedback: { s1: { report: reportS1 }, s2: { report: reportS2 } },
      delays: { "feedback:s1": slowS1.promise },
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<FeedbackHarness />);
    await waitFor(() =>
      expect(
        container.querySelector(".editor-stub")?.getAttribute("data-doc"),
      ).toBe("第二次提交原文"),
    );
    fireEvent.click(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "反馈",
      )!,
    );
    await waitFor(() => expect(container.textContent).toContain("第二次评语"));
    const trigger = container.querySelector(
      '[role="combobox"][aria-label="提交版本"]',
    );
    expect(trigger).not.toBeNull();
    // Switch to the first submission (delayed), then back to the second.
    chooseByLabel(container, "提交版本", "第 1 次提交");
    await waitFor(() =>
      expect(state.requests.some((r) => r.body?.submission === "s1")).toBe(
        true,
      ),
    );
    expect(container.textContent).not.toContain("第二次评语");
    chooseByLabel(container, "提交版本", "第 2 次提交");
    await waitFor(() => expect(container.textContent).toContain("第二次评语"));
    slowS1.resolve();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(container.textContent).toContain("第二次评语");
    expect(container.textContent).not.toContain("第一次评语");
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.doc,
    ).toBe("第二次提交原文");
    // Selecting the first version now loads its own feedback.
    chooseByLabel(container, "提交版本", "第 1 次提交");
    await waitFor(() => expect(container.textContent).toContain("第一次评语"));
    expect(
      (container.querySelector(".editor-stub") as HTMLElement).dataset.doc,
    ).toBe("第一次提交原文");
    expect(
      state.requests
        .filter((r) => r.url.endsWith("/feedback"))
        .map((r) => r.body?.submission),
    ).toContain("s1");
  });

  it("denies unavailable assignments and hides feedback when the server refuses", async () => {
    const { state, fetchMock } = studentServer({ openStatus: 403 });
    vi.stubGlobal("fetch", fetchMock);
    const onTasks = vi.fn();
    const { container, unmount } = render(
      <FeedbackHarness onTasks={onTasks} />,
    );
    await waitFor(() =>
      expect(container.textContent).toContain("暂时无法查看这次练习的反馈。"),
    );
    expect(
      state.requests.some(
        (r) => r.url.endsWith("/feedback") || r.url.includes("/versions/"),
      ),
    ).toBe(false);
    fireEvent.click(
      [...container.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("返回我的任务"),
      )!,
    );
    expect(onTasks).toHaveBeenCalledTimes(1);
    unmount();

    const refused = studentServer({
      policy: { feedback: "submitted", record: true },
      submissions: [
        {
          id: "s1",
          version: "work-1",
          stage: "annotation",
          created: "2026-01-01T10:00:00Z",
        },
      ],
    });
    vi.stubGlobal("fetch", refused.fetchMock);
    const second = render(<FeedbackHarness />);
    await waitFor(() =>
      expect(second.container.textContent).toContain(
        "反馈暂不可查看或尚未发布，请刷新后重试。",
      ),
    );
    expect(second.container.textContent).not.toContain("参考答案原文");
    expect(screen.queryByRole("tab", { name: "参考答案" })).toBeNull();
  });
});
