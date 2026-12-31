import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildShareCover,
  drawShareCover,
  SHARE_COVER_FALLBACK,
  shareCoverCopy,
  wrapShareTitle,
} from "../apps/miniprogram/miniprogram/services/shareCover";

describe("miniprogram dynamic share cover", () => {
  it("shows task type, inviter or creator and deadline copy without sensitive data", () => {
    expect(
      shareCoverCopy({
        teaching: true,
        inviter: "林老师",
        creator: "张老师",
        deadlineText: "2026/01/15 23:59",
      }),
    ).toEqual({
      typeLabel: "教学任务",
      personLine: "邀请人 林老师",
      deadlineLine: "截止 2026/01/15 23:59",
    });
    expect(shareCoverCopy({ creator: "张老师", deadlineText: "" })).toEqual({
      typeLabel: "科研任务",
      personLine: "创建者 张老师",
      deadlineLine: "不限期",
    });
    expect(shareCoverCopy({})).toEqual({
      typeLabel: "科研任务",
      personLine: "ARG 任务邀请",
      deadlineLine: "不限期",
    });
  });

  it("wraps long Chinese task names with an ellipsis", () => {
    const measure = (text: string) => Array.from(text).length * 10;
    const lines = wrapShareTitle(
      "劳务合同纠纷裁判说理研究与证据推理教学任务示例",
      measure,
      60,
      2,
    );
    expect(lines).toHaveLength(2);
    expect(lines[1]!.endsWith("…")).toBe(true);
    if (lines[0]!.endsWith("…") && lines[1]!.endsWith("…")) {
      // no-op: only the final line carries the ellipsis for overflow
    }
    expect(lines[0]!.endsWith("…")).toBe(false);
    expect(lines.every((line) => measure(line) <= 60)).toBe(true);
    expect(wrapShareTitle("", measure, 60)).toEqual(["ARG 任务"]);
    expect(wrapShareTitle("短标题", measure, 60)).toEqual(["短标题"]);
  });

  it("draws a colored 500x400 cover with brand, large task title and inviter details", () => {
    const drawn: { text: string; x: number; y: number; font: string }[] = [];
    const fills: string[] = [];
    const ctx = {
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      textAlign: "left",
      measureText(text: string) {
        const size = Number(/(\d+)px/.exec(this.font)?.[1] ?? 14);
        return { width: Array.from(text).length * size };
      },
      fillText(text: string, x: number, y: number) {
        drawn.push({ text, x, y, font: this.font });
        fills.push(String(this.fillStyle));
      },
      fillRect() {
        fills.push(String(this.fillStyle));
      },
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
    };
    drawShareCover(ctx, {
      title: "民事裁判中的证据推理研究",
      teaching: false,
      creator: "张老师",
      inviter: "林老师",
      deadlineText: "2026/01/15 23:59",
    });
    const texts = drawn.map((item) => item.text);
    expect(texts).toContain("ARG");
    expect(texts).toContain("Argument Studio");
    expect(texts).toContain("科研任务");
    expect(texts).toContain("民事裁判中的证据推理研究");
    expect(texts).toContain("林老师");
    expect(texts).toContain("邀请你加入");
    expect(texts).toContain("截止 2026/01/15 23:59");
    expect(fills).not.toContain("undefined");
    expect(fills).toContain("#2d4a77");
    const titleEntry = drawn.find(
      (item) => item.text === "民事裁判中的证据推理研究",
    )!;
    expect(Number(/(\d+)px/.exec(titleEntry.font)?.[1])).toBeGreaterThanOrEqual(
      30,
    );
    // Without canvas image support an initial avatar is drawn instead.
    expect(texts).toContain("林");
  });

  it("uses a teaching palette, gradient and avatar image when supported", () => {
    const drawn: string[] = [];
    const stops: string[] = [];
    const drawImage = vi.fn();
    const ctx = {
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      textAlign: "left",
      measureText(text: string) {
        const size = Number(/(\d+)px/.exec(this.font)?.[1] ?? 14);
        return { width: Array.from(text).length * size };
      },
      fillText(text: string) {
        drawn.push(text);
      },
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      arc() {},
      closePath() {},
      fill() {},
      save() {},
      restore() {},
      clip() {},
      roundRect() {},
      drawImage,
      createLinearGradient() {
        return {
          addColorStop(offset: number, color: string) {
            stops.push(`${offset}:${color}`);
          },
        };
      },
    };
    drawShareCover(
      ctx,
      {
        title: "民法课堂练习",
        teaching: true,
        creator: "张老师",
        inviter: "李同学",
        inviterAvatar: "data:image/png;base64,AAAA",
        deadlineText: "",
      },
      { avatar: { width: 64, height: 64 } },
    );
    expect(drawn).toContain("教学任务");
    expect(drawn).toContain("李同学");
    expect(drawn).toContain("不限期");
    expect(stops).toContain("0:#145043");
    expect(stops).toContain("1:#2b6e5c");
    expect(drawImage).toHaveBeenCalledTimes(1);
  });

  it("falls back to the creator when no inviter name exists", () => {
    const texts: string[] = [];
    const ctx = {
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      textAlign: "left",
      measureText(text: string) {
        const size = Number(/(\d+)px/.exec(this.font)?.[1] ?? 14);
        return { width: Array.from(text).length * size };
      },
      fillText(text: string) {
        texts.push(text);
      },
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
    };
    drawShareCover(ctx, { title: "超长标题".repeat(20), creator: "王老师" });
    expect(texts).toContain("王老师");
    expect(texts).toContain("创建者");
    expect(texts.some((text) => text.endsWith("…"))).toBe(true);
  });

  it("falls back to the static cover when canvas is unavailable", async () => {
    await expect(buildShareCover({ title: "任务" })).resolves.toBe(
      SHARE_COVER_FALLBACK,
    );
  });
});

