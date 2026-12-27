import { env } from "./env";
import { wxTransport } from "./transport";

export const candidate = "1.1.0";

export function releaseLabel(version: string, records: unknown) {
  if (!records || typeof records !== "object") return "";
  const value = (records as Record<string, unknown>)[version];
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?\+08:00$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    return "";
  return "上线时间 " + value.slice(0, 16).replace("T", " ") + "（北京时间）";
}

export function currentBuild() {
  try {
    const info = wx.getAccountInfoSync().miniProgram;
    if (info.envVersion === "release")
      return {
        label: "正式版 " + (info.version || candidate),
        version: info.version || candidate,
      };
    if (info.envVersion === "trial")
      return { label: "体验版 " + candidate, version: "" };
  } catch {
    /* Local preview has no release metadata. */
  }
  return { label: "开发版 " + candidate, version: "" };
}

export async function readRelease(version: string) {
  const result = await wxTransport({
    method: "GET",
    token: null,
    url: env.baseUrl.replace(/\/api$/, "") + "/miniprogram-releases.json",
  });
  return result.status === 200 ? releaseLabel(version, result.body) : "";
}
