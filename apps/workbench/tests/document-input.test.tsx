// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PasteDialog } from "../src/app/LibraryDialogs";
import { extractDocumentHints } from "../src/files";
import { defaultCopyTitle } from "../src/library";

afterEach(cleanup);

it("extracts a provisional title and reliable metadata without rewriting the source", () => {
  const judgment =
    "江苏省南京市鼓楼区人民法院\n民事判决书\n（2023）苏0106民初18909号\n原告甲与被告乙劳务合同纠纷一案，本院认为，依法成立的合同受法律保护。";
  const hints = extractDocumentHints(judgment);
  expect(hints.title).toBe("江苏省南京市鼓楼区人民法院民事判决书");
  expect(hints.metadata).toEqual({
    kind: "原始判决书",
    caseNumber: "（2023）苏0106民初18909号",
    court: "江苏省南京市鼓楼区人民法院",
  });
  expect(judgment).toContain("本院认为");
});

it("falls back to a readable provisional title when no court or document type is present", () => {
  expect(
    extractDocumentHints("这是一份没有标题的普通说理材料。\n第二段"),
  ).toEqual({
    title: "这是一份没有标题的普通说理材料。",
    metadata: { kind: "原始判决书" },
  });
  expect(extractDocumentHints("").title).toBe("未命名文书");
});

it("numbers duplicate copy names with a readable suffix", () => {
  expect(defaultCopyTitle("劳务案", [])).toBe("劳务案 副本");
  expect(defaultCopyTitle("劳务案", ["劳务案 副本"])).toBe("劳务案 副本 2");
  expect(defaultCopyTitle("劳务案", ["劳务案 副本", "劳务案 副本 2"])).toBe(
    "劳务案 副本 3",
  );
});

it("keeps the paste dialog focused on the source text area", () => {
  const onSubmit = vi.fn();
  const onPasteChange = vi.fn();
  const { container } = render(
    <PasteDialog
      paste="某市人民法院\n民事判决书\n（2024）某01民初1号\n本院认为，事实清楚。"
      onPasteChange={onPasteChange}
      onSubmit={onSubmit}
      onClose={() => undefined}
    />,
  );
  const textarea = screen.getByLabelText("裁判文书原文");
  expect(textarea.tagName).toBe("TEXTAREA");
  expect(textarea.className).toContain("paste-input");
  expect(container.textContent).toContain("民事判决书");
  expect(container.textContent).not.toContain("案号");
  expect(container.textContent).not.toContain("裁判法院");
  expect(container.querySelectorAll("select")).toHaveLength(0);
  expect(
    container.querySelectorAll("input:not([type='checkbox'])"),
  ).toHaveLength(0);
  expect(container.textContent).toContain("创建并打开");
  fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it("explains an empty pasted document instead of silently disabling create", () => {
  let submitted = false;
  const { container } = render(
    <PasteDialog
      paste="   "
      onPasteChange={() => undefined}
      onSubmit={() => {
        submitted = true;
      }}
      onClose={() => undefined}
    />,
  );
  const submit = [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "创建并打开",
  ) as HTMLButtonElement;
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  expect(submitted).toBe(false);
  expect(container.textContent).toContain("请粘贴裁判文书原文");
  const input = container.querySelector("textarea") as HTMLTextAreaElement;
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(input);
});
