import { checkTokenResult, wechatToken } from "./wechat-token.ts";
import { z } from "zod";

export const deviceCodePage = "pages/device-login/index";
const maxCodeBytes = 2 * 1024 * 1024;

function codeVersion() {
  const value = process.env.WECHAT_DEVICE_CODE_ENV?.trim();
  return value === "trial" || value === "develop" ? value : "release";
}

// The scene is shown in the computer QR code, so keep it short and opaque.
export async function createDeviceCode(scene: string): Promise<string | null> {
  if (!/^[0-9a-f]{32}$/.test(scene)) return null;
  const token = await wechatToken();
  if (!token) return null;
  const envVersion = codeVersion();
  try {
    const response = await fetch(
      "https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token=" +
        encodeURIComponent(token),
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(6000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scene,
          page: deviceCodePage,
          check_path: envVersion === "release",
          env_version: envVersion,
          width: 430,
          auto_color: false,
          is_hyaline: false,
        }),
      },
    );
    if (!response.ok) return null;
    const type = (response.headers.get("content-type") ?? "")
      .split(";")[0]!
      .trim()
      .toLowerCase();
    const body = Buffer.from(await response.arrayBuffer());
    if (type.includes("json") || type.includes("text") || body[0] === 0x7b) {
      const parsed = z
        .object({ errcode: z.number().int().optional() })
        .passthrough()
        .safeParse(JSON.parse(body.toString("utf8")));
      const code = parsed.success ? parsed.data.errcode : undefined;
      if (typeof code === "number") {
        checkTokenResult(token, code);
        if (code !== 0) {
          console.warn("WeChat mini program code failed, errcode", code);
          return null;
        }
      }
    }
    if (
      !type.startsWith("image/") ||
      body.length === 0 ||
      body.length > maxCodeBytes
    )
      return null;
    return `data:${type};base64,${body.toString("base64")}`;
  } catch {
    return null;
  }
}
