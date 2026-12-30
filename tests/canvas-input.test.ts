import { describe, expect, it } from "vitest";
import {
  AMBIGUOUS_WAIT_MS,
  CONTINUOUS_GAP_MS,
  GESTURE_GAP_MS,
  MAX_CANVAS_SCALE,
  MIN_CANVAS_SCALE,
  clampCanvasScale,
  createWheelEngine,
  initialViewportPlan,
  wheelZoomFactor,
  type WheelAction,
  type WheelSample,
} from "../apps/workbench/src/canvasInput";

function zoomAction(actions: WheelAction[]) {
  const action = actions.find((item) => item.kind === "zoom");
  expect(action, JSON.stringify(actions)).toBeDefined();
  if (!action || action.kind !== "zoom") throw new Error("expected zoom");
  return action;
}

function wheel(overrides: Partial<WheelSample> = {}): WheelSample {
  return {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    clientX: 240,
    clientY: 180,
    timeStamp: 0,
    ...overrides,
  };
}

describe("canvas wheel input", () => {
  it("zooms mouse wheel notches more finely around the pointer", () => {
    const engine = createWheelEngine();
    const first = engine.push(wheel({ deltaY: -100, timeStamp: 0 }));
    expect(first.actions).toEqual([]);
    expect(first.pending).toBe(true);

    const flushed = engine.flushPending();
    expect(flushed.pending).toBe(false);
    expect(flushed.actions).toHaveLength(1);
    expect(flushed.actions[0]).toMatchObject({
      kind: "zoom",
      clientX: 240,
      clientY: 180,
    });
    const factor = zoomAction(flushed.actions).factor;
    expect(factor).toBeGreaterThan(1.04);
    expect(factor).toBeLessThan(1.12);
    expect(factor).toBeCloseTo(Math.exp(0.08), 5);
    expect(factor).toBeLessThan(1.2);

    const second = engine.push(wheel({ deltaY: -100, timeStamp: 40 }));
    expect(second.pending).toBe(false);
    expect(zoomAction(second.actions).factor).toBeCloseTo(factor, 6);
    expect(
      wheelZoomFactor({ deltaY: -100, deltaMode: 0 }, "wheel") *
        wheelZoomFactor({ deltaY: 100, deltaMode: 0 }, "wheel"),
    ).toBeCloseTo(1, 6);
  });

  it("treats line and page wheel deltas as zoom immediately", () => {
    const engine = createWheelEngine();
    const line = engine.push(wheel({ deltaY: -3, deltaMode: 1 }));
    expect(line.pending).toBe(false);
    expect(line.actions).toHaveLength(1);
    expect(line.actions[0]).toMatchObject({ kind: "zoom" });
    expect(zoomAction(line.actions).factor).toBeGreaterThan(1.04);

    const page = engine.push(wheel({ deltaY: 1, deltaMode: 2, timeStamp: 30 }));
    expect(page.pending).toBe(false);
    expect(page.actions[0]).toMatchObject({ kind: "zoom" });
    expect(zoomAction(page.actions).factor).toBeLessThan(1);
  });

  it("pans two-finger trackpad scroll without zooming", () => {
    const engine = createWheelEngine();
    const vertical = engine.push(wheel({ deltaY: 2.5, timeStamp: 0 }));
    expect(vertical.pending).toBe(false);
    expect(vertical.actions).toEqual([{ kind: "pan", dx: 0, dy: -2.5 }]);

    const diagonal = engine.push(
      wheel({ deltaX: 4, deltaY: -1.25, timeStamp: 12 }),
    );
    expect(diagonal.pending).toBe(false);
    expect(diagonal.actions).toEqual([{ kind: "pan", dx: -4, dy: 1.25 }]);

    const horizontal = engine.push(
      wheel({ deltaX: -120, deltaY: 0, timeStamp: 30 }),
    );
    expect(horizontal.actions).toEqual([{ kind: "pan", dx: 120, dy: 0 }]);
  });

  it("zooms smoothly for trackpad pinch and keeps later scroll as pan", () => {
    const engine = createWheelEngine();
    const pinch = engine.push(
      wheel({ deltaY: -2.4, ctrlKey: true, timeStamp: 0 }),
    );
    expect(pinch.pending).toBe(false);
    expect(pinch.actions).toHaveLength(1);
    expect(pinch.actions[0]).toMatchObject({ kind: "zoom" });
    expect(zoomAction(pinch.actions).factor).toBeCloseTo(Math.exp(0.0144), 5);

    const scroll = engine.push(wheel({ deltaY: 3, timeStamp: 20 }));
    expect(scroll.actions).toEqual([{ kind: "pan", dx: 0, dy: -3 }]);
  });

  it("does not let a pinch lock unmodified wheel events into zoom", () => {
    const engine = createWheelEngine();
    engine.push(wheel({ deltaY: -1.5, ctrlKey: true, timeStamp: 0 }));
    const large = engine.push(wheel({ deltaY: 100, timeStamp: 10 }));
    expect(large.pending).toBe(true);
    expect(large.actions).toEqual([]);
  });

  it("resolves a continuous fast trackpad swipe as pan, not zoom", () => {
    const engine = createWheelEngine();
    const first = engine.push(wheel({ deltaY: 90, timeStamp: 0 }));
    expect(first.pending).toBe(true);
    const second = engine.push(
      wheel({ deltaY: 70, timeStamp: CONTINUOUS_GAP_MS }),
    );
    expect(second.pending).toBe(false);
    expect(second.actions).toEqual([
      { kind: "pan", dx: 0, dy: -90 },
      { kind: "pan", dx: 0, dy: -70 },
    ]);
    expect(second.actions.some((action) => action.kind === "zoom")).toBe(false);
  });

  it("keeps separate mouse wheel notches as zoom using continuity", () => {
    const engine = createWheelEngine();
    const first = engine.push(wheel({ deltaY: 100, timeStamp: 0 }));
    expect(first.pending).toBe(true);
    const second = engine.push(
      wheel({ deltaY: 100, timeStamp: CONTINUOUS_GAP_MS + 10 }),
    );
    expect(second.pending).toBe(false);
    expect(second.actions).toHaveLength(2);
    expect(second.actions.every((action) => action.kind === "zoom")).toBe(true);
  });

  it("keeps momentum large deltas inside an active pan gesture", () => {
    const engine = createWheelEngine();
    engine.push(wheel({ deltaY: 8, timeStamp: 0 }));
    const momentum = engine.push(wheel({ deltaY: 100, timeStamp: 24 }));
    expect(momentum.actions).toEqual([{ kind: "pan", dx: 0, dy: -100 }]);
    const afterGap = engine.push(
      wheel({ deltaY: 100, timeStamp: 24 + GESTURE_GAP_MS + 1 }),
    );
    expect(afterGap.pending).toBe(true);
  });

  it("starts a new gesture after the idle gap and waits briefly for ambiguous input", () => {
    const engine = createWheelEngine();
    engine.push(wheel({ deltaY: -100, timeStamp: 0 }));
    engine.flushPending();
    const later = engine.push(
      wheel({ deltaY: -100, timeStamp: 50 + GESTURE_GAP_MS }),
    );
    expect(later.pending).toBe(true);
    expect(AMBIGUOUS_WAIT_MS).toBeGreaterThan(0);
    expect(engine.flushPending().actions[0]).toMatchObject({ kind: "zoom" });
    expect(engine.flushPending().actions).toEqual([]);
  });

  it("starts zooming when a mouse notch follows a trackpad pan gesture", () => {
    const engine = createWheelEngine();
    const pan = engine.push(wheel({ deltaY: 8, timeStamp: 0 }));
    expect(pan.actions).toEqual([{ kind: "pan", dx: 0, dy: -8 }]);
    const notch = engine.push(wheel({ deltaY: -120, timeStamp: 60 }));
    expect(notch.pending).toBe(true);
    expect(notch.actions).toEqual([]);
    expect(zoomAction(engine.flushPending().actions).factor).toBeGreaterThan(
      1.08,
    );
  });

  it("allows trackpad pan and discrete mouse zoom to alternate without configuration", () => {
    const engine = createWheelEngine();
    const pan = engine.push(wheel({ deltaY: 4, timeStamp: 0 }));
    expect(pan.actions).toEqual([{ kind: "pan", dx: 0, dy: -4 }]);
    const pinch = engine.push(
      wheel({ deltaY: -2, ctrlKey: true, timeStamp: 20 }),
    );
    expect(pinch.actions[0]).toMatchObject({ kind: "zoom" });
    const nextPan = engine.push(wheel({ deltaY: -3.5, timeStamp: 60 }));
    expect(nextPan.actions).toEqual([{ kind: "pan", dx: 0, dy: 3.5 }]);
    const notch = engine.push(wheel({ deltaY: -120, timeStamp: 300 }));
    expect(notch.pending).toBe(true);
    expect(zoomAction(engine.flushPending().actions).factor).toBeGreaterThan(
      1.08,
    );
  });

  it("clamps zoom range and extreme deltas", () => {
    expect(clampCanvasScale(0.1)).toBe(MIN_CANVAS_SCALE);
    expect(clampCanvasScale(4)).toBe(MAX_CANVAS_SCALE);
    expect(clampCanvasScale(1)).toBe(1);
    const hugeIn = wheelZoomFactor({ deltaY: -10000, deltaMode: 0 }, "wheel");
    const hugeOut = wheelZoomFactor({ deltaY: 10000, deltaMode: 0 }, "wheel");
    expect(hugeIn).toBeLessThanOrEqual(Math.exp(0.2) + 1e-9);
    expect(hugeOut).toBeGreaterThanOrEqual(Math.exp(-0.2) - 1e-9);
  });
});

describe("initial argument graph viewport", () => {
  it("fits the whole graph when the readable scale threshold is met", () => {
    expect(initialViewportPlan(900, 600, 800, 500)).toMatchObject({
      mode: "fit",
      scale: expect.any(Number),
    });
    expect(initialViewportPlan(900, 600, 800, 500).scale).toBeLessThan(1.01);
  });

  it("keeps a readable scale for very large layouts while preferring fit at 0.55", () => {
    expect(initialViewportPlan(900, 600, 1200, 800).mode).toBe("fit");
    expect(initialViewportPlan(900, 600, 3000, 2200)).toEqual({
      mode: "readable",
      scale: 0.85,
    });
  });
});
