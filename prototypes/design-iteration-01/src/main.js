import labor from "../../../packages/contracts/examples/labor.json";
import { COMMAND_META, COMMAND_ORDER, OVERFLOW_MENU } from "./commands.js";
import {
  CURATED_POSITIONS,
  FAMILY_NAMES,
  RELATION_NAMES,
  diagnose,
  displayNames,
  expression,
  formatVersionTime,
  labelFamily,
  nodeSize,
  orderedAnnotations,
  parseParagraphs,
  propositionRoles,
  reachableAnnotations,
  relationFamily,
  removeElements,
  textAt,
  truncateText,
} from "./model.js";
import { ArgumentGraph } from "./graph.js";
import { icon } from "./icons.js";
import "./style.css";

const DOC_TITLE = "劳务合同纠纷案";
const META_FIELDS = [
  ["caseNumber", "案号"],
  ["court", "裁判法院"],
  ["courtLevel", "法院层级"],
  ["trial", "审级"],
  ["date", "裁判日期"],
  ["category", "案件性质"],
  ["cause", "案由"],
  ["outcome", "裁判结果类型"],
];

const escapeHtml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function setScrollTopInstant(element, top) {
  element.scrollTo({ top, behavior: "instant" });
}

function initialPositions() {
  return Object.fromEntries(
    Object.entries(CURATED_POSITIONS).map(([id, [x, y]]) => [id, [x, y]]),
  );
}

function clonePositions(positions) {
  return Object.fromEntries(
    Object.entries(positions ?? {}).map(([id, [x, y]]) => [id, [x, y]]),
  );
}

function initialWidths() {
  const width = window.innerWidth;
  if (width >= 1440) return { left: 300, right: 500 };
  if (width >= 1320) return { left: 288, right: 480 };
  if (width >= 1200) return { left: 276, right: 456 };
  if (width >= 1100) return { left: 260, right: 388 };
  return { left: 244, right: 344 };
}

const state = {
  workingDoc: structuredClone(labor),
  doc: null,
  workingRevision: 0,
  positions: initialPositions(),
  previewPositions: null,
  viewingVersionId: null,
  versions: [],
  versionSeq: 0,
  currentVersionId: null,
  view: "elements",
  selected: null,
  readingFull: false,
  selection: null,
  selectionOutOfRange: null,
  pointerSelecting: false,
  undoStack: [],
  redoStack: [],
  legendOpen: true,
  sync: "saved",
  lastSavedAt: new Date(),
  leftWidth: 300,
  rightWidth: 500,
  widthsManual: false,
  floating: null,
  paletteOpen: false,
  paletteResults: [],
  paletteIndex: 0,
};
state.doc = state.workingDoc;

let graph;
let saveTimer;
let toastTimer;
let selectionFrame;
let paletteTriggerElement;

const app = document.getElementById("app");

const BRAND_MARK = `<svg class="brand-mark" width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true">
  <rect width="28" height="28" rx="7.5" fill="#1E2A3B"/>
  <path d="M8.2 20.4 14 8l5.8 12.4" stroke="#F7F5EF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M10.9 16.1h6.2" stroke="#F7F5EF" stroke-width="2" stroke-linecap="round"/>
  <circle cx="14" cy="8" r="1.8" fill="#D6C29A"/>
</svg>`;

/* ------------------------------------------------------------------ */
/* Documents, versions and preview state                               */
/* ------------------------------------------------------------------ */

const isPreview = () => state.viewingVersionId !== null;

function currentPreviewRecord() {
  return (
    state.versions.find((record) => record.id === state.viewingVersionId) ??
    null
  );
}

function activePositions() {
  return isPreview() && state.previewPositions
    ? state.previewPositions
    : state.positions;
}

function pushVersionRecord({
  savedAt,
  document,
  positions,
  initial = false,
  auto = false,
  manual = false,
  submitted = false,
  docRevision = state.workingRevision,
}) {
  const seq = ++state.versionSeq;
  const record = {
    id: `version-${seq}`,
    seq,
    savedAt: savedAt instanceof Date ? savedAt : new Date(savedAt),
    document: structuredClone(document),
    positions: clonePositions(positions ?? state.positions),
    initial,
    auto,
    manual,
    submitted,
    docRevision,
  };
  state.versions.push(record);
  state.versions.sort(
    (a, b) =>
      b.savedAt.getTime() - a.savedAt.getTime() || b.seq - a.seq,
  );
  return record;
}

function initVersionHistory(now = Date.now()) {
  state.versions = [];
  state.versionSeq = 0;
  state.currentVersionId = null;
  // Seed real, consistent snapshots: an earlier submitted baseline and the
  // auto-saved version that matches the loaded working document.
  const earlier = removeElements(
    state.workingDoc,
    new Set(["p178", "p185", "r236", "r246"]),
  );
  pushVersionRecord({
    savedAt: new Date(now - 48 * 60 * 1000),
    document: earlier,
    positions: state.positions,
    initial: true,
    submitted: true,
    docRevision: -2,
  });
  const current = pushVersionRecord({
    savedAt: new Date(now - 12 * 60 * 1000),
    document: state.workingDoc,
    positions: state.positions,
    auto: true,
    docRevision: 0,
  });
  state.currentVersionId = current.id;
  state.lastSavedAt = current.savedAt;
}

function versionTags(record) {
  const tags = [];
  if (record.id === state.currentVersionId)
    tags.push({ label: "当前版本", cls: "badge-accent" });
  if (record.initial) tags.push({ label: "初始版本", cls: "badge-neutral" });
  if (record.auto) tags.push({ label: "自动保存", cls: "badge-info" });
  if (record.manual) tags.push({ label: "手动保存", cls: "badge-manual" });
  if (record.submitted) tags.push({ label: "已提交", cls: "badge-success" });
  return tags;
}

function versionSummary(record) {
  const marks = record.document.annotations.length;
  const relations = record.document.relations.length;
  return `${marks} 个标记 · ${relations} 条关系 · 规范 v${record.document.notation.version}`;
}

function createAutoVersion() {
  if (state.currentVersionId) return;
  const record = pushVersionRecord({
    savedAt: new Date(),
    document: state.workingDoc,
    positions: state.positions,
    auto: true,
    docRevision: state.workingRevision,
  });
  state.currentVersionId = record.id;
  state.lastSavedAt = record.savedAt;
  refreshHistoryPopover();
  updateSyncUI();
}

/* ------------------------------------------------------------------ */
/* Shell                                                               */
/* ------------------------------------------------------------------ */

