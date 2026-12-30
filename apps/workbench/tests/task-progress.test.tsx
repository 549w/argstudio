// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TaskPage } from "../src/features/tasks/TaskPage";

const { Response } = globalThis;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const response = (body: unknown, status = 200) =>
  Response.json(body, { status });

const managementCapabilities = {
  isCreator: true,
  manage: true,
  manageManagers: true,
  invite: true,
  addDocuments: true,
  allocate: true,
  manageReviewers: true,
  manageSchedule: true,
  manageSubmissions: true,
  removeParticipants: true,
  review: false,
};

function assignmentFields(
  actor: string,
  role: string,
  submitted: string | null = null,
) {
  return {
    id: "copy-" + actor,
    actor,
    role,
    taskId: "t1",
    title: "项目",
    creator: "老师",
    creatorId: "teacher",
    inviter: "老师",
    stage: "annotation",
    closed: false,
    deadline: null,
    documentId: "doc-" + actor,
    taskDocumentId: "item-1",
    versionId: "v1",
    submittedVersionId: submitted,
    epoch: 0,
    workflow: false,
    finalized: false,
    reviewReady: false,
    assignedCount: 1,
    submittedCount: submitted ? 1 : 0,
    effectiveSubmittedCount: submitted ? 1 : 0,
    exported: false,
    actions: { save: true, submit: true, compare: false, decide: false },
  };
}

