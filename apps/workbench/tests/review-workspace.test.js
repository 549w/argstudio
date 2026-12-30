// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import labor from "../../../packages/contracts/examples/labor.json";

vi.mock("../src/ArgumentCanvas.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    default: defineComponent({
      name: "ArgumentCanvasStub",
      setup() {
        return () => h("div", { class: "canvas-stub" });
      },
    }),
  };
});

import ReviewWorkspace from "../src/ReviewWorkspace.vue";

const { document, Response, Event } = globalThis;
let app;
let root;
afterEach(() => {
  app?.unmount();
  root?.remove();
  app = root = undefined;
  vi.unstubAllGlobals();
});

function mount(props) {
  root = document.createElement("div");
  document.body.append(root);
  const reactiveProps = reactive(props);
  app = createApp({ render: () => h(ReviewWorkspace, { ...reactiveProps }) });
  app.mount(root);
  return reactiveProps;
}
function response(body, status = 200) {
  return Response.json(body, { status });
}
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

function draftDoc(annotations = []) {
  return {
    ...labor,
    versionId: "D1",
    annotations,
    relations: [],
  };
}
const rowA = {
  id: "s1",
  actor: "student-a",
  display: "小陈",
  version: "V1",
  body: {
    ...labor,
    versionId: "V1",
    annotations: labor.annotations.slice(0, 2),
    relations: [],
  },
};
const rowB = {
  id: "s2",
  actor: "student-b",
  display: "小周",
  version: "V2",
  body: {
    ...labor,
    versionId: "V2",
    annotations: labor.annotations.slice(0, 3),
    relations: [],
  },
};

