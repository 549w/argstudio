export type ReadingAnchor = {
  offset: number;
  screenY: number;
  blockFrom?: number;
};

export type SelectionRect = {
  top: number;
  left: number;
  width: number;
  height: number;
  bottom: number;
};

function sourceBlocks(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-from]")].filter(
    (block) =>
      block.closest(".source-context") || block.closest(".reasoning-block"),
  );
}

export function sourceBlock(node: Node | null, container: HTMLElement) {
  if (!node) return null;
  const element =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as HTMLElement)
      : node.parentElement;
  const block = element?.closest<HTMLElement>("[data-from]");
  if (!block || !container.contains(block)) return null;
  if (!block.closest(".source-context") && !block.closest(".reasoning-block"))
    return null;
  return block;
}

export function offsetFromBlock(
  block: HTMLElement,
  node: Node,
  offset: number,
) {
  try {
    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEnd(node, offset);
    return (
      Number(block.dataset.from ?? 0) + Array.from(range.toString()).length
    );
  } catch {
    return null;
  }
}

export function sourceOffsetForNode(
  container: HTMLElement,
  node: Node | null,
  offset: number,
) {
  const block = sourceBlock(node, container);
  if (!block || !node) return null;
  return offsetFromBlock(block, node, offset);
}

function offsetPoint(block: HTMLElement, local: number) {
  let remaining = local;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    const count = Array.from(text.data).length;
    if (remaining <= count) {
      const utf = Array.from(text.data).slice(0, remaining).join("").length;
      return { node: text as Node, offset: utf };
    }
    remaining -= count;
  }
  return null;
}

export function locateSourceOffset(container: HTMLElement, target: number) {
  const blocks = sourceBlocks(container);
  for (const strict of [true, false]) {
    for (const block of blocks) {
      const base = Number(block.dataset.from ?? 0);
      const length = Array.from(block.textContent ?? "").length;
      if (
        strict
          ? target < base || target >= base + length
          : target < base || target > base + length
      )
        continue;
      const point = offsetPoint(block, Math.max(0, target - base));
      if (point) return point;
    }
  }
  return null;
}

export function caretOffsetAt(container: HTMLElement, x: number, y: number) {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const range = doc.caretRangeFromPoint?.(x, y) ?? null;
  if (!range) {
    const block = sourceBlock(document.elementFromPoint(x, y), container);
    if (!block) return null;
    return {
      offset: Number(block.dataset.from ?? 0),
      top: block.getBoundingClientRect().top,
    };
  }
  const block = sourceBlock(range.startContainer, container);
  if (!block) return null;
  const offset = offsetFromBlock(
    block,
    range.startContainer,
    range.startOffset,
  );
  if (offset === null) return null;
  const rect = range.getBoundingClientRect();
  const fallback = block.getBoundingClientRect();
  return {
    offset,
    top: rect.height || rect.top ? rect.top : fallback.top,
  };
}

export function captureReadingAnchor(
  container: HTMLElement,
): ReadingAnchor | null {
  const area = container.getBoundingClientRect();
  if (!area.width || !area.height) return null;
  for (const block of sourceBlocks(container)) {
    const rect = block.getBoundingClientRect();
    if (rect.bottom <= area.top + 2) continue;
    const blockFrom = Number(block.dataset.from ?? 0);
    const x = Math.min(area.right - 18, rect.left + 8);
    const y = Math.min(rect.bottom - 2, Math.max(area.top + 4, rect.top + 6));
    const caret = caretOffsetAt(container, x, y);
    if (caret) {
      const atBlockStart = caret.offset <= blockFrom;
      return {
        offset: atBlockStart ? blockFrom : caret.offset,
        screenY: atBlockStart ? rect.top - area.top : caret.top - area.top,
        blockFrom,
      };
    }
    return {
      offset: blockFrom,
      screenY: rect.top - area.top,
      blockFrom,
    };
  }
  return { offset: 0, screenY: 0 };
}

export function applyReadingAnchor(
  container: HTMLElement,
  anchor: ReadingAnchor,
) {
  const point = locateSourceOffset(container, anchor.offset);
  if (!point) {
    container.scrollTop = 0;
    return;
  }
  const range = document.createRange();
  range.setStart(point.node, point.offset);
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  const area = container.getBoundingClientRect();
  let top = rect.top;
  if (!rect.height && !rect.top) {
    const element =
      point.node.nodeType === Node.ELEMENT_NODE
        ? (point.node as Element)
        : point.node.parentElement;
    top =
      element?.closest("[data-from]")?.getBoundingClientRect().top ?? area.top;
  }
  container.scrollTop += top - area.top - anchor.screenY;
}

export function selectSourceRange(
  container: HTMLElement,
  [start, end]: [number, number],
) {
  if (start >= end) return false;
  const blocks = sourceBlocks(container);
  let fromBlock: HTMLElement | undefined;
  let toBlock: HTMLElement | undefined;
  for (const block of blocks) {
    const base = Number(block.dataset.from ?? 0);
    const length = Array.from(block.textContent ?? "").length;
    if (!fromBlock && start >= base && start < base + length) fromBlock = block;
    if (end > base && end <= base + length) toBlock = block;
  }
  if (!fromBlock || !toBlock) return false;
  const fromPoint = offsetPoint(
    fromBlock,
    start - Number(fromBlock.dataset.from ?? 0),
  );
  const toPoint = offsetPoint(toBlock, end - Number(toBlock.dataset.from ?? 0));
  const selection = window.getSelection();
  if (!fromPoint || !toPoint || !selection) return false;
  const range = document.createRange();
  range.setStart(fromPoint.node, fromPoint.offset);
  range.setEnd(toPoint.node, toPoint.offset);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

export function visibleSelectionRect(
  container: HTMLElement,
): SelectionRect | null {
  const selected = window.getSelection();
  if (!selected?.rangeCount || selected.isCollapsed) return null;
  const range = selected.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;
  const rect = range.getBoundingClientRect();
  const area = container.getBoundingClientRect();
  if (!rect.width && !rect.height) return null;
  if (rect.bottom < area.top || rect.top > area.bottom) return null;
  return {
    top: rect.top,
    left: rect.left,
    width: rect.width,
    height: rect.height,
    bottom: rect.bottom,
  };
}