function shellTemplate() {
  return `
  <div class="app-shell">
    <header class="topbar">
      <div class="brand-wrap">
        <button class="brand" data-action="brand" title="ARG · 视觉原型">
          ${BRAND_MARK}
          <span class="brand-word">ARG</span>
          <span class="brand-sub">Argument Studio</span>
        </button>
      </div>
      <span class="v-divider"></span>
      <nav class="top-nav" aria-label="主导航">
        <button class="nav-item active" data-action="nav" data-nav="工作台">工作台</button>
        <button class="nav-item" data-action="nav" data-nav="我的文书">我的文书</button>
        <button class="nav-item" data-action="nav" data-nav="任务">任务</button>
      </nav>
      <button class="command-trigger" data-action="open-palette" title="打开命令面板 (⌘K)">
        ${icon("search", 15)}
        <span class="command-text">搜索命令或操作…</span>
        <kbd class="command-kbd">⌘K</kbd>
      </button>
      <div class="topbar-right">
        <span class="sync-chip" id="sync-chip"></span>
        <span class="v-divider"></span>
        <button class="avatar-btn" data-action="toggle-account" data-menu-trigger="account" aria-label="演示账号菜单" title="演示账号">研</button>
      </div>
    </header>

    <div class="doc-tabs" role="tablist" aria-label="打开的文书">
      <div class="doc-tab active" role="tab" aria-selected="true">
        ${icon("file-text", 14, "tab-icon")}
        <span class="tab-label">${DOC_TITLE}</span>
        <span class="tab-dirty" id="tab-dirty" title="正在保存"></span>
        <button class="tab-close" data-action="close-tab" aria-label="关闭文书" title="关闭文书">${icon("x", 12)}</button>
      </div>
      <button class="tab-add" data-action="new-tab" aria-label="打开文书" title="打开文书">${icon("plus", 14)}</button>
    </div>

    <div class="doc-toolbar">
      <nav class="breadcrumbs" aria-label="文书路径">
        <button class="crumb-link" data-action="breadcrumb" data-crumb="我的文书">我的文书</button>
        ${icon("chevron-right", 12, "crumb-sep")}
        <span class="crumb-current">${DOC_TITLE}</span>
      </nav>
      <div class="doc-actions">
        <button class="icon-btn" data-command="edit.undo" title="撤销 (⌘Z)" aria-label="撤销">${icon("undo", 16)}</button>
        <button class="icon-btn" data-command="edit.redo" title="重做 (⇧⌘Z)" aria-label="重做">${icon("redo", 16)}</button>
        <span class="v-divider"></span>
        <button class="btn" data-command="file.saveVersion" title="保存当前版本 (⌘S)">
          ${icon("bookmark", 15)}<span class="btn-text">保存当前版本</span>
        </button>
        <button class="btn btn-ghost" data-action="toggle-history" data-menu-trigger="history" title="版本历史">
          ${icon("history", 15)}<span class="btn-text">版本历史</span>
        </button>
        <span class="v-divider"></span>
        <button class="btn btn-ghost" id="btn-export" data-action="toggle-export" data-menu-trigger="export" title="导出">
          ${icon("download", 15)}<span class="btn-text">导出</span>${icon("chevron-down", 12, "btn-caret")}
        </button>
        <button class="icon-btn" data-action="toggle-more" data-menu-trigger="more" title="更多操作" aria-label="更多操作">${icon("more-horizontal", 16)}</button>
      </div>
    </div>

    <div class="preview-banner" id="preview-banner" hidden>
      <span class="preview-icon">${icon("history", 15)}</span>
      <div class="preview-copy">
        <strong>正在查看历史版本</strong>
        <span id="preview-meta"></span>
      </div>
      <span class="preview-tags" id="preview-tags"></span>
      <span class="spacer"></span>
      <button class="btn btn-ghost btn-sm" data-action="toggle-history" data-menu-trigger="history" type="button">${icon("history", 14)}<span>切换版本</span></button>
      <button class="btn btn-primary btn-sm" data-action="exit-preview" type="button">${icon("arrow-left", 14)}<span>返回当前版本</span></button>
    </div>

    <div class="workspace" id="workspace">
      <section class="pane left-pane" aria-label="标注与要素">
        <div class="pane-header">
          <div class="pane-title-group">
            <h2 class="pane-title">标注与要素</h2>
            <span class="pane-meta" id="left-meta"></span>
          </div>
        </div>
        <div class="tabbar" id="left-tabs" role="tablist" aria-label="要素视图"></div>
        <div class="left-body" id="left-body"></div>
        <div class="inspector" id="left-inspector" hidden></div>
      </section>

      <div class="resizer" data-resizer="left" role="separator" aria-orientation="vertical" aria-label="调整标注栏宽度"></div>

      <section class="pane source-pane" aria-label="裁判原文">
        <div class="source-toolbar">
          <h2 class="pane-title">原文</h2>
          <span class="v-divider"></span>
          <div class="segmented" role="tablist" aria-label="阅读范围" id="reading-mode">
            <button role="tab" data-action="reading-mode" data-mode="reason" class="active" title="只看裁判理由 (⌘1)">理由</button>
            <button role="tab" data-action="reading-mode" data-mode="full" title="查看全文 (⌘2)">全文</button>
          </div>
          <div class="selection-cluster">
            <span class="readonly-indicator" id="readonly-indicator" hidden>${icon("lock", 13)}<span>只读预览</span></span>
            <button class="btn btn-ghost" id="btn-edit-source" data-action="start-edit" title="修订原文（原型仅展示入口）">
              ${icon("pen-line", 14)}<span class="btn-text">修订原文</span>
            </button>
            <button class="btn" id="btn-new-mark" data-action="new-mark" title="在所选文字上新建标记" disabled>
              ${icon("plus", 15)}<span>新建标记</span>
            </button>
          </div>
        </div>
        <div class="reading-scroll" id="reading-scroll">
          <article class="paper" id="paper"></article>
        </div>
      </section>

      <div class="resizer" data-resizer="right" role="separator" aria-orientation="vertical" aria-label="调整论证图宽度"></div>

      <section class="pane graph-pane" aria-label="论证图">
        <div class="pane-header graph-header">
          <div class="pane-title-group">
            <h2 class="pane-title">论证图</h2>
            <span class="pane-meta" id="graph-meta"></span>
          </div>
          <button class="icon-btn sm" id="btn-locate" data-command="view.locateSelected" title="定位所选要素" aria-label="定位所选要素">${icon("crosshair", 15)}</button>
        </div>
        <div class="graph-canvas" id="graph-canvas">
          <div class="graph-host" id="graph-host" title="拖动节点右上角的 + 连接到另一命题或关系；点击空白取消选择"></div>
          <div class="graph-legend" id="graph-legend"></div>
          <div class="graph-controls" aria-label="画布缩放">
            <button class="gctl-btn" data-command="view.zoomOut" title="缩小画布" aria-label="缩小">${icon("minus", 14)}</button>
            <button class="gctl-zoom" id="zoom-label" data-action="graph-zoom-reset" title="重置为 100%">100%</button>
            <button class="gctl-btn" data-command="view.zoomIn" title="放大画布" aria-label="放大">${icon("plus", 14)}</button>
            <span class="gctl-sep"></span>
            <button class="gctl-btn" data-command="view.fitGraph" title="适应画布 (⌘0)" aria-label="适应画布">${icon("maximize", 14)}</button>
          </div>
        </div>
      </section>
    </div>

    <footer class="statusbar">
      <div class="status-group">
        <span class="status-item" id="status-sync"></span>
        <span class="status-sep"></span>
        <span class="status-item" id="status-saved-at"></span>
      </div>
      <div class="status-group">
        <span class="status-item" id="status-version"></span>
        <span class="status-sep"></span>
        <span class="status-item" id="status-counts"></span>
        <span class="status-sep"></span>
        <span class="status-item" id="status-words"></span>
        <span class="status-sep"></span>
        <span class="status-item" id="status-zoom">画布 100%</span>
      </div>
    </footer>
  </div>
  <div id="floating-root"></div>
  <div class="selection-toolbar" id="selection-toolbar" role="toolbar" aria-label="选区操作" hidden></div>
  <div id="toast-root" aria-live="polite"></div>
  <div class="palette-backdrop" id="palette" hidden>
    <div class="palette" role="dialog" aria-modal="true" aria-label="命令面板">
      <div class="palette-search">
        ${icon("search", 17)}
        <input id="palette-input" type="text" placeholder="搜索命令或操作…" autocomplete="off" spellcheck="false" />
        <kbd>esc</kbd>
      </div>
      <div class="palette-list" id="palette-list" role="listbox"></div>
      <div class="palette-footer">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>↵</kbd> 执行</span>
        <span><kbd>esc</kbd> 关闭</span>
      </div>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Source reading and reading-position anchors                         */
/* ------------------------------------------------------------------ */

function sentenceBlocks(start, end, { kind = "reasoning", marker = null } = {}) {
  const chars = Array.from(state.doc.source.text);
  const blocks = [];
  let cursor = start;
  let isFirst = true;
  for (let index = start; index < end; index++) {
    if (chars[index] === "。") {
      blocks.push({
        start: cursor,
        end: index + 1,
        kind,
        marker: isFirst ? marker : null,
      });
      cursor = index + 1;
      isFirst = false;
    }
  }
  if (cursor < end) {
    blocks.push({
      start: cursor,
      end,
      kind,
      marker: isFirst ? marker : null,
    });
  }
  return blocks;
}

function buildBlocks() {
  const paras = parseParagraphs(state.doc.source.text);
  const [rs, re] = state.doc.source.reasoningSpan;
  if (!state.readingFull) {
    return sentenceBlocks(rs, re, { marker: "裁判理由", kind: "reasoning" });
  }
  const blocks = [];
  let signatureSeen = false;
  for (let index = 4; index < paras.length; index++) {
    const para = paras[index];
    if (para.start <= rs && re <= para.end && rs < re) {
      const reasoning = sentenceBlocks(rs, re, {
        marker: "裁判理由",
        kind: "reasoning",
      });
      if (para.start < rs && reasoning.length) reasoning[0].start = para.start;
      blocks.push(...reasoning);
      if (re < para.end) {
        blocks.push({ start: re, end: para.end, kind: "reasoning" });
      }
      continue;
    }
    const isParty = index === 4 || index === 5;
    const isSignature = index >= paras.length - 3;
    const kind = isParty ? "party" : isSignature ? "signature" : "body";
    const block = { start: para.start, end: para.end, kind };
    if (isSignature && !signatureSeen) {
      block.signatureStart = true;
      signatureSeen = true;
    }
    blocks.push(block);
  }
  return blocks;
}

function runFamily(ids) {
  const selectedAnnotation = state.selected
    ? state.doc.annotations.find((item) => item.id === state.selected)
    : null;
  if (selectedAnnotation && ids.includes(selectedAnnotation.id)) {
    return labelFamily(selectedAnnotation.label);
  }
  for (const id of ids) {
    const annotation = state.doc.annotations.find((item) => item.id === id);
    if (annotation?.label) return labelFamily(annotation.label);
  }
  return "unlabeled";
}

function renderRuns(blockStart, blockEnd, names) {
  const annotations = orderedAnnotations(state.doc);
  const chars = Array.from(state.doc.source.text);
  const boundaries = new Set([blockStart, blockEnd]);
  for (const annotation of annotations) {
    const [from, to] = annotation.span;
    if (from < blockEnd && to > blockStart) {
      boundaries.add(Math.max(from, blockStart));
      boundaries.add(Math.min(to, blockEnd));
    }
  }
  const sorted = [...boundaries].sort((a, b) => a - b);
  return sorted
    .slice(0, -1)
    .map((from, index) => {
      const to = sorted[index + 1];
      if (to <= from) return "";
      const text = chars.slice(from, to).join("");
      const ids = annotations
        .filter(({ span }) => span[0] < to && span[1] > from)
        .map(({ id }) => id);
      if (!ids.length) return escapeHtml(text);
      const starting = annotations
        .filter(({ id, span }) => span[0] === from && ids.includes(id))
        .map(({ id }) => names.get(id));
      const family = runFamily(ids);
      const number = starting.join(" · ");
      return `<span class="mark-run fam-${family}${ids.length > 1 ? " overlap" : ""}" data-ids="${escapeHtml(JSON.stringify(ids))}" data-start="${from}"${number ? ` data-number="${escapeHtml(number)}"` : ""}>${escapeHtml(text)}</span>`;
    })
    .join("");
}

function paperHtml() {
  const lines = state.doc.source.text.split("\n");
  const formalTitle = lines[0] ?? DOC_TITLE;
  const names = displayNames(state.doc);
  const blocks = buildBlocks();
  let html = `<header class="paper-masthead">
    <div class="masthead-court">${escapeHtml(state.doc.metadata.court ?? "")}</div>
    <h1 class="paper-title">${escapeHtml(formalTitle)}</h1>
    <div class="masthead-meta">
      <span>${escapeHtml(state.doc.metadata.cause || state.doc.metadata.kind || "裁判文书")}</span>
      <span class="dot"></span>
      <span>${escapeHtml(state.doc.metadata.caseNumber ?? "")}</span>
    </div>
  </header>
  <div class="source-text" id="reading-text">`;
  for (const block of blocks) {
    if (block.marker) {
      html += `<div class="section-marker"><span>${escapeHtml(block.marker)}</span></div>`;
    }
    const classes = ["source-block", block.kind];
    if (block.signatureStart) classes.push("signature-start");
    html += `<p class="${classes.join(" ")}" data-start="${block.start}" data-end="${block.end}">${renderRuns(block.start, block.end, names)}</p>`;
  }
  html += "</div>";
  return html;
}

function renderSource({ preserveScroll = true } = {}) {
  const scrollEl = document.getElementById("reading-scroll");
  const paper = document.getElementById("paper");
  const scrollTop = preserveScroll ? scrollEl.scrollTop : 0;
  paper.innerHTML = paperHtml();
  setScrollTopInstant(scrollEl, scrollTop);
  updateReadingHighlights();
}

function activeMarkIds() {
  if (!state.selected) return new Set();
  const isAnnotation = state.doc.annotations.some(
    ({ id }) => id === state.selected,
  );
  if (isAnnotation) return new Set([state.selected]);
  const isRelation = state.doc.relations.some(
    ({ id }) => id === state.selected,
  );
  if (isRelation) {
    return new Set(
      reachableAnnotations(state.doc, state.selected).map(({ id }) => id),
    );
  }
  return new Set();
}

function updateReadingHighlights() {
  const active = activeMarkIds();
  for (const run of document.querySelectorAll("#reading-text .mark-run")) {
    let ids = [];
    try {
      ids = JSON.parse(run.dataset.ids ?? "[]");
    } catch {
      ids = [];
    }
    run.classList.toggle(
      "focused",
      ids.some((id) => active.has(id)),
    );
    run.classList.toggle("selected", ids.includes(state.selected));
  }
}

function blockOf(node) {
  const element =
    node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  return element?.closest?.(".source-block") ?? null;
}

function prefixLength(block, container, offset) {
  const prefix = document.createRange();
  prefix.selectNodeContents(block);
  prefix.setEnd(container, offset);
  return Array.from(prefix.toString()).length;
}

function caretAtPoint(x, y) {
  if (typeof document.caretRangeFromPoint === "function") {
    const range = document.caretRangeFromPoint(x, y);
    if (!range) return null;
    return { container: range.startContainer, offset: range.startOffset };
  }
  if (typeof document.caretPositionFromPoint === "function") {
    const position = document.caretPositionFromPoint(x, y);
    if (!position) return null;
    return { container: position.offsetNode, offset: position.offset };
  }
  return null;
}

function rangeForSourceOffset(block, offset) {
  const blockStart = Number(block.dataset.start);
  const blockEnd = Number(block.dataset.end);
  const target = clamp(offset, blockStart, blockEnd - 1);
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let consumed = 0;
  let node;
  while ((node = walker.nextNode())) {
    const chars = Array.from(node.data);
    const length = chars.length;
    if (!length) continue;
    if (target < consumed + length) {
      const local = target - consumed;
      const utf16Start = chars.slice(0, local).join("").length;
      const utf16End = chars.slice(0, local + 1).join("").length;
      const range = document.createRange();
      range.setStart(node, utf16Start);
      range.setEnd(node, utf16End);
      return range;
    }
    consumed += length;
  }
  return null;
}

// Capture the visible text anchor near a stable band of the reading viewport.
// The anchor is a source-text offset plus its relative viewport position, so
// restoring works even when the two reading modes have different heights.
function captureReadingAnchor() {
  const scrollEl = document.getElementById("reading-scroll");
  const root = document.getElementById("reading-text");
  if (!scrollEl || !root) return null;
  const view = scrollEl.getBoundingClientRect();
  if (view.height < 40) return null;
  const blocks = [...root.querySelectorAll(".source-block")];
  if (!blocks.length) return null;
  const probeBlocks = blocks
    .map((block) => ({ block, rect: block.getBoundingClientRect() }))
    .filter(
      ({ rect }) => rect.bottom > view.top + 64 && rect.top < view.bottom - 16,
    );
  if (!probeBlocks.length) return null;
  const firstRect = probeBlocks[0].rect;
  const probeX = Math.min(
    firstRect.right - 22,
    firstRect.left + Math.max(54, Math.min(120, firstRect.width * 0.32)),
  );
  const startY = view.top + Math.max(96, Math.min(view.height * 0.3, 220));
  const endY = Math.min(view.bottom - 16, startY + 180);
  for (let y = startY; y <= endY; y += 6) {
    const caret = caretAtPoint(probeX, y);
    if (!caret || caret.container?.nodeType !== Node.TEXT_NODE) continue;
    if (!root.contains(caret.container)) continue;
    const block = blockOf(caret.container);
    if (!block) continue;
    const blockRect = block.getBoundingClientRect();
    if (blockRect.bottom < view.top + 56 || blockRect.top > view.bottom - 8)
      continue;
    const offsetIndex = Math.min(
      caret.offset,
      Math.max(0, caret.container.data.length - 1),
    );
    const charRange = document.createRange();
    charRange.setStart(caret.container, offsetIndex);
    charRange.setEnd(
      caret.container,
      Math.min(offsetIndex + 1, caret.container.data.length),
    );
    const charRect =
      [...charRange.getClientRects()].find((rect) => rect.height > 0) ??
      blockRect;
    const offset =
      Number(block.dataset.start) +
      prefixLength(block, caret.container, offsetIndex);
    return {
      offset,
      rel: clamp((charRect.top - view.top) / view.height, 0.08, 0.92),
    };
  }
  const fallback = probeBlocks.find(({ rect }) => rect.top >= view.top + 60) ??
    probeBlocks[0];
  return {
    offset: Number(fallback.block.dataset.start),
    rel: clamp((fallback.rect.top - view.top) / view.height, 0.08, 0.92),
  };
}

function restoreReadingAnchor(anchor) {
  const scrollEl = document.getElementById("reading-scroll");
  const root = document.getElementById("reading-text");
  if (!scrollEl || !root) return;
  if (!anchor) {
    setScrollTopInstant(scrollEl, 0);
    return;
  }
  const blocks = [...root.querySelectorAll(".source-block")];
  if (!blocks.length) {
    setScrollTopInstant(scrollEl, 0);
    return;
  }
  let chosen = null;
  let targetOffset = anchor.offset;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const block of blocks) {
    const start = Number(block.dataset.start);
    const end = Number(block.dataset.end);
    if (end <= start) continue;
    let distance = 0;
    let target = anchor.offset;
    if (anchor.offset < start) {
      distance = start - anchor.offset;
      target = start;
    } else if (anchor.offset >= end) {
      distance = anchor.offset - (end - 1);
      target = end - 1;
    }
    if (distance < bestDistance) {
      bestDistance = distance;
      chosen = block;
      targetOffset = target;
    }
  }
  if (!chosen) return;
  let rect = chosen.getBoundingClientRect();
  const charRange = rangeForSourceOffset(chosen, targetOffset);
  if (charRange) {
    const charRect = [...charRange.getClientRects()].find(
      (item) => item.height > 0,
    );
    if (charRect) rect = charRect;
  }
  const view = scrollEl.getBoundingClientRect();
  const desiredTop = view.top + anchor.rel * view.height;
  const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
  setScrollTopInstant(
    scrollEl,
    clamp(scrollEl.scrollTop + (rect.top - desiredTop), 0, maxScroll),
  );
}

/* ------------------------------------------------------------------ */
/* Selection, floating creation entry and floating label picker        */
/* ------------------------------------------------------------------ */

function clearNativeSelection() {
  const root = document.getElementById("reading-text");
  const selection = window.getSelection();
  if (
    selection?.rangeCount &&
    root &&
    (root.contains(selection.anchorNode) || root.contains(selection.focusNode))
  ) {
    selection.removeAllRanges();
  }
}

function hideSelectionToolbar() {
  const toolbar = document.getElementById("selection-toolbar");
  if (toolbar) toolbar.hidden = true;
}

function clearReadingSelectionState() {
  state.selection = null;
  state.selectionOutOfRange = null;
  hideSelectionToolbar();
  updateSourceToolbar();
}

function clearTextSelection() {
  clearNativeSelection();
  state.selection = null;
  state.selectionOutOfRange = null;
  hideSelectionToolbar();
  updateSourceToolbar();
}

function updateSourceToolbar() {
  const modeButtons = document.querySelectorAll("#reading-mode button");
  for (const button of modeButtons) {
    const active =
      (button.dataset.mode === "full") === Boolean(state.readingFull);
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  }
  const preview = isPreview();
  const readonly = document.getElementById("readonly-indicator");
  const editButton = document.getElementById("btn-edit-source");
  const newMark = document.getElementById("btn-new-mark");
  if (readonly) readonly.hidden = !preview;
  if (editButton) editButton.hidden = preview;
  if (newMark) {
    newMark.hidden = preview;
    newMark.disabled = preview || !state.selection;
    newMark.classList.toggle("is-ready", !preview && Boolean(state.selection));
    newMark.title = state.selection
      ? "在所选文字上新建标记"
      : "先在原文中拖选裁判理由范围内的文字";
  }
  if (preview) hideSelectionToolbar();
}

function captureReadingSelection() {
  const root = document.getElementById("reading-text");
  const selection = window.getSelection();
  if (isPreview()) {
    if (state.selection || state.selectionOutOfRange) {
      clearReadingSelectionState();
    } else {
      hideSelectionToolbar();
    }
    return;
  }
  if (!root || !selection || !selection.rangeCount || selection.isCollapsed) {
    if (state.selection || state.selectionOutOfRange) {
      clearReadingSelectionState();
    } else if (!state.pointerSelecting) {
      hideSelectionToolbar();
    }
    return;
  }
  const range = selection.getRangeAt(0);
  if (
    !root.contains(range.startContainer) ||
    !root.contains(range.endContainer)
  ) {
    clearReadingSelectionState();
    return;
  }
  const startBlock = blockOf(range.startContainer);
  const endBlock = blockOf(range.endContainer);
  if (!startBlock || !endBlock) {
    clearReadingSelectionState();
    return;
  }
  const from =
    Number(startBlock.dataset.start) +
    prefixLength(startBlock, range.startContainer, range.startOffset);
  const to =
    Number(endBlock.dataset.start) +
    prefixLength(endBlock, range.endContainer, range.endOffset);
  const chars = Array.from(state.doc.source.text);
  let left = Math.min(from, to);
  let right = Math.max(from, to);
  while (left < right && /\s/.test(chars[left])) left++;
  while (right > left && /\s/.test(chars[right - 1])) right--;
  if (left >= right) {
    clearReadingSelectionState();
    return;
  }
  const [rs, re] = state.doc.source.reasoningSpan;
  const nextSelection = left >= rs && right <= re ? [left, right] : null;
  const nextOut = nextSelection ? null : [left, right];
  const changed =
    JSON.stringify(nextSelection) !== JSON.stringify(state.selection) ||
    JSON.stringify(nextOut) !== JSON.stringify(state.selectionOutOfRange);
  state.selection = nextSelection;
  state.selectionOutOfRange = nextOut;
  if (changed) updateSourceToolbar();
  if (!state.pointerSelecting) syncSelectionToolbar();
}

function selectionClientRects() {
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount || selection.isCollapsed) return [];
  const range = selection.getRangeAt(0);
  return [...range.getClientRects()].filter(
    (rect) => rect.width > 1 && rect.height > 1,
  );
}

function positionSelectionToolbar(rects) {
  const toolbar = document.getElementById("selection-toolbar");
  const scrollEl = document.getElementById("reading-scroll");
  if (!toolbar || !scrollEl) return;
  const view = scrollEl.getBoundingClientRect();
  const visible = rects.filter(
    (rect) => rect.bottom > view.top + 16 && rect.top < view.bottom - 10,
  );
  if (!visible.length) {
    toolbar.hidden = true;
    return;
  }
  toolbar.hidden = false;
  const width = toolbar.offsetWidth;
  const height = toolbar.offsetHeight;
  const first = visible[0];
  const last = visible[visible.length - 1];
  let top = first.top - height - 9;
  if (top < view.top + 8) top = last.bottom + 9;
  top = clamp(top, view.top + 8, view.bottom - height - 8);
  const centerX = first.left + Math.min(first.width / 2, 96);
  const minLeft = Math.max(8, view.left + 8);
  const maxLeft = Math.min(window.innerWidth - 8, view.right) - width - 8;
  const left = clamp(centerX - width / 2, minLeft, Math.max(minLeft, maxLeft));
  toolbar.style.left = `${left}px`;
  toolbar.style.top = `${top}px`;
}

function syncSelectionToolbar() {
  const toolbar = document.getElementById("selection-toolbar");
  if (!toolbar) return;
  if (
    isPreview() ||
    state.pointerSelecting ||
    (!state.selection && !state.selectionOutOfRange)
  ) {
    toolbar.hidden = true;
    return;
  }
  const rects = selectionClientRects();
  if (!rects.length) {
    toolbar.hidden = true;
    return;
  }
  const valid = Boolean(state.selection);
  const count = Math.max(
    1,
    (state.selection ?? state.selectionOutOfRange)[1] -
      (state.selection ?? state.selectionOutOfRange)[0],
  );
  const key = valid ? `valid:${count}` : "out";
  if (toolbar.dataset.key !== key) {
    toolbar.dataset.key = key;
    toolbar.className = valid ? "selection-toolbar" : "selection-toolbar out";
    toolbar.innerHTML = valid
      ? `<span class="selection-count">${icon("pen-line", 13)}<span>已选 ${count} 字</span></span>
         <span class="selection-sep"></span>
         <button class="btn btn-primary btn-sm selection-create" type="button" data-action="floating-new-mark">${icon("plus", 14)}<span>新建标记</span></button>`
      : `${icon("alert-triangle", 14)}<span>所选文字不在裁判理由范围内，无法标记</span>`;
  }
  positionSelectionToolbar(rects);
}

function findMarkRun(id) {
  for (const run of document.querySelectorAll("#reading-text .mark-run")) {
    try {
      if (JSON.parse(run.dataset.ids ?? "[]").includes(id)) return run;
    } catch {
      // ignore malformed data attribute
    }
  }
  return null;
}

function scrollReadingToActive({ smooth = true } = {}) {
  const scrollEl = document.getElementById("reading-scroll");
  if (!scrollEl) return;
  const target =
    scrollEl.querySelector(".mark-run.selected") ??
    scrollEl.querySelector(".mark-run.focused");
  if (!target) return;
  const scrollRect = scrollEl.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const relativeTop = targetRect.top - scrollRect.top;
  const relativeBottom = targetRect.bottom - scrollRect.top;
  if (relativeTop >= 88 && relativeBottom <= scrollEl.clientHeight - 72) return;
  const top =
    scrollEl.scrollTop + relativeTop - scrollEl.clientHeight * 0.34;
  scrollEl.scrollTo({
    top: Math.max(0, top),
    behavior: smooth ? "smooth" : "auto",
  });
}

function positionPopoverNear(el, rect, { prefer = "below", gap = 8 } = {}) {
  const box = el.getBoundingClientRect();
  let top =
    prefer === "below" ? rect.bottom + gap : rect.top - gap - box.height;
  if (prefer === "below" && top + box.height > window.innerHeight - 8) {
    top = rect.top - gap - box.height;
  } else if (prefer === "above" && top < 8) {
    top = rect.bottom + gap;
  }
  top = clamp(top, 8, Math.max(8, window.innerHeight - box.height - 8));
  const left = clamp(
    rect.left + rect.width / 2 - box.width / 2,
    8,
    Math.max(8, window.innerWidth - box.width - 8),
  );
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

function positionPopoverCenter(el) {
  const host = document.getElementById("graph-canvas");
  const rect = host?.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const centerX = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
  const centerY = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;
  el.style.left = `${clamp(centerX - box.width / 2, 8, window.innerWidth - box.width - 8)}px`;
  el.style.top = `${clamp(centerY - box.height / 2, 8, window.innerHeight - box.height - 8)}px`;
}

function openLabelEditor(id, { mode = "canvas", anchorRect = null } = {}) {
  if (isPreview()) return;
  const annotation = state.doc.annotations.find((item) => item.id === id);
  if (!annotation) return;
  closeFloating();
  const names = displayNames(state.doc);
  const family = labelFamily(annotation.label);
  const current = annotation.label ?? "";
  const options = [
    `<button type="button" class="label-option${current === "" ? " current" : ""}" data-label-code="">
      <span class="code-badge fam-unlabeled">—</span>
      <span class="label-name">待分类</span>
      ${current === "" ? icon("check", 14, "label-check") : ""}
    </button>`,
    ...Object.entries(state.doc.notation.labels).map(([code, name]) => {
      const optionFamily = labelFamily(code);
      const active = current === code;
      return `<button type="button" class="label-option${active ? " current" : ""}" data-label-code="${escapeHtml(code)}">
        <span class="code-badge fam-${optionFamily}">${escapeHtml(code)}</span>
        <span class="label-name">${escapeHtml(name)}</span>
        ${active ? icon("check", 14, "label-check") : ""}
      </button>`;
    }),
  ].join("");
  const root = document.getElementById("floating-root");
  const card = document.createElement("div");
  card.className = "popover-card label-editor";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", mode === "create" ? "选择标签" : "修改标签");
  card.innerHTML = `<div class="editor-head">
      <span class="code-badge fam-${family}">${escapeHtml(names.get(id))}</span>
      <strong>${mode === "create" ? "选择标签" : "修改标签"}</strong>
      <span class="spacer"></span>
      <button type="button" class="icon-btn xs" data-action="close-floating" aria-label="关闭" title="关闭">${icon("x", 14)}</button>
    </div>
    <div class="editor-body"><div class="label-options">${options}</div></div>
    ${
      mode === "create"
        ? `<div class="editor-footer"><button type="button" class="btn btn-ghost btn-sm" data-action="close-floating">暂不分类</button></div>`
        : ""
    }`;
  root.appendChild(card);
  card.addEventListener("click", (event) => {
    const option = event.target.closest(".label-option");
    if (!option) return;
    const code = option.dataset.labelCode || null;
    closeFloating();
    setAnnotationLabel(id, code);
  });
  const rect =
    anchorRect ??
    (mode === "canvas" ? graph?.getNodeAnchorRect(id) : null);
  state.floating = { type: "label-editor", id, mode };
  if (rect) positionPopoverNear(card, rect, { prefer: "below" });
  else positionPopoverCenter(card);
}

function relationEditorHtml(id) {
  const relation = state.doc.relations.find((item) => item.id === id);
  if (!relation) return "";
  const names = displayNames(state.doc);
  const kindOptions = Object.entries(state.doc.notation.relations)
    .map(
      ([code, name]) =>
        `<option value="${escapeHtml(code)}"${relation.kind === code ? " selected" : ""}>${escapeHtml(code)} · ${escapeHtml(name)}</option>`,
    )
    .join("");
  const rows = relation.args
    .map(
      (arg, index) => `<div class="operand-row">
        <label class="editor-field">
          <span>${operandLabel(relation, index)}</span>
          <select data-editor-field="operand" data-index="${index}" aria-label="${operandLabel(relation, index)}">${operandOptionsHtml(arg, id, names)}</select>
        </label>
        ${
          relation.args.length > 2
            ? `<button type="button" class="icon-btn xs operand-remove" data-editor-action="remove-operand" data-index="${index}" title="移除操作数" aria-label="移除操作数">${icon("x", 13)}</button>`
            : ""
        }
      </div>`,
    )
    .join("");
  const variadic = ["J", "I"].includes(relation.kind);
  return `<div class="editor-head">
      <span class="code-badge rel-${relationFamily(relation.kind)}">${escapeHtml(names.get(id))}</span>
      <strong>编辑关系</strong>
      <span class="spacer"></span>
      <button type="button" class="icon-btn xs" data-action="close-floating" aria-label="关闭" title="关闭">${icon("x", 14)}</button>
    </div>
    <div class="editor-body">
      <label class="editor-field">
        <span>关系类型</span>
        <select data-editor-field="kind" aria-label="关系类型">${kindOptions}</select>
      </label>
      ${rows}
      ${
        variadic
          ? `<button type="button" class="btn btn-ghost btn-sm editor-add" data-editor-action="add-operand">${icon("plus", 13)}<span>添加操作数</span></button>`
          : ""
      }
      <p class="editor-hint">修改会立即同步到左侧列表与原文。</p>
    </div>`;
}

function openRelationEditor(id, { focus = null } = {}) {
  if (isPreview()) return;
  if (!state.doc.relations.some((item) => item.id === id)) return;
  closeFloating();
  const root = document.getElementById("floating-root");
  const card = document.createElement("div");
  card.className = "popover-card relation-editor";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "编辑关系");
  root.appendChild(card);
  state.floating = { type: "relation-editor", id, focus };
  card.addEventListener("change", (event) => {
    const field = event.target.closest?.("[data-editor-field]");
    if (!field || !state.floating) return;
    if (field.dataset.editorField === "kind") {
      state.floating.focus = { field: "kind" };
      setRelationKind(id, field.value);
    } else if (field.dataset.editorField === "operand") {
      const index = Number(field.dataset.index);
      state.floating.focus = { field: "operand", index };
      setOperand(id, index, field.value);
    }
  });
  card.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-editor-action]");
    if (!button || !state.floating) return;
    const action = button.dataset.editorAction;
    if (action === "close") {
      closeFloating();
    } else if (action === "add-operand") {
      const relation = state.doc.relations.find((item) => item.id === id);
      if (!relation) return;
      state.floating.focus = { field: "operand", index: relation.args.length };
      addOperand(id);
    } else if (action === "remove-operand") {
      const relation = state.doc.relations.find((item) => item.id === id);
      if (!relation) return;
      const index = Number(button.dataset.index);
      const nextLength = Math.max(0, relation.args.length - 1);
      state.floating.focus = {
        field: "operand",
        index: Math.max(0, Math.min(index, nextLength - 1)),
      };
      removeOperand(id, index);
    }
  });
  refreshRelationEditor();
}

function refreshRelationEditor() {
  const floating = state.floating;
  if (floating?.type !== "relation-editor") return;
  const relation = state.doc.relations.find(
    (item) => item.id === floating.id,
  );
  const card = document.querySelector("#floating-root .relation-editor");
  if (!relation || !card) {
    closeFloating();
    return;
  }
  card.innerHTML = relationEditorHtml(floating.id);
  const anchorRect = graph?.getNodeAnchorRect(floating.id);
  if (anchorRect) positionPopoverNear(card, anchorRect, { prefer: "below" });
  else positionPopoverCenter(card);
  const focus = floating.focus;
  floating.focus = null;
  if (focus) {
    const target =
      focus.field === "kind"
        ? card.querySelector('[data-editor-field="kind"]')
        : card.querySelector(
            `[data-editor-field="operand"][data-index="${focus.index}"]`,
          );
    target?.focus({ preventScroll: true });
  }
}

/* ------------------------------------------------------------------ */
/* Left panel                                                          */
/* ------------------------------------------------------------------ */

function exprHtml(formula) {
  return escapeHtml(formula)
    .replace(/\b([JSMAI])\(/g, '<span class="expr-op op-$1">$1</span>(')
    .replace(/\b([PR]\d+)\b/g, '<span class="expr-ref">$1</span>');
}

function operandLabel(relation, index) {
  if (relation.kind === "S" || relation.kind === "A")
    return index === 0 ? "前提" : "结论";
  if (relation.kind === "M")
    return index === 0 ? "个别判断" : "一般判断";
  return `操作数 ${index + 1}`;
}

function operandDetail(id, names) {
  const annotation = state.doc.annotations.find((item) => item.id === id);
  if (annotation) return truncateText(textAt(state.doc.source.text, annotation.span), 22);
  const relation = state.doc.relations.find((item) => item.id === id);
  if (relation) return truncateText(expression(state.doc, id, names), 28);
  return names.get(id) ?? String(id ?? "");
}

function operandOptionText(id, names) {
  const annotation = state.doc.annotations.find((item) => item.id === id);
  if (annotation) {
    return `${names.get(id)} · ${truncateText(textAt(state.doc.source.text, annotation.span), 14)}`;
  }
  const relation = state.doc.relations.find((item) => item.id === id);
  if (relation) return `${names.get(id)} · ${truncateText(expression(state.doc, id, names), 22)}`;
  return names.get(id) ?? String(id);
}

function operandOptionsHtml(current, relationId, names) {
  const options = [`<option value="">□ 等待连接</option>`];
  for (const [id, name] of names.entries()) {
    if (id === relationId) continue;
    options.push(
      `<option value="${escapeHtml(id)}"${current === id ? " selected" : ""}>${escapeHtml(operandOptionText(id, names))}</option>`,
    );
  }
  return options.join("");
}

function kindOptionsHtml(currentKind) {
  return Object.entries(state.doc.notation.relations)
    .map(
      ([code, name]) =>
        `<option value="${escapeHtml(code)}"${currentKind === code ? " selected" : ""}>${escapeHtml(code)} · ${escapeHtml(name)}</option>`,
    )
    .join("");
}

function renderLeft({
  preserveScroll = true,
  focusInspector = false,
  focusSelector = null,
} = {}) {
  const body = document.getElementById("left-body");
  if (!body) return;
  const scrollTop = preserveScroll ? body.scrollTop : 0;
  const names = displayNames(state.doc);
  const annotations = orderedAnnotations(state.doc);
  const diagnostics = diagnose(state.doc);
  const views = [
    ["elements", "标记", annotations.length],
    ["relations", "关系", state.doc.relations.length],
    ["diagnostics", "诊断", diagnostics.length],
    ["metadata", "案例", null],
    ["notation", "规范", null],
  ];
  document.getElementById("left-meta").textContent =
    `${annotations.length} 标记 · ${state.doc.relations.length} 关系`;
  document.getElementById("left-tabs").innerHTML = views
    .map(
      ([key, label, count]) => `<button class="tab${state.view === key ? " active" : ""}" role="tab" aria-selected="${state.view === key}" data-action="left-tab" data-view="${key}">
        <span>${label}</span>${count === null ? "" : `<span class="count${key === "diagnostics" && count > 0 ? " warn" : ""}">${count}</span>`}
      </button>`,
    )
    .join("");
  body.innerHTML = renderLeftBody({ names, annotations, diagnostics });
  body.scrollTop = scrollTop;
  renderInspector({ focusInspector, focusSelector });
}

function renderLeftBody({ names, annotations, diagnostics }) {
  if (state.view === "elements") {
    if (!annotations.length) {
      return `<div class="empty-state">${icon("pen-line", 22)}<strong>还没有标记</strong><p>在原文的裁判理由中选中文字，然后点击浮动工具条中的“新建标记”。</p></div>`;
    }
    const roles = propositionRoles(state.doc);
    const preview = isPreview();
    return annotations
      .map((annotation) => {
        const code = names.get(annotation.id);
        const family = labelFamily(annotation.label);
        const kind = annotation.label
          ? `${annotation.label} · ${state.doc.notation.labels[annotation.label] ?? annotation.label}`
          : "待分类";
        const role = roles.get(annotation.id);
        const active = state.selected === annotation.id;
        return `<div class="item-row${active ? " active" : ""}" role="button" tabindex="0" data-action="select" data-from="list" data-id="${annotation.id}" data-row-id="${annotation.id}" aria-pressed="${active}">
          <span class="item-top">
            <span class="code-badge fam-${family}">${escapeHtml(code)}</span>
            <span class="item-kind${annotation.label ? "" : " unlabeled"}">${escapeHtml(kind)}</span>
            <span class="spacer"></span>
            ${role ? `<span class="item-role">${escapeHtml(role)}</span>` : ""}
            ${preview ? "" : `<button class="item-menu-btn" type="button" data-action="row-menu" data-menu-trigger="row-menu" data-id="${annotation.id}" aria-label="${escapeHtml(code)} 更多操作" title="更多操作">${icon("more-horizontal", 14)}</button>`}
          </span>
          <span class="item-excerpt">${escapeHtml(textAt(state.doc.source.text, annotation.span))}</span>
        </div>`;
      })
      .join("");
  }
  if (state.view === "relations") {
    const preview = isPreview();
    const actions = preview
      ? ""
      : `<div class="list-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-action="new-relation">${icon("plus", 14)}<span>新建关系</span></button>
          <span class="list-hint">默认 S · 支持</span>
        </div>`;
    if (!state.doc.relations.length) {
      return `${actions}<div class="empty-state">${icon("link", 22)}<strong>还没有关系</strong><p>在画布中从节点右上角的连接点拖到另一个节点，或在这里新建关系。</p></div>`;
    }
    return (
      actions +
      state.doc.relations
        .map((relation) => {
          const code = names.get(relation.id);
          const family = relationFamily(relation.kind);
          const active = state.selected === relation.id;
          return `<div class="item-row rel-row${active ? " active" : ""}" role="button" tabindex="0" data-action="select" data-from="list" data-id="${relation.id}" data-row-id="${relation.id}" aria-pressed="${active}">
            <span class="item-top">
              <span class="code-badge fam-neutral">${escapeHtml(code)}</span>
              <span class="rel-dot rel-${family}">${relation.kind}</span>
              <span class="item-kind">${RELATION_NAMES[relation.kind] ?? relation.kind}</span>
              <span class="spacer"></span>
              ${preview ? "" : `<button class="item-menu-btn" type="button" data-action="row-menu" data-menu-trigger="row-menu" data-id="${relation.id}" aria-label="${escapeHtml(code)} 更多操作" title="更多操作">${icon("more-horizontal", 14)}</button>`}
            </span>
            <span class="rel-expr">${exprHtml(expression(state.doc, relation.id, names))}</span>
          </div>`;
        })
        .join("")
    );
  }
  if (state.view === "diagnostics") {
    if (!diagnostics.length) {
      return `<div class="diag-empty">
        <span class="diag-icon ok">${icon("check-circle", 24)}</span>
        <strong>结构完整</strong>
        <p>当前 ${annotations.length} 个标记与 ${state.doc.relations.length} 条关系未发现结构问题。</p>
      </div>`;
    }
    const errors = diagnostics.filter((item) => item.level === "error").length;
    const warnings = diagnostics.length - errors;
    return (
      `<div class="diag-summary"><span>${errors} 个错误</span><span>${warnings} 个提示</span></div>` +
      diagnostics
        .map((item) => {
          const related = names.get(item.id);
          const isError = item.level === "error";
          return `<div class="diag-row ${isError ? "error" : "warning"}" role="button" tabindex="0" data-action="select" data-from="list" data-id="${item.id}" data-row-id="${item.id}">
            <span class="diag-row-icon">${icon(isError ? "alert-triangle" : "info", 15)}</span>
            <span class="diag-row-main">
              <span class="diag-row-title">${related ? `<span class="code-badge ${isError ? "fam-error" : "fam-warn"}">${escapeHtml(related)}</span>` : "文书"}</span>
              <span class="diag-row-text">${escapeHtml(item.message)}</span>
            </span>
          </div>`;
        })
        .join("")
    );
  }
  if (state.view === "metadata") {
    const disabled = isPreview() ? " disabled" : "";
    const fields = META_FIELDS.map(
      ([key, label]) => `<label class="field">
        <span>${label}</span>
        <input data-meta="${key}" value="${escapeHtml(state.doc.metadata[key] ?? "")}" placeholder="未填写"${disabled} />
      </label>`,
    ).join("");
    return `<div class="meta-view">
      <div class="meta-kind">
        <span class="field-label">文书类型</span>
        <div class="readonly-value">${icon("file-text", 14)}<span>${escapeHtml(state.doc.metadata.kind ?? "原始判决书")}</span></div>
      </div>
      ${fields}
      <p class="form-note">${icon("info", 13)}<span>案例信息随文书版本一并保存。</span></p>
    </div>`;
  }
  const notation = state.doc.notation;
  const labelRows = Object.entries(notation.labels)
    .map(([code, name]) => {
      const family = labelFamily(code);
      return `<div class="definition-row">
        <span class="code-badge fam-${family}">${escapeHtml(code)}</span>
        <span class="definition-name">${escapeHtml(name)}</span>
        <span class="definition-family">${FAMILY_NAMES[family]}</span>
      </div>`;
    })
    .join("");
  const relationRows = Object.entries(notation.relations)
    .map(
      ([code, name]) => `<div class="definition-row">
        <span class="rel-dot rel-${relationFamily(code)}">${escapeHtml(code)}</span>
        <span class="definition-name">${escapeHtml(name)}</span>
      </div>`,
    )
    .join("");
  return `<div class="notation-view">
    <div class="notation-head">
      <span class="notation-version">v${escapeHtml(notation.version)}</span>
      <div><strong>内置标注规范</strong><small>${Object.keys(notation.labels).length} 个标签 · ${Object.keys(notation.relations).length} 类关系</small></div>
    </div>
    <section class="notation-section"><h3>命题标签</h3>${labelRows}</section>
    <section class="notation-section"><h3>关系类型</h3>${relationRows}</section>
  </div>`;
}

function inspectorButtons() {
  return `<button class="icon-btn xs" data-action="locate-selected" title="定位到原文与画布" aria-label="定位所选">${icon("crosshair", 14)}</button>
    <button class="icon-btn xs danger-hover" data-action="delete-selected" title="删除所选 (⌫)" aria-label="删除所选">${icon("trash", 14)}</button>
    <button class="icon-btn xs" data-action="clear-selected" title="取消选择 (esc)" aria-label="取消选择">${icon("x", 14)}</button>`;
}

function renderInspector({ focusInspector = false, focusSelector = null } = {}) {
  const el = document.getElementById("left-inspector");
  const id = state.selected;
  const names = displayNames(state.doc);
  const annotation = state.doc.annotations.find((item) => item.id === id);
  const relation = state.doc.relations.find((item) => item.id === id);
  if (!annotation && !relation) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  const preview = isPreview();
  if (preview) {
    const head = `<div class="inspector-head">
        <span class="code-badge ${annotation ? `fam-${labelFamily(annotation.label)}` : `rel-${relationFamily(relation.kind)}`}">${escapeHtml(names.get(id))}</span>
        <span class="inspector-title">${annotation ? "标记" : `${RELATION_NAMES[relation.kind] ?? relation.kind}关系`}</span>
        <span class="spacer"></span>
        <button class="icon-btn xs" data-action="locate-selected" title="定位到原文与画布" aria-label="定位所选">${icon("crosshair", 14)}</button>
        <button class="icon-btn xs" data-action="clear-selected" title="取消选择 (esc)" aria-label="取消选择">${icon("x", 14)}</button>
      </div>`;
    if (annotation) {
      const label = annotation.label
        ? `${annotation.label} · ${state.doc.notation.labels[annotation.label] ?? annotation.label}`
        : "待分类";
      el.innerHTML = `${head}<div class="inspector-body">
        <div class="readonly-field"><span>标签</span><span class="readonly-tag">${escapeHtml(label)}</span></div>
      </div>`;
    } else {
      const rows = relation.args
        .map(
          (arg, index) => `<div class="readonly-field">
            <span>${operandLabel(relation, index)}</span>
            <span class="readonly-value">${arg ? `${escapeHtml(names.get(arg) ?? arg)} · ${escapeHtml(operandDetail(arg, names))}` : "等待连接"}</span>
          </div>`,
        )
        .join("");
      el.innerHTML = `${head}<div class="inspector-body">${rows}</div>`;
    }
    return;
  }
  if (annotation) {
    const family = labelFamily(annotation.label);
    const options = [
      `<option value="">待分类</option>`,
      ...Object.entries(state.doc.notation.labels).map(
        ([code, name]) =>
          `<option value="${escapeHtml(code)}"${annotation.label === code ? " selected" : ""}>${escapeHtml(code)} · ${escapeHtml(name)}</option>`,
      ),
    ].join("");
    el.innerHTML = `<div class="inspector-head">
        <span class="code-badge fam-${family}">${escapeHtml(names.get(id))}</span>
        <span class="inspector-title">已选标记</span>
        <span class="spacer"></span>
        ${inspectorButtons()}
      </div>
      <div class="inspector-body">
        <label class="inline-field"><span>标签</span>
          <select id="inspector-label" data-field="annotation-label" aria-label="标记标签">${options}</select>
        </label>
      </div>`;
  } else {
    const family = relationFamily(relation.kind);
    const variadic = ["J", "I"].includes(relation.kind);
    const optionsFor = (current) => operandOptionsHtml(current, id, names);
    const operandRows = relation.args
      .map(
        (arg, index) => `<div class="inline-field">
          <span>${operandLabel(relation, index)}</span>
          <div class="operand-control">
            <select data-field="operand" data-index="${index}" aria-label="${operandLabel(relation, index)}">${optionsFor(arg)}</select>
            ${
              relation.args.length > 2
                ? `<button type="button" class="icon-btn xs operand-remove" data-action="remove-operand" data-index="${index}" title="移除操作数" aria-label="移除操作数">${icon("x", 13)}</button>`
                : ""
            }
          </div>
        </div>`,
      )
      .join("");
    el.innerHTML = `<div class="inspector-head">
        <span class="code-badge rel-${family}">${escapeHtml(names.get(id))}</span>
        <span class="inspector-title">${RELATION_NAMES[relation.kind] ?? relation.kind}关系</span>
        <span class="spacer"></span>
        ${inspectorButtons()}
      </div>
      <div class="inspector-body operand-list">
        <label class="inline-field"><span>类型</span>
          <select data-field="relation-kind" aria-label="关系类型">${kindOptionsHtml(relation.kind)}</select>
        </label>
        ${operandRows}
        ${
          variadic
            ? `<button type="button" class="btn btn-ghost btn-sm editor-add" data-action="add-operand">${icon("plus", 13)}<span>添加操作数</span></button>`
            : ""
        }
      </div>`;
  }
  if (focusInspector) {
    requestAnimationFrame(() => {
      const target = focusSelector
        ? el.querySelector(focusSelector)
        : el.querySelector("select");
      target?.focus();
    });
  }
}

function scrollLeftRowIntoView(id) {
  const row = document.querySelector(
    `#left-body [data-row-id="${CSS.escape(id)}"]`,
  );
  if (row) row.scrollIntoView({ block: "nearest" });
}

