// @vitest-environment happy-dom
import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { defaultNotation } from "../../../packages/annotation-engine/src/index";
import type { ArgumentDocument } from "@arg/annotation-engine";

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

import { DocumentEditor } from "../src/features/documents/DocumentEditor";

const { document, Event, window } = globalThis;
const text = "前文甲乙理由丙丁后文戊己";

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
});

function documentWith(
  reasoningSpan: [number, number] = [4, 8],
  annotations?: ArgumentDocument["annotations"],
): ArgumentDocument {
  return {
    formatVersion: "draft-02",
    documentId: "doc-test",
    versionId: "ver-test",
    source: { revisionId: "rev-test", text, reasoningSpan },
    metadata: { kind: "原始判决书" },
    notation: defaultNotation,
    annotations: annotations ?? [{ id: "p1", span: [6, 8], label: "SF" }],
    relations: [],
    layout: {},
  } as ArgumentDocument;
}

type EditorExtra = {
  readonly?: boolean;
  allowReadonlyExport?: boolean;
  readonlyHint?: string;
};

function mountEditor(doc: ArgumentDocument, extra: EditorExtra = {}) {
  const edits: { doc: ArgumentDocument; command?: string }[] = [];
  const notices: string[] = [];
  let setDocExternal: ((next: ArgumentDocument) => void) | undefined;

  function Harness() {
    const [current, setCurrent] = useState(doc);
    setDocExternal = setCurrent;
    return (
      <DocumentEditor
        doc={current}
        title="测试文书"
        locked={false}
        docKey="doc-test"
        notations={[]}
        {...extra}
        onEdit={(next, command) => {
          edits.push({ doc: next, command });
          setCurrent(next);
        }}
        onNotice={(value) => {
          notices.push(value);
        }}
        onUndoNotice={() => undefined}
        onEditing={() => undefined}
      />
    );
  }

  const view = render(<Harness />);
  return {
    ...view,
    edits,
    notices,
    setDoc(next: ArgumentDocument) {
      setDocExternal?.(next);
    },
  };
}

function buttonByText(textContent: string) {
  return screen
    .queryAllByRole("button")
    .find((element) => element.textContent?.trim() === textContent);
}

function selectWithin(block: Element, start: number, end: number) {
  const node = block.firstChild!;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

async function setReasoningButton(container: HTMLElement) {
  document.dispatchEvent(new Event("selectionchange"));
  const block = container.querySelector(".reasoning-block")!;
  fireEvent.pointerUp(block);
  await waitFor(() => {
    const button = [
      ...container.querySelectorAll(".source-toolbar button"),
    ].find((element) => element.textContent?.trim() === "设为理由范围") as
      HTMLButtonElement | undefined;
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);
  });
  return [...container.querySelectorAll(".source-toolbar button")].find(
    (element) => element.textContent?.trim() === "设为理由范围",
  ) as HTMLButtonElement;
}

it("places the reasoning divider at the real boundary in full text mode", async () => {
  const { container, edits } = mountEditor(documentWith());

  expect(container.querySelector(".context-label")).toBeNull();
  expect(container.querySelector(".reasoning-block")?.textContent).toContain(
    "理由丙丁",
  );

  fireEvent.click(screen.getByRole("tab", { name: "全文" }));

  const paper = container.querySelector(".document-paper")!;
  const sequence = [...paper.children]
    .filter((element) =>
      element.matches(".source-context, .context-label, .reasoning-block"),
    )
    .map((element) => {
      if (element.matches(".context-label"))
        return `label:${element.textContent?.trim()}`;
      if (element.matches(".reasoning-block")) return "reasoning";
      return `context:${element.textContent}`;
    });
  expect(sequence).toEqual([
    "context:前文甲乙",
    "label:裁判理由",
    "reasoning",
    "label:理由后原文",
    "context:后文戊己",
  ]);

  const reasoningDivider = paper.querySelector(".context-label-reasoning")!;
  expect(reasoningDivider.previousElementSibling?.textContent).toBe("前文甲乙");
  expect(
    reasoningDivider.nextElementSibling?.classList.contains("reasoning-block"),
  ).toBe(true);
  expect(
    paper.querySelector(".source-context[data-from='0']")?.textContent,
  ).toBe("前文甲乙");
  expect(
    paper.querySelector(".source-context[data-from='8']")?.textContent,
  ).toBe("后文戊己");
  expect(
    paper.querySelector(".reasoning-block [data-marks='[\"p1\"]']")
      ?.textContent,
  ).toBe("丙丁");
  expect(edits).toHaveLength(0);

  fireEvent.click(screen.getByRole("tab", { name: "理由" }));
  expect(container.querySelector(".context-label")).toBeNull();
  expect(container.querySelector(".reasoning-block")?.textContent).toContain(
    "理由丙丁",
  );
  expect(container.querySelector(".source-context")).toBeNull();
});