it("shows task phases, filters documents, manages members and runs balanced assignment", async () => {
  const requests: { method: string; url: string; body: any }[] = [];
  const rows = [
    {
      id: "item-1",
      stage: "annotation",
      epoch: 0,
      deadline: null,
      closed: false,
      final: null,
      participants: [assignmentFields("u1", "annotator", "submitted-1")],
      documentId: "doc-1",
      kind: "原始判决书",
      metadata: {
        title: "劳动合同纠纷判决书",
        kind: "原始判决书",
        category: "民事",
        cause: "劳务合同纠纷",
      },
      assigned: 1,
      submitted: 1,
      effectiveSubmitted: 1,
      reviewers: 0,
      exported: false,
      lesson: null,
    },
    {
      id: "item-2",
      stage: "annotation",
      epoch: 0,
      deadline: null,
      closed: false,
      final: null,
      participants: [],
      documentId: "doc-2",
      kind: "原始判决书",
      metadata: {
        title: "买卖合同纠纷判决书",
        kind: "原始判决书",
        category: "民事",
        cause: "买卖合同纠纷",
      },
      assigned: 0,
      submitted: 0,
      effectiveSubmitted: 0,
      reviewers: 0,
      exported: false,
      lesson: null,
    },
  ];
  const participants = [
    {
      invitation: "i1",
      actor: "u1",
      display: "小陈",
      avatar: null,
      taskReviewer: false,
      role: "annotator",
      assignments: ["copy-u1"],
    },
    {
      invitation: "i2",
      actor: "u2",
      display: "小周",
      avatar: null,
      taskReviewer: false,
      role: "annotator",
      assignments: [],
    },
  ];
  const managers = [
    {
      actor: "teacher",
      display: "老师",
      avatar: null,
      taskReviewer: false,
      creator: true,
    },
    {
      actor: "u1",
      display: "小陈",
      avatar: null,
      taskReviewer: false,
      creator: false,
    },
  ];
  const schedule = {
    taskId: "t1",
    deadline: null,
    submissionClosed: false,
    expired: false,
    open: true,
    epoch: 0,
    capabilities: managementCapabilities,
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, url, body });
    if (url.endsWith("/progress")) return response(rows);
    if (url.endsWith("/participants")) return response(participants);
    if (url.endsWith("/managers")) return response(managers);
    if (url.endsWith("/schedule")) return response(schedule);
    if (url.endsWith("/invitations")) return response([]);
    if (url.endsWith("/annotators")) return response({ ok: true });
    if (url.endsWith("/allocations/batch"))
      return response({
        mode: body?.mode ?? "balanced",
        preview: false,
        created: [
          { actor: "u2", item: "item-1", copy: "c1" },
          { actor: "u1", item: "item-2", copy: "c2" },
          { actor: "teacher", item: "item-2", copy: "c3" },
        ],
        planned: [
          { actor: "u2", item: "item-1" },
          { actor: "u1", item: "item-2" },
          { actor: "teacher", item: "item-2" },
        ],
        skipped: [],
        counts: [
          { actor: "u1", before: 1, added: 1, total: 2 },
          { actor: "u2", before: 0, added: 1, total: 1 },
          { actor: "teacher", before: 0, added: 1, total: 1 },
        ],
        totals: {
          items: 2,
          slots: 3,
          additions: 3,
          skippedItems: 0,
          preview: false,
        },
      });
    if (url.endsWith("/roles")) return response({ ok: true });
    throw new Error(`Unexpected ${method} ${url}`);
  });
  const task = {
    id: "t1",
    title: "项目",
    created: true,
    canManage: true,
    participating: false,
    teaching: false,
    workflow: false,
    creator: "老师",
    creatorId: "teacher",
  };
  const { container } = render(
    <TaskPage
      token="teacher"
      task={task as any}
      tasks={[task as any]}
      documents={[] as any}
      onClose={() => undefined}
      onUnauthorized={() => undefined}
      onChanged={() => undefined}
      onNewTask={() => undefined}
      onExport={() => undefined}
    />,
  );
  const textShown = (text: string) =>
    waitFor(() => expect(container.textContent).toContain(text));
  await textShown("劳动合同纠纷判决书");
  await textShown("买卖合同纠纷判决书");
  // Phase bar: prepare 1, review 1 (all annotators submitted); nodes are informational only.
  const phaseBar = container.querySelector(".arg-task-progress")!;
  expect(phaseBar.getAttribute("aria-label")).toBe("科研任务阶段进度");
  const phases = [...phaseBar.querySelectorAll(".arg-phase-step")];
  expect(
    phases.map((step) => ({
      label: step.querySelector(".arg-phase-label")?.textContent,
      count: step.querySelector(".arg-phase-count")?.textContent,
      hint: step.querySelector(".arg-phase-hint")?.textContent,
    })),
  ).toEqual([
    { label: "任务准备", count: "1", hint: "未分配 1 份" },
    { label: "独立标注", count: "0", hint: "待开始" },
    { label: "审核裁定", count: "1", hint: "1 份待定稿" },
    { label: "成果输出", count: "0", hint: "待开始" },
  ]);
  expect(phaseBar.querySelector("button")).toBeNull();
  const docRows = () => container.querySelector(".doc-rows")?.textContent ?? "";
  fireEvent.click(phases[1]!);
  expect(docRows()).toContain("劳动合同纠纷判决书");
  expect(docRows()).toContain("买卖合同纠纷判决书");
  expect(screen.queryByRole("button", { name: "清除阶段筛选" })).toBeNull();
  // Metadata filters combine and clear selection on change.
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === "筛选",
    )!,
  );
  await waitFor(() =>
    expect(
      container.querySelector('select[aria-label="按案由筛选"]'),
    ).not.toBeNull(),
  );
  const cause = container.querySelector(
    'select[aria-label="按案由筛选"]',
  ) as HTMLSelectElement;
  fireEvent.change(cause, { target: { value: "劳务合同纠纷" } });
  await waitFor(() => expect(docRows()).not.toContain("买卖合同纠纷判决书"));
  expect(docRows()).toContain("劳动合同纠纷判决书");
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === "清除全部",
    )!,
  );
  await waitFor(() => expect(docRows()).toContain("买卖合同纠纷判决书"));
  // Document annotator list only contains actual annotators.
  const faces = container.querySelector(
    'button[aria-label="劳动合同纠纷判决书标注人员"]',
  ) as HTMLButtonElement;
  expect(faces.textContent).toContain("小");
  fireEvent.click(faces);
  const annotatorDialog = await waitFor(() =>
    screen.getByRole("dialog", { name: /劳动合同纠纷判决书 · 标注人员/ }),
  );
  await waitFor(() => expect(annotatorDialog.textContent).toContain("小陈"));
  fireEvent.click(
    within(annotatorDialog).getByRole("button", { name: "＋ 添加标注人员" }),
  );
  const candidate = await waitFor(() => {
    const label = [...annotatorDialog.querySelectorAll("label")].find(
      (element) => element.textContent?.includes("小周"),
    );
    expect(label).toBeDefined();
    return label!;
  });
  fireEvent.click(candidate.querySelector("input")!);
  fireEvent.click(
    within(annotatorDialog).getByRole("button", { name: "添加（1）" }),
  );
  await waitFor(() =>
    expect(
      requests.some(
        (request) =>
          request.method === "POST" &&
          request.url.endsWith("/annotators") &&
          JSON.stringify(request.body) ===
            JSON.stringify({ actors: ["u2"], items: ["item-1"] }),
      ),
    ).toBe(true),
  );
  fireEvent.click(
    within(annotatorDialog).getByRole("button", { name: "关闭" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: /劳动合同纠纷判决书 · 标注人员/ }),
    ).toBeNull(),
  );
  // Participants tab keeps a single member list with icon actions and more menu.
  const nav = container.querySelector('nav[aria-label="任务管理"]')!;
  const tab = (prefix: string) =>
    [...nav.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith(prefix),
    )!;
  fireEvent.click(tab("参与者"));
  await waitFor(() =>
    expect(container.querySelector(".member-row")).not.toBeNull(),
  );
  await textShown("标注 1/1");
  expect(container.textContent).not.toContain("邀请裁定者");
  const more = container.querySelector(
    'button[aria-label="小陈的更多操作"]',
  ) as HTMLButtonElement;
  expect(more).not.toBeNull();
  fireEvent.click(more);
  await textShown("分配文书");
  fireEvent.click(
    container.querySelector(
      'button[aria-label="小周的更多操作"]',
    ) as HTMLButtonElement,
  );
  await textShown("从任务中移除");
  fireEvent.click(
    container.querySelector(
      'button[aria-label="设为裁定者"]',
    ) as HTMLButtonElement,
  );
  await waitFor(() =>
    expect(
      requests.some(
        (request) =>
          request.method === "POST" &&
          request.url.endsWith("/roles") &&
          request.body?.duty === "reviewer" &&
          request.body?.enabled === true,
      ),
    ).toBe(true),
  );
  // Back to documents: select all filtered and run balanced allocation.
  fireEvent.click(tab("文书"));
  await waitFor(() => expect(docRows()).toContain("买卖合同纠纷判决书"));
  const selectAll = container.querySelector(
    'input[aria-label="全选筛选结果"]',
  ) as HTMLInputElement;
  fireEvent.click(selectAll);
  await textShown("已选 2 份");
  fireEvent.click(
    [...container.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === "分配标注",
    )!,
  );
  const assignDialog = await waitFor(() =>
    screen.getByRole("dialog", { name: "分配标注" }),
  );
  await waitFor(() => expect(assignDialog.textContent).toContain("选择人员"));
  for (const checkbox of [
    ...assignDialog.querySelectorAll(".assign-person input"),
  ])
    fireEvent.click(checkbox);
  await waitFor(() =>
    expect(
      (
        within(assignDialog).getByRole("button", {
          name: "确认分配",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(within(assignDialog).getByRole("tab", { name: "均衡分配" }));
  await waitFor(() =>
    expect(assignDialog.textContent).toContain("每份文书的标注人数"),
  );
  // Existing assignments make the real projection uneven; show real counts.
  expect(assignDialog.textContent).toContain("预计各人实际标注量");
  expect(assignDialog.textContent).toContain("本次新增 3 个标注分配");
  expect(assignDialog.textContent).not.toContain("预计每人标注");
  fireEvent.click(
    within(assignDialog).getByRole("button", { name: "确认分配" }),
  );
  await waitFor(() =>
    expect(
      requests.some(
        (request) =>
          request.method === "POST" &&
          request.url.endsWith("/allocations/batch"),
      ),
    ).toBe(true),
  );
  const assignment = requests.find((request) =>
    request.url.endsWith("/allocations/batch"),
  )!;
  expect(assignment.body).toEqual({
    mode: "balanced",
    items: ["item-1", "item-2"],
    actors: ["u1", "u2", "teacher"],
    perItem: 2,
    preview: false,
  });
  expect(
    requests.some((request) => request.url.endsWith("/allocations/balanced")),
  ).toBe(false);
});