/* ------------------------------------------------------------------ */
/* Chrome, sync, preview banner and legend                             */
/* ------------------------------------------------------------------ */

function renderLegend() {
  const el = document.getElementById("graph-legend");
  if (!state.legendOpen) {
    el.innerHTML = `<button class="legend-toggle" type="button" data-action="toggle-legend" aria-expanded="false" title="展开图例">${icon("layers", 13)}<span>图例</span>${icon("chevron-up", 12)}</button>`;
    return;
  }
  el.innerHTML = `<button class="legend-toggle icon-only" type="button" data-action="toggle-legend" aria-expanded="true" title="收起图例" aria-label="收起图例">${icon("layers", 13)}${icon("chevron-down", 12)}</button>
    <span class="legend-divider"></span>
    <span class="legend-item" title="命题节点"><span class="lg-shape lg-p">P</span><span class="legend-text">命题</span></span>
    <span class="legend-item" title="组合关系"><span class="lg-shape lg-j">J</span><span class="legend-text">组合</span></span>
    <span class="legend-item" title="匹配关系"><span class="lg-shape lg-m">M</span><span class="legend-text">匹配</span></span>
    <span class="legend-item" title="支持关系"><span class="lg-shape lg-s">S</span><span class="legend-text">支持</span></span>
    <span class="legend-item" title="反对关系"><span class="lg-shape lg-a">A</span><span class="legend-text">反对</span></span>`;
}

