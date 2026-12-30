<script setup lang="ts">
import { Export, Graph, type Cell } from "@antv/x6";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import type { ArgumentDocument } from "@arg/annotation-engine";
import AppIcon from "./AppIcon.vue";
import {
  AMBIGUOUS_WAIT_MS,
  clampCanvasScale,
  createWheelEngine,
  type WheelAction,
  type WheelResult,
} from "./canvasInput";
import {
  argumentComponent,
  diagram,
  ink,
  kindFill,
  type Shape,
} from "./diagram";
import { graphImageBlob } from "./graphImage";

type CanvasMenuTarget =
  | { target: "node"; id: string; x: number; y: number }
  | { target: "edge"; id: string; x: number; y: number }
  | { target: "blank"; x: number; y: number };

const props = defineProps<{
  doc: ArgumentDocument;
  selected: string | null;
  selectedIds?: string[];
  readonly?: boolean;
}>();
const emit = defineEmits<{
  select: [id: string, additive: boolean];
  selectRange: [ids: string[], additive: boolean];
  clear: [];
  move: [id: string, x: number, y: number];
  connect: [source: string, target: string, point: { x: number; y: number }];
  contextmenu: [menu: CanvasMenuTarget];
  edit: [target: { target: "node" | "edge"; id: string; x: number; y: number }];
  modeChange: [mode: "select" | "pan"];
}>();
const holder = ref<HTMLDivElement>();
const zoom = ref(100);
const readableLimited = ref(false);
const legendOpen = ref(false);
const mode = ref<"select" | "pan">("select");
const spaceHeld = ref(false);
const wheelEngine = createWheelEngine();
let wheelTimer: number | undefined;
let wheelTarget: HTMLElement | undefined;
const marquee = ref<{
  left: number;
  top: number;
  width: number;
  height: number;
} | null>(null);
const READABLE_SCALE = 0.85;
let graph: Graph | undefined;
let resize: ResizeObserver | undefined;
let initialViewApplied = false;
let marqueeStart:
  { x: number; y: number; additive: boolean; active: boolean } | undefined;

function panRequested() {
  return mode.value === "pan" || spaceHeld.value;
}

function syncPanning() {
  if (!graph) return;
  const panning = graph.options.panning as { modifiers?: string[] };
  panning.modifiers = mode.value === "pan" ? [] : ["space"];
  (
    graph.panning as unknown as { updateClassName?: () => void }
  ).updateClassName?.();
}

// Pan mode only changes what dragging empty canvas does; node and relation
// interactions stay available unless Space temporarily requests panning.
function nodeInteractionBlocked() {
  return spaceHeld.value;
}

function setMode(next: "select" | "pan") {
  if (mode.value === next) return;
  mode.value = next;
  emit("modeChange", next);
  syncPanning();
}

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      "input, textarea, select, button, a, [contenteditable], [role='button'], .dialog-backdrop",
    ),
  );
}

function onSpaceDown(event: KeyboardEvent) {
  if (event.code !== "Space" && event.key !== " ") return;
  if (event.isComposing || event.repeat) return;
  if (isTypingTarget(event.target)) return;
  spaceHeld.value = true;
}

function onSpaceUp(event: KeyboardEvent) {
  if (event.code === "Space" || event.key === " ") spaceHeld.value = false;
}

function onWindowBlur() {
  spaceHeld.value = false;
}

const hasContent = computed(
  () => props.doc.annotations.length > 0 || props.doc.relations.length > 0,
);
const relationLegend = computed(() =>
  Object.entries(props.doc.notation.relations),
);

function shapeRadius(shape: Shape) {
  if (shape.kind === "P") return 7;
  if (shape.kind === "J") return 4;
  if (shape.kind === "M") return 12;
  return Math.min(shape.height / 2, 18);
}

function portGroup() {
  return {
    position: "right" as const,
    attrs: {
      circle: {
        r: 6,
        magnet: true,
        fill: "#ffffff",
        stroke: "#2d4a77",
        strokeWidth: 1.4,
        class: "arg-port-ring",
      },
      plus: {
        stroke: "#2d4a77",
        strokeWidth: 1.4,
        strokeLinecap: "round",
        fill: "none",
        pointerEvents: "none",
        class: "arg-port-plus",
      },
    },
    markup: [
      { tagName: "circle", selector: "circle" },
      {
        tagName: "path",
        selector: "plus",
        attrs: { d: "M -3 0 H 3 M 0 -3 V 3" },
      },
    ],
  };
}

