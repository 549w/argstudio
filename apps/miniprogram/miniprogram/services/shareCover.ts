export const SHARE_COVER_WIDTH = 500;
export const SHARE_COVER_HEIGHT = 400;
export const SHARE_COVER_FALLBACK = "/assets/share-cover.png";

export type ShareCoverInfo = {
  title?: string;
  teaching?: boolean;
  creator?: string;
  creatorAvatar?: string | null;
  inviter?: string;
  inviterAvatar?: string | null;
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

type GradientLike = {
  addColorStop(offset: number, color: string): void;
};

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
  arc?(x: number, y: number, radius: number, start: number, end: number): void;
  closePath?(): void;
  fill?(): void;
  save?(): void;
  restore?(): void;
  clip?(): void;
  roundRect?(
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number,
  ): void;
  drawImage?(
    image: unknown,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;
  createLinearGradient?(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): GradientLike;
};

const FONT_SANS =
  '"PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif';

const palettes = {
  research: {
    from: "#1d3357",
    to: "#2d4a77",
    accent: "#eec87c",
    accentInk: "#1c2f4c",
    glow: "rgba(120, 156, 210, 0.35)",
    glyph: "rgba(255, 255, 255, 0.1)",
  },
  teaching: {
    from: "#145043",
    to: "#2b6e5c",
    accent: "#f0cf8a",
    accentInk: "#143f36",
    glow: "rgba(96, 172, 150, 0.35)",
    glyph: "rgba(255, 255, 255, 0.1)",
  },
};

function hasPathFill(ctx: CoverContext) {
  return typeof ctx.fill === "function";
}

function fillRoundedRect(
  ctx: CoverContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  if (typeof ctx.roundRect === "function" && typeof ctx.fill === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    ctx.fill();
    return;
  }
  if (typeof ctx.arc === "function" && typeof ctx.fill === "function") {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.arc(x + width - r, y + r, r, -Math.PI / 2, 0);
    ctx.lineTo(x + width, y + height - r);
    ctx.arc(x + width - r, y + height - r, r, 0, Math.PI / 2);
    ctx.lineTo(x + r, y + height);
    ctx.arc(x + r, y + height - r, r, Math.PI / 2, Math.PI);
    ctx.lineTo(x, y + r);
    ctx.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    ctx.closePath?.();
    ctx.fill();
    return;
  }
  ctx.fillRect(x, y, width, height);
}

function fillCircle(ctx: CoverContext, cx: number, cy: number, r: number) {
  if (typeof ctx.arc === "function" && typeof ctx.fill === "function") {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.closePath?.();
    ctx.fill();
    return;
  }
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
}

function drawGlyph(
  ctx: CoverContext,
  x: number,
  y: number,
  size: number,
  color: string,
) {
  ctx.fillStyle = color;
  if (hasPathFill(ctx)) {
    const s = size / 66;
    ctx.beginPath();
    ctx.moveTo(x + 62 * s, y + 3 * s);
    ctx.lineTo(x + 4 * s, y + 48 * s);
    ctx.lineTo(x + 39 * s, y + 50 * s);
    ctx.lineTo(x + 62 * s, y + 76 * s);
    ctx.closePath?.();
    ctx.fill?.();
    fillCircle(ctx, x + 31 * s, y + 67 * s, 8.8 * s);
    return;
  }
  ctx.fillRect(x + 10, y + 4, size * 0.32, size * 0.72);
  ctx.fillRect(x + 10, y + size * 0.82, size * 0.32, size * 0.34);
}

function truncateText(
  ctx: CoverContext,
  text: string,
  maxWidth: number,
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let value = text;
  while (value && ctx.measureText(value + "…").width > maxWidth)
    value = Array.from(value).slice(0, -1).join("");
  return value + "…";
}

type CoverAssets = {
  avatar?: unknown;
};

export function drawShareCover(
  ctx: CoverContext,
  info: ShareCoverInfo,
  assets?: CoverAssets,
) {
  const W = SHARE_COVER_WIDTH;
  const H = SHARE_COVER_HEIGHT;
  const palette = info.teaching ? palettes.teaching : palettes.research;
  const copy = shareCoverCopy(info);
  const inviterName = info.inviter?.trim() || info.creator?.trim() || "";
  const caption = info.inviter?.trim()
    ? "邀请你加入"
    : info.creator?.trim()
      ? "创建者"
      : "任务邀请";

  // Background with a purposeful brand gradient when the canvas supports it.
  ctx.fillStyle = palette.to;
  ctx.fillRect(0, 0, W, H);
  if (typeof ctx.createLinearGradient === "function") {
    try {
      const gradient = ctx.createLinearGradient(0, 0, W, H);
      gradient.addColorStop(0, palette.from);
      gradient.addColorStop(1, palette.to);
      ctx.fillStyle = gradient as unknown as string;
      ctx.fillRect(0, 0, W, H);
    } catch {
      ctx.fillStyle = palette.to;
      ctx.fillRect(0, 0, W, H);
    }
  }
  ctx.fillStyle = palette.glow;
  fillCircle(ctx, W - 44, 46, 132);
  ctx.fillStyle = palette.glyph;
  drawGlyph(ctx, W - 168, 118, 230, palette.glyph);

  // Brand badge and product name.
  const badgeX = 34;
  const badgeY = 26;
  ctx.fillStyle = "#ffffff";
  fillRoundedRect(ctx, badgeX, badgeY, 44, 44, 12);
  drawGlyph(ctx, badgeX + 10, badgeY + 8, 24, palette.from);
  ctx.textAlign = "left";
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 30px ${FONT_SANS}`;
  ctx.fillText("ARG", badgeX + 56, badgeY + 25);
  const argWidth = ctx.measureText("ARG").width;
  ctx.fillStyle = "rgba(255,255,255,0.82)";
  ctx.font = `500 14px ${FONT_SANS}`;
  ctx.fillText("Argument Studio", badgeX + 56 + argWidth + 12, badgeY + 24);

  // Task type pill in the accent color for quick type recognition.
  ctx.font = `700 14px ${FONT_SANS}`;
  const typeWidth = ctx.measureText(copy.typeLabel).width + 26;
  const typeX = W - 34 - typeWidth;
  ctx.fillStyle = palette.accent;
  fillRoundedRect(ctx, typeX, 28, typeWidth, 30, 15);
  ctx.fillStyle = palette.accentInk;
  ctx.textAlign = "center";
  ctx.fillText(copy.typeLabel, typeX + typeWidth / 2, badgeY + 20);

  // Task title is the main visual focus.
  ctx.textAlign = "left";
  ctx.font = `700 33px ${FONT_SANS}`;
  const lines = wrapShareTitle(
    info.title,
    (text) => ctx.measureText(text).width,
    W - 68,
    3,
  );
  const lineHeight = 44;
  const titleTop = lines.length >= 3 ? 100 : 112;
  const firstBaseline = titleTop + 32;
  ctx.fillStyle = "#ffffff";
  lines.forEach((line, index) => {
    ctx.fillText(line, 34, firstBaseline + index * lineHeight);
  });

  // Deadline pill.
  ctx.font = `600 15px ${FONT_SANS}`;
  const deadlineLabel = copy.deadlineLine;
  const deadlineWidth = ctx.measureText(deadlineLabel).width + 40;
  const deadlineY = 268;
  ctx.fillStyle = "rgba(255,255,255,0.16)";
  fillRoundedRect(ctx, 34, deadlineY, deadlineWidth, 34, 17);
  ctx.fillStyle = palette.accent;
  fillCircle(ctx, 52, deadlineY + 17, 4);
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.fillText(deadlineLabel, 64, deadlineY + 22);

  // Inviter row with a clear avatar (image or initial fallback).
  const avatarX = 34;
  const avatarY = 324;
  const avatarSize = 50;
  const cx = avatarX + avatarSize / 2;
  const cy = avatarY + avatarSize / 2;
  let avatarDrawn = false;
  if (
    assets?.avatar &&
    typeof ctx.drawImage === "function" &&
    typeof ctx.arc === "function" &&
    typeof ctx.save === "function" &&
    typeof ctx.clip === "function" &&
    typeof ctx.restore === "function"
  ) {
    try {
      ctx.save?.();
      ctx.beginPath();
      ctx.arc(cx, cy, avatarSize / 2, 0, Math.PI * 2);
      ctx.clip?.();
      ctx.drawImage(assets.avatar, avatarX, avatarY, avatarSize, avatarSize);
      ctx.restore?.();
      avatarDrawn = true;
    } catch {
      avatarDrawn = false;
    }
  }
  if (!avatarDrawn) {
    ctx.fillStyle = "rgba(255,255,255,0.24)";
    fillCircle(ctx, cx, cy, avatarSize / 2);
    const initial = inviterName
      ? Array.from(inviterName)[0]!.toUpperCase()
      : "A";
    ctx.fillStyle = "#ffffff";
    ctx.font = `700 22px ${FONT_SANS}`;
    ctx.textAlign = "center";
    ctx.fillText(initial, cx, cy + 8);
  }
  ctx.textAlign = "left";
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 20px ${FONT_SANS}`;
  const displayName = truncateText(ctx, inviterName || "ARG 伙伴", 260);
  ctx.fillText(displayName, 98, 344);
  ctx.fillStyle = "rgba(255,255,255,0.8)";
  ctx.font = `500 13px ${FONT_SANS}`;
  ctx.fillText(truncateText(ctx, caption, 260), 98, 366);

  // A slim accent bar reinforces brand recognition at small chat sizes.
  ctx.fillStyle = palette.accent;
  fillRoundedRect(ctx, W - 34 - 46, 346, 46, 5, 2.5);
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  fillRoundedRect(ctx, W - 34 - 76, 358, 76, 4, 2);
}

type OffscreenCanvasLike = {
  getContext(type: "2d"): unknown;
  createImage?(): {
    src: string;
    onload: (() => void) | null;
    onerror: (() => void) | null;
  };
};

function loadAvatar(
  canvas: OffscreenCanvasLike,
  dataUrl: string | null | undefined,
): Promise<unknown> {
  if (!dataUrl || typeof canvas.createImage !== "function")
    return Promise.resolve(undefined);
  let source = dataUrl;
  try {
    if (dataUrl.startsWith("data:")) {
      const match =
        /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
      const api =
        typeof wx !== "undefined"
          ? (wx as unknown as {
              getFileSystemManager?: () => {
                writeFileSync(
                  path: string,
                  data: string,
                  encoding: string,
                ): void;
              };
              env?: { USER_DATA_PATH?: string };
            })
          : undefined;
      const base = api?.env?.USER_DATA_PATH;
      const fs = api?.getFileSystemManager?.();
      if (match && base && fs) {
        const ext = match[1] === "jpeg" ? "jpg" : match[1]!;
        source = `${base}/arg-share-avatar.${ext}`;
        try {
          fs.writeFileSync(source, match[2]!, "base64");
        } catch {
          // Fall through to the data URL when file writing is unavailable.
          source = dataUrl;
        }
      }
    }
  } catch {
    source = dataUrl;
  }
  return new Promise((resolve) => {
    try {
      const image = canvas.createImage!();
      let settled = false;
      const finish = (value: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(undefined), 1200);
      image.onload = () => finish(image);
      image.onerror = () => finish(undefined);
      image.src = source;
    } catch {
      resolve(undefined);
    }
  });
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
      }): OffscreenCanvasLike;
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
    const avatarUrl =
      info.inviter?.trim() && info.inviterAvatar
        ? info.inviterAvatar
        : info.creatorAvatar || info.inviterAvatar || null;
    const avatar = await loadAvatar(canvas, avatarUrl);
    drawShareCover(context as CoverContext, info, { avatar });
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
          canvas: canvas as unknown,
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