describe("miniprogram dynamic share cover async behavior", () => {
  const globals = globalThis as unknown as { wx?: unknown };
  const previous = globals.wx;
  afterEach(() => {
    globals.wx = previous;
  });

  function stubCanvas(result: "ok" | "fail" | "throw") {
    globals.wx = {
      createOffscreenCanvas: () => ({
        getContext: () => ({
          font: "",
          fillStyle: "",
          strokeStyle: "",
          lineWidth: 1,
          textAlign: "left",
          measureText: (text: string) => ({ width: text.length * 14 }),
          fillText: () => undefined,
          fillRect: () => undefined,
          beginPath: () => undefined,
          moveTo: () => undefined,
          lineTo: () => undefined,
          stroke: () => undefined,
        }),
      }),
      canvasToTempFilePath: (options: {
        success?: (value: { tempFilePath: string }) => void;
        fail?: () => void;
      }) => {
        if (result === "throw") throw new Error("canvas crashed");
        if (result === "fail") options.fail?.();
        else options.success?.({ tempFilePath: "wxfile://cover.png" });
      },
    };
  }

  it("resolves the generated temp file path when canvas is ready", async () => {
    stubCanvas("ok");
    await expect(
      buildShareCover({
        title: "长标题任务",
        teaching: true,
        inviter: "林老师",
        deadlineText: "2026/01/15 23:59",
      }),
    ).resolves.toBe("wxfile://cover.png");
  });

  it("falls back to the static cover on provider failure or synchronous throw", async () => {
    stubCanvas("fail");
    await expect(buildShareCover({ title: "任务" })).resolves.toBe(
      SHARE_COVER_FALLBACK,
    );
    stubCanvas("throw");
    await expect(buildShareCover({ title: "任务" })).resolves.toBe(
      SHARE_COVER_FALLBACK,
    );
  });

  it("never renders invitation credentials or student data into cover copy", () => {
    const text = JSON.stringify(
      shareCoverCopy({
        title: "任务",
        teaching: false,
        creator: "张老师",
        inviter: "林老师",
        deadlineText: "",
      }),
    );
    expect(text).not.toContain("invitationId");
    expect(text).not.toContain("activityId");
    expect(text).not.toContain("token");
    expect(text).not.toContain("成绩");
  });
});