function draw() {
  if (!graph) return;
  const { shapes, links } = diagram(props.doc);
  const wanted = new Set(
    shapes.map(({ id }) => id).concat(links.map(({ id }) => id)),
  );
  for (const cell of graph.getCells())
    if (!wanted.has(cell.id)) cell.remove({ disconnectEdges: true });
  const tones = [
    "#eef1f5",
    "#eff5f1",
    "#f8f4ec",
    "#f6f0f8",
    "#eff6f7",
    "#f9f1ef",
  ];
  for (const item of shapes) {
    const fill =
      item.kind === "P"
        ? (tones[(Number(item.label.slice(1)) - 1) % tones.length] ?? "#fff")
        : (kindFill[item.kind] ?? "#eef2ff");

    const existing = graph.getCellById(item.id);
    if (existing?.isNode()) {
      existing.position(item.x, item.y);
      existing.resize(item.width, item.height);
      existing.attr("label/text", item.label);
      existing.attr("body/fill", fill);
      existing.attr("body/stroke", ink);
      existing.attr("body/strokeWidth", 1.5);
      existing.attr("body/rx", shapeRadius(item));
      existing.attr("body/strokeDasharray", item.kind === "I" ? "4 3" : "none");
      existing.attr("label/fontSize", 13.5);
      existing.attr("label/fontWeight", 650);
      continue;
    }
    graph.addNode({
      id: item.id,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      zIndex: 2,
      attrs: {
        body: {
          fill: fill,
          stroke: ink,
          strokeWidth: 1.5,
          rx: shapeRadius(item),
          strokeDasharray: item.kind === "I" ? "4 3" : "none",
          class: "arg-node-body",
        },
        label: {
          text: item.label,
          fill: ink,
          fontFamily:
            "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
          fontSize: 13.5,
          fontWeight: 650,
          pointerEvents: "none",
          class: "arg-node-label",
        },
      },
      ports: {
        groups: { out: portGroup() },
        items: [{ id: "out", group: "out" }],
      },
    });
  }
  for (const link of links) {
    const existing = graph.getCellById(link.id);
    if (existing?.isEdge()) {
      if (existing.getSourceCellId() !== link.source)
        existing.setSource({ cell: link.source });
      if (existing.getTargetCellId() !== link.target)
        existing.setTarget({ cell: link.target });
      existing.setData(link.relation, { overwrite: true });
      existing.attr("line/stroke", ink);
      existing.attr("line/strokeWidth", 1.5);
      existing.attr("line/strokeDasharray", link.dashed ? "6 4" : "none");
      existing.attr(
        "line/targetMarker",
        link.arrow ? { name: "block", width: 9, height: 7 } : null,
      );
      continue;
    }
    graph.addEdge({
      id: link.id,
      source: link.source,
      target: link.target,
      zIndex: 1,
      data: link.relation,
      attrs: {
        line: {
          stroke: ink,
          strokeWidth: 1.5,
          strokeDasharray: link.dashed ? "6 4" : "none",
          targetMarker: link.arrow
            ? { name: "block", width: 9, height: 7 }
            : null,
          class: "arg-edge-line",
        },
      },
    });
  }
  highlight();
}

function highlight() {
  if (!graph) return;
  const selected = props.selectedIds?.length
    ? props.selectedIds
    : props.selected
      ? [props.selected]
      : [];
  const selectedSet = new Set(selected);
  const { links } = diagram(props.doc);
  const activeEdges = new Set<string>();
  const neighbors = new Set<string>();
  for (const link of links) {
    if (
      selectedSet.has(link.relation) ||
      selectedSet.has(link.source) ||
      selectedSet.has(link.target)
    ) {
      activeEdges.add(link.relation);
      if (!selectedSet.has(link.source)) neighbors.add(link.source);
      if (!selectedSet.has(link.target)) neighbors.add(link.target);
    }
  }
  for (const node of graph.getNodes()) {
    const state = selectedSet.has(node.id)
      ? "selected"
      : neighbors.has(node.id)
        ? "related"
        : selectedSet.size
          ? "dim"
          : "";
    node.attr("body/class", `arg-node-body${state ? " " + state : ""}`);
    node.attr("label/class", `arg-node-label${state ? " " + state : ""}`);
  }
  for (const edge of graph.getEdges()) {
    const relation = edge.getData() as string | undefined;
    const active = relation ? activeEdges.has(relation) : false;
    const state = active ? "related" : selectedSet.size ? "dim" : "";
    edge.attr("line/class", `arg-edge-line${state ? " " + state : ""}`);
  }
}

