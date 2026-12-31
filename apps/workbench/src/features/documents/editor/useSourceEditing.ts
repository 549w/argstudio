import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  reviseTextTo,
  type ArgumentDocument,
  type Span,
} from "@arg/annotation-engine";
import {
  describeRevisionImpact,
  normalizeSourceText,
  revisionImpact,
} from "../../../documentText";
import {
  applyReadingAnchor,
  captureReadingAnchor,
  type ReadingAnchor,
} from "../../../readingAnchor";

type CaretRegion = {
  region: "prefix" | "suffix" | "reasoning";
  local: number;
};

type Options = {
  doc: ArgumentDocument;
  locked: boolean;
  canEdit: boolean;
  fullText: boolean;
  editing: boolean;
  setEditing: Dispatch<SetStateAction<boolean>>;
  sourcePoints: string[];
  reasoningSpan: Span;
  contextPrefix: string;
  contextSuffix: string;
  paperRef: RefObject<HTMLElement | null>;
  readingRef: RefObject<HTMLDivElement | null>;
  clearAllSelection: () => void;
  onEdit: (doc: ArgumentDocument, command?: string) => void;
  onUndoNotice: (text: string) => void;
  report: (error: unknown) => void;
};

function contextText(el: HTMLElement | null, fallback: string) {
  if (!el) return fallback;
  return normalizeSourceText(el.innerText ?? el.textContent ?? "");
}

