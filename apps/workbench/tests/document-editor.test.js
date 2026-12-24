// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import { defaultNotation } from "../../../packages/annotation-engine/src/index";

vi.mock("../src/ArgumentCanvas.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    default: defineComponent({
      name: "ArgumentCanvas",
      setup(_, { expose }) {
        expose({
          center() {},
          fit() {},
          focusArgument() {},
          saveImage() {
            return Promise.resolve(new Blob());
          },
        });
        return () => h("div", { class: "canvas-stub" });
      },
    }),
  };
});

import DocumentEditor from "../src/DocumentEditor.vue";

const { Blob, document, Event, window } = globalThis;
const text = "前文甲乙理由丙丁后文戊己";
let app;
let root;

afterEach(() => {
  app?.unmount();
  root?.remove();
  app = root = undefined;
  window.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
});

function documentWith(reasoningSpan = [4, 8], annotations) {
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
  };
}

function mountEditor(doc, extra = {}) {
  const props = reactive({
    doc,
    title: "测试文书",
    locked: false,
    docKey: "doc-test",
    notations: [],
    ...extra,
  });
  const edits = [];
  const notices = [];
  root = document.createElement("div");
  document.body.append(root);
  app = createApp({
    render: () =>
      h(DocumentEditor, {
        ...props,
        onEdit(next, command) {
          edits.push({ doc: next, command });
          props.doc = next;
        },
        onNotice(value) {
          notices.push(value);
        },
      }),
  });
  app.mount(root);
  return { props, edits, notices };
}

function buttonByText(textContent) {
  return [...root.querySelectorAll("button")].find(
    (element) => element.textContent.trim() === textContent,
  );
}

