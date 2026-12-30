import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Span } from "@arg/annotation-engine";
import {
  sourceOffsetForNode,
  visibleSelectionRect,
  type SelectionRect,
} from "../../../readingAnchor";

type Options = {
  paperRef: RefObject<HTMLElement | null>;
  editing: boolean;
  readonly: boolean;
};

export function useSourceSelection({ paperRef, editing, readonly }: Options) {
  const [selection, setSelection] = useState<Span | null>(null);
  const [selectionRect, setSelectionRect] = useState<SelectionRect | null>(
    null,
  );
  const [overlapChoices, setOverlapChoices] = useState<string[]>([]);
  const frameRef = useRef(0);
  const guardRef = useRef({ editing, readonly });
  guardRef.current = { editing, readonly };

  const clearSourceSelection = useCallback(() => {
    setSelection(null);
    setSelectionRect(null);
    setOverlapChoices([]);
    const chosen = window.getSelection();
    const paper = paperRef.current;
    if (
      chosen?.rangeCount &&
      paper?.contains(chosen.getRangeAt(0).commonAncestorContainer)
    )
      chosen.removeAllRanges();
  }, [paperRef]);

  const syncSelectionFromDOM = useCallback(() => {
    const paper = paperRef.current;
    if (!paper) return;
    const chosen = window.getSelection();
    if (!chosen?.rangeCount || chosen.isCollapsed) {
      setSelection(null);
      setSelectionRect(null);
      return;
    }
    const range = chosen.getRangeAt(0);
    if (!paper.contains(range.commonAncestorContainer)) {
      setSelection(null);
      setSelectionRect(null);
      return;
    }
    const from = sourceOffsetForNode(
      paper,
      range.startContainer,
      range.startOffset,
    );
    const to = sourceOffsetForNode(paper, range.endContainer, range.endOffset);
    if (from === null || to === null) {
      setSelection(null);
      setSelectionRect(null);
      return;
    }
    const left = Math.min(from, to);
    const right = Math.max(from, to);
    if (left === right) {
      setSelection(null);
      setSelectionRect(null);
      return;
    }
    setSelection([left, right]);
    setSelectionRect(visibleSelectionRect(paper));
    setOverlapChoices([]);
  }, [paperRef]);

  const scheduleSelectionSync = useCallback(() => {
    if (guardRef.current.editing || guardRef.current.readonly) return;
    window.cancelAnimationFrame(frameRef.current);
    frameRef.current = window.requestAnimationFrame(() => {
      if (!guardRef.current.editing && !guardRef.current.readonly)
        syncSelectionFromDOM();
    });
  }, [syncSelectionFromDOM]);

  function updateSelectionRect() {
    const paper = paperRef.current;
    if (!selection || !paper) {
      setSelectionRect(null);
      return;
    }
    setSelectionRect(visibleSelectionRect(paper));
  }

  function onPaperScroll() {
    updateSelectionRect();
  }

  useEffect(() => {
    const onSelectionChange = () => {
      if (guardRef.current.editing || guardRef.current.readonly) return;
      scheduleSelectionSync();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      window.cancelAnimationFrame(frameRef.current);
    };
  }, [scheduleSelectionSync]);

  return {
    selection,
    setSelection,
    selectionRect,
    setSelectionRect,
    overlapChoices,
    setOverlapChoices,
    clearSourceSelection,
    syncSelectionFromDOM,
    scheduleSelectionSync,
    updateSelectionRect,
    onPaperScroll,
  };
}