function contentBounds() {
  if (!graph) return undefined;
  const nodes = graph.getNodes();
  if (!nodes.length) return undefined;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    const { x, y, width, height } = node.getBBox();
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + width);
    maxY = Math.max(maxY, y + height);
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function firstComponentCenter() {
  const { shapes, links } = diagram(props.doc);
  if (!shapes.length) return undefined;
  const linksById = new Map(shapes.map((shape) => [shape.id, shape]));
  let start: Shape | undefined = shapes.find(({ kind }) => kind === "P");
  start ??= shapes[0];
  if (!start) return undefined;
  const ids = argumentComponent(links, start.id);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const id of ids) {
    const shape = linksById.get(id);
    if (!shape) continue;
    minX = Math.min(minX, shape.x);
    minY = Math.min(minY, shape.y);
    maxX = Math.max(maxX, shape.x + shape.width);
    maxY = Math.max(maxY, shape.y + shape.height);
  }
  if (!Number.isFinite(minX)) return { x: start.x, y: start.y };
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

function applyInitialView() {
  if (!graph || !holder.value || !graph.getNodes().length) return;
  const bounds = contentBounds();
  const width = holder.value.clientWidth;
  const height = holder.value.clientHeight;
  if (!bounds || !width || !height) return;
  const fitScale = Math.min(
    (width - 72) / Math.max(1, bounds.width),
    (height - 96) / Math.max(1, bounds.height),
    1.05,
  );
  if (fitScale >= READABLE_SCALE) {
    graph.zoomToFit({ padding: 38, maxScale: 1.05 });
    readableLimited.value = false;
  } else {
    graph.zoomTo(READABLE_SCALE);
    const center = firstComponentCenter();
    if (center) graph.centerPoint(center.x, center.y);
    readableLimited.value = true;
  }
  initialViewApplied = true;
  zoom.value = Math.round(graph.scale().sx * 100);
}

function fit() {
  if (!graph?.getNodes().length) return;
  graph.zoomToFit({ padding: 38, maxScale: 1.05 });
  readableLimited.value = false;
}

function zoomBy(delta: number) {
  readableLimited.value = false;
  graph?.zoom(delta);
}

function resetZoom() {
  readableLimited.value = false;
  graph?.zoomTo(1);
  zoom.value = Math.round((graph?.scale().sx ?? 1) * 100);
}

function applyWheelAction(action: WheelAction) {
  if (!graph) return;
  if (action.kind === "pan") {
    graph.translateBy(action.dx, action.dy);
    return;
  }
  const current = graph.zoom();
  const next = clampCanvasScale(current * action.factor);
  if (Math.abs(next - current) < 0.0005) return;
  const center = graph.clientToGraph(action.clientX, action.clientY);
  readableLimited.value = false;
  graph.zoomTo(next, { center });
}

function applyWheelResult(result: WheelResult) {
  for (const action of result.actions) applyWheelAction(action);
  if (result.pending) {
    if (wheelTimer === undefined)
      wheelTimer = window.setTimeout(() => {
        wheelTimer = undefined;
        applyWheelResult(wheelEngine.flushPending());
      }, AMBIGUOUS_WAIT_MS);
    return;
  }
  if (wheelTimer !== undefined) {
    window.clearTimeout(wheelTimer);
    wheelTimer = undefined;
  }
}

function onCanvasWheel(event: WheelEvent) {
  event.preventDefault();
  applyWheelResult(
    wheelEngine.push({
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      clientX: event.clientX,
      clientY: event.clientY,
      timeStamp: performance.now(),
    }),
  );
}

