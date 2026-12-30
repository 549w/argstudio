// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive } from "vue";
import { afterEach, expect, it, vi } from "vitest";

const { document, Response, Event } = globalThis;

let app;
let root;
afterEach(() => {
  app?.unmount();
  root?.remove();
  app = root = undefined;
  vi.unstubAllGlobals();
});

function mount(component, props) {
  root = document.createElement("div");
  document.body.append(root);
  const reactiveProps = reactive(props);
  app = createApp({ render: () => h(component, { ...reactiveProps }) });
  app.mount(root);
  return reactiveProps;
}
const response = (body, status = 200) => Response.json(body, { status });
const findButton = (label) =>
  [...root.querySelectorAll("button")].find(
    (element) => element.textContent.trim() === label,
  );
function button(label) {
  const element = findButton(label);
  expect(element, label).toBeDefined();
  return element;
}
const textShown = (text) =>
  vi.waitFor(() => expect(root.textContent).toContain(text));

function assignmentFields(actor, role, submitted = null) {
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
  const requests = [];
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
  vi.stubGlobal("fetch", async (url, init) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, url, body });
    if (url.endsWith("/progress")) return response(rows);
    if (url.endsWith("/participants")) return response(participants);
    if (url.endsWith("/managers"))
      return response([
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
      ]);
    if (url.endsWith("/invitations")) return response([]);
    if (url.endsWith("/annotators")) return response({ ok: true });
    if (url.endsWith("/allocations/balanced"))
      return response({
        created: [
          { actor: "u2", item: "item-1", copy: "c1" },
          { actor: "u1", item: "item-2", copy: "c2" },
        ],
        skipped: [],
        counts: [
          { actor: "u1", before: 1, added: 1, total: 2 },
          { actor: "u2", before: 0, added: 2, total: 2 },
        ],
      });
    if (url.endsWith("/managers")) return response({ ok: true });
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
  const { default: TaskPage } = await import("../src/TaskPage.vue");
  mount(TaskPage, { token: "teacher", task, tasks: [task], documents: [] });
  await textShown("劳动合同纠纷判决书");
  await textShown("买卖合同纠纷判决书");
  // Phase bar: prepare 1, annotate 1; clicking toggles stage filtering.
  const phases = [...root.querySelectorAll(".phase-step .phase-item")];
  expect(phases.map((item) => item.getAttribute("aria-label"))).toEqual([
    expect.stringContaining("任务准备 · 进行中 · 未分配 1 份"),
    expect.stringContaining("独立标注 · 进行中 · 1 份"),
    expect.stringContaining("审核裁定"),
    expect.stringContaining("成果输出"),
  ]);
  const docRows = () => root.querySelector(".doc-rows")?.textContent ?? "";
  phases[1].click();
  await nextTick();
  expect(docRows()).toContain("劳动合同纠纷判决书");
  expect(docRows()).not.toContain("买卖合同纠纷判决书");
  expect(findButton("清除阶段筛选")).toBeDefined();
  phases[1].click();
  await nextTick();
  expect(docRows()).toContain("买卖合同纠纷判决书");
  // Metadata filters combine and clear selection on change.
  const cause = root.querySelector('select[aria-label="按案由筛选"]');
  cause.value = "劳务合同纠纷";
  cause.dispatchEvent(new Event("change"));
  await nextTick();
  expect(docRows()).toContain("劳动合同纠纷判决书");
  expect(docRows()).not.toContain("买卖合同纠纷判决书");
  button("清除筛选").click();
  await nextTick();
  expect(docRows()).toContain("买卖合同纠纷判决书");
  // Document annotator list only contains actual annotators.
  const faces = root.querySelector(
    'button[aria-label="劳动合同纠纷判决书标注人员"]',
  );
  expect(faces.textContent).toContain("小");
  faces.click();
  await nextTick();
  await textShown("小陈");
  const dialog = root.querySelector("dialog[open]");
  expect(dialog).not.toBeNull();
  button("＋ 添加标注人员").click();
  await nextTick();
  const candidate = [...root.querySelectorAll("dialog[open] label")].find(
    (label) => label.textContent.includes("小周"),
  );
  expect(candidate).toBeDefined();
  candidate.querySelector("input").click();
  await nextTick();
  button("添加（1）").click();
  await vi.waitFor(() =>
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
  root.querySelector("dialog[open] button[aria-label='关闭']").click();
  await nextTick();
  // Participants tab keeps a single member list with icon actions and more menu.
  button("参与者").click();
  await vi.waitFor(() =>
    expect(root.querySelector(".member-row")).not.toBeNull(),
  );
  await textShown("标注 1/1");
  expect(root.textContent).not.toContain("邀请裁定者");
  const more = root.querySelector('button[aria-label="小陈的更多操作"]');
  expect(more).not.toBeNull();
  more.click();
  await nextTick();
  expect(root.textContent).toContain("分配文书");
  root.querySelector('button[aria-label="小周的更多操作"]').click();
  await nextTick();
  expect(root.textContent).toContain("从任务中移除");
  root.querySelector('button[aria-label="设为裁定者"]').click();
  await vi.waitFor(() =>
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
  button("文书").click();
  await vi.waitFor(() => expect(docRows()).toContain("买卖合同纠纷判决书"));
  const selectAll = root.querySelector('input[aria-label="全选筛选结果"]');
  selectAll.checked = true;
  selectAll.dispatchEvent(new Event("change"));
  await nextTick();
  expect(root.textContent).toContain("已选 2 份");
  button("分配标注").click();
  await textShown("选择人员");
  for (const checkbox of root.querySelectorAll(".assign-person input")) {
    checkbox.click();
    await nextTick();
  }
  await nextTick();
  button("均衡分配").click();
  await nextTick();
  expect(root.textContent).toContain("每份文书的标注人数");
  // Existing assignments make the real projection uneven; show real counts.
  expect(root.textContent).toContain("预计各人实际标注量");
  expect(root.textContent).toContain("本次新增 3 个标注分配");
  expect(root.textContent).not.toContain("预计每人标注");
  button("确认分配").click();
  await vi.waitFor(() =>
    expect(
      requests.some(
        (request) =>
          request.method === "POST" &&
          request.url.endsWith("/allocations/balanced"),
      ),
    ).toBe(true),
  );
  const balanced = requests.find((request) =>
    request.url.endsWith("/allocations/balanced"),
  );
  expect(balanced.body).toEqual({
    actors: ["u1", "u2", "teacher"],
    items: ["item-1", "item-2"],
    perItem: 2,
  });
});
