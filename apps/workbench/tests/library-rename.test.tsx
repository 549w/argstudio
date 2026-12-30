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
import { LibraryPage } from "../src/features/library/LibraryPage";
import type { LocalEntry } from "../src/library";
import labor from "../../../packages/contracts/examples/labor.json";

afterEach(cleanup);

function entry(id: string, title: string): LocalEntry {
  const document = {
    ...labor,
    documentId: id,
    versionId: `v-${id}`,
    metadata: { ...labor.metadata, title },
    annotations: [],
    relations: [],
    layout: {},
  };
  return {
    id,
    title,
    document: document as never,
    updated: Date.now(),
    cloud: {
      id,
      head: `v-${id}`,
      origin: null,
      metadata: document.metadata,
      history: [],
    },
  };
}

function Harness({
  onRename,
}: {
  onRename: (entry: LocalEntry, title: string) => Promise<void>;
}) {
  const [documents, setDocuments] = useState<LocalEntry[]>([
    entry("doc-1", "劳务案"),
    entry("doc-2", "买卖合同案"),
  ]);
  const noop = () => undefined;
  return (
    <LibraryPage
      documents={documents}
      allPersonalCount={documents.length}
      cloudTasks={[]}
      query=""
      onQueryChange={noop}
      selectMode={false}
      selectedDocs={[]}
      hiddenSelected={0}
      allVisibleSelected={false}
      onStartSelectMode={noop}
      onExitSelectMode={noop}
      onToggleDocSelection={noop}
      onToggleAllVisible={noop}
      onClearSelected={noop}
      onOpenDoc={noop}
      onRename={async (target, title) => {
        await onRename(target, title);
        setDocuments((current) =>
          current.map((item) =>
            item.id === target.id
              ? {
                  ...item,
                  title,
                  document: {
                    ...item.document,
                    metadata: { ...item.document.metadata, title },
                  },
                }
              : item,
          ),
        );
      }}
      onOpenRowMenu={noop}
      onCloseRowMenu={noop}
      onOpenBatchMetadata={noop}
      onOpenArchive={noop}
      onOpenSample={noop}
      onOpenDetail={noop}
      onOpenExport={noop}
      onQuickCopy={noop}
      onStartCopy={noop}
      onUseForTask={noop}
      onAskDelete={noop}
      rowMenu={{ id: "doc-1", x: 120, y: 120 }}
    />
  );
}

async function startRename(container: HTMLElement) {
  const item = [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "重命名",
  ) as HTMLButtonElement;
  expect(item).toBeDefined();
  fireEvent.click(item);
  const input = await waitFor(() => {
    const field = container.querySelector(
      'input[aria-label="重命名文书"]',
    ) as HTMLInputElement | null;
    expect(field).not.toBeNull();
    return field!;
  });
  return input;
}

it("renames inline with Enter confirmation and keeps the list in sync", async () => {
  const onRename = vi.fn(async () => undefined);
  const { container } = render(<Harness onRename={onRename} />);
  const input = await startRename(container);
  expect(input.value).toBe("劳务案");
  fireEvent.change(input, { target: { value: "  新名称  " } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(onRename).toHaveBeenCalledTimes(1));
  expect(onRename.mock.calls[0]).toEqual([
    expect.objectContaining({ id: "doc-1" }),
    "新名称",
  ]);
  await waitFor(() => expect(container.textContent).toContain("新名称"));
  expect(container.querySelector('input[aria-label="重命名文书"]')).toBeNull();
});

it("cancels with Escape and validates empty or duplicate names", async () => {
  const onRename = vi.fn(async () => undefined);
  const { container } = render(<Harness onRename={onRename} />);
  let input = await startRename(container);
  fireEvent.change(input, { target: { value: "不会保存" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(container.querySelector('input[aria-label="重命名文书"]')).toBeNull();
  expect(container.textContent).toContain("劳务案");

  input = await startRename(container);
  fireEvent.change(input, { target: { value: "   " } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(container.textContent).toContain("文书名称不能为空"),
  );
  expect(onRename).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: "买卖合同案" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(container.textContent).toContain("已有同名文书"));
  expect(onRename).not.toHaveBeenCalled();
  expect(
    container.querySelector('input[aria-label="重命名文书"]'),
  ).not.toBeNull();
});