function selectWithin(block, start, end) {
  const node = block.firstChild;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

async function setReasoningButton() {
  document.dispatchEvent(new Event("selectionchange"));
  root.querySelector(".reasoning-block").dispatchEvent(new Event("pointerup"));
  await vi.waitFor(() => {
    const button = [...root.querySelectorAll(".source-toolbar button")].find(
      (element) => element.textContent.trim() === "设为理由范围",
    );
    expect(button).toBeDefined();
    expect(button.disabled).toBe(false);
  });
  return [...root.querySelectorAll(".source-toolbar button")].find(
    (element) => element.textContent.trim() === "设为理由范围",
  );
}

it("places the reasoning divider at the real boundary in full text mode", async () => {
  const { edits } = mountEditor(documentWith());

  expect(root.querySelector(".context-label")).toBeNull();
  expect(root.querySelector(".reasoning-block").textContent).toContain(
    "理由丙丁",
  );

  buttonByText("全文").click();
  await nextTick();

  const paper = root.querySelector(".document-paper");
  const sequence = [...paper.children]
    .filter((element) =>
      element.matches(".source-context, .context-label, .reasoning-block"),
    )
    .map((element) => {
      if (element.matches(".context-label"))
        return `label:${element.textContent.trim()}`;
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

  const reasoningDivider = paper.querySelector(".context-label-reasoning");
  expect(reasoningDivider.previousElementSibling.textContent).toBe("前文甲乙");
  expect(
    reasoningDivider.nextElementSibling.classList.contains("reasoning-block"),
  ).toBe(true);
  expect(
    paper.querySelector(".source-context[data-from='0']").textContent,
  ).toBe("前文甲乙");
  expect(
    paper.querySelector(".source-context[data-from='8']").textContent,
  ).toBe("后文戊己");
  expect(
    paper.querySelector(".reasoning-block [data-marks='[\"p1\"]']").textContent,
  ).toBe("丙丁");
  expect(edits).toHaveLength(0);

  buttonByText("理由").click();
  await nextTick();
  expect(root.querySelector(".context-label")).toBeNull();
  expect(root.querySelector(".reasoning-block").textContent).toContain(
    "理由丙丁",
  );
  expect(root.querySelector(".source-context")).toBeNull();
});

it("does not render a divider when the reasoning span is unset", async () => {
  mountEditor(documentWith([0, 0], []));
  buttonByText("全文").click();
  await nextTick();
  expect(root.querySelector(".context-label")).toBeNull();
  expect(root.querySelector(".document-paper").textContent).toContain(text);
});

it("allows export from a read-only sample while keeping editing disabled", async () => {
  mountEditor(documentWith(), {
    readonly: true,
    allowReadonlyExport: true,
    readonlyHint: "示例文书为只读样例，复制到我的文书后可编辑",
  });
  const exportSelect = root.querySelector('select[aria-label="导出成果"]');
  expect(exportSelect.disabled).toBe(false);
  expect(root.querySelector(".list-action-bar button").disabled).toBe(true);
  expect(root.querySelector(".list-hint").textContent).toContain(
    "示例文书为只读样例",
  );
  expect(buttonByText("修订原文")).toBeUndefined();
  expect(root.querySelector(".source-toolbar button")).toBeNull();
});

it("keeps export disabled for read-only previews unless explicitly allowed", () => {
  mountEditor(documentWith(), { readonly: true });
  expect(root.querySelector('select[aria-label="导出成果"]').disabled).toBe(
    true,
  );
});

it("keeps full text mode, scroll and selection when setting the reasoning span", async () => {
  const { edits, notices } = mountEditor(documentWith());
  buttonByText("全文").click();
  await nextTick();

  const paper = root.querySelector(".document-paper");
  paper.scrollTop = 140;
  selectWithin(paper.querySelector(".source-context[data-from='0']"), 0, 2);

  const firstButton = await setReasoningButton();
  firstButton.click();
  await vi.waitFor(() => expect(edits).toHaveLength(1));

  expect(edits[0].command).toBe("调整理由范围");
  expect(edits[0].doc.source.reasoningSpan).toEqual([0, 2]);
  expect(edits[0].doc.source.text).toBe(text);
  expect(edits[0].doc.annotations).toEqual(documentWith().annotations);
  expect(notices).toContain("已更新理由范围");
  expect(buttonByText("全文").getAttribute("aria-selected")).toBe("true");
  expect(paper.scrollTop).toBe(140);
  await vi.waitFor(() => expect(window.getSelection().toString()).toBe("前文"));
  const firstSelection = window.getSelection();
  expect(
    firstSelection.anchorNode.parentElement.closest(".reasoning-block"),
  ).not.toBeNull();
  expect(
    firstSelection.focusNode.parentElement.closest(".reasoning-block"),
  ).not.toBeNull();
  expect(root.querySelector(".selection-status").textContent).toContain(
    "已选 2 字",
  );

  const suffix = paper.querySelector(".source-context[data-from='2']");
  expect(suffix.textContent).toBe("甲乙理由丙丁后文戊己");
  paper.scrollTop = 220;
  selectWithin(suffix, 6, 8);
  const secondButton = await setReasoningButton();
  secondButton.click();
  await vi.waitFor(() => expect(edits).toHaveLength(2));

  expect(edits[1].command).toBe("调整理由范围");
  expect(edits[1].doc.source.reasoningSpan).toEqual([8, 10]);
  expect(edits[1].doc.source.text).toBe(text);
  expect(buttonByText("全文").getAttribute("aria-selected")).toBe("true");
  expect(paper.scrollTop).toBe(220);
  await vi.waitFor(() => expect(window.getSelection().toString()).toBe("后文"));
  const secondSelection = window.getSelection();
  expect(
    secondSelection.anchorNode.parentElement.closest(".reasoning-block"),
  ).not.toBeNull();
  expect(
    secondSelection.focusNode.parentElement.closest(".reasoning-block"),
  ).not.toBeNull();
  expect(notices).toEqual(["已更新理由范围", "已更新理由范围"]);
});