function updatePreviewUI() {
  const banner = document.getElementById("preview-banner");
  const shell = document.querySelector(".app-shell");
  const record = currentPreviewRecord();
  if (!record) {
    banner.hidden = true;
    shell?.classList.remove("is-preview");
    return;
  }
  banner.hidden = false;
  shell?.classList.add("is-preview");
  document.getElementById("preview-meta").textContent =
    `保存于 ${formatVersionTime(record.savedAt)} · ${versionSummary(record)}`;
  document.getElementById("preview-tags").innerHTML = versionTags(record)
    .map((tag) => `<span class="badge ${tag.cls}">${escapeHtml(tag.label)}</span>`)
    .join("");
}

function updateSyncUI() {
  const chip = document.getElementById("sync-chip");
  const statusSync = document.getElementById("status-sync");
  const savedAt = document.getElementById("status-saved-at");
  const dirty = document.getElementById("tab-dirty");
  if (!chip || !statusSync) return;
  if (isPreview()) {
    const record = currentPreviewRecord();
    chip.classList.remove("saving");
    chip.innerHTML = `<span class="sync-icon">${icon("history", 15)}</span><span>历史版本</span>`;
    statusSync.innerHTML = `<span class="sync-icon">${icon("history", 14)}</span><span>正在查看历史版本</span>`;
    savedAt.textContent = record ? formatVersionTime(record.savedAt) : "";
    dirty?.classList.remove("show");
    return;
  }
  if (state.sync === "saving") {
    chip.classList.add("saving");
    chip.innerHTML = `<span class="sync-icon">${icon("cloud", 15)}</span><span>保存中…</span>`;
    statusSync.innerHTML = `<span class="sync-icon">${icon("cloud", 14)}</span><span>正在保存更改…</span>`;
    savedAt.textContent = "正在写入";
    dirty?.classList.add("show");
  } else {
    chip.classList.remove("saving");
    chip.innerHTML = `<span class="sync-icon">${icon("cloud-check", 15)}</span><span>已同步</span>`;
    statusSync.innerHTML = `<span class="sync-icon ok">${icon("cloud-check", 14)}</span><span>所有更改已保存</span>`;
    savedAt.textContent = formatVersionTime(state.lastSavedAt);
    dirty?.classList.remove("show");
  }
}

