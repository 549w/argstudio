export const SHARE_COVER_WIDTH = 500;
export const SHARE_COVER_HEIGHT = 400;
export const SHARE_COVER_FALLBACK = "/assets/share-cover.png";

export type ShareCoverInfo = {
  title?: string;
  teaching?: boolean;
  creator?: string;
  inviter?: string;
  deadlineText?: string;
};

export type ShareCoverCopy = {
  typeLabel: string;
  personLine: string;
  deadlineLine: string;
};

export function shareCoverCopy(info: ShareCoverInfo): ShareCoverCopy {
  const inviter = info.inviter?.trim();
  const creator = info.creator?.trim();
  const personLine = inviter
    ? `邀请人 ${inviter}`
    : creator
      ? `创建者 ${creator}`
      : "ARG 任务邀请";
  const deadline = info.deadlineText?.trim();
  return {
    typeLabel: info.teaching ? "教学任务" : "科研任务",
    personLine,
    deadlineLine: deadline ? `截止 ${deadline}` : "不限期",
  };
}

export function wrapShareTitle(
  title: string | undefined,
  measure: (text: string) => number,
  maxWidth: number,
  maxLines = 3,
): string[] {
  const source = (title ?? "").replace(/\s+/g, " ").trim() || "ARG 任务";
  const lines: string[] = [];
  let current = "";
  let truncated = false;
  for (const char of Array.from(source)) {
    const next = current + char;
    if (current && measure(next) > maxWidth) {
      lines.push(current);
      current = char;
      if (lines.length === maxLines) {
        truncated = true;
        break;
      }
    } else {
      current = next;
    }
  }
  if (!truncated && current && lines.length < maxLines) lines.push(current);
  if (!lines.length) lines.push(source);
  if (
    truncated ||
    (current && lines.length === maxLines && !lines.includes(current))
  ) {
    let last = lines[maxLines - 1] ?? "";
    while (last && measure(last + "…") > maxWidth)
      last = Array.from(last).slice(0, -1).join("");
    lines[maxLines - 1] = last + "…";
  }
  return lines.slice(0, maxLines);
}

type CoverContext = {
  font: string;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  textAlign: string;
  measureText(text: string): { width: number };
  fillText(text: string, x: number, y: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
};

const FONT_SANS =
  '"PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif';

export function drawShareCover(ctx: CoverContext, info: ShareCoverInfo) {
  const W = SHARE_COVER_WIDTH;
  const H = SHARE_COVER_HEIGHT;
  const left = 34;
  const right = W - 34;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);

  // Brand mark and restrained type badge, no gradients.
  ctx.textAlign = "left";
  ctx.fillStyle = "#181818";
  ctx.font = `700 30px ${FONT_SANS}`;
  ctx.fillText("ARG", left, 48);
  const brandWidth = ctx.measureText("ARG").width;
  ctx.fillStyle = "#71717a";
  ctx.font = `400 13px ${FONT_SANS}`;
  ctx.fillText("Argument Studio", left + brandWidth + 12, 46);

  const copy = shareCoverCopy(info);
  ctx.font = `500 13px ${FONT_SANS}`;
  const badgeWidth = ctx.measureText(copy.typeLabel).width + 20;
  const badgeX = right - badgeWidth;
  ctx.fillStyle = "#f1f1f1";
  ctx.fillRect(badgeX, 28, badgeWidth, 26);
  ctx.fillStyle = "#3f3f46";
  ctx.textAlign = "center";
  ctx.fillText(copy.typeLabel, badgeX + badgeWidth / 2, 46);

  ctx.textAlign = "left";
  ctx.strokeStyle = "#e4e4e7";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(left, 68);
  ctx.lineTo(right, 68);
  ctx.stroke();

  // Task title wrapped within the fixed share cover area.
  ctx.font = `600 28px ${FONT_SANS}`;
  const lines = wrapShareTitle(
    info.title,
    (text) => ctx.measureText(text).width,
    right - left,
    3,
  );
  const lineHeight = 40;
  const blockHeight = lines.length * lineHeight;
  const firstBaseline = 88 + (192 - blockHeight) / 2 + 28;
  ctx.fillStyle = "#181818";
  lines.forEach((line, index) => {
    ctx.fillText(line, left, firstBaseline + index * lineHeight);
  });

  ctx.strokeStyle = "#efeff1";
  ctx.beginPath();
  ctx.moveTo(left, 300);
  ctx.lineTo(right, 300);
  ctx.stroke();

  ctx.fillStyle = "#52525b";
  ctx.font = `400 15px ${FONT_SANS}`;
  ctx.fillText(copy.personLine, left, 328);
  ctx.fillText(copy.deadlineLine, left, 354);
}

export async function buildShareCover(info: ShareCoverInfo): Promise<string> {
  try {
    if (
      typeof wx === "undefined" ||
      typeof wx.createOffscreenCanvas !== "function" ||
      typeof wx.canvasToTempFilePath !== "function"
    )
      return SHARE_COVER_FALLBACK;
    const api = wx as unknown as {
      createOffscreenCanvas(options: {
        type: "2d";
        width: number;
        height: number;
      }): { getContext(type: "2d"): unknown };
      canvasToTempFilePath(options: {
        canvas: unknown;
        fileType?: string;
        width?: number;
        height?: number;
        destWidth?: number;
        destHeight?: number;
        success?: (result: { tempFilePath?: string }) => void;
        fail?: (error: unknown) => void;
      }): void;
    };
    const canvas = api.createOffscreenCanvas({
      type: "2d",
      width: SHARE_COVER_WIDTH,
      height: SHARE_COVER_HEIGHT,
    });
    const context = canvas.getContext("2d");
    if (!context) return SHARE_COVER_FALLBACK;
    drawShareCover(context as CoverContext, info);
    return await new Promise<string>((resolve) => {
      let settled = false;
      const finish = (path: string) => {
        if (settled) return;
        settled = true;
        resolve(path || SHARE_COVER_FALLBACK);
      };
      const timer = setTimeout(() => finish(SHARE_COVER_FALLBACK), 3000);
      try {
        api.canvasToTempFilePath({
          canvas,
          fileType: "png",
          width: SHARE_COVER_WIDTH,
          height: SHARE_COVER_HEIGHT,
          destWidth: SHARE_COVER_WIDTH,
          destHeight: SHARE_COVER_HEIGHT,
          success: (result) => {
            clearTimeout(timer);
            finish(result.tempFilePath || SHARE_COVER_FALLBACK);
          },
          fail: () => {
            clearTimeout(timer);
            finish(SHARE_COVER_FALLBACK);
          },
        });
      } catch {
        clearTimeout(timer);
        finish(SHARE_COVER_FALLBACK);
      }
    });
  } catch {
    return SHARE_COVER_FALLBACK;
  }
}