function selectionAnchor(ids: readonly string[]) {
  if (!graph || !holder.value || !ids.length) return undefined;
  const area = holder.value.getBoundingClientRect();
  const wanted = new Set(ids);
  const rects: DOMRect[] = [];
  for (const node of graph.getNodes()) {
    if (!wanted.has(node.id)) continue;
    const rect = graph.findViewByCell(node)?.container.getBoundingClientRect();
    if (rect) rects.push(rect);
  }
  for (const edge of graph.getEdges()) {
    const relation = edge.getData() as string | undefined;
    if (!relation || !wanted.has(relation)) continue;
    const rect = graph.findViewByCell(edge)?.container.getBoundingClientRect();
    if (rect && (rect.width || rect.height)) rects.push(rect);
  }
  if (!rects.length) return undefined;
  const left = Math.min(...rects.map((rect) => rect.left));
  const right = Math.max(...rects.map((rect) => rect.right));
  const top = Math.min(...rects.map((rect) => rect.top));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  return {
    x: Math.min(Math.max((left + right) / 2, area.left + 24), area.right - 24),
    y: Math.min(Math.max(bottom, top + 16), area.bottom - 16),
  };
}

function center(id: string) {
  if (!graph || !holder.value) return;
  const cell = graph.getCellById(id);
  if (!cell?.isNode()) return;
  const view = graph.findViewByCell(cell);
  const target = view?.container.getBoundingClientRect();
  const area = holder.value.getBoundingClientRect();
  if (
    target &&
    target.left >= area.left + 12 &&
    target.right <= area.right - 12 &&
    target.top >= area.top + 12 &&
    target.bottom <= area.bottom - 12
  )
    return;
  graph.centerCell(cell);
}

function focusArgument() {
  if (!graph || !props.selected) return;
  const ids = argumentComponent(diagram(props.doc).links, props.selected);
  const nodes = graph.getNodes().filter(({ id }) => ids.has(id));
  if (nodes.length) {
    graph.zoomToRect(graph.getCellsBBox(nodes), {
      padding: 48,
      maxScale: 1.15,
    });
    readableLimited.value = false;
  }
}

function marqueeBounds(start: { x: number; y: number }, x: number, y: number) {
  if (!holder.value) return undefined;
  const area = holder.value.getBoundingClientRect();
  const rawLeft = Math.min(start.x, x) - area.left;
  const rawTop = Math.min(start.y, y) - area.top;
  const rawRight = Math.max(start.x, x) - area.left;
  const rawBottom = Math.max(start.y, y) - area.top;
  const left = Math.max(0, rawLeft);
  const top = Math.max(0, rawTop);
  const right = Math.min(area.width, rawRight);
  const bottom = Math.min(area.height, rawBottom);
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
    screen: {
      left: Math.min(start.x, x),
      top: Math.min(start.y, y),
      right: Math.max(start.x, x),
      bottom: Math.max(start.y, y),
    },
  };
}

function moveMarquee(event: MouseEvent) {
  if (!marqueeStart) return;
  if (
    !marqueeStart.active &&
    Math.hypot(event.clientX - marqueeStart.x, event.clientY - marqueeStart.y) <
      4
  )
    return;
  marqueeStart.active = true;
  const bounds = marqueeBounds(marqueeStart, event.clientX, event.clientY);
  if (bounds)
    marquee.value = {
      left: bounds.left,
      top: bounds.top,
      width: bounds.width,
      height: bounds.height,
    };
}

function finishMarquee(event: MouseEvent) {
  window.removeEventListener("mousemove", moveMarquee, true);
  window.removeEventListener("mouseup", finishMarquee, true);
  const start = marqueeStart;
  marqueeStart = undefined;
  marquee.value = null;
  if (!start?.active || !graph || !holder.value) return;
  const bounds = marqueeBounds(start, event.clientX, event.clientY);
  if (!bounds) return;
  const ids: string[] = [];
  for (const node of graph.getNodes()) {
    const view = graph.findViewByCell(node);
    const element = view?.container;
    if (!element) continue;
    const rect = element.getBoundingClientRect();
    const intersects =
      rect.right >= bounds.screen.left &&
      rect.left <= bounds.screen.right &&
      rect.bottom >= bounds.screen.top &&
      rect.top <= bounds.screen.bottom;
    if (intersects) ids.push(node.id);
  }
  emit("selectRange", ids, start.additive);
}

