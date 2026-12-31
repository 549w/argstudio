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
  const comparison: any = {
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
    if (method === "POST" && url.endsWith("/reviews")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      comparison.notes = [
        ...comparison.notes,
        {
          id: "note-new",
          item: "item",
          actor: "reviewer",
          category: body.category,
          reason: body.reason,
          targets: body.targets,
          stage: comparison.stage,
          anchors: body.anchors ?? [],
          outcome: body.outcome ?? "comment",
          resolves: body.resolves ?? null,
          feedback: body.feedback ?? null,
          created: "2026-01-01T00:00:00Z",
          current: true,
        },
      ];
      return response({ id: "note-new" });
    }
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
  // Adopt the whole left submission as a cut draft (auxiliary action).
  fireEvent.click(container.querySelector(".whole-adopt summary")!);
  fireEvent.click(requireButton("整份采用左侧", container));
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
  await textShown(container, "确认命题划分");
  await waitFor(() =>
    expect(
      (requireButton("确认命题划分", container) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  fireEvent.click(requireButton("确认命题划分", container));
  await textShown(container, "将记录以下你正在确认的当前提交版本");
  expect(container.querySelectorAll(".basis-list li")).toHaveLength(2);
  const box = container.querySelector(
    ".confirm-box textarea",
  ) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: "核对一致" } });
  fireEvent.click(requireButton("确认命题划分并进入标注", container));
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
      (requireButton("确认命题划分", dirty.container) as HTMLButtonElement)
        .disabled,
    ).toBe(true),
  );
  expect(dirty.container.textContent).toContain("裁定稿有未保存修改");
  fireEvent.click(dirty.container.querySelector(".whole-adopt summary")!);
  expect(
    (requireButton("整份采用左侧", dirty.container) as HTMLButtonElement)
      .disabled,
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
    (requireButton("确认命题划分", partial.container) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  partial.unmount();

  const emptyCut = scenario();
  await textShown(emptyCut.container, "小陈的版本");
  await textShown(emptyCut.container, "裁定稿还没有命题");
  expect(
    (requireButton("确认命题划分", emptyCut.container) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  emptyCut.unmount();

  const single = scenario({
    ready: false,
    rows: [rowA],
  });
  await textShown(single.container, "小陈的版本");
  await textShown(single.container, "当前需要至少两份独立的命题划分提交");
  expect(
    (requireButton("确认命题划分", single.container) as HTMLButtonElement)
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
    (requireButton("确认命题划分", unpublished.container) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(unpublished.comparison.current).toBe("written");
});

it("walks differences one by one, adopts a side, undoes and previews the draft", async () => {
  const marks = labor.annotations.slice(0, 2).map((mark) => ({ ...mark }));
  const firstMark = marks[0]!;
  const secondMark = marks[1]!;
  const secondSpan: [number, number] = [
    secondMark.span?.[0] ?? 0,
    secondMark.span?.[1] ?? 0,
  ];
  const leftRow = {
    ...rowA,
    body: {
      ...rowA.body,
      annotations: [firstMark, secondMark],
    },
  };
  const rightRow = {
    ...rowB,
    body: {
      ...rowB.body,
      annotations: [
        { ...firstMark, label: "SM" },
        {
          ...secondMark,
          span: [secondSpan[0], secondSpan[1] - 1],
        },
      ],
    },
  };
  const view = scenario({
    stage: "annotation",
    rows: [leftRow, rightRow],
    agreement: [],
  });
  const { container, onEditDraft } = view;
  await textShown(container, "逐处差异");
  await textShown(container, "差异 1 / 2");
  expect(container.querySelector(".diff-progress")?.textContent).toContain(
    "待处理 2",
  );
  fireEvent.click(requireButton("采用左侧", container));
  expect(onEditDraft).toHaveBeenCalledTimes(1);
  const [adopted] = onEditDraft.mock.calls[0]!;
  expect(adopted.annotations).toHaveLength(1);
  expect(adopted.annotations[0].label).toBe(firstMark.label);
  view.update({
    draft: { ...draftDoc(adopted.annotations), relations: adopted.relations },
  });
  await waitFor(() =>
    expect(container.querySelector(".diff-progress")?.textContent).toContain(
      "待处理 1",
    ),
  );
  expect(container.textContent).toContain("已采用左侧");
  fireEvent.click(requireButton("撤销上一步", container));
  expect(onEditDraft).toHaveBeenCalledTimes(2);
  expect(onEditDraft.mock.calls[1]![0].annotations).toHaveLength(0);
  view.update({ draft: draftDoc([]) });
  await waitFor(() =>
    expect(container.querySelector(".diff-progress")?.textContent).toContain(
      "待处理 2",
    ),
  );
  fireEvent.click(requireButton("下一处", container));
  await textShown(container, "差异 2 / 2");
  fireEvent.click(requireButton("采用右侧", container));
  const [, second] = onEditDraft.mock.calls.at(-1)!;
  void second;
  const adoptedRight = onEditDraft.mock.calls.at(-1)![0];
  expect(adoptedRight.annotations[0].span[1]).toBe(secondSpan[1] - 1);
  fireEvent.click(requireButton("预览裁定稿", container));
  await waitFor(() =>
    expect(container.textContent ?? document.body.textContent).toContain(
      "处理后的裁定稿",
    ),
  );
});

it("adds a note from a clicked proposition, a text selection and an overall note", async () => {
  const view = scenario({ stage: "annotation", agreement: [] });
  const { container, requests } = view;
  await textShown(container, "小陈的版本");
  await waitFor(() =>
    expect(container.querySelectorAll(".review-source").length).toBe(2),
  );
  // Note on a clicked proposition anchors the element on that submission only.
  const rightPane = container.querySelector(
    '.review-source-pane[aria-label="右侧完整原文与标注"]',
  )!;
  fireEvent.click(rightPane.querySelector("span.marked")!);
  await waitFor(() =>
    expect(requireButton("添加批注", container)).toBeTruthy(),
  );
  fireEvent.click(requireButton("添加批注", container));
  const composer = document.querySelector(
    'form.note-composer[aria-label="添加批注"]',
  ) as HTMLFormElement;
  expect(composer).not.toBeNull();
  const reason = composer.querySelector(
    'textarea[aria-label="批注内容"]',
  ) as HTMLTextAreaElement;
  fireEvent.change(reason, { target: { value: "这一命题边界需要复核" } });
  const feedbackToggle = [
    ...composer.querySelectorAll('input[type="checkbox"]'),
  ].find((input) =>
    input.closest("label")?.textContent?.includes("同时发送给"),
  ) as HTMLInputElement;
  expect(feedbackToggle).toBeDefined();
  fireEvent.click(feedbackToggle);
  const feedback = composer.querySelector(
    'textarea[aria-label="发给提交者的反馈"]',
  ) as HTMLTextAreaElement;
  fireEvent.change(feedback, { target: { value: "请补充边界说明" } });
  fireEvent.submit(composer);
  await waitFor(() =>
    expect(
      requests.filter((request) => request.url.endsWith("/reviews")).length,
    ).toBe(1),
  );
  const firstPost = requests.find((request) =>
    request.url.endsWith("/reviews"),
  )!.body;
  expect(firstPost.targets).toEqual(["s2"]);
  expect(firstPost.anchors).toHaveLength(1);
  expect(firstPost.anchors[0].submission).toBe("s2");
  expect(firstPost.anchors[0].element).toBeTypeOf("string");
  expect(firstPost.category).toBe("label");
  expect(firstPost.reason).toBe("这一命题边界需要复核");
  expect(firstPost.feedback).toBe("请补充边界说明");
  await textShown(container, "这一命题边界需要复核");
  await textShown(container, "已发送给提交者：请补充边界说明");

  // Note from a source text selection anchors the text range.
  const source = rightPane.querySelector(".review-source") as HTMLElement;
  const run = [...source.querySelectorAll("span[data-from]")].find(
    (element) =>
      [...(element.textContent ?? "")].length >= 2 &&
      !element.querySelector(".source-note-marker"),
  ) as HTMLElement;
  const textNode = [...run.childNodes].find(
    (node) =>
      node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").length >= 2,
  ) as Text;
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 2);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.mouseUp(rightPane);
  await waitFor(() =>
    expect(document.querySelector(".review-selection-action")).not.toBeNull(),
  );
  fireEvent.click(
    document
      .querySelector(".review-selection-action")!
      .querySelector("button")!,
  );
  const floating = document.querySelector(
    "form.note-composer.note-composer-floating",
  ) as HTMLFormElement;
  expect(floating).not.toBeNull();
  fireEvent.change(floating.querySelector('textarea[aria-label="批注内容"]')!, {
    target: { value: "选区批注" },
  });
  fireEvent.submit(floating);
  await waitFor(() =>
    expect(
      requests.filter((request) => request.url.endsWith("/reviews")).length,
    ).toBe(2),
  );
  const rangePost = requests.filter((request) =>
    request.url.endsWith("/reviews"),
  )[1]!.body;
  expect(rangePost.anchors[0]).toMatchObject({
    submission: "s2",
    quote: textNode.data.slice(0, 2),
  });
  expect(rangePost.anchors[0].start).toBeTypeOf("number");
  expect(rangePost.anchors[0].end - rangePost.anchors[0].start).toBe(
    Array.from(textNode.data.slice(0, 2)).length,
  );
  expect(rangePost.feedback).toBeUndefined();

  // Overall note without a source position keeps a reasonable entry.
  fireEvent.click(requireButton("整体批注", container));
  const overall = document.querySelector(
    'form.note-composer[aria-label="整体批注"]',
  ) as HTMLFormElement;
  expect(overall).not.toBeNull();
  fireEvent.change(overall.querySelector('textarea[aria-label="批注内容"]')!, {
    target: { value: "整体评价保持克制" },
  });
  fireEvent.submit(overall);
  await waitFor(() =>
    expect(
      requests.filter((request) => request.url.endsWith("/reviews")).length,
    ).toBe(3),
  );
  const overallPost = requests.filter((request) =>
    request.url.endsWith("/reviews"),
  )[2]!.body;
  expect(overallPost.anchors).toEqual([]);
  expect(overallPost.category).toBe("expert");
});