export function useSourceEditing({
  doc,
  locked,
  canEdit,
  fullText,
  editing,
  setEditing,
  sourcePoints,
  reasoningSpan,
  contextPrefix,
  contextSuffix,
  paperRef,
  readingRef,
  clearAllSelection,
  onEdit,
  onUndoNotice,
  report,
}: Options) {
  const [sourceText, setSourceText] = useState("");
  const [prefixText, setPrefixText] = useState("");
  const [suffixText, setSuffixText] = useState("");
  const [editConfirmCancel, setEditConfirmCancel] = useState(false);
  const editingElRef = useRef<HTMLDivElement>(null);
  const prefixElRef = useRef<HTMLDivElement>(null);
  const suffixElRef = useRef<HTMLDivElement>(null);
  const originalTextRef = useRef("");
  const editStartAnchorRef = useRef<ReadingAnchor | null>(null);
  const editStartScrollRef = useRef(0);
  const pendingExitRef = useRef<{
    anchor: ReadingAnchor | null;
    scroll: number;
  } | null>(null);

  const editedFullText =
    (fullText ? prefixText : contextPrefix) +
    sourceText +
    (fullText ? suffixText : contextSuffix);
  const editImpactText = useMemo(() => {
    if (!editing) return "";
    const impact = revisionImpact(doc, editedFullText);
    return describeRevisionImpact(impact);
  }, [editing, doc, editedFullText]);

  function placeCaret(el: HTMLElement, point: number) {
    const node = el.firstChild;
    const selected = window.getSelection();
    if (!selected) return;
    if (node?.nodeType === Node.TEXT_NODE) {
      const text = node as Text;
      const safe = Math.max(0, Math.min(point, Array.from(text.data).length));
      const utf = Array.from(text.data).slice(0, safe).join("").length;
      const range = document.createRange();
      range.setStart(text, utf);
      range.collapse(true);
      selected.removeAllRanges();
      selected.addRange(range);
    } else {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      selected.removeAllRanges();
      selected.addRange(range);
    }
  }

  function readEditableText() {
    const el = editingElRef.current;
    if (!el) return sourceText;
    return normalizeSourceText(el.innerText ?? el.textContent ?? "");
  }

  function editableCaretOffset(el: HTMLElement, fallback: number) {
    const chosen = window.getSelection();
    if (!chosen?.rangeCount) return fallback;
    const range = chosen.getRangeAt(0);
    if (!el.contains(range.startContainer)) return fallback;
    try {
      const before = document.createRange();
      before.selectNodeContents(el);
      before.setEnd(range.startContainer, range.startOffset);
      return Array.from(before.toString()).length;
    } catch {
      return fallback;
    }
  }

  function onEditableInput() {
    if (prefixElRef.current)
      setPrefixText(contextText(prefixElRef.current, prefixText));
    if (suffixElRef.current)
      setSuffixText(contextText(suffixElRef.current, suffixText));
  }

  function scrollEditCaretToAnchor(
    el: HTMLElement,
    container: HTMLElement,
    point: number,
    screenY: number,
  ) {
    const node = el.firstChild;
    if (node?.nodeType !== Node.TEXT_NODE) {
      container.scrollTop = editStartScrollRef.current;
      return;
    }
    const text = node as Text;
    const points = Array.from(text.data);
    const utf = points
      .slice(0, Math.max(0, Math.min(point, points.length)))
      .join("").length;
    const range = document.createRange();
    range.setStart(text, utf);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    const area = container.getBoundingClientRect();
    if (rect.height || rect.top)
      container.scrollTop += rect.top - area.top - screenY;
    else container.scrollTop = editStartScrollRef.current;
  }

  function startEdit() {
    if (locked || !canEdit || editing) return;
    clearAllSelection();
    const paper = paperRef.current;
    editStartAnchorRef.current = paper ? captureReadingAnchor(paper) : null;
    editStartScrollRef.current = paper?.scrollTop ?? 0;
    originalTextRef.current = doc.source.text;
    const text = sourcePoints.slice(...reasoningSpan).join("");
    setSourceText(text);
    setPrefixText(contextPrefix);
    setSuffixText(contextSuffix);
    setEditConfirmCancel(false);
    setEditing(true);
  }

  const editInitRef = useRef({
    sourceText,
    contextPrefix,
    contextSuffix,
    fullText,
    reasoningSpan,
    paperRef,
  });
  editInitRef.current = {
    sourceText,
    contextPrefix,
    contextSuffix,
    fullText,
    reasoningSpan,
    paperRef,
  };

  useEffect(() => {
    if (!editing) return;
    const {
      sourceText,
      contextPrefix,
      contextSuffix,
      fullText,
      reasoningSpan,
      paperRef,
    } = editInitRef.current;
    const el = editingElRef.current;
    if (!el) return;
    const text = sourceText;
    const prefix = contextPrefix;
    const suffix = contextSuffix;
    el.textContent = text;
    if (prefixElRef.current) prefixElRef.current.textContent = prefix;
    if (suffixElRef.current) suffixElRef.current.textContent = suffix;
    const [reasonStart, reasonEnd] = reasoningSpan;
    const anchor = editStartAnchorRef.current;
    let targetEl: HTMLElement = el;
    let local = 0;
    let anchored = false;
    const prefixAnchor =
      fullText &&
      anchor !== null &&
      anchor.blockFrom === 0 &&
      prefix !== "" &&
      anchor.offset <= reasonStart;
    const suffixAnchor =
      fullText &&
      anchor !== null &&
      anchor.blockFrom === reasonEnd &&
      suffix !== "";
    if (anchor && prefixAnchor && prefixElRef.current) {
      targetEl = prefixElRef.current;
      local = Math.min(anchor.offset, Array.from(prefix).length);
      anchored = true;
    } else if (anchor && suffixAnchor && suffixElRef.current) {
      targetEl = suffixElRef.current;
      local = Math.min(
        Math.max(0, anchor.offset - reasonEnd),
        Array.from(suffix).length,
      );
      anchored = true;
    } else if (anchor) {
      local = Math.min(
        Math.max(0, anchor.offset - reasonStart),
        Array.from(text).length,
      );
      anchored = true;
    }
    targetEl.focus({ preventScroll: true });
    placeCaret(targetEl, local);
    const paper = paperRef.current;
    if (!paper) return;
    if (anchor && anchored)
      scrollEditCaretToAnchor(targetEl, paper, local, anchor.screenY);
    else paper.scrollTop = editStartScrollRef.current;
  }, [editing]);

  function onEditInput() {
    setSourceText(readEditableText());
    onEditableInput();
    setEditConfirmCancel(false);
  }

  function pastePlain(event: ReactClipboardEvent<HTMLDivElement>) {
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!text) return;
    const normalized = normalizeSourceText(text);
    const inserted =
      typeof document.execCommand === "function" &&
      document.execCommand("insertText", false, normalized);
    if (!inserted) {
      const current = window.getSelection();
      if (current?.rangeCount) {
        const range = current.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(normalized);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        current.removeAllRanges();
        current.addRange(range);
      }
    }
    onEditInput();
  }

  function caretRegion(el: HTMLElement, fallback: number): CaretRegion {
    const anchorNode = window.getSelection()?.anchorNode ?? null;
    if (
      prefixElRef.current &&
      (prefixElRef.current.contains(document.activeElement) ||
        (anchorNode && prefixElRef.current.contains(anchorNode)))
    ) {
      return {
        region: "prefix",
        local: editableCaretOffset(prefixElRef.current, 0),
      };
    }
    if (
      suffixElRef.current &&
      (suffixElRef.current.contains(document.activeElement) ||
        (anchorNode && suffixElRef.current.contains(anchorNode)))
    ) {
      return {
        region: "suffix",
        local: editableCaretOffset(suffixElRef.current, 0),
      };
    }
    return {
      region: "reasoning",
      local: editableCaretOffset(el, fallback),
    };
  }

  function exitEdit(
    anchor: ReadingAnchor | null = editStartAnchorRef.current,
    scroll = editStartScrollRef.current,
  ) {
    pendingExitRef.current = { anchor, scroll };
    setEditing(false);
    setEditConfirmCancel(false);
    originalTextRef.current = "";
    setSourceText("");
    setPrefixText("");
    setSuffixText("");
  }

  useEffect(() => {
    if (editing) return;
    const pending = pendingExitRef.current;
    if (!pending) return;
    pendingExitRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      const paper = paperRef.current;
      if (paper) {
        if (pending.anchor) applyReadingAnchor(paper, pending.anchor);
        else paper.scrollTop = pending.scroll;
      }
      readingRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editing, paperRef, readingRef]);

  function applyText() {
    if (!editing) return;
    const nextReasoning = readEditableText();
    setSourceText(nextReasoning);
    onEditableInput();
    const nextPrefix = fullText
      ? contextText(prefixElRef.current, prefixText)
      : contextPrefix;
    const nextSuffix = fullText
      ? contextText(suffixElRef.current, suffixText)
      : contextSuffix;
    const nextText = nextPrefix + nextReasoning + nextSuffix;
    if (nextText === originalTextRef.current) {
      exitEdit();
      return;
    }
    const reasonStart = reasoningSpan[0];
    const caret = editingElRef.current
      ? caretRegion(
          editingElRef.current,
          editStartAnchorRef.current
            ? Math.max(0, editStartAnchorRef.current.offset - reasonStart)
            : 0,
        )
      : { region: "reasoning" as const, local: 0 };
    try {
      let next = reviseTextTo(doc, nextText, crypto.randomUUID());
      const nextPrefixLength = Array.from(nextPrefix).length;
      const nextReasoningLength = Array.from(nextReasoning).length;
      if (nextReasoningLength > 0) {
        next = {
          ...next,
          source: {
            ...next.source,
            reasoningSpan: [
              nextPrefixLength,
              nextPrefixLength + nextReasoningLength,
            ],
          },
        };
      }
      const [nextStart, nextEnd] = next.source.reasoningSpan;
      const nextLength = Array.from(next.source.text).length;
      const screenY = editStartAnchorRef.current?.screenY ?? 0;
      const anchor: ReadingAnchor =
        caret.region === "prefix"
          ? {
              offset: Math.min(caret.local, nextStart),
              screenY,
            }
          : caret.region === "suffix"
            ? {
                offset: nextEnd + Math.min(caret.local, nextLength - nextEnd),
                screenY,
              }
            : {
                offset: nextStart + Math.min(caret.local, nextReasoningLength),
                screenY,
              };
      if (next !== doc) {
        onEdit(next, "修改原文");
        onUndoNotice("已应用原文修订");
      }
      exitEdit(anchor);
    } catch (error) {
      report(error);
    }
  }

  function cancelEdit() {
    if (!editing) return;
    const nextReasoning = readEditableText();
    const nextPrefix = fullText
      ? contextText(prefixElRef.current, prefixText)
      : contextPrefix;
    const nextSuffix = fullText
      ? contextText(suffixElRef.current, suffixText)
      : contextSuffix;
    setSourceText(nextReasoning);
    onEditableInput();
    if (
      nextPrefix + nextReasoning + nextSuffix !== originalTextRef.current &&
      !editConfirmCancel
    ) {
      setEditConfirmCancel(true);
      return;
    }
    exitEdit();
  }

  function discardEdit() {
    if (!editing) return;
    exitEdit();
  }

  function onEditKeydown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && key === "s") {
      event.preventDefault();
      event.stopPropagation();
      applyText();
      return;
    }
    if (mod && (key === "z" || key === "y")) {
      event.preventDefault();
      event.stopPropagation();
      const redo = key === "y" || event.shiftKey;
      if (typeof document.execCommand === "function")
        document.execCommand(redo ? "redo" : "undo");
      onEditInput();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelEdit();
    }
  }

  return {
    editingElRef,
    prefixElRef,
    suffixElRef,
    editImpactText,
    editConfirmCancel,
    setEditConfirmCancel,
    startEdit,
    onEditInput,
    pastePlain,
    onEditKeydown,
    applyText,
    cancelEdit,
    discardEdit,
    exitEdit,
  };
}