function selectCell(cell: Cell | null, additive: boolean) {
  if (!cell) return;
  if (cell.isNode()) emit("select", cell.id, additive);
  else if (cell.isEdge()) {
    const relation = cell.getData() as string | undefined;
    if (relation) emit("select", relation, additive);
  }
}

async function saveImage(format: "svg" | "png" | "jpg") {
  await nextTick();
  const instance = graph;
  if (!instance?.getNodes().length) throw new Error("请先创建命题或关系");
  const content = instance.getContentArea();
  const padding = 28;
  return new Promise<Blob>((resolve, reject) => {
    const options = {
      padding,
      viewBox: content,
      backgroundColor: "#ffffff",
      quality: 0.92,
      copyStyles: false,
      beforeSerialize(svg: SVGSVGElement) {
        svg
          .querySelector(".x6-graph-svg-viewport")
          ?.removeAttribute("transform");
        svg.querySelectorAll(".x6-port").forEach((port) => port.remove());
        svg.querySelectorAll(".x6-highlight").forEach((node) => node.remove());
        svg
          .querySelectorAll(
            ".arg-selected, .arg-related, .arg-dim, .arg-available-node, .arg-available-magnet, .arg-adsorbed",
          )
          .forEach((node) => {
            node.classList.remove(
              "arg-selected",
              "arg-related",
              "arg-dim",
              "arg-available-node",
              "arg-available-magnet",
              "arg-adsorbed",
            );
            if (!node.getAttribute("class")) node.removeAttribute("class");
          });
        return svg;
      },
    };
    const completed = (data: string) => {
      try {
        resolve(graphImageBlob(data, format));
      } catch (error) {
        reject(error);
      }
    };
    try {
      if (format === "svg") {
        instance.toSVG(completed, {
          ...options,
          preserveDimensions: true,
          viewBox: {
            x: content.x - padding,
            y: content.y - padding,
            width: content.width + 2 * padding,
            height: content.height + 2 * padding,
          },
        });
      } else if (format === "png") instance.toPNG(completed, options);
      else instance.toJPEG(completed, options);
    } catch (error) {
      reject(error);
    }
  });
}

