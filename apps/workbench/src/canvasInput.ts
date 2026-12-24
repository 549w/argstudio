export type WheelMode = "auto" | "mouse" | "trackpad";

export type WheelSample = {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  clientX: number;
  clientY: number;
  timeStamp: number;
};

export type WheelAction =
  | { kind: "zoom"; factor: number; clientX: number; clientY: number }
  | { kind: "pan"; dx: number; dy: number };

export type WheelResult = {
  actions: WheelAction[];
  pending: boolean;
};

export const MIN_CANVAS_SCALE = 0.2;
export const MAX_CANVAS_SCALE = 3;
export const WHEEL_ZOOM_SENSITIVITY = 0.0008;
export const PINCH_ZOOM_SENSITIVITY = 0.006;
export const MAX_WHEEL_EXPONENT = 0.2;
export const WHEEL_NOTCH_THRESHOLD = 40;
export const GESTURE_GAP_MS = 180;
export const CONTINUOUS_GAP_MS = 20;
export const AMBIGUOUS_WAIT_MS = 40;

const LINE_HEIGHT_PX = 33;
const PAGE_HEIGHT_PX = 800;

type WheelIntent =
  | { kind: "zoom"; source: "pinch" | "wheel" }
  | { kind: "pan" }
  | { kind: "ambiguous" }
  | { kind: "none" };

export function clampCanvasScale(scale: number) {
  return Math.min(MAX_CANVAS_SCALE, Math.max(MIN_CANVAS_SCALE, scale));
}

export function normalizeWheelDelta(delta: number, deltaMode: number) {
  if (deltaMode === 1) return delta * LINE_HEIGHT_PX;
  if (deltaMode === 2) return delta * PAGE_HEIGHT_PX;
  return delta;
}

export function wheelZoomFactor(
  sample: Pick<WheelSample, "deltaY" | "deltaMode">,
  source: "pinch" | "wheel",
) {
  const delta = normalizeWheelDelta(sample.deltaY, sample.deltaMode);
  if (!Number.isFinite(delta) || delta === 0) return 1;
  const sensitivity =
    source === "pinch" ? PINCH_ZOOM_SENSITIVITY : WHEEL_ZOOM_SENSITIVITY;
  const exponent = Math.max(
    -MAX_WHEEL_EXPONENT,
    Math.min(MAX_WHEEL_EXPONENT, -delta * sensitivity),
  );
  return Math.exp(exponent);
}

function classify(sample: WheelSample, mode: WheelMode): WheelIntent {
  if (sample.ctrlKey || sample.metaKey)
    return { kind: "zoom", source: "pinch" };
  if (mode === "trackpad")
    return sample.deltaX !== 0 || sample.deltaY !== 0
      ? { kind: "pan" }
      : { kind: "none" };
  if (mode === "mouse") {
    if (sample.deltaY !== 0) return { kind: "zoom", source: "wheel" };
    return sample.deltaX !== 0 ? { kind: "pan" } : { kind: "none" };
  }
  // Line/page deltas are wheel notches; pixel deltas still need context.
  if (sample.deltaMode !== 0) return { kind: "zoom", source: "wheel" };
  if (sample.deltaX !== 0) return { kind: "pan" };
  if (!Number.isFinite(sample.deltaY) || sample.deltaY === 0)
    return { kind: "none" };
  if (
    !Number.isInteger(sample.deltaY) ||
    Math.abs(sample.deltaY) < WHEEL_NOTCH_THRESHOLD
  )
    return { kind: "pan" };
  return { kind: "ambiguous" };
}

function zoomAction(
  sample: WheelSample,
  source: "pinch" | "wheel",
): WheelAction | null {
  const factor = wheelZoomFactor(sample, source);
  if (!Number.isFinite(factor) || Math.abs(factor - 1) < 0.0001) return null;
  return {
    kind: "zoom",
    factor,
    clientX: sample.clientX,
    clientY: sample.clientY,
  };
}

function panAction(sample: WheelSample): WheelAction | null {
  if (sample.deltaX === 0 && sample.deltaY === 0) return null;
  return {
    kind: "pan",
    dx: sample.deltaX === 0 ? 0 : -sample.deltaX,
    dy: sample.deltaY === 0 ? 0 : -sample.deltaY,
  };
}

function collect(actions: Array<WheelAction | null>) {
  return actions.filter((action): action is WheelAction => action !== null);
}

export function createWheelEngine(initialMode: WheelMode = "auto") {
  let mode = initialMode;
  let lastKind: "zoom" | "pan" | null = null;
  let lastTime = Number.NEGATIVE_INFINITY;
  let pending: WheelSample | null = null;

  function reset() {
    lastKind = null;
    lastTime = Number.NEGATIVE_INFINITY;
    pending = null;
  }

  function remember(kind: "zoom" | "pan", timeStamp: number) {
    lastKind = kind;
    lastTime = timeStamp;
  }

  function push(sample: WheelSample): WheelResult {
    const intent = classify(sample, mode);
    if (pending) {
      const previous = pending;
      pending = null;
      const gap = sample.timeStamp - previous.timeStamp;
      if (
        intent.kind === "pan" ||
        (intent.kind === "ambiguous" && gap >= 0 && gap <= CONTINUOUS_GAP_MS)
      ) {
        remember("pan", sample.timeStamp);
        return {
          actions: collect([panAction(previous), panAction(sample)]),
          pending: false,
        };
      }
      if (intent.kind === "zoom" && intent.source === "pinch") {
        lastKind = null;
        lastTime = Number.NEGATIVE_INFINITY;
        return {
          actions: collect([
            zoomAction(previous, "wheel"),
            zoomAction(sample, "pinch"),
          ]),
          pending: false,
        };
      }
      if (intent.kind === "zoom" || intent.kind === "ambiguous") {
        remember("zoom", sample.timeStamp);
        return {
          actions: collect([
            zoomAction(previous, "wheel"),
            zoomAction(
              sample,
              intent.kind === "zoom" ? intent.source : "wheel",
            ),
          ]),
          pending: false,
        };
      }
      remember("zoom", previous.timeStamp);
      return {
        actions: collect([zoomAction(previous, "wheel")]),
        pending: false,
      };
    }
    if (intent.kind === "ambiguous") {
      const gap = sample.timeStamp - lastTime;
      if (lastKind && gap >= 0 && gap <= GESTURE_GAP_MS) {
        if (lastKind === "pan") {
          remember("pan", sample.timeStamp);
          return {
            actions: collect([panAction(sample)]),
            pending: false,
          };
        }
        remember("zoom", sample.timeStamp);
        return {
          actions: collect([zoomAction(sample, "wheel")]),
          pending: false,
        };
      }
      pending = sample;
      return { actions: [], pending: true };
    }
    if (intent.kind === "none") return { actions: [], pending: false };
    if (intent.kind === "pan") {
      remember("pan", sample.timeStamp);
      return { actions: collect([panAction(sample)]), pending: false };
    }
    if (intent.source === "pinch") {
      lastKind = null;
      lastTime = Number.NEGATIVE_INFINITY;
    } else {
      remember("zoom", sample.timeStamp);
    }
    return {
      actions: collect([zoomAction(sample, intent.source)]),
      pending: false,
    };
  }

  function flushPending(): WheelResult {
    if (!pending) return { actions: [], pending: false };
    const sample = pending;
    pending = null;
    remember("zoom", sample.timeStamp);
    return {
      actions: collect([zoomAction(sample, "wheel")]),
      pending: false,
    };
  }

  return {
    push,
    flushPending,
    reset,
    setMode(next: WheelMode) {
      mode = next;
      reset();
    },
  };
}
