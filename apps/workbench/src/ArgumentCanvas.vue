<script setup lang="ts">
import { Export, Graph } from "@antv/x6";
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { ArgumentDocument } from "@arg/annotation-engine";
import AppIcon from "./AppIcon.vue";
import { argumentComponent, diagram, ink, kindFill } from "./diagram";
import { graphImageBlob } from "./graphImage";

const props = defineProps<{ doc: ArgumentDocument; selected: string | null }>();
const emit = defineEmits<{
  select: [id: string];
  move: [id: string, x: number, y: number];
  connect: [source: string, target: string];
}>();
const holder = ref<HTMLDivElement>();
const zoom = ref(100);
let graph: Graph | undefined;
let resize: ResizeObserver | undefined;
let currentSelection: string | null = null;

function draw() {
  if (!graph) return;
  const { shapes, links } = diagram(props.doc);
  const wanted = new Set(
    shapes.map(({ id }) => id).concat(links.map(({ id }) => id)),
  );
  for (const cell of graph.getCells())
    if (!wanted.has(cell.id)) cell.remove({ disconnectEdges: true });
  for (const item of shapes) {
    const existing = graph.getCellById(item.id);
    if (existing?.isNode()) {
      existing.position(item.x, item.y);
      existing.resize(item.width, item.height);
      existing.attr("label/text", item.label);
      existing.attr("body/fill", kindFill[item.kind] ?? "#eef2ff");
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
          fill: kindFill[item.kind] ?? "#eef2ff",
          stroke: ink,
          strokeWidth: 1.35,
          rx:
            item.kind === "M" || item.kind === "S"
              ? 16
              : item.kind === "J"
                ? 2
                : 6,
          strokeDasharray: item.kind === "I" ? "3 2" : "none",
        },
        label: {
          text: item.label,
          fill: ink,
          fontFamily: "system-ui, sans-serif",
          fontSize: 12,
          fontWeight: 650,
          pointerEvents: "none",
        },
      },
      ports: {
        groups: {
          out: {
            position: "right",
            attrs: {
              circle: {
                r: 4,
                magnet: true,
                fill: "#ffffff",
                stroke: "#5869bb",
                class: "arg-port",
              },
            },
          },
        },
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
          strokeWidth: 1.4,
          strokeDasharray: link.dashed ? "5 3" : "none",
          targetMarker: link.arrow
            ? { name: "block", width: 8, height: 6 }
            : null,
        },
      },
    });
  }
  currentSelection = null;
  highlight();
}

function highlight() {
  if (!graph) return;
  for (const [id, color, width] of [
    [currentSelection, ink, 1.35],
    [props.selected, "#3954bc", 2.6],
  ] as const) {
    if (!id) continue;
    const cell = graph.getCellById(id);
    cell?.attr("body/stroke", color);
    cell?.attr("body/strokeWidth", width);
  }
  currentSelection = props.selected;
}

function fit() {
  if (graph?.getNodes().length)
    graph.zoomToFit({ padding: 35, maxScale: 1.25 });
}

function center(id: string) {
  const cell = graph?.getCellById(id);
  if (cell?.isNode()) graph?.centerCell(cell);
}

function focusArgument() {
  if (!graph || !props.selected) return;
  const ids = argumentComponent(diagram(props.doc).links, props.selected);
  const nodes = graph.getNodes().filter(({ id }) => ids.has(id));
  if (nodes.length)
    graph.zoomToRect(graph.getCellsBBox(nodes), { padding: 35, maxScale: 1.4 });
}

async function saveImage(format: "svg" | "png" | "jpg") {
  await nextTick();
  const instance = graph;
  if (!instance?.getNodes().length) throw new Error("请先创建标记或关系");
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
        svg.querySelectorAll('[stroke="#3954bc"]').forEach((node) => {
          node.setAttribute("stroke", ink);
          node.setAttribute("stroke-width", "1.35");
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
    panning: true,
    mousewheel: {
      enabled: true,
      modifiers: ["ctrl", "meta"],
      minScale: 0.15,
      maxScale: 3,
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
      snap: true,
    },
    interacting: { edgeMovable: false, arrowheadMovable: false },
  });
  graph.use(new Export());
  graph.on("node:click", ({ node }) => emit("select", node.id));
  graph.on("edge:click", ({ edge }) => {
    if (edge.getData()) emit("select", edge.getData() as string);
  });
  graph.on("node:moved", ({ node }) => {
    const { x, y } = node.position();
    emit("move", node.id, Math.round(x), Math.round(y));
  });
  graph.on("edge:connected", ({ edge, isNew }) => {
    if (!isNew) return;
    const source = edge.getSourceCellId();
    const target = edge.getTargetCellId();
    edge.remove();
    if (source && target) emit("connect", source, target);
  });
  graph.on("scale", ({ sx }) => {
    zoom.value = Math.round(sx * 100);
  });
  resize = new ResizeObserver(([entry]) => {
    if (entry?.contentRect.width && entry.contentRect.height)
      graph?.resize(entry.contentRect.width, entry.contentRect.height);
  });
  resize.observe(holder.value);
  draw();
  requestAnimationFrame(fit);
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
  },
);
watch(() => props.selected, highlight);
onBeforeUnmount(() => {
  resize?.disconnect();
  graph?.dispose();
  graph = undefined;
});
defineExpose({ saveImage, center });
</script>

<template>
  <div class="canvas-view">
    <div ref="holder" class="canvas-surface" aria-label="论证图画布"></div>
    <div
      v-if="!doc.annotations.length && !doc.relations.length"
      class="canvas-empty"
    >
      标记文字后在这里构造论证图
    </div>
    <div class="canvas-controls" aria-label="画布缩放">
      <button
        class="canvas-btn"
        aria-label="缩小"
        title="缩小"
        @click="graph?.zoom(-0.12)"
      >
        <AppIcon name="minus" :size="14" />
      </button>
      <span class="canvas-zoom">{{ zoom }}%</span>
      <button
        class="canvas-btn"
        aria-label="放大"
        title="放大"
        @click="graph?.zoom(0.12)"
      >
        <AppIcon name="plus" :size="14" />
      </button>
      <span class="v-divider"></span>
      <button
        class="canvas-btn"
        aria-label="适应窗口"
        title="适应窗口"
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
    </div>
  </div>
</template>