it("does not render a divider when the reasoning span is unset", async () => {
  const { container } = mountEditor(documentWith([0, 0], []));
  fireEvent.click(screen.getByRole("tab", { name: "全文" }));
  expect(container.querySelector(".context-label")).toBeNull();
  expect(container.querySelector(".document-paper")?.textContent).toContain(
    text,
  );
});

it("allows export from a read-only sample while keeping editing disabled", async () => {
  const { container } = mountEditor(documentWith(), {
    readonly: true,
    allowReadonlyExport: true,
    readonlyHint: "示例文书为只读样例，复制到我的文书后可编辑",
  });
  const exportSelect = container.querySelector(
    '[role="combobox"][aria-label="导出"]',
  ) as HTMLButtonElement;
  expect(exportSelect.disabled).toBe(false);
  expect(
    (container.querySelector(".list-action-bar button") as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(container.querySelector(".list-hint")?.textContent).toContain(
    "示例文书为只读样例",
  );
  expect(buttonByText("修订原文")).toBeUndefined();
  expect(container.querySelector(".source-toolbar button")).toBeNull();
});

it("keeps export disabled for read-only previews unless explicitly allowed", () => {
  const { container } = mountEditor(documentWith(), { readonly: true });
  expect(
    (
      container.querySelector(
        '[role="combobox"][aria-label="导出"]',
      ) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

it("keeps full text mode, scroll and selection when setting the reasoning span", async () => {
  const { container, edits, notices } = mountEditor(documentWith());
  fireEvent.click(screen.getByRole("tab", { name: "全文" }));

  const paper = container.querySelector(".document-paper") as HTMLElement;
  paper.scrollTop = 140;
  selectWithin(paper.querySelector(".source-context[data-from='0']")!, 0, 2);

  const firstButton = await setReasoningButton(container);
  fireEvent.click(firstButton);
  await waitFor(() => expect(edits).toHaveLength(1));

  expect(edits[0]!.command).toBe("调整理由范围");
  expect(edits[0]!.doc.source.reasoningSpan).toEqual([0, 2]);
  expect(edits[0]!.doc.source.text).toBe(text);
  expect(edits[0]!.doc.annotations).toEqual(documentWith().annotations);
  expect(notices).toContain("已更新理由范围");
  expect(
    screen.getByRole("tab", { name: "全文" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(paper.scrollTop).toBe(140);
  await waitFor(() => expect(window.getSelection()?.toString()).toBe("前文"));
  const firstSelection = window.getSelection()!;
  expect(
    (firstSelection.anchorNode?.parentElement as Element | null)?.closest(
      ".reasoning-block",
    ),
  ).not.toBeNull();
  expect(
    (firstSelection.focusNode?.parentElement as Element | null)?.closest(
      ".reasoning-block",
    ),
  ).not.toBeNull();
  expect(container.querySelector(".selection-status")?.textContent).toContain(
    "已选 2 字",
  );

  const suffix = paper.querySelector(".source-context[data-from='2']")!;
  expect(suffix.textContent).toBe("甲乙理由丙丁后文戊己");
  paper.scrollTop = 220;
  selectWithin(suffix, 6, 8);
  const secondButton = await setReasoningButton(container);
  fireEvent.click(secondButton);
  await waitFor(() => expect(edits).toHaveLength(2));

  expect(edits[1]!.command).toBe("调整理由范围");
  expect(edits[1]!.doc.source.reasoningSpan).toEqual([8, 10]);
  expect(edits[1]!.doc.source.text).toBe(text);
  expect(
    screen.getByRole("tab", { name: "全文" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(paper.scrollTop).toBe(220);
  await waitFor(() => expect(window.getSelection()?.toString()).toBe("后文"));
  const secondSelection = window.getSelection()!;
  expect(
    (secondSelection.anchorNode?.parentElement as Element | null)?.closest(
      ".reasoning-block",
    ),
  ).not.toBeNull();
  expect(
    (secondSelection.focusNode?.parentElement as Element | null)?.closest(
      ".reasoning-block",
    ),
  ).not.toBeNull();
  expect(notices).toEqual(["已更新理由范围", "已更新理由范围"]);
});

it("renders the revised reasoning once after applying a revision in reason view", async () => {
  const { container, edits } = mountEditor(documentWith());
  expect(container.querySelector(".reasoning-block")?.textContent).toBe(
    "理由丙丁",
  );

  fireEvent.click(buttonByText("修订原文")!);
  const editable = container.querySelector(
    ".source-editable",
  ) as HTMLDivElement;
  expect(editable.textContent).toBe("理由丙丁");
  editable.textContent = "理由丙X丁";
  fireEvent.input(editable);
  fireEvent.click(buttonByText("应用修订")!);
  await waitFor(() => expect(edits).toHaveLength(1));

  expect(edits[0]!.doc.source.text).toBe("前文甲乙理由丙X丁后文戊己");
  expect(edits[0]!.doc.source.reasoningSpan).toEqual([4, 9]);
  expect(edits[0]!.doc.annotations).toEqual([
    { id: "p1", span: [6, 9], label: "SF" },
  ]);
  const paper = container.querySelector(".document-paper")!;
  expect(paper.textContent).toBe("测试文书理由丙X丁");
  expect(container.querySelector(".reasoning-block")?.textContent).toBe(
    "理由丙X丁",
  );
  expect(
    container.querySelector(".reasoning-block [data-marks='[\"p1\"]']")
      ?.textContent,
  ).toBe("丙X丁");
});

it("renders revised prefix and suffix once after a full text revision", async () => {
  const { container, edits } = mountEditor(documentWith());
  fireEvent.click(screen.getByRole("tab", { name: "全文" }));
  fireEvent.click(buttonByText("修订原文")!);

  const prefix = container.querySelector(
    ".source-context-editable[data-from='0']",
  ) as HTMLDivElement;
  const suffix = container.querySelector(
    ".source-context-editable[data-from='8']",
  ) as HTMLDivElement;
  prefix.textContent = "前文甲乙丙";
  fireEvent.input(prefix);
  suffix.textContent = "后文戊己庚";
  fireEvent.input(suffix);
  fireEvent.click(buttonByText("应用修订")!);
  await waitFor(() => expect(edits).toHaveLength(1));

  expect(edits[0]!.doc.source.text).toBe("前文甲乙丙理由丙丁后文戊己庚");
  expect(edits[0]!.doc.source.reasoningSpan).toEqual([5, 9]);
  expect(
    container.querySelector(".source-context[data-from='0']")?.textContent,
  ).toBe("前文甲乙丙");
  expect(
    container.querySelector(".source-context[data-from='9']")?.textContent,
  ).toBe("后文戊己庚");
  expect(container.querySelector(".reasoning-block")?.textContent).toBe(
    "理由丙丁",
  );
});

it("does not keep stale editable text after cancelling a revision", async () => {
  const { container, edits } = mountEditor(documentWith());
  fireEvent.click(buttonByText("修订原文")!);
  const editable = container.querySelector(
    ".source-editable",
  ) as HTMLDivElement;
  editable.textContent = "理由丙丁改";
  fireEvent.input(editable);
  fireEvent.click(buttonByText("取消")!);
  fireEvent.click(buttonByText("放弃修改")!);
  expect(edits).toHaveLength(0);
  expect(container.querySelector(".reasoning-block")?.textContent).toBe(
    "理由丙丁",
  );
});
