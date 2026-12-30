// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import labor from "../../../packages/contracts/examples/labor.json";

vi.mock("../src/features/documents/ArgumentCanvas", async () => {
  const React = await import("react");
  const ArgumentCanvas = React.forwardRef(function ArgumentCanvasStub(
    _props: unknown,
    ref: React.ForwardedRef<unknown>,
  ) {
    React.useImperativeHandle(ref, () => ({
      center() {},
      fit() {},
      focusArgument() {},
      zoomIn() {},
      zoomOut() {},
      resetZoom() {},
      selectionAnchor() {
        return null;
      },
      saveImage() {
        return Promise.resolve(new Blob());
      },
    }));
    return <div className="canvas-stub" />;
  });
  return { ArgumentCanvas };
});

import { ReviewWorkspace } from "../src/features/review/ReviewWorkspace";
import { chooseByLabel, comboboxByLabel } from "./selectHelpers";

const { Response } = globalThis;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function response(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function findButton(label: string, root: HTMLElement) {
  return [...root.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
}

function requireButton(label: string, root: HTMLElement) {
  const element = findButton(label, root);
  expect(element, label).toBeDefined();
  return element!;
}

function draftDoc(annotations: unknown[] = []) {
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

function scenario(overrides: Record<string, unknown> = {}) {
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
  const requests: { method: string; url: string; body: any }[] = [];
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
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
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
  const initial: any = {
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
  };
  let current: any = initial;
  const view = render(<ReviewWorkspace {...current} />);
  return {
    ...view,
    props: current,
    comparison,
    requests,
    onEditDraft,
    onConfirmed,
    onReadiness,
    update(patch: Record<string, unknown>) {
      current = { ...current, ...patch };
      view.rerender(<ReviewWorkspace {...current} />);
    },
  };
}

const textShown = (root: HTMLElement, text: string) =>
  waitFor(() => expect(root.textContent).toContain(text));

it("renders full source text side by side, switches versions and adopts whole submissions", async () => {
  const view = scenario();
  const { container, onEditDraft } = view;
  await textShown(container, "小陈的版本");
  await waitFor(() =>
    expect(container.querySelectorAll(".review-source").length).toBe(2),
  );
  for (const pane of container.querySelectorAll(".review-source"))
    expect(pane.textContent).toContain(labor.source.text);
  const left = comboboxByLabel(container, "左侧版本");
  const right = comboboxByLabel(container, "右侧版本");
  expect(left.dataset.value).toBe("row:s1");
  expect(right.dataset.value).toBe("row:s2");
  // Freely compare a submission with the draft.
  chooseByLabel(container, "右侧版本", "裁定稿");
  expect(comboboxByLabel(container, "右侧版本").dataset.value).toBe("draft");
  await textShown(container, "当前裁定稿");
  // Adopt the whole left submission as a cut draft.
  fireEvent.click(requireButton("采用左侧", container));
  expect(onEditDraft).toHaveBeenCalledTimes(1);
  const [adopted] = onEditDraft.mock.calls[0]!;
  expect(adopted.annotations).toHaveLength(2);
  expect(adopted.annotations.every((entry: any) => entry.label === null)).toBe(
    true,
  );
  expect(adopted.relations).toEqual([]);
});

it("supports safe local adoption and guides manual editing on conflicting boundaries", async () => {
  const view = scenario({ stage: "annotation" });
  const { container, onEditDraft } = view;
  await textShown(container, "小陈的版本");
  // Draft has a mark with the same span but another label: adopt only the label.
  view.update({
    draft: draftDoc([{ ...labor.annotations[0], label: "SM" }]),
  });
  let rightPane = container.querySelector(
    '.review-source-pane[aria-label="右侧完整原文与标注"]',
  )!;
  expect(rightPane).not.toBeNull();
  fireEvent.click(rightPane.querySelector("span.marked")!);
  await waitFor(() => expect(findButton("采用此处", container)).toBeDefined());
  fireEvent.click(requireButton("采用此处", container));
  expect(onEditDraft).toHaveBeenCalled();
  const adopted = onEditDraft.mock.calls.at(-1)?.[0];
  expect(adopted.annotations[0].label).toBe(rowB.body.annotations[0]!.label);

  // Overlapping but differently bounded mark cannot be applied silently.
  onEditDraft.mockClear();
  const first = labor.annotations[0]!;
  view.update({
    draft: draftDoc([{ ...first, span: [first.span[0], first.span[1]! - 1] }]),
  });
  rightPane = container.querySelector(
    '.review-source-pane[aria-label="右侧完整原文与标注"]',
  )!;
  fireEvent.click(rightPane.querySelector("span.marked")!);
  await textShown(container, "手动调整");
  expect(findButton("采用此处", container)).toBeUndefined();
});

it("confirms with every current submission recorded as the explicit basis", async () => {
  const view = scenario();
  view.update({ draft: draftDoc(labor.annotations.slice(0, 2)) });
  const { container, requests, onConfirmed } = view;
  await textShown(container, "确认统一切割");
  await waitFor(() =>
    expect(
      (requireButton("确认统一切割", container) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  fireEvent.click(requireButton("确认统一切割", container));
  await textShown(container, "将记录以下你正在确认的当前提交版本");
  expect(container.querySelectorAll(".basis-list li")).toHaveLength(2);
  const box = container.querySelector(
    ".confirm-box textarea",
  ) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: "核对一致" } });
  fireEvent.click(requireButton("提交统一切割", container));
  await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith("a1"));
  const decision = requests.find((r) => r.url.endsWith("/decisions"))!.body;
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
  await textShown(dirty.container, "小陈的版本");
  dirty.update({ dirty: true });
  await waitFor(() =>
    expect(
      (requireButton("确认统一切割", dirty.container) as HTMLButtonElement)
        .disabled,
    ).toBe(true),
  );
  expect(dirty.container.textContent).toContain("裁定稿有未保存修改");
  expect(
    (requireButton("采用左侧", dirty.container) as HTMLButtonElement).disabled,
  ).toBe(true);
  await waitFor(() =>
    expect(dirty.onReadiness).toHaveBeenCalledWith(
      false,
      expect.stringContaining("未保存"),
    ),
  );
  dirty.unmount();

  const partial = scenario({
    ready: false,
    closed: false,
    assigned: 3,
    submitted: 2,
  });
  await textShown(partial.container, "小陈的版本");
  await textShown(partial.container, "尚有人员未提交");
  expect(
    (requireButton("确认统一切割", partial.container) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  partial.unmount();

  const emptyCut = scenario();
  await textShown(emptyCut.container, "小陈的版本");
  await textShown(emptyCut.container, "裁定稿还没有命题");
  expect(
    (requireButton("确认统一切割", emptyCut.container) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  emptyCut.unmount();

  const single = scenario({
    ready: false,
    rows: [rowA],
  });
  await textShown(single.container, "小陈的版本");
  await textShown(single.container, "当前需要至少两份独立切割提交");
  expect(
    (requireButton("确认统一切割", single.container) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  single.unmount();

  const unpublished = scenario({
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
  await textShown(unpublished.container, "小陈的版本");
  await textShown(unpublished.container, "此版本已发布");
  expect(
    (requireButton("确认统一切割", unpublished.container) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(unpublished.comparison.current).toBe("written");
});