function updateChrome() {
  document.querySelectorAll("[data-command]").forEach((element) => {
    element.disabled = !commandEnabled(element.dataset.command);
  });
  const exportButton = document.getElementById("btn-export");
  if (exportButton) exportButton.disabled = isPreview();
  const preview = isPreview();
  if (preview) hideSelectionToolbar();
  document.getElementById("status-version").textContent =
    `规范 v${state.doc.notation.version}`;
  document.getElementById("status-counts").textContent =
    `${state.doc.annotations.length} 标记 · ${state.doc.relations.length} 关系`;
  document.getElementById("status-words").textContent =
    `原文 ${Array.from(state.doc.source.text).length.toLocaleString("zh-CN")} 字`;
  document.getElementById("graph-meta").textContent =
    `${state.doc.annotations.length} 命题 · ${state.doc.relations.length} 关系`;
  updateSourceToolbar();
  updatePreviewUI();
  updateSyncUI();
  renderLegend();
}

function updateZoomUI(percent) {
  const label = document.getElementById("zoom-label");
  const status = document.getElementById("status-zoom");
  if (label) label.textContent = `${percent}%`;
  if (status) status.textContent = `画布 ${percent}%`;
}

function markSaving() {
  state.sync = "saving";
  updateSyncUI();
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    state.sync = "saved";
    state.lastSavedAt = new Date();
    if (!state.currentVersionId) createAutoVersion();
    updateSyncUI();
    refreshHistoryPopover();
  }, 720);
}

/* ------------------------------------------------------------------ */
/* Selection, shared mutations and history-aware edits                 */
/* ------------------------------------------------------------------ */

function syncGraph() {
  if (!graph) return;
  graph.setData({
    doc: state.doc,
    names: displayNames(state.doc),
    selected: state.selected,
    positions: activePositions(),
    editable: !isPreview(),
  });
}

function selectElement(id, from = "list") {
  const exists =
    state.doc.annotations.some((item) => item.id === id) ||
    state.doc.relations.some((item) => item.id === id);
  if (!exists) return;
  closeFloating();
  clearReadingSelectionState();
  clearNativeSelection();
  const isRelation = state.doc.relations.some((item) => item.id === id);
  const previousView = state.view;
  state.selected = id;
  if (from !== "list") {
    state.view = isRelation ? "relations" : "elements";
  }
  renderLeft({
    preserveScroll: previousView === state.view,
    focusInspector: false,
  });
  updateReadingHighlights();
  syncGraph();
  updateChrome();
  scrollLeftRowIntoView(id);
  if (from !== "source") scrollReadingToActive({ smooth: true });
  if (from !== "graph") graph?.ensureVisible(id, { animate: true });
}

function clearSelected() {
  if (!state.selected) {
    closeFloating();
    return;
  }
  closeFloating();
  state.selected = null;
  renderLeft({ preserveScroll: true });
  updateReadingHighlights();
  syncGraph();
  updateChrome();
}

function locateSelected() {
  const id = state.selected;
  if (!id) return;
  closeFloating();
  scrollLeftRowIntoView(id);
  scrollReadingToActive({ smooth: true });
  graph?.centerOn(id, { animate: true });
}

function revealElement(id) {
  const isRelation = state.doc.relations.some((item) => item.id === id);
  const exists =
    isRelation || state.doc.annotations.some((item) => item.id === id);
  if (!exists) return;
  closeFloating();
  clearNativeSelection();
  clearReadingSelectionState();
  const targetView = isRelation ? "relations" : "elements";
  const viewChanged = state.view !== targetView;
  state.selected = id;
  state.view = targetView;
  renderLeft({ preserveScroll: !viewChanged });
  updateReadingHighlights();
  syncGraph();
  updateChrome();
  scrollLeftRowIntoView(id);
  scrollReadingToActive({ smooth: true });
  graph?.ensureVisible(id, { animate: true });
}

function pushUndo() {
  state.undoStack.push(state.workingDoc);
  if (state.undoStack.length > 60) state.undoStack.shift();
  state.redoStack = [];
}

function pruneSelected() {
  const id = state.selected;
  if (!id) return;
  const exists =
    state.doc.annotations.some((item) => item.id === id) ||
    state.doc.relations.some((item) => item.id === id);
  if (!exists) state.selected = null;
}

function refreshCanvasEditorIfOpen() {
  if (state.floating?.type === "relation-editor") refreshRelationEditor();
}

function applyDoc(next, options = {}) {
  if (isPreview()) return;
  if (!next || next === state.doc) return;
  const {
    focusInspector = false,
    focusSelector = null,
    preserveLeftScroll = true,
    preserveSourceScroll = true,
    clearSelection = true,
  } = options;
  pushUndo();
  state.doc = next;
  state.workingDoc = next;
  state.workingRevision += 1;
  state.currentVersionId = null;
  if (clearSelection) {
    clearNativeSelection();
    state.selection = null;
    state.selectionOutOfRange = null;
    hideSelectionToolbar();
  }
  pruneSelected();
  state.sync = "saving";
  renderLeft({
    preserveScroll: preserveLeftScroll,
    focusInspector,
    focusSelector,
  });
  renderSource({ preserveScroll: preserveSourceScroll });
  syncGraph();
  updateChrome();
  refreshCanvasEditorIfOpen();
  markSaving();
}

function restoreHistoryDoc(next) {
  state.doc = next;
  state.workingDoc = next;
  state.workingRevision += 1;
  state.currentVersionId = null;
  clearNativeSelection();
  state.selection = null;
  state.selectionOutOfRange = null;
  hideSelectionToolbar();
  pruneSelected();
  state.sync = "saving";
  renderLeft({ preserveScroll: true });
  renderSource({ preserveScroll: true });
  syncGraph();
  updateChrome();
  markSaving();
}

function undo() {
  if (isPreview() || !state.undoStack.length) return;
  closeFloating();
  state.redoStack.push(state.workingDoc);
  restoreHistoryDoc(state.undoStack.pop());
}

function redo() {
  if (isPreview() || !state.redoStack.length) return;
  closeFloating();
  state.undoStack.push(state.workingDoc);
  restoreHistoryDoc(state.redoStack.pop());
}

function findNearbyFreePosition(preferredX, preferredY, width, height, gap = 12) {
  const ids = [
    ...state.doc.annotations.map((item) => item.id),
    ...state.doc.relations.map((item) => item.id),
  ];
  const existing = ids
    .map((id) => ({ pos: state.positions[id], size: nodeSize(id, state.doc) }))
    .filter((item) => item.pos)
    .map(({ pos: [x, y], size: [w, h] }) => ({ x, y, w, h }));
  const overlaps = (x, y) =>
    existing.some(
      (rect) =>
        x < rect.x + rect.w + gap &&
        x + width + gap > rect.x &&
        y < rect.y + rect.h + gap &&
        y + height + gap > rect.y,
    );
  const offsets = [
    [0, 0],
    [0, 62],
    [64, 0],
    [-64, 0],
    [0, -62],
    [64, 62],
    [-64, 62],
    [64, -62],
    [-64, -62],
    [128, 0],
    [-128, 0],
    [0, 124],
    [0, -124],
    [128, 62],
    [-128, 62],
    [128, -62],
    [-128, -62],
  ];
  for (const [dx, dy] of offsets) {
    const x = Math.round(clamp(preferredX + dx, -20, 450 - width));
    const y = Math.round(clamp(preferredY + dy, -20, 620 - height));
    if (!overlaps(x, y)) return [x, y];
  }
  return [Math.round(preferredX), Math.round(preferredY + ids.length * 8)];
}

function findFreePosition(width = 58, height = 38) {
  return findNearbyFreePosition(338, 392, width, height);
}

function createMark() {
  if (isPreview()) return;
  const span = state.selection;
  if (!span) return;
  const chars = Array.from(state.doc.source.text);
  if (!chars.slice(span[0], span[1]).join("").trim()) return;
  const id = crypto.randomUUID();
  state.positions[id] = findFreePosition(58, 38);
  const next = {
    ...state.doc,
    annotations: [...state.doc.annotations, { id, span: [...span], label: null }],
  };
  clearNativeSelection();
  clearReadingSelectionState();
  closeFloating();
  state.selected = id;
  state.view = "elements";
  applyDoc(next, {
    focusInspector: false,
    preserveLeftScroll: false,
    preserveSourceScroll: true,
  });
  hideSelectionToolbar();
  scrollLeftRowIntoView(id);
  scrollReadingToActive({ smooth: false });
  graph?.ensureVisible(id, { animate: true });
  const name = displayNames(state.doc).get(id) ?? "新标记";
  showToast(`已新建标记 ${name}`, { actionLabel: "撤销", onAction: undo });
  const markRun = findMarkRun(id);
  const rect = markRun?.getClientRects?.()[0] ?? markRun?.getBoundingClientRect();
  if (rect) openLabelEditor(id, { mode: "create", anchorRect: rect });
}