onMounted(() => {
  if (!holder.value) return;
  graph = new Graph({
    container: holder.value,
    async: false,
    panning: {
      enabled: true,
      modifiers: ["space"],
      eventTypes: ["leftMouseDown"],
    },
    mousewheel: {
      enabled: false,
    },
    background: { color: "#faf9f6" },
    grid: {
      size: 20,
      visible: true,
      type: "dot",
      args: { color: "#e1ded6", thickness: 1 },
    },
    connecting: {
      allowBlank: false,
      allowLoop: false,
      allowNode: true,
      allowEdge: false,
      allowPort: true,
      allowMulti: true,
      snap: { radius: 26 },
      highlight: true,
      anchor: "center",
      connectionPoint: "boundary",
      router: "normal",
      connector: "normal",
      validateMagnet() {
        return !nodeInteractionBlocked();
      },
      validateConnection({ sourceCell, targetCell }) {
        return Boolean(
          !nodeInteractionBlocked() &&
          sourceCell &&
          targetCell &&
          sourceCell.id !== targetCell.id,
        );
      },
    },
    highlighting: {
      default: { name: "stroke", args: { padding: 3 } },
      nodeAvailable: {
        name: "className",
        args: { className: "arg-available-node" },
      },
      magnetAvailable: {
        name: "className",
        args: { className: "arg-available-magnet" },
      },
      magnetAdsorbed: {
        name: "className",
        args: { className: "arg-adsorbed" },
      },
    },
    interacting: () => ({
      nodeMovable: !props.readonly && !nodeInteractionBlocked(),
      edgeMovable: false,
      arrowheadMovable: false,
      edgeLabelMovable: false,
    }),
  });
  graph.use(new Export());
  graph.on("node:click", ({ node, e }) => {
    if (nodeInteractionBlocked()) return;
    selectCell(node, Boolean(e.metaKey || e.ctrlKey));
  });
  graph.on("node:dblclick", ({ node, e }) => {
    if (nodeInteractionBlocked()) return;
    e?.preventDefault?.();
    emit("edit", { target: "node", id: node.id, x: e.clientX, y: e.clientY });
  });
  graph.on("node:contextmenu", ({ node, e }) => {
    e?.preventDefault?.();
    emit("contextmenu", {
      target: "node",
      id: node.id,
      x: e.clientX,
      y: e.clientY,
    });
  });
  graph.on("edge:click", ({ edge, e }) => {
    if (nodeInteractionBlocked()) return;
    selectCell(edge, Boolean(e.metaKey || e.ctrlKey));
  });
  graph.on("edge:dblclick", ({ edge, e }) => {
    if (nodeInteractionBlocked()) return;
    const relation = edge.getData() as string | undefined;
    if (!relation) return;
    e?.preventDefault?.();
    emit("edit", {
      target: "edge",
      id: relation,
      x: e.clientX,
      y: e.clientY,
    });
  });
  graph.on("edge:contextmenu", ({ edge, e }) => {
    const relation = edge.getData() as string | undefined;
    if (!relation) return;
    e?.preventDefault?.();
    emit("contextmenu", {
      target: "edge",
      id: relation,
      x: e.clientX,
      y: e.clientY,
    });
  });
  graph.on("blank:click", () => {
    if (!nodeInteractionBlocked()) emit("clear");
  });
  graph.on("blank:mousedown", ({ e }) => {
    const event = e as unknown as {
      button?: number;
      spaceKey?: boolean;
      shiftKey?: boolean;
      metaKey?: boolean;
      ctrlKey?: boolean;
      clientX: number;
      clientY: number;
      preventDefault?: () => void;
    };
    if (
      mode.value !== "select" ||
      nodeInteractionBlocked() ||
      event.button !== 0 ||
      event.spaceKey
    )
      return;
    event.preventDefault?.();
    marqueeStart = {
      x: event.clientX,
      y: event.clientY,
      additive: Boolean(event.shiftKey || event.metaKey || event.ctrlKey),
      active: false,
    };
    window.addEventListener("mousemove", moveMarquee, true);
    window.addEventListener("mouseup", finishMarquee, true);
  });
  graph.on("blank:contextmenu", ({ e }) => {
    e?.preventDefault?.();
    emit("contextmenu", { target: "blank", x: e.clientX, y: e.clientY });
  });
  graph.on("node:moved", ({ node }) => {
    if (props.readonly) return;
    const { x, y } = node.position();
    emit("move", node.id, Math.round(x), Math.round(y));
  });
  graph.on("edge:connected", ({ edge, isNew, e }) => {
    if (!isNew || nodeInteractionBlocked()) return;
    const source = edge.getSourceCellId();
    const target = edge.getTargetCellId();
    const point = {
      x: e?.clientX ?? 0,
      y: e?.clientY ?? 0,
    };
    edge.remove();
    if (source && target) emit("connect", source, target, point);
  });
  graph.on("scale", ({ sx }) => {
    zoom.value = Math.round(sx * 100);
    if (readableLimited.value && Math.abs(sx - READABLE_SCALE) > 0.01)
      readableLimited.value = false;
  });
  resize = new ResizeObserver(([entry]) => {
    if (entry?.contentRect.width && entry.contentRect.height)
      graph?.resize(entry.contentRect.width, entry.contentRect.height);
  });
  resize.observe(holder.value);
  syncPanning();
  wheelTarget = holder.value;
  wheelTarget.addEventListener("wheel", onCanvasWheel, { passive: false });
  window.addEventListener("keydown", onSpaceDown);
  window.addEventListener("keyup", onSpaceUp);
  window.addEventListener("blur", onWindowBlur);
  draw();
  requestAnimationFrame(applyInitialView);
});
watch(
  () => props.doc,
  (doc, previous) => {
    const labelsOnly =
      doc.layout === previous.layout &&
      doc.relations === previous.relations &&
      doc.annotations.length === previous.annotations.length &&
      doc.annotations.every(
        (item, index) =>
          item.id === previous.annotations[index]?.id &&
          item.span === previous.annotations[index]?.span,
      );
    if (!labelsOnly) draw();
    if (!initialViewApplied && doc.annotations.length + doc.relations.length)
      requestAnimationFrame(applyInitialView);
  },
);
watch(() => [props.selected, props.selectedIds?.join("\u0000")], highlight);
watch(() => props.readonly, draw);
onBeforeUnmount(() => {
  resize?.disconnect();
  if (wheelTimer !== undefined) window.clearTimeout(wheelTimer);
  wheelTarget?.removeEventListener("wheel", onCanvasWheel);
  window.removeEventListener("mousemove", moveMarquee, true);
  window.removeEventListener("mouseup", finishMarquee, true);
  window.removeEventListener("keydown", onSpaceDown);
  window.removeEventListener("keyup", onSpaceUp);
  window.removeEventListener("blur", onWindowBlur);
  graph?.dispose();
  graph = undefined;
});
defineExpose({
  saveImage,
  center,
  fit,
  zoomIn: () => zoomBy(0.12),
  zoomOut: () => zoomBy(-0.12),
  resetZoom,
  focusArgument,
  selectionAnchor,
});
</script>

