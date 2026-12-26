import { NODE_SIZE, labelFamily, relationFamily } from "./model.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const f = (value) => Number(value.toFixed(2));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function isCircleNode(node) {
  return (
    node.kind === "R" && (node.relKind === "S" || node.relKind === "A")
  );
}

export class ArgumentGraph {
  constructor({
    host,
    onSelect,
    onMove,
    onContextMenu,
    onCanvasContextMenu,
    onBackgroundClick,
    onZoom,
    onConnect,
    onConnectMiss,
    onNodeDoubleClick,
  }) {
    this.host = host;
    this.onSelect = onSelect;
    this.onMove = onMove;
    this.onContextMenu = onContextMenu;
    this.onCanvasContextMenu = onCanvasContextMenu;
    this.onBackgroundClick = onBackgroundClick;
    this.onZoom = onZoom;
    this.onConnect = onConnect;
    this.onConnectMiss = onConnectMiss;
    this.onNodeDoubleClick = onNodeDoubleClick;

    this.nodes = new Map();
    this.links = [];
    this.positions = {};
    this.selected = null;
    this.editable = true;
    this.scale = 1;
    this.pan = { x: 0, y: 0 };
    this.width = 0;
    this.height = 0;
    this.autoFit = true;
    this.drag = null;
    this.connectTargetId = null;
    this.lastNodeClick = null;
    this.pointerDownTarget = null;
    this.suppressClickUntil = 0;

    this.svg = document.createElementNS(SVG_NS, "svg");
    this.svg.setAttribute("class", "graph-svg");
    this.svg.setAttribute("aria-label", "劳务合同纠纷案论证图");
    this.svg.setAttribute("role", "img");
    this.world = document.createElementNS(SVG_NS, "g");
    this.world.setAttribute("class", "graph-world");
    this.svg.appendChild(this.world);
    this.host.appendChild(this.svg);
    this.world.innerHTML =
      '<g class="edges-layer"></g><g class="nodes-layer"></g><g class="connect-layer"></g>';
    this.edgesLayer = this.world.querySelector(".edges-layer");
    this.nodesLayer = this.world.querySelector(".nodes-layer");
    this.connectLayer = this.world.querySelector(".connect-layer");

    this.svg.addEventListener("pointerdown", (event) =>
      this.handlePointerDown(event),
    );
    this.svg.addEventListener("pointermove", (event) =>
      this.handlePointerMove(event),
    );
    this.svg.addEventListener("pointerup", (event) =>
      this.handlePointerUp(event),
    );
    this.svg.addEventListener("pointercancel", (event) =>
      this.handlePointerCancel(event),
    );
    this.svg.addEventListener("click", (event) => this.handleClick(event));
    this.svg.addEventListener("contextmenu", (event) =>
      this.handleContextMenu(event),
    );
    this.svg.addEventListener(
      "wheel",
      (event) => this.handleWheel(event),
      { passive: false },
    );

    this.resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect?.width || !rect?.height) return;
      const changed =
        Math.abs(rect.width - this.width) > 0.5 ||
        Math.abs(rect.height - this.height) > 0.5;
      this.width = rect.width;
      this.height = rect.height;
      if (!changed) return;
      if (this.autoFit) this.fit();
      else this.applyTransform();
    });
    this.resizeObserver.observe(this.host);
  }

  setData({ doc, names, selected, positions, editable = true }) {
    this.clearConnectUI();
    this.doc = doc;
    this.names = names;
    this.selected = selected;
    this.positions = positions;
    this.editable = editable !== false;
    this.host.classList.toggle("readonly", !this.editable);
    this.drag = null;
    this.connectTargetId = null;
    this.nodes.clear();
    this.links = [];

    for (const annotation of doc.annotations) {
      const [w, h] = NODE_SIZE.P;
      const [x, y] = positions[annotation.id] ?? [20, 20];
      this.nodes.set(annotation.id, {
        id: annotation.id,
        kind: "P",
        label: names.get(annotation.id) ?? "P",
        fam: labelFamily(annotation.label),
        x,
        y,
        w,
        h,
      });
    }
    for (const relation of doc.relations) {
      const [w, h] = NODE_SIZE.R;
      const [x, y] = positions[relation.id] ?? [20, 20];
      this.nodes.set(relation.id, {
        id: relation.id,
        kind: "R",
        relKind: relation.kind,
        fam: relationFamily(relation.kind),
        label: relation.kind,
        x,
        y,
        w,
        h,
      });
    }

    for (const relation of doc.relations) {
      for (const [index, arg] of relation.args.entries()) {
        if (!arg || !this.nodes.has(arg)) continue;
        const outward =
          (relation.kind === "S" || relation.kind === "A") && index === 1;
        this.links.push({
          id: `${relation.id}:${index}`,
          relation: relation.id,
          source: outward ? relation.id : arg,
          target: outward ? arg : relation.id,
          arrow: outward,
          dashed: relation.kind === "A",
        });
      }
    }

    const connected = new Set();
    for (const link of this.links) {
      connected.add(link.source);
      connected.add(link.target);
    }
    for (const node of this.nodes.values()) {
      if (node.kind === "P") node.isolated = !connected.has(node.id);
    }

    this.render();
  }

  computeFocus() {
    const activeEdges = new Set();
    const neighbors = new Set();
    const selected = this.selected;
    if (!selected) return { activeEdges, neighbors };
    for (const link of this.links) {
      const incident =
        link.source === selected ||
        link.target === selected ||
        link.relation === selected;
      if (!incident) continue;
      activeEdges.add(link.id);
      if (link.source !== selected) neighbors.add(link.source);
      if (link.target !== selected) neighbors.add(link.target);
    }
    neighbors.delete(selected);
    return { activeEdges, neighbors };
  }

  boundaryPoint(node, ux, uy, gap) {
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    if (isCircleNode(node)) {
      return {
        x: cx + ux * (node.w / 2 + gap),
        y: cy + uy * (node.h / 2 + gap),
      };
    }
    const tx =
      Math.abs(ux) > 1e-6
        ? node.w / 2 / Math.abs(ux)
        : Number.POSITIVE_INFINITY;
    const ty =
      Math.abs(uy) > 1e-6
        ? node.h / 2 / Math.abs(uy)
        : Number.POSITIVE_INFINITY;
    const distance = Math.min(tx, ty) + gap;
    return { x: cx + ux * distance, y: cy + uy * distance };
  }

  edgeGeometry(sourceNode, targetNode, arrow) {
    const ax = sourceNode.x + sourceNode.w / 2;
    const ay = sourceNode.y + sourceNode.h / 2;
    const bx = targetNode.x + targetNode.w / 2;
    const by = targetNode.y + targetNode.h / 2;
    let dx = bx - ax;
    let dy = by - ay;
    const length = Math.hypot(dx, dy) || 1;
    dx /= length;
    dy /= length;
    const start = this.boundaryPoint(sourceNode, dx, dy, 2.2);
    const tip = this.boundaryPoint(targetNode, -dx, -dy, arrow ? 1 : 2.2);
    let lineEnd = tip;
    let arrowPath = "";
    if (arrow) {
      const headLength = 6.4;
      const headWidth = 3.2;
      const baseX = tip.x - dx * headLength;
      const baseY = tip.y - dy * headLength;
      const px = -dy;
      const py = dx;
      arrowPath = `M${f(tip.x)} ${f(tip.y)}L${f(baseX + px * headWidth)} ${f(baseY + py * headWidth)}L${f(baseX - px * headWidth)} ${f(baseY - py * headWidth)}Z`;
      lineEnd = { x: baseX + dx * 0.8, y: baseY + dy * 0.8 };
    }
    return {
      line: `M${f(start.x)} ${f(start.y)}L${f(lineEnd.x)} ${f(lineEnd.y)}`,
      arrow: arrowPath,
    };
  }

  edgeHtml(link, focus) {
    const source = this.nodes.get(link.source);
    const target = this.nodes.get(link.target);
    if (!source || !target) return "";
    const geometry = this.edgeGeometry(source, target, link.arrow);
    const active = focus.activeEdges.has(link.id);
    const classes = [
      "edge-group",
      active ? "active" : "",
      this.selected && !active ? "dim" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return `<g class="${classes}" data-edge-id="${esc(link.id)}" data-relation-id="${esc(link.relation)}">
      <path class="edge-hit" d="${geometry.line}"/>
      <path class="edge-line${link.dashed ? " dashed" : ""}" d="${geometry.line}"/>
      ${geometry.arrow ? `<path class="edge-arrow" d="${geometry.arrow}"/>` : ""}
    </g>`;
  }

  connectPortHtml(node) {
    if (!this.editable) return "";
    const cx = node.w + 2;
    const cy = 2;
    return `<g class="connect-port" data-connect-port="${esc(node.id)}">
      <title>拖拽连接到另一个命题或关系</title>
      <circle class="port-hit" cx="${cx}" cy="${cy}" r="12"/>
      <circle class="port-ring" cx="${cx}" cy="${cy}" r="5.2"/>
      <path class="port-plus" d="M${f(cx - 2.3)} ${f(cy)}h4.6M${f(cx)} ${f(cy - 2.3)}v4.6"/>
    </g>`;
  }

  nodeHtml(node, focus) {
    const selected = node.id === this.selected;
    const neighbor = focus.neighbors.has(node.id);
    const dim = this.selected && !selected && !neighbor;
    const classes = [
      "node-group",
      `node-${node.kind}`,
      node.kind === "P" ? `fam-${node.fam}` : `rel-${node.relKind}`,
      selected ? "selected" : "",
      neighbor ? "neighbor" : "",
      dim ? "dim" : "",
      node.isolated ? "isolated" : "",
    ]
      .filter(Boolean)
      .join(" ");

    let shape = "";
    if (node.kind === "P") {
      shape = `<rect class="node-halo" x="-4" y="-4" width="${node.w + 8}" height="${node.h + 8}" rx="11"/>
        <rect class="node-body" x="0" y="0" width="${node.w}" height="${node.h}" rx="7"/>
        <text class="node-label" x="${node.w / 2}" y="${node.h / 2 + 4.2}" text-anchor="middle">${esc(node.label)}</text>`;
      if (node.isolated) {
        shape += `<text class="isolated-note" x="${node.w / 2}" y="${node.h + 17}" text-anchor="middle">未连接</text>`;
      }
    } else {
      const haloRx =
        node.relKind === "J" ? 10 : node.relKind === "M" ? 14 : 21;
      shape = `<rect class="node-halo" x="-4" y="-4" width="${node.w + 8}" height="${node.h + 8}" rx="${haloRx}"/>`;
      if (node.relKind === "S" || node.relKind === "A") {
        shape += `<circle class="node-body" cx="17" cy="17" r="17"/>`;
      } else {
        const rx = node.relKind === "J" ? 5 : node.relKind === "M" ? 11 : 17;
        shape += `<rect class="node-body" x="0" y="0" width="34" height="34" rx="${rx}"/>`;
      }
      shape += `<text class="node-label" x="17" y="21.2" text-anchor="middle">${esc(node.label)}</text>`;
    }
    shape += this.connectPortHtml(node);
    return `<g class="${classes}" data-node-id="${esc(node.id)}" transform="translate(${f(node.x)}, ${f(node.y)})">${shape}</g>`;
  }

  render() {
    const focus = this.computeFocus();
    this.focus = focus;
    this.edgesLayer.innerHTML = this.links
      .map((link) => this.edgeHtml(link, focus))
      .join("");
    this.nodesLayer.innerHTML = [...this.nodes.values()]
      .map((node) => this.nodeHtml(node, focus))
      .join("");
    this.applyTransform();
  }

  renderEdges() {
    this.edgesLayer.innerHTML = this.links
      .map((link) => this.edgeHtml(link, this.focus))
      .join("");
  }

  applyTransform(animate = false) {
    if (animate) {
      this.world.classList.add("animate");
      window.clearTimeout(this.animateTimer);
      this.animateTimer = window.setTimeout(() => {
        this.world?.classList.remove("animate");
      }, 200);
    } else {
      this.world.classList.remove("animate");
    }
    this.world.setAttribute(
      "transform",
      `translate(${f(this.pan.x)}, ${f(this.pan.y)}) scale(${this.scale.toFixed(4)})`,
    );
  }

  emitZoom() {
    this.onZoom?.(this.getZoomPercent());
  }

  getZoomPercent() {
    return Math.round(this.scale * 100);
  }

  fit({ silent = false } = {}) {
    if (!this.nodes.size || !this.width || !this.height) return;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const node of this.nodes.values()) {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + node.w + 8);
      maxY = Math.max(maxY, node.y + node.h + (node.isolated ? 18 : 0));
    }
    const padding = { left: 28, right: 28, top: 26, bottom: 58 };
    const availWidth = Math.max(60, this.width - padding.left - padding.right);
    const availHeight = Math.max(60, this.height - padding.top - padding.bottom);
    const worldWidth = Math.max(1, maxX - minX);
    const worldHeight = Math.max(1, maxY - minY);
    this.scale = clamp(
      Math.min(availWidth / worldWidth, availHeight / worldHeight, 1.12),
      0.45,
      2.4,
    );
    this.pan.x =
      padding.left +
      (availWidth - worldWidth * this.scale) / 2 -
      minX * this.scale;
    this.pan.y =
      padding.top +
      (availHeight - worldHeight * this.scale) / 2 -
      minY * this.scale;
    this.autoFit = true;
    this.applyTransform();
    if (!silent) this.emitZoom();
  }

  zoomAt(nextScale, cx, cy) {
    const scale = clamp(nextScale, 0.45, 2.4);
    const worldX = (cx - this.pan.x) / this.scale;
    const worldY = (cy - this.pan.y) / this.scale;
    this.scale = scale;
    this.pan.x = cx - worldX * scale;
    this.pan.y = cy - worldY * scale;
    this.autoFit = false;
    this.applyTransform();
    this.emitZoom();
  }

  zoomBy(factor) {
    if (!this.width) return;
    this.zoomAt(this.scale * factor, this.width / 2, this.height / 2);
  }

  zoomTo(scale) {
    if (!this.width) return;
    this.zoomAt(scale, this.width / 2, this.height / 2);
  }

  ensureVisible(id, { animate = true, margin = 44 } = {}) {
    const node = this.nodes.get(id);
    if (!node || !this.width) return;
    const left = this.pan.x + node.x * this.scale;
    const top = this.pan.y + node.y * this.scale;
    const right = left + node.w * this.scale;
    const bottom = top + node.h * this.scale;
    let dx = 0;
    let dy = 0;
    const topLimit = margin;
    const bottomLimit = this.height - 68;
    if (left < margin) dx = margin - left;
    else if (right > this.width - margin) dx = this.width - margin - right;
    if (top < topLimit) dy = topLimit - top;
    else if (bottom > bottomLimit) dy = bottomLimit - bottom;
    if (dx || dy) {
      this.pan.x += dx;
      this.pan.y += dy;
      this.autoFit = false;
      this.applyTransform(animate);
    }
  }

  centerOn(id, { animate = true } = {}) {
    const node = this.nodes.get(id);
    if (!node || !this.width) return;
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    this.pan.x = this.width / 2 - cx * this.scale;
    this.pan.y = (this.height - 26) / 2 - cy * this.scale;
    this.autoFit = false;
    this.applyTransform(animate);
  }

  getNodeRect(id) {
    const node = this.nodes.get(id);
    if (!node) return null;
    return { x: node.x, y: node.y, w: node.w, h: node.h };
  }

  getNodeAnchorRect(id) {
    const node = this.nodes.get(id);
    if (!node) return null;
    const rect = this.svg.getBoundingClientRect();
    const left = rect.left + this.pan.x + node.x * this.scale;
    const top = rect.top + this.pan.y + node.y * this.scale;
    return {
      left,
      top,
      width: node.w * this.scale,
      height: node.h * this.scale,
      right: left + node.w * this.scale,
      bottom: top + node.h * this.scale,
    };
  }

  getConnectorPoint(id) {
    const node = this.nodes.get(id);
    if (!node) return { x: 0, y: 0 };
    return { x: node.x + node.w + 2, y: node.y + 2 };
  }

  nodeAtClient(clientX, clientY, excludeId) {
    const rect = this.svg.getBoundingClientRect();
    const worldX = (clientX - rect.left - this.pan.x) / this.scale;
    const worldY = (clientY - rect.top - this.pan.y) / this.scale;
    const pad = 8;
    const nodes = [...this.nodes.values()].reverse();
    return (
      nodes.find(
        (node) =>
          node.id !== excludeId &&
          worldX >= node.x - pad &&
          worldX <= node.x + node.w + pad &&
          worldY >= node.y - pad &&
          worldY <= node.y + node.h + pad,
      ) ?? null
    );
  }

  setConnectTarget(id) {
    if (this.connectTargetId === id) return;
    if (this.connectTargetId) {
      this.nodesLayer
        .querySelector(
          `[data-node-id="${CSS.escape(this.connectTargetId)}"]`,
        )
        ?.classList.remove("connect-target");
    }
    this.connectTargetId = id;
    if (id) {
      this.nodesLayer
        .querySelector(`[data-node-id="${CSS.escape(id)}"]`)
        ?.classList.add("connect-target");
    }
  }

  clearConnectUI() {
    this.setConnectTarget(null);
    if (this.connectLayer) this.connectLayer.innerHTML = "";
    this.world?.classList.remove("connecting");
    this.host?.classList.remove("connecting");
    this.nodesLayer?.querySelector(".connect-source")?.classList.remove("connect-source");
  }

  updateConnectPreview(event) {
    const drag = this.drag;
    if (!drag || drag.mode !== "connect" || !this.connectLayer) return;
    const source = this.nodes.get(drag.sourceId);
    if (!source) return;
    const rect = this.svg.getBoundingClientRect();
    const cursor = {
      x: (event.clientX - rect.left - this.pan.x) / this.scale,
      y: (event.clientY - rect.top - this.pan.y) / this.scale,
    };
    const target = this.nodeAtClient(event.clientX, event.clientY, drag.sourceId);
    this.setConnectTarget(target?.id ?? null);
    drag.targetId = target?.id ?? null;
    const start = this.getConnectorPoint(drag.sourceId);
    let end = cursor;
    if (target) {
      const cx = target.x + target.w / 2;
      const cy = target.y + target.h / 2;
      const dx = start.x - cx;
      const dy = start.y - cy;
      const length = Math.hypot(dx, dy) || 1;
      end = this.boundaryPoint(target, dx / length, dy / length, 2);
    }
    this.connectLayer.innerHTML = `<path class="connect-line" d="M${f(start.x)} ${f(start.y)}L${f(end.x)} ${f(end.y)}"/><circle class="connect-cursor" cx="${f(end.x)}" cy="${f(end.y)}" r="4"/>`;
  }

  handlePointerDown(event) {
    if (event.button !== 0) return;
    const portEl = event.target.closest?.(".connect-port");
    const nodeEl = event.target.closest?.(".node-group");
    const edgeEl = event.target.closest?.(".edge-group");

    if (portEl && this.editable && nodeEl?.dataset.nodeId) {
      const sourceId = nodeEl.dataset.nodeId;
      this.pointerDownTarget = { nodeId: null, relationId: null };
      this.drag = {
        pointerId: event.pointerId,
        mode: "connect",
        sourceId,
        targetId: null,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
      };
      this.svg.setPointerCapture?.(event.pointerId);
      this.world.classList.add("connecting");
      this.host.classList.add("connecting");
      nodeEl.classList.add("connect-source");
      this.updateConnectPreview(event);
      return;
    }

    // Pointer capture retargets the subsequent click to the SVG root, so keep
    // the original node / edge with the pointer gesture for handleClick.
    this.pointerDownTarget = {
      nodeId: nodeEl?.dataset.nodeId ?? null,
      relationId: edgeEl?.dataset.relationId ?? null,
    };
    const canDragNode = Boolean(nodeEl && this.editable);
    this.drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      mode: canDragNode ? "node" : "pan",
      nodeId: canDragNode ? nodeEl.dataset.nodeId : null,
      startPan: { ...this.pan },
      startNode: canDragNode
        ? [...(this.positions[nodeEl.dataset.nodeId] ?? [0, 0])]
        : null,
    };
    this.svg.setPointerCapture?.(event.pointerId);
    if (!canDragNode) this.host.classList.add("panning");
  }

  handlePointerMove(event) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (drag.mode === "connect") {
      if (!drag.moved && Math.hypot(dx, dy) > 3) drag.moved = true;
      this.updateConnectPreview(event);
      return;
    }
    if (!drag.moved && Math.hypot(dx, dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (drag.mode === "pan") {
      this.pan.x = drag.startPan.x + dx;
      this.pan.y = drag.startPan.y + dy;
      this.autoFit = false;
      this.applyTransform();
      return;
    }
    const node = this.nodes.get(drag.nodeId);
    if (!node) return;
    const nextX = clamp(drag.startNode[0] + dx / this.scale, -28, 480);
    const nextY = clamp(drag.startNode[1] + dy / this.scale, -28, 600);
    node.x = nextX;
    node.y = nextY;
    this.positions[drag.nodeId] = [nextX, nextY];
    const nodeEl = this.nodesLayer.querySelector(
      `[data-node-id="${CSS.escape(drag.nodeId)}"]`,
    );
    nodeEl?.setAttribute("transform", `translate(${f(nextX)}, ${f(nextY)})`);
    nodeEl?.classList.add("dragging");
    this.renderEdges();
  }

  handlePointerUp(event) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.drag = null;
    this.host.classList.remove("panning");
    try {
      this.svg.releasePointerCapture?.(event.pointerId);
    } catch {
      // pointer capture may already be released by the browser
    }
    if (drag.mode === "connect") {
      const { sourceId, targetId, moved } = drag;
      this.clearConnectUI();
      this.suppressClickUntil = performance.now() + 240;
      if (targetId && targetId !== sourceId) this.onConnect?.(sourceId, targetId);
      else if (moved) this.onConnectMiss?.();
      return;
    }
    if (!drag.moved) return;
    this.suppressClickUntil = performance.now() + 240;
    if (drag.mode === "node") {
      const [x, y] = this.positions[drag.nodeId] ?? [0, 0];
      this.autoFit = false;
      this.lastNodeClick = null;
      this.onMove?.(drag.nodeId, [Math.round(x), Math.round(y)]);
      this.onSelect?.(drag.nodeId);
    }
  }

  handlePointerCancel(event) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.drag = null;
    this.host.classList.remove("panning");
    this.clearConnectUI();
    try {
      this.svg.releasePointerCapture?.(event.pointerId);
    } catch {
      // ignore
    }
  }

  handleClick(event) {
    const target = this.pointerDownTarget ?? {};
    this.pointerDownTarget = null;
    if (performance.now() < this.suppressClickUntil) return;
    const nodeEl = event.target.closest?.(".node-group");
    const nodeId = nodeEl?.dataset.nodeId ?? target.nodeId;
    if (nodeId) {
      const now = performance.now();
      const isDouble =
        this.lastNodeClick &&
        this.lastNodeClick.id === nodeId &&
        now - this.lastNodeClick.time < 400;
      if (isDouble) {
        this.lastNodeClick = null;
        if (this.editable) this.onNodeDoubleClick?.(nodeId);
        return;
      }
      this.lastNodeClick = { id: nodeId, time: now };
      this.onSelect?.(nodeId);
      return;
    }
    this.lastNodeClick = null;
    const edgeEl = event.target.closest?.(".edge-group");
    const relationId = edgeEl?.dataset.relationId ?? target.relationId;
    if (relationId) {
      this.onSelect?.(relationId);
      return;
    }
    this.onBackgroundClick?.();
  }

  handleContextMenu(event) {
    event.preventDefault();
    const nodeEl = event.target.closest?.(".node-group");
    const edgeEl = event.target.closest?.(".edge-group");
    const id = nodeEl?.dataset.nodeId ?? edgeEl?.dataset.relationId;
    if (id) {
      this.onContextMenu?.(id, event.clientX, event.clientY);
      return;
    }
    this.onCanvasContextMenu?.(event.clientX, event.clientY);
  }

  handleWheel(event) {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const rect = this.svg.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * 0.0022);
      this.zoomAt(
        this.scale * factor,
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
      return;
    }
    this.pan.x -= event.deltaX;
    this.pan.y -= event.deltaY;
    this.autoFit = false;
    this.applyTransform();
  }
}
