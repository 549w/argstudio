export function graphImageBlob(data: string, format: "svg" | "png" | "jpg") {
  if (format === "svg" && !data.startsWith("data:"))
    return new Blob([data], { type: "image/svg+xml" });

  const match =
    /^data:(image\/(?:svg\+xml|png|jpeg))(;base64)?,([\s\S]*)$/.exec(data);
  if (!match) throw new Error("画布返回了无法识别的图像格式");
  const [, type, base64, payload] = match;
  const expected = {
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
  }[format];
  if (type !== expected) throw new Error("画布返回的图像格式与选择不一致");
  return new Blob(
    [
      base64
        ? Uint8Array.from(atob(payload!), (unit) => unit.charCodeAt(0))
        : decodeURIComponent(payload!),
    ],
    { type },
  );
}