function deleteSelected() {
  if (isPreview()) return;
  const id = state.selected;
  if (!id) return;
  const name = displayNames(state.doc).get(id) ?? "要素";
  closeFloating();
  hideSelectionToolbar();
  state.selected = null;
  state.selection = null;
  state.selectionOutOfRange = null;
  const next = removeElements(state.doc, new Set([id]));
  applyDoc(next);
  showToast(`已删除 ${name}`, { actionLabel: "撤销", onAction: undo });
}

function setAnnotationLabel(id, value) {
  if (isPreview() || !id) return;
  const annotation = state.doc.annotations.find((item) => item.id === id);
  if (!annotation) return;
  const nextLabel = value || null;
  if ((annotation.label ?? null) === nextLabel) return;
  if (nextLabel && !Object.hasOwn(state.doc.notation.labels, nextLabel)) return;
  const next = {
    ...state.doc,
    annotations: state.doc.annotations.map((item) =>
      item.id === id ? { ...item, label: nextLabel } : item,
    ),
  };
  applyDoc(next, { preserveLeftScroll: true });
}

function commitRelation(id, updater) {
  if (isPreview() || !id) return;
  const relation = state.doc.relations.find((item) => item.id === id);
  if (!relation) return;
  const updated = updater(relation);
  if (!updated) return;
  const next = {
    ...state.doc,
    relations: state.doc.relations.map((item) =>
      item.id === id ? updated : item,
    ),
  };
  applyDoc(next, { preserveLeftScroll: true });
}

function setRelationKind(id, kind) {
  if (!Object.hasOwn(state.doc.notation.relations, kind)) return;
  commitRelation(id, (relation) =>
    relation.kind === kind ? null : { ...relation, kind },
  );
}

function setOperand(id, index, value) {
  commitRelation(id, (relation) => {
    if (index < 0 || index >= relation.args.length) return null;
    const nextValue = value || null;
    if ((relation.args[index] ?? null) === nextValue) return null;
    return {
      ...relation,
      args: relation.args.map((arg, argIndex) =>
        argIndex === index ? nextValue : arg,
      ),
    };
  });
}

function addOperand(id) {
  commitRelation(id, (relation) => {
    if (!["J", "I"].includes(relation.kind)) return null;
    return { ...relation, args: [...relation.args, null] };
  });
}

function removeOperand(id, index) {
  commitRelation(id, (relation) => {
    if (relation.args.length <= 2) return null;
    if (index < 0 || index >= relation.args.length) return null;
    return {
      ...relation,
      args: relation.args.filter((_, argIndex) => argIndex !== index),
    };
  });
}

function updateMetadata(key, value) {
  if (isPreview()) return;
  const next = {
    ...state.doc,
    metadata: { ...state.doc.metadata, [key]: value },
  };
  applyDoc(next, { preserveLeftScroll: true, preserveSourceScroll: true });
}

function addRelationRecord({ kind, args, position, fromList = false }) {
  if (isPreview()) return null;
  const id = crypto.randomUUID();
  state.positions[id] = position;
  const next = {
    ...state.doc,
    relations: [...state.doc.relations, { id, kind, args }],
  };
  state.selected = id;
  state.view = "relations";
  applyDoc(next, {
    preserveLeftScroll: !fromList,
    focusInspector: fromList,
    focusSelector: fromList ? 'select[data-field="operand"]' : null,
  });
  scrollLeftRowIntoView(id);
  graph?.ensureVisible(id, { animate: fromList });
  return id;
}

function createEmptyRelation() {
  if (isPreview()) return;
  const id = addRelationRecord({
    kind: "S",
    args: [null, null],
    position: findNearbyFreePosition(338, 392, 34, 34),
    fromList: true,
  });
  if (!id) return;
  showToast("已新建关系，请在左侧连接操作数", {
    actionLabel: "撤销",
    onAction: undo,
  });
}

function addRelationFromCanvas(sourceId, targetId) {
  if (isPreview() || !sourceId || !targetId || sourceId === targetId) return;
  const source = graph?.getNodeRect(sourceId);
  const target = graph?.getNodeRect(targetId);
  if (!source || !target) return;
  const preferredX =
    (source.x + source.w / 2 + target.x + target.w / 2) / 2 - 17;
  const preferredY =
    (source.y + source.h / 2 + target.y + target.h / 2) / 2 - 17;
  const position = findNearbyFreePosition(preferredX, preferredY, 34, 34);
  const id = addRelationRecord({
    kind: "S",
    args: [sourceId, targetId],
    position,
    fromList: false,
  });
  if (!id) return;
  const name = displayNames(state.doc).get(id) ?? "新关系";
  showToast(`已建立 ${name}，可在画布上调整类型与操作数`, {
    actionLabel: "撤销",
    onAction: undo,
  });
  requestAnimationFrame(() => openRelationEditor(id));
}

function setReadingFull(value) {
  if (state.readingFull === value) return;
  const anchor = captureReadingAnchor();
  closeFloating();
  clearNativeSelection();
  state.selection = null;
  state.selectionOutOfRange = null;
  hideSelectionToolbar();
  state.readingFull = value;
  renderSource({ preserveScroll: false });
  restoreReadingAnchor(anchor);
  updateSourceToolbar();
  updateChrome();
}

function saveVersion() {
  if (isPreview()) return;
  window.clearTimeout(saveTimer);
  state.sync = "saved";
  const record = pushVersionRecord({
    savedAt: new Date(),
    document: state.workingDoc,
    positions: state.positions,
    manual: true,
    docRevision: state.workingRevision,
  });
  state.currentVersionId = record.id;
  state.lastSavedAt = record.savedAt;
  const historyOpen = state.floating?.type === "history";
  if (historyOpen) {
    refreshHistoryPopover({ scrollTop: 0 });
  } else {
    closeFloating();
  }
  updateChrome();
  showToast("已保存当前版本", { iconName: "check" });
}

/* ------------------------------------------------------------------ */
/* Version preview and version history popover                         */
/* ------------------------------------------------------------------ */

function enterPreview(record) {
  closeFloating();
  hideSelectionToolbar();
  clearNativeSelection();
  state.selection = null;
  state.selectionOutOfRange = null;
  const anchor = captureReadingAnchor();
  state.viewingVersionId = record.id;
  state.previewPositions = clonePositions(record.positions);
  state.doc = structuredClone(record.document);
  state.selected = null;
  renderLeft({ preserveScroll: true });
  renderSource({ preserveScroll: false });
  updateChrome();
  restoreReadingAnchor(anchor);
  syncGraph();
  requestAnimationFrame(() => graph?.fit());
}

function exitPreview() {
  if (!isPreview()) return;
  closeFloating();
  hideSelectionToolbar();
  clearNativeSelection();
  state.selection = null;
  state.selectionOutOfRange = null;
  const anchor = captureReadingAnchor();
  state.viewingVersionId = null;
  state.previewPositions = null;
  state.doc = state.workingDoc;
  state.selected = null;
  renderLeft({ preserveScroll: true });
  renderSource({ preserveScroll: false });
  updateChrome();
  restoreReadingAnchor(anchor);
  syncGraph();
  requestAnimationFrame(() => graph?.fit());
}

function viewVersion(id) {
  const record = state.versions.find((item) => item.id === id);
  if (!record) return;
  if (id === state.currentVersionId) {
    if (isPreview()) exitPreview();
    else closeFloating();
    return;
  }
  if (isPreview() && state.viewingVersionId === id) {
    closeFloating();
    return;
  }
  enterPreview(record);
}

function historyHtml() {
  const items = state.versions
    .map((record) => {
      const current = record.id === state.currentVersionId;
      const viewed = state.viewingVersionId === record.id;
      const tags = versionTags(record)
        .map(
          (tag) =>
            `<span class="badge ${tag.cls}">${escapeHtml(tag.label)}</span>`,
        )
        .join("");
      let trailing = "";
      if (viewed) {
        trailing = `<span class="version-state">${icon("check", 12)}<span>查看中</span></span>`;
      } else if (current && isPreview()) {
        trailing = `<span class="version-open"><span>回到当前</span>${icon("chevron-right", 12)}</span>`;
      } else if (!current) {
        trailing = `<span class="version-open"><span>查看</span>${icon("chevron-right", 12)}</span>`;
      }
      return `<div class="version-item${current ? " current" : ""}${viewed ? " viewing" : ""}">
        <span class="version-dot"></span>
        <button type="button" class="version-card" data-action="view-version" data-version-id="${record.id}" title="查看版本：${escapeHtml(formatVersionTime(record.savedAt))}">
          <span class="version-top">
            <span class="version-when">${escapeHtml(formatVersionTime(record.savedAt))}</span>
            <span class="version-tags">${tags}</span>
            ${trailing}
          </span>
          <span class="version-desc">${escapeHtml(versionSummary(record))}</span>
        </button>
      </div>`;
    })
    .join("");
  const previewNote = isPreview()
    ? `<p class="pop-hint">正在查看历史版本，返回当前版本后可保存新的版本。</p>`
    : "";
  return `<div class="pop-head">
      <div><strong>版本历史</strong><small>统一版本记录 · 按保存时间倒序</small></div>
      <button type="button" class="icon-btn xs" data-action="close-floating" aria-label="关闭" title="关闭">${icon("x", 14)}</button>
    </div>
    <div class="version-list">${items}</div>
    <div class="pop-foot">
      ${previewNote}
      <button class="btn btn-primary btn-block" type="button" data-action="save-version"${isPreview() ? " disabled" : ""}>${icon("bookmark", 15)}<span>保存当前版本</span></button>
    </div>`;
}

function openHistory(anchor) {
  closeFloating();
  const root = document.getElementById("floating-root");
  const panel = document.createElement("div");
  panel.className = "panel-popover history-popover";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "版本历史");
  panel.innerHTML = historyHtml();
  root.appendChild(panel);
  positionFloating(panel, { anchor, align: "end", side: "bottom", offset: 8 });
  state.floating = { type: "history", anchorId: "history" };
}

function refreshHistoryPopover({ scrollTop = null } = {}) {
  if (state.floating?.type !== "history") return;
  const panel = document.querySelector("#floating-root .history-popover");
  if (!panel) return;
  panel.innerHTML = historyHtml();
  const anchor = [...document.querySelectorAll('[data-menu-trigger="history"]')].find(
    (element) => element.offsetParent !== null,
  );
  if (anchor) {
    positionFloating(panel, { anchor, align: "end", side: "bottom", offset: 8 });
  }
  if (scrollTop !== null) panel.scrollTop = scrollTop;
}

/* ------------------------------------------------------------------ */
/* Toast, floating menus and context menus                             */
/* ------------------------------------------------------------------ */

function showToast(message, { actionLabel, onAction, iconName = "check" } = {}) {
  const root = document.getElementById("toast-root");
  root.innerHTML = `<div class="toast" role="status">
    <span class="toast-icon">${icon(iconName, 15)}</span>
    <span class="toast-text">${escapeHtml(message)}</span>
    ${actionLabel ? `<button class="toast-action" type="button">${escapeHtml(actionLabel)}</button>` : ""}
  </div>`;
  const toast = root.querySelector(".toast");
  requestAnimationFrame(() => toast?.classList.add("show"));
  const dismiss = () => {
    toast?.classList.remove("show");
    window.clearTimeout(toastTimer);
    window.setTimeout(() => {
      if (root.contains(toast)) root.innerHTML = "";
    }, 170);
  };
  toast.querySelector(".toast-action")?.addEventListener("click", () => {
    dismiss();
    onAction?.();
  });
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(dismiss, 4200);
}

function closeFloating() {
  const root = document.getElementById("floating-root");
  if (root) root.innerHTML = "";
  state.floating = null;
}

function positionFloating(
  el,
  { anchor, point, align = "start", side = "bottom", offset = 7 } = {},
) {
  const margin = 8;
  const rect = el.getBoundingClientRect();
  let left = point?.x ?? margin;
  let top = point?.y ?? margin;
  if (anchor) {
    const box = anchor.getBoundingClientRect();
    left = align === "end" ? box.right - rect.width : box.left;
    top = side === "top" ? box.top - offset - rect.height : box.bottom + offset;
  }
  el.style.left = `${clamp(left, margin, Math.max(margin, window.innerWidth - rect.width - margin))}px`;
  el.style.top = `${clamp(top, margin, Math.max(margin, window.innerHeight - rect.height - margin))}px`;
}