<template>
  <div
    class="canvas-view"
    :class="{
      readonly: readonly,
      'pan-mode': mode === 'pan',
      'pan-ready': panRequested(),
    }"
  >
    <div ref="holder" class="canvas-surface" aria-label="论证图画布"></div>
    <div class="canvas-mode-bar" role="toolbar" aria-label="画布操作模式">
      <button
        class="canvas-mode-btn"
        :class="{ active: mode === 'select' }"
        :aria-pressed="mode === 'select'"
        title="选择模式：点击或框选对象"
        @click="setMode('select')"
      >
        <AppIcon name="mouse-pointer" :size="13" /><span>选择</span>
      </button>
      <button
        class="canvas-mode-btn"
        :class="{ active: mode === 'pan' }"
        :aria-pressed="mode === 'pan'"
        title="平移模式：拖动空白处平移画布（选择模式下可按住空格临时平移）"
        @click="setMode('pan')"
      >
        <AppIcon name="hand" :size="13" /><span>平移</span>
      </button>
    </div>
    <div
      v-if="marquee"
      class="canvas-marquee"
      :style="{
        left: marquee.left + 'px',
        top: marquee.top + 'px',
        width: marquee.width + 'px',
        height: marquee.height + 'px',
      }"
      aria-hidden="true"
    ></div>
    <div v-if="!hasContent" class="canvas-empty">
      创建命题后在这里构造论证图
    </div>
    <div
      v-if="readableLimited && hasContent"
      class="canvas-readable-hint"
      role="status"
    >
      <AppIcon name="info" :size="14" />
      <span>已按可读比例显示</span>
      <button class="quiet btn-sm" @click="fit">适应窗口看全图</button>
    </div>
    <div
      v-if="legendOpen && hasContent"
      class="graph-legend"
      role="dialog"
      aria-label="论证图图例"
    >
      <div class="legend-title">图例</div>
      <div class="legend-item">
        <span class="legend-shape legend-P">P</span>
        <span class="legend-name">命题</span>
      </div>
      <div
        v-for="[code, name] in relationLegend"
        :key="code"
        class="legend-item"
      >
        <span class="legend-shape" :class="`legend-${code}`">{{ code }}</span>
        <span class="legend-name">{{ name }}</span>
      </div>
    </div>
    <div class="canvas-controls" aria-label="画布缩放">
      <button
        class="canvas-btn"
        aria-label="缩小"
        title="缩小"
        @click="zoomBy(-0.12)"
      >
        <AppIcon name="minus" :size="14" />
      </button>
      <button
        class="canvas-zoom"
        aria-label="重置为 100%"
        title="重置为 100%"
        @click="resetZoom"
      >
        {{ zoom }}%
      </button>
      <button
        class="canvas-btn"
        aria-label="放大"
        title="放大"
        @click="zoomBy(0.12)"
      >
        <AppIcon name="plus" :size="14" />
      </button>
      <span class="v-divider"></span>
      <button
        class="canvas-btn"
        aria-label="适应窗口"
        title="适应窗口查看全图"
        @click="fit"
      >
        <AppIcon name="maximize" :size="14" />
      </button>
      <button
        class="canvas-btn"
        aria-label="定位分论证"
        title="定位分论证"
        :disabled="!selected"
        @click="focusArgument"
      >
        <AppIcon name="crosshair" :size="14" />
      </button>
      <button
        class="canvas-btn"
        :class="{ active: legendOpen }"
        :aria-pressed="legendOpen"
        aria-label="图例"
        title="图例"
        @click="legendOpen = !legendOpen"
      >
        <AppIcon name="list" :size="14" />
      </button>
    </div>
  </div>
</template>