function scenario(overrides = {}) {
  const comparison = {
    stage: "cut",
    epoch: 4,
    current: null,
    closed: false,
    ready: true,
    assigned: 2,
    submitted: 2,
    notes: [],
    decisions: [],
    agreement: [{ actors: ["student-a", "student-b"], ratio: 0.8, warn: true }],
    rows: [rowA, rowB],
    ...overrides,
  };
  const requests = [];
  const onEditDraft = vi.fn();
  const onConfirmed = vi.fn();
  const onReadiness = vi.fn();
  const assignment = {
    id: "a1",
    taskId: "t1",
    taskDocumentId: "item",
    title: "任务",
    documentId: "doc-a1",
    versionId: "D1",
    role: "reviewer",
    stage: "cut",
    closed: false,
    workflow: true,
    actions: { save: true, submit: false, compare: true, decide: false },
  };
  vi.stubGlobal("fetch", async (url, init) => {
    const method = init?.method ?? "GET";
    requests.push({
      method,
      url,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url.endsWith("/comparison")) return response(comparison);
    if (url.endsWith("/decisions"))
      return response({ id: "d1", result: rowA.body, epoch: 5 });
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  const props = mount({
    token: "session",
    assignment,
    draft: draftDoc(),
    dirty: false,
    displayedVersion: "D1",
    editorBusy: false,
    onEditDraft,
    onConfirmed,
    onReadiness,
    onSync: vi.fn(),
    onSaveDraft: vi.fn(),
    onEditMode: vi.fn(),
    onReloadDraft: vi.fn(),
    onUnauthorized: vi.fn(),
  });
  return { props, comparison, requests, onEditDraft, onConfirmed, onReadiness };
}

it("renders full source text side by side, switches versions and adopts whole submissions", async () => {
  const { onEditDraft } = scenario();
  await textShown("小陈的版本");
  await vi.waitFor(() =>
    expect(root.querySelectorAll(".review-source").length).toBe(2),
  );
  for (const pane of root.querySelectorAll(".review-source"))
    expect(pane.textContent).toContain(labor.source.text);
  const left = root.querySelector('select[aria-label="左侧版本"]');
  const right = root.querySelector('select[aria-label="右侧版本"]');
  expect(left.value).toBe("row:s1");
  expect(right.value).toBe("row:s2");
  // Freely compare a submission with the draft.
  right.value = "draft";
  right.dispatchEvent(new Event("change"));
  await nextTick();
  expect(root.textContent).toContain("裁定稿");
  // Adopt the whole left submission as a cut draft.
  button("采用左侧").click();
  expect(onEditDraft).toHaveBeenCalledTimes(1);
  const [adopted] = onEditDraft.mock.calls[0];
  expect(adopted.annotations).toHaveLength(2);
  expect(adopted.annotations.every((entry) => entry.label === null)).toBe(true);
  expect(adopted.relations).toEqual([]);
});

it("supports safe local adoption and guides manual editing on conflicting boundaries", async () => {
  const { props, onEditDraft } = scenario({ stage: "annotation" });
  await textShown("小陈的版本");
  // Draft has a mark with the same span but another label: adopt only the label.
  props.draft = draftDoc([{ ...labor.annotations[0], label: "SM" }]);
  await nextTick();
  const rightPane = root.querySelector(
    '.review-source-pane[aria-label="右侧完整原文与标注"]',
  );
  rightPane.querySelector("span.marked").click();
  await nextTick();
  button("采用此处").click();
  expect(onEditDraft).toHaveBeenCalled();
  const [adopted] = onEditDraft.mock.calls.at(-1);
  expect(adopted.annotations[0].label).toBe(rowB.body.annotations[0].label);

  // Overlapping but differently bounded mark cannot be applied silently.
  onEditDraft.mockClear();
  const first = labor.annotations[0];
  props.draft = draftDoc([
    { ...first, span: [first.span[0], first.span[1] - 1] },
  ]);
  await nextTick();
  rightPane.querySelector("span.marked").click();
  await nextTick();
  expect(findButton("采用此处")).toBeUndefined();
  expect(root.textContent).toContain("手动调整");
});

it("confirms with every current submission recorded as the explicit basis", async () => {
  const { requests, onConfirmed } = scenario();
  await textShown("确认统一切割");
  await vi.waitFor(() => expect(button("确认统一切割").disabled).toBe(false));
  button("确认统一切割").click();
  await nextTick();
  expect(root.textContent).toContain("将记录以下你正在确认的当前提交版本");
  expect(root.querySelectorAll(".basis-list li")).toHaveLength(2);
  const box = root.querySelector(".confirm-box textarea");
  box.value = "核对一致";
  box.dispatchEvent(new Event("input"));
  await nextTick();
  button("提交统一切割").click();
  await vi.waitFor(() => expect(onConfirmed).toHaveBeenCalledWith("a1"));
  const decision = requests.find((r) => r.url.endsWith("/decisions")).body;
  expect(decision).toEqual({
    epoch: 4,
    expectedFinal: null,
    targets: ["s1", "s2"],
    version: "D1",
    reason: "核对一致",
  });
});

it("disables confirmation with specific nearby reasons", async () => {
  const dirty = scenario();
  await textShown("小陈的版本");
  dirty.props.dirty = true;
  await nextTick();
  expect(button("确认统一切割").disabled).toBe(true);
  expect(root.textContent).toContain("裁定稿有未保存修改");
  expect(button("采用左侧").disabled).toBe(true);
  expect(dirty.onReadiness).toHaveBeenCalledWith(
    false,
    expect.stringContaining("未保存"),
  );
  app.unmount();
  root.remove();

  scenario({
    ready: false,
    closed: false,
    assigned: 3,
    submitted: 2,
  });
  await textShown("小陈的版本");
  await textShown("尚有人员未提交");
  expect(button("确认统一切割").disabled).toBe(true);
  app.unmount();
  root.remove();

  scenario({
    ready: false,
    rows: [rowA],
  });
  await textShown("小陈的版本");
  await textShown("当前需要至少两份独立切割提交");
  expect(button("确认统一切割").disabled).toBe(true);
  app.unmount();
  root.remove();

  const published = scenario({
    current: "written",
    decisions: [
      {
        id: "written",
        stage: "cut",
        result: { ...rowA.body, versionId: "D1" },
        method: "manual",
        reason: "首次确认",
        reviewed: ["s1", "s2"],
        agreement: [],
        created: "2026-01-01T00:00:00Z",
      },
    ],
  });
  await textShown("小陈的版本");
  await textShown("此版本已发布");
  expect(button("确认统一切割").disabled).toBe(true);
  expect(published.comparison.current).toBe("written");
});
