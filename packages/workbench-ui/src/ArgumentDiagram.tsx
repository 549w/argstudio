import { useId } from "react";
import type { ArgumentDocument } from "@arg/annotation-engine";
import {
  diagram,
  ink,
  kindFill,
  type Link,
  type Shape,
} from "./model/diagram";

function shapeRadius(shape: Shape) {
  if (shape.kind === "P") return 7;
  if (shape.kind === "J") return 4;
  if (shape.kind === "M") return 12;
  return Math.min(shape.height / 2, 18);
}

function edgePoint(shape: Shape, toward: { x: number; y: number }) {
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const scale = Math.min(
    Math.abs(dx) < 1e-6 ? Infinity : shape.width / 2 / Math.abs(dx),
    Math.abs(dy) < 1e-6 ? Infinity : shape.height / 2 / Math.abs(dy),
  );
  return { x: cx + dx * scale, y: cy + dy * scale };
}

function linkPath(link: Link, byId: Map<string, Shape>) {
  const source = byId.get(link.source);
  const target = byId.get(link.target);
  if (!source || !target) return null;
  const from = edgePoint(source, {
    x: target.x + target.width / 2,
    y: target.y + target.height / 2,
  });
  const to = edgePoint(target, {
    x: source.x + source.width / 2,
    y: source.y + source.height / 2,
  });
  return { from, to };
}

export type ArgumentDiagramProps = {
  document: ArgumentDocument;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  className?: string;
  ariaLabel?: string;
};

// Static, controlled SVG presentation of the argument graph. It uses the same
// diagram and layout data as the X6 editor, so it can be embedded in demos,
// galleries, exports and video scenes without a live graph instance.
export function ArgumentDiagram({
  document,
  selected,
  onSelect,
  className,
  ariaLabel = "论证图",
}: ArgumentDiagramProps) {
  const markerId = useId();
  const { shapes, links } = diagram(document);
  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  if (!shapes.length) {
    return (
      <div className={className ? `arg-diagram ${className}` : "arg-diagram"}>
        <p className="arg-diagram-empty">还没有命题或关系</p>
      </div>
    );
  }
  const padding = 40;
  const minX = Math.min(...shapes.map((shape) => shape.x)) - padding;
  const minY = Math.min(...shapes.map((shape) => shape.y)) - padding;
  const maxX =
    Math.max(...shapes.map((shape) => shape.x + shape.width)) + padding;
  const maxY =
    Math.max(...shapes.map((shape) => shape.y + shape.height)) + padding;
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  return (
    <div className={className ? `arg-diagram ${className}` : "arg-diagram"}>
      <svg
        role="img"
        aria-label={ariaLabel}
        viewBox={`${minX} ${minY} ${width} ${height}`}
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <marker
            id={markerId}
            viewBox="0 0 10 8"
            refX="9"
            refY="4"
            markerWidth="9"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0 0 L10 4 L0 8 Z" fill={ink} />
          </marker>
        </defs>
        {links.map((link) => {
          const path = linkPath(link, byId);
          if (!path) return null;
          const active =
            selected !== undefined &&
            selected !== null &&
            (link.relation === selected ||
              link.source === selected ||
              link.target === selected);
          return (
            <line
              key={link.id}
              x1={path.from.x}
              y1={path.from.y}
              x2={path.to.x}
              y2={path.to.y}
              stroke={active ? "var(--accent, #5365ce)" : ink}
              strokeWidth={active ? 2 : 1.4}
              strokeDasharray={link.dashed ? "6 4" : undefined}
              markerEnd={link.arrow ? `url(#${markerId})` : undefined}
              opacity={active ? 1 : 0.85}
            />
          );
        })}
        {shapes.map((shape) => {
          const active = selected === shape.id;
          return (
            <g
              key={shape.id}
              className="arg-diagram-node"
              role={onSelect ? "button" : undefined}
              tabIndex={onSelect ? 0 : undefined}
              aria-label={shape.label}
              onClick={() => onSelect?.(shape.id)}
              onKeyDown={(event) => {
                if (!onSelect) return;
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(shape.id);
                }
              }}
            >
              <rect
                x={shape.x}
                y={shape.y}
                width={shape.width}
                height={shape.height}
                rx={shapeRadius(shape)}
                fill={kindFill[shape.kind] ?? "#eef2ff"}
                stroke={active ? "var(--accent, #5365ce)" : ink}
                strokeWidth={active ? 2.2 : 1.3}
              />
              <text
                x={shape.x + shape.width / 2}
                y={shape.y + shape.height / 2}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={12}
                fontWeight={600}
                fill={ink}
              >
                {shape.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