function menuItemsMarkup(items) {
  return items
    .map((item, index) => {
      if (item.type === "separator") {
        return '<div class="menu-sep" role="separator"></div>';
      }
      if (item.type === "label") {
        return `<div class="menu-label">${escapeHtml(item.label)}</div>`;
      }
      const classes = [
        "menu-item",
        item.danger ? "danger" : "",
        item.submenu ? "has-submenu" : "",
        item.description ? "with-desc" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `<button class="${classes}" type="button" role="menuitem" data-menu-index="${index}"${item.disabled ? " disabled" : ""}>
        ${item.icon ? icon(item.icon, 15, "menu-icon") : '<span class="menu-icon"></span>'}
        <span class="menu-text"><span class="menu-label-text">${escapeHtml(item.label)}</span>${
          item.description
            ? `<span class="menu-desc">${escapeHtml(item.description)}</span>`
            : ""
        }</span>
        ${
          item.shortcut
            ? `<kbd class="menu-kbd">${escapeHtml(item.shortcut)}</kbd>`
            : item.submenu
              ? `<span class="menu-chevron">${icon("chevron-right", 13)}</span>`
              : ""
        }
      </button>`;
    })
    .join("");
}

function openMenu({
  items,
  anchor = null,
  point = null,
  align = "start",
  anchorId = null,
}) {
  closeFloating();
  const root = document.getElementById("floating-root");
  const menu = document.createElement("div");
  menu.className = "menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = menuItemsMarkup(items);
  root.appendChild(menu);
  positionFloating(menu, { anchor, point, align });
  state.floating = { type: "menu", anchorId };

  let submenuEl = null;
  let submenuParent = null;
  const closeSubmenu = () => {
    submenuEl?.remove();
    submenuEl = null;
    submenuParent?.classList.remove("submenu-open");
    submenuParent?.setAttribute("aria-expanded", "false");
    submenuParent = null;
  };
  const openSubmenu = (button, item) => {
    if (submenuParent === button && submenuEl) return;
    closeSubmenu();
    submenuParent = button;
    button.classList.add("submenu-open");
    button.setAttribute("aria-expanded", "true");
    submenuEl = document.createElement("div");
    submenuEl.className = "menu submenu";
    submenuEl.setAttribute("role", "menu");
    submenuEl.innerHTML = menuItemsMarkup(item.submenu);
    root.appendChild(submenuEl);
    const parentRect = button.getBoundingClientRect();
    const subRect = submenuEl.getBoundingClientRect();
    let left = parentRect.right + 4;
    if (left + subRect.width > window.innerWidth - 8) {
      left = parentRect.left - subRect.width - 4;
    }
    left = clamp(left, 8, Math.max(8, window.innerWidth - subRect.width - 8));
    const top = clamp(
      parentRect.top - 5,
      8,
      Math.max(8, window.innerHeight - subRect.height - 8),
    );
    submenuEl.style.left = `${left}px`;
    submenuEl.style.top = `${top}px`;
    submenuEl.querySelectorAll(".menu-item").forEach((subButton) => {
      subButton.addEventListener("click", (event) => {
        event.stopPropagation();
        const subItem = item.submenu[Number(subButton.dataset.menuIndex)];
        if (!subItem || subItem.disabled) return;
        closeFloating();
        subItem.onSelect?.();
      });
    });
  };

  menu.querySelectorAll(".menu-item").forEach((button) => {
    const item = items[Number(button.dataset.menuIndex)];
    if (!item) return;
    if (item.submenu) {
      button.setAttribute("aria-haspopup", "menu");
      button.setAttribute("aria-expanded", "false");
      button.addEventListener("mouseenter", () => openSubmenu(button, item));
      button.addEventListener("focus", () => openSubmenu(button, item));
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        openSubmenu(button, item);
      });
    } else {
      button.addEventListener("mouseenter", closeSubmenu);
      if (item.onSelect) {
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          if (item.disabled) return;
          closeFloating();
          item.onSelect();
        });
      }
    }
  });
}

function elementMenuItems(id, source = "list") {
  const annotation = state.doc.annotations.find((item) => item.id === id);
  const relation = state.doc.relations.find((item) => item.id === id);
  if (!annotation && !relation) return [];
  const names = displayNames(state.doc);
  const preview = isPreview();
  const isGraph = source === "graph" || source === "canvas";

  const locateItem = {
    icon: "crosshair",
    label: "定位到原文",
    onSelect: () => revealElement(id),
  };
  const showCanvasItem = {
    icon: "circle-dot",
    label: "在画布中显示",
    onSelect: () => {
      selectElement(id, "list");
      graph?.centerOn(id, { animate: true });
    },
  };
  const relatedItem = relation
    ? {
        icon: "link",
        label: "查看关联对象",
        submenu: relation.args.map((arg, index) => {
          const role = operandLabel(relation, index);
          if (!arg) {
            return {
              icon: "circle-dot",
              label: `${role} · 等待连接`,
              disabled: true,
            };
          }
          return {
            icon: "corner-down-right",
            label: `${role} · ${names.get(arg) ?? arg}`,
            description: operandDetail(arg, names),
            onSelect: () => revealElement(arg),
          };
        }),
      }
    : null;
  const editLabelCanvas = {
    icon: "pen-line",
    label: "修改标签",
    onSelect: () => openLabelEditor(id, { mode: "canvas" }),
  };
  const editLabelList = {
    icon: "pen-line",
    label: "修改标签",
    onSelect: () => {
      selectElement(id, "list");
      renderInspector({ focusInspector: true });
    },
  };
  const editOperandsCanvas = {
    icon: "pen-line",
    label: "编辑操作数",
    onSelect: () => openRelationEditor(id),
  };
  const editOperandsList = {
    icon: "pen-line",
    label: "编辑操作数",
    onSelect: () => {
      selectElement(id, "list");
      renderInspector({ focusInspector: true });
    },
  };
  const deleteItem = {
    icon: "trash",
    label: annotation ? "删除标记" : "删除关系",
    danger: true,
    onSelect: () => {
      if (state.selected !== id) selectElement(id, "list");
      deleteSelected();
    },
  };

  if (preview) {
    if (isGraph) {
      return annotation ? [locateItem] : [relatedItem].filter(Boolean);
    }
    return annotation
      ? [locateItem, showCanvasItem]
      : [showCanvasItem, relatedItem].filter(Boolean);
  }
  if (isGraph) {
    return annotation
      ? [locateItem, editLabelCanvas, { type: "separator" }, deleteItem]
      : [editOperandsCanvas, relatedItem, { type: "separator" }, deleteItem].filter(
          Boolean,
        );
  }
  return annotation
    ? [
        locateItem,
        showCanvasItem,
        editLabelList,
        { type: "separator" },
        deleteItem,
      ]
    : [
        editOperandsList,
        showCanvasItem,
        relatedItem,
        { type: "separator" },
        deleteItem,
      ].filter(Boolean);
}

function openElementMenu(id, options = {}) {
  openMenu({
    items: elementMenuItems(id, options.source ?? "list"),
    ...options,
  });
}

function openOverlapMenu(ids, point) {
  const names = displayNames(state.doc);
  const items = ids.map((id) => {
    const annotation = state.doc.annotations.find((item) => item.id === id);
    return {
      icon: "circle-dot",
      label: `${names.get(id)} · ${annotation?.label ? state.doc.notation.labels[annotation.label] ?? annotation.label : "待分类"}`,
      onSelect: () => {
        if (isPreview()) revealElement(id);
        else selectElement(id, "source");
      },
    };
  });
  openMenu({ items, point });
}

function openCanvasMenu(point) {
  openMenu({
    point,
    items: [
      {
        icon: "maximize",
        label: "适应画布",
        shortcut: COMMAND_META["view.fitGraph"].shortcut,
        onSelect: () => runCommand("view.fitGraph"),
      },
      {
        icon: "circle-dot",
        label: "重置为 100%",
        onSelect: () => graph?.zoomTo(1),
      },
      ...(state.selected
        ? [
            { type: "separator" },
            { icon: "x", label: "取消选择", onSelect: clearSelected },
          ]
        : []),
    ],
  });
}

function openExportMenu(anchor) {
  openMenu({
    anchor,
    align: "end",
    anchorId: "export",
    items: [
      { icon: "image", label: "SVG 矢量图", onSelect: () => notifyExport("SVG") },
      { icon: "image", label: "PNG 图片", onSelect: () => notifyExport("PNG") },
      { icon: "table", label: "Excel 表格", onSelect: () => notifyExport("Excel") },
      { icon: "braces", label: "JSON 文书数据", onSelect: () => notifyExport("JSON") },
      { type: "separator" },
      { icon: "printer", label: "打印…", onSelect: () => notifyExport("打印版") },
    ],
  });
}

function openMoreMenu(anchor) {
  const items = OVERFLOW_MENU.map((entry) => {
    if (entry.type === "separator") return { type: "separator" };
    const meta = COMMAND_META[entry];
    return {
      icon: meta.icon,
      label: meta.label,
      shortcut: meta.shortcut,
      disabled: !commandEnabled(entry),
      onSelect: () => runCommand(entry),
    };
  });
  openMenu({ anchor, align: "end", anchorId: "more", items });
}

function openAccountMenu(anchor) {
  openMenu({
    anchor,
    align: "end",
    anchorId: "account",
    items: [
      { type: "label", label: "视觉原型 · 交互迭代" },
      { icon: "info", label: "仅用于原型评审", disabled: true },
      { type: "separator" },
      { icon: "rotate-ccw", label: "重置为初始数据", onSelect: resetPrototype },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* Command registry, shortcuts and command palette                     */
/* ------------------------------------------------------------------ */

const COMMAND_RUNNERS = {
  "file.saveVersion": () => saveVersion(),
  "file.versionHistory": () => {
    const trigger = [...document.querySelectorAll('[data-menu-trigger="history"]')].find(
      (element) => element.offsetParent !== null,
    );
    if (state.floating?.anchorId === "history") closeFloating();
    else if (trigger) openHistory(trigger);
  },
  "file.duplicate": () => {
    if (isPreview()) return;
    showToast("已复制文书 · 原型演示", { iconName: "copy" });
  },
  "file.exportSvg": () => notifyExport("SVG"),
  "file.print": () => notifyExport("打印版"),
  "file.reset": () => resetPrototype(),
  "edit.undo": () => undo(),
  "edit.redo": () => redo(),
  "edit.delete": () => deleteSelected(),
  "view.reason": () => setReadingFull(false),
  "view.full": () => setReadingFull(true),
  "view.fitGraph": () => graph?.fit(),
  "view.zoomIn": () => graph?.zoomBy(1.12),
  "view.zoomOut": () => graph?.zoomBy(1 / 1.12),
  "view.locateSelected": () => locateSelected(),
};

function commandEnabled(id) {
  const preview = isPreview();
  switch (id) {
    case "file.saveVersion":
    case "file.duplicate":
    case "file.exportSvg":
    case "file.print":
      return !preview;
    case "file.versionHistory":
    case "file.reset":
    case "view.fitGraph":
    case "view.zoomIn":
    case "view.zoomOut":
      return true;
    case "edit.undo":
      return !preview && state.undoStack.length > 0;
    case "edit.redo":
      return !preview && state.redoStack.length > 0;
    case "edit.delete":
      return !preview && Boolean(state.selected);
    case "view.reason":
      return state.readingFull;
    case "view.full":
      return !state.readingFull;
    case "view.locateSelected":
      return Boolean(state.selected);
    default:
      return false;
  }
}

function runCommand(id) {
  if (!COMMAND_RUNNERS[id] || !commandEnabled(id)) return;
  COMMAND_RUNNERS[id]();
}

function notifyExport(format) {
  if (isPreview()) return;
  showToast(`已导出 ${format} · 原型演示`, { iconName: "download" });
}

function paletteCommands() {
  return COMMAND_ORDER.map((id) => ({
    ...COMMAND_META[id],
    enabled: commandEnabled(id),
  }));
}

function renderPalette(query = "") {
  const normalized = query.trim().toLowerCase();
  const commands = paletteCommands().filter(
    (command) =>
      !normalized ||
      `${command.label} ${command.group} ${command.id}`
        .toLowerCase()
        .includes(normalized),
  );
  state.paletteResults = commands;
  if (
    !commands[state.paletteIndex] ||
    !commands[state.paletteIndex].enabled
  ) {
    const firstEnabled = commands.findIndex((command) => command.enabled);
    state.paletteIndex =
      firstEnabled >= 0
        ? firstEnabled
        : clamp(state.paletteIndex, 0, Math.max(0, commands.length - 1));
  }
  const list = document.getElementById("palette-list");
  if (!commands.length) {
    list.innerHTML = `<div class="palette-empty">${icon("search", 18)}<span>没有匹配的命令</span></div>`;
    return;
  }
  list.innerHTML = commands
    .map(
      (command, index) => `<button class="palette-item${index === state.paletteIndex ? " active" : ""}" type="button" role="option" aria-selected="${index === state.paletteIndex}" data-palette-index="${index}"${command.enabled ? "" : " disabled"}>
        ${icon(command.icon, 16, "palette-icon")}
        <span class="palette-label">${escapeHtml(command.label)}</span>
        <span class="palette-group">${escapeHtml(command.group)}</span>
        ${command.shortcut ? `<kbd>${escapeHtml(command.shortcut)}</kbd>` : ""}
      </button>`,
    )
    .join("");
}

function openPalette() {
  if (state.paletteOpen) return;
  closeFloating();
  paletteTriggerElement = document.activeElement;
  state.paletteOpen = true;
  state.paletteIndex = 0;
  const backdrop = document.getElementById("palette");
  backdrop.hidden = false;
  const input = document.getElementById("palette-input");
  input.value = "";
  renderPalette("");
  requestAnimationFrame(() => input.focus());
}

function closePalette() {
  if (!state.paletteOpen) return;
  state.paletteOpen = false;
  document.getElementById("palette").hidden = true;
  paletteTriggerElement?.focus?.();
}

function togglePalette() {
  if (state.paletteOpen) closePalette();
  else openPalette();
}

function runPaletteCommand(index) {
  const command = state.paletteResults[index];
  if (!command || !command.enabled) return;
  closePalette();
  runCommand(command.id);
}

/* ------------------------------------------------------------------ */
/* Reset and widths                                                    */
/* ------------------------------------------------------------------ */

function resetPrototype() {
  window.clearTimeout(saveTimer);
  window.clearTimeout(toastTimer);
  closeFloating();
  clearNativeSelection();
  state.viewingVersionId = null;
  state.previewPositions = null;
  state.doc = structuredClone(labor);
  state.workingDoc = state.doc;
  state.workingRevision = 0;
  state.positions = initialPositions();
  state.view = "elements";
  state.selected = null;
  state.readingFull = false;
  state.selection = null;
  state.selectionOutOfRange = null;
  state.pointerSelecting = false;
  state.undoStack = [];
  state.redoStack = [];
  state.sync = "saved";
  initVersionHistory();
  const scrollEl = document.getElementById("reading-scroll");
  if (scrollEl) setScrollTopInstant(scrollEl, 0);
  const leftBody = document.getElementById("left-body");
  if (leftBody) leftBody.scrollTop = 0;
  hideSelectionToolbar();
  renderLeft({ preserveScroll: false });
  renderSource({ preserveScroll: false });
  if (graph) {
    graph.autoFit = true;
    syncGraph();
    requestAnimationFrame(() => graph.fit());
  }
  updateChrome();
  showToast("已重置为初始数据", { iconName: "rotate-ccw" });
}

function applyWidths() {
  const workspace = document.getElementById("workspace");
  if (!workspace) return;
  const total = workspace.clientWidth;
  const minCenter = 372;
  let left = state.leftWidth;
  let right = state.rightWidth;
  if (left + right + 2 + minCenter > total) {
    const excess = left + right + 2 + minCenter - total;
    const cutRight = Math.min(excess, Math.max(0, right - 336));
    right -= cutRight;
    left = Math.max(238, left - (excess - cutRight));
  }
  workspace.style.setProperty("--left-w", `${Math.round(left)}px`);
  workspace.style.setProperty("--right-w", `${Math.round(right)}px`);
}

function initResizers() {
  applyWidths();
  for (const grip of document.querySelectorAll(".resizer")) {
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const side = grip.dataset.resizer;
      const workspace = document.getElementById("workspace");
      const startX = event.clientX;
      const startLeft = state.leftWidth;
      const startRight = state.rightWidth;
      const total = workspace.clientWidth;
      state.widthsManual = true;
      grip.setPointerCapture(event.pointerId);
      const move = (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        const minCenter = 380;
        if (side === "left") {
          const maxLeft = Math.max(238, total - startRight - 2 - minCenter);
          state.leftWidth = clamp(startLeft + dx, 238, Math.min(410, maxLeft));
        } else {
          const maxRight = Math.max(336, total - startLeft - 2 - minCenter);
          state.rightWidth = clamp(startRight - dx, 336, Math.min(620, maxRight));
        }
        applyWidths();
      };
      const stop = () => {
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", stop);
        grip.removeEventListener("pointercancel", stop);
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", stop);
      grip.addEventListener("pointercancel", stop);
    });
  }
  window.addEventListener("resize", () => {
    if (!state.widthsManual) {
      const widths = initialWidths();
      state.leftWidth = widths.left;
      state.rightWidth = widths.right;
    }
    applyWidths();
  });
}

/* ------------------------------------------------------------------ */
/* Event wiring                                                        */
/* ------------------------------------------------------------------ */

function isEditable(target) {
  return Boolean(
    target?.closest?.(
      'input, textarea, select, [contenteditable="true"]',
    ),
  );
}

function handleAction(actionEl, event) {
  const action = actionEl.dataset.action;
  switch (action) {
    case "brand":
    case "nav":
    case "breadcrumb":
      showToast("视觉原型仅聚焦当前单文书工作台", { iconName: "info" });
      break;
    case "close-tab":
      showToast("当前原型保持这一份文书打开", { iconName: "info" });
      break;
    case "new-tab":
      showToast("原型仅包含当前文书；多文书标签将在正式实现中接入", {
        iconName: "info",
      });
      break;
    case "open-palette":
      openPalette();
      break;
    case "toggle-account": {
      if (state.floating?.anchorId === "account") closeFloating();
      else openAccountMenu(actionEl);
      break;
    }
    case "toggle-history": {
      if (state.floating?.anchorId === "history") closeFloating();
      else openHistory(actionEl);
      break;
    }
    case "toggle-export": {
      if (isPreview()) break;
      if (state.floating?.anchorId === "export") closeFloating();
      else openExportMenu(actionEl);
      break;
    }
    case "toggle-more": {
      if (state.floating?.anchorId === "more") closeFloating();
      else openMoreMenu(actionEl);
      break;
    }
    case "close-floating":
      closeFloating();
      break;
    case "left-tab":
      closeFloating();
      state.view = actionEl.dataset.view;
      renderLeft({ preserveScroll: false });
      break;
    case "select": {
      const id = actionEl.dataset.id;
      if (id) selectElement(id, actionEl.dataset.from ?? "list");
      break;
    }
    case "row-menu": {
      event.stopPropagation();
      const id = actionEl.dataset.id;
      const anchorId = `row-${id}`;
      if (state.floating?.anchorId === anchorId) {
        closeFloating();
      } else {
        openElementMenu(id, {
          source: "list",
          anchor: actionEl,
          align: "end",
          anchorId,
        });
      }
      break;
    }
    case "clear-selected":
      clearSelected();
      break;
    case "delete-selected":
      closeFloating();
      deleteSelected();
      break;
    case "locate-selected":
      locateSelected();
      break;
    case "reading-mode":
      setReadingFull(actionEl.dataset.mode === "full");
      break;
    case "new-mark":
    case "floating-new-mark":
      createMark();
      break;
    case "new-relation":
      createEmptyRelation();
      break;
    case "add-operand":
      addOperand(state.selected);
      break;
    case "remove-operand":
      removeOperand(state.selected, Number(actionEl.dataset.index));
      break;
    case "exit-preview":
      exitPreview();
      break;
    case "view-version":
      viewVersion(actionEl.dataset.versionId);
      break;
    case "save-version":
      saveVersion();
      break;
    case "start-edit":
      if (isPreview()) break;
      showToast("本轮仅验证视觉方向，原文修订交互暂未纳入", {
        iconName: "info",
      });
      break;
    case "toggle-legend":
      state.legendOpen = !state.legendOpen;
      renderLegend();
      break;
    case "graph-zoom-reset":
      graph?.zoomTo(1);
      break;
    default:
      break;
  }
}

function initEvents() {
  document.addEventListener("click", (event) => {
    const commandEl = event.target.closest?.("[data-command]");
    if (commandEl) {
      if (!commandEl.disabled) runCommand(commandEl.dataset.command);
      return;
    }
    const actionEl = event.target.closest?.("[data-action]");
    if (actionEl) {
      handleAction(actionEl, event);
      return;
    }
    const paletteItem = event.target.closest?.("[data-palette-index]");
    if (paletteItem) {
      runPaletteCommand(Number(paletteItem.dataset.paletteIndex));
    }
  });

  document.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.matches('[data-field="annotation-label"]')) {
      setAnnotationLabel(state.selected, target.value);
    } else if (target.matches('[data-field="operand"]')) {
      setOperand(state.selected, Number(target.dataset.index), target.value);
    } else if (target.matches('[data-field="relation-kind"]')) {
      setRelationKind(state.selected, target.value);
    } else if (target.matches("[data-meta]")) {
      updateMetadata(target.dataset.meta, target.value);
    }
  });

  const paper = document.getElementById("paper");
  paper.addEventListener("click", (event) => {
    if (isPreview()) return;
    const run = event.target.closest?.(".mark-run");
    if (!run) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount) return;
    let ids = [];
    try {
      ids = JSON.parse(run.dataset.ids ?? "[]");
    } catch {
      ids = [];
    }
    if (!ids.length) return;
    if (ids.length === 1) selectElement(ids[0], "source");
    else openOverlapMenu(ids, { x: event.clientX, y: event.clientY });
  });

  paper.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    state.pointerSelecting = true;
    hideSelectionToolbar();
  });
  window.addEventListener("pointerup", () => {
    if (!state.pointerSelecting) return;
    state.pointerSelecting = false;
    requestAnimationFrame(() => {
      captureReadingSelection();
      if (!state.pointerSelecting) syncSelectionToolbar();
    });
  });
  window.addEventListener("pointercancel", () => {
    state.pointerSelecting = false;
  });

  document
    .getElementById("btn-new-mark")
    .addEventListener("pointerdown", (event) => event.preventDefault());
  document
    .getElementById("selection-toolbar")
    .addEventListener("pointerdown", (event) => event.preventDefault());

  document.addEventListener("selectionchange", () => {
    if (selectionFrame) return;
    selectionFrame = requestAnimationFrame(() => {
      selectionFrame = null;
      captureReadingSelection();
    });
  });

  document
    .getElementById("reading-scroll")
    .addEventListener("scroll", () => {
      if (
        !state.pointerSelecting &&
        (state.selection || state.selectionOutOfRange)
      ) {
        requestAnimationFrame(syncSelectionToolbar);
      }
    });

  document.getElementById("left-body").addEventListener("contextmenu", (event) => {
    const row = event.target.closest?.(".item-row[data-id]");
    if (!row) return;
    event.preventDefault();
    const id = row.dataset.id;
    if (state.selected !== id) selectElement(id, "list");
    openElementMenu(id, { source: "list", point: { x: event.clientX, y: event.clientY } });
  });

  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!state.floating) return;
      if (event.target.closest?.("#floating-root")) return;
      if (event.target.closest?.("[data-menu-trigger]")) return;
      closeFloating();
    },
    true,
  );

  document.addEventListener("pointerdown", (event) => {
    if (state.paletteOpen) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (
      target.closest("#btn-new-mark") ||
      target.closest("#selection-toolbar") ||
      target.closest("#reading-scroll") ||
      target.closest("#floating-root")
    )
      return;
    if (state.selection || state.selectionOutOfRange) {
      clearReadingSelectionState();
    }
  });

  const palette = document.getElementById("palette");
  const paletteInput = document.getElementById("palette-input");
  palette.addEventListener("pointerdown", (event) => {
    if (event.target === palette) closePalette();
  });
  paletteInput.addEventListener("input", () => {
    state.paletteIndex = 0;
    renderPalette(paletteInput.value);
  });
  paletteInput.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const results = state.paletteResults;
      if (!results.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      let next = state.paletteIndex;
      for (let i = 0; i < results.length; i++) {
        next = (next + step + results.length) % results.length;
        if (results[next].enabled) break;
      }
      state.paletteIndex = next;
      renderPalette(paletteInput.value);
      document
        .querySelector(`[data-palette-index="${next}"]`)
        ?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      runPaletteCommand(state.paletteIndex);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePalette();
    }
  });
  document.getElementById("palette-list").addEventListener("mousemove", (event) => {
    const item = event.target.closest?.("[data-palette-index]");
    if (!item || item.disabled) return;
    const index = Number(item.dataset.paletteIndex);
    if (index !== state.paletteIndex) {
      state.paletteIndex = index;
      document.querySelectorAll(".palette-item").forEach((element) => {
        const active = Number(element.dataset.paletteIndex) === index;
        element.classList.toggle("active", active);
        element.setAttribute("aria-selected", String(active));
      });
    }
  });

  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && key === "k") {
      event.preventDefault();
      togglePalette();
      return;
    }
    if (state.paletteOpen) return;
    if (mod && key === "s") {
      event.preventDefault();
      runCommand("file.saveVersion");
      return;
    }
    if (event.key === "Escape") {
      if (state.floating) {
        closeFloating();
        event.preventDefault();
        return;
      }
      if (state.selection || state.selectionOutOfRange) {
        clearTextSelection();
        event.preventDefault();
        return;
      }
      if (state.selected) {
        clearSelected();
        event.preventDefault();
      }
      return;
    }
    if (isEditable(event.target)) return;
    if (mod && key === "z") {
      event.preventDefault();
      runCommand(event.shiftKey ? "edit.redo" : "edit.undo");
      return;
    }
    if (mod && key === "y") {
      event.preventDefault();
      runCommand("edit.redo");
      return;
    }
    if (mod && key === "0") {
      event.preventDefault();
      runCommand("view.fitGraph");
      return;
    }
    if (mod && key === "1") {
      event.preventDefault();
      runCommand("view.reason");
      return;
    }
    if (mod && key === "2") {
      event.preventDefault();
      runCommand("view.full");
      return;
    }
    if (
      (event.key === "Backspace" || event.key === "Delete") &&
      state.selected &&
      !state.floating &&
      !event.target.closest?.('button, a, [role="menu"]')
    ) {
      event.preventDefault();
      runCommand("edit.delete");
      return;
    }
    if (
      (event.key === "Enter" || event.key === " ") &&
      event.target.matches?.(".item-row[data-action='select']")
    ) {
      event.preventDefault();
      selectElement(event.target.dataset.id, "list");
    }
  });
}

function initGraph() {
  const host = document.getElementById("graph-host");
  graph = new ArgumentGraph({
    host,
    onSelect: (id) => selectElement(id, "graph"),
    onMove: (id, position) => {
      if (isPreview()) return;
      state.positions[id] = position;
      markSaving();
    },
    onContextMenu: (id, x, y) => {
      if (state.selected !== id) selectElement(id, "graph");
      openElementMenu(id, { source: "graph", point: { x, y } });
    },
    onCanvasContextMenu: (x, y) => {
      openCanvasMenu({ x, y });
    },
    onBackgroundClick: () => {
      closeFloating();
      hideSelectionToolbar();
      if (state.selected) clearSelected();
    },
    onZoom: (percent) => {
      updateZoomUI(percent);
      if (
        state.floating?.type === "relation-editor" ||
        state.floating?.type === "label-editor"
      ) {
        closeFloating();
      }
    },
    onConnect: (sourceId, targetId) =>
      addRelationFromCanvas(sourceId, targetId),
    onConnectMiss: () =>
      showToast("请拖到另一个命题或关系上以建立连接", {
        iconName: "info",
      }),
    onNodeDoubleClick: (id) => {
      if (isPreview()) return;
      const annotation = state.doc.annotations.find((item) => item.id === id);
      if (annotation) openLabelEditor(id, { mode: "canvas" });
      else openRelationEditor(id);
    },
  });
  host.addEventListener(
    "wheel",
    () => {
      if (
        state.floating?.type === "relation-editor" ||
        (state.floating?.type === "label-editor" &&
          state.floating.mode === "canvas")
      ) {
        closeFloating();
      }
    },
    { passive: true },
  );
  syncGraph();
  requestAnimationFrame(() => graph.fit());
}

function init() {
  const widths = initialWidths();
  state.leftWidth = widths.left;
  state.rightWidth = widths.right;
  initVersionHistory();
  app.innerHTML = shellTemplate();
  initGraph();
  initResizers();
  initEvents();
  renderLeft({ preserveScroll: false });
  renderSource({ preserveScroll: false });
  updateChrome();
  requestAnimationFrame(() => graph?.fit());
}

init();
