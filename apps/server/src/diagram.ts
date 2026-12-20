import { PNG } from "pngjs";
import { z } from "zod";
import { valid, Failure } from "./db.ts";
import { versionId } from "./http.ts";

// Workbench renders the graph. Only flattened canvas pixels may enter the ZIP.
export const diagram = z.strictObject({
  documentId: z.string().min(1),
  versionId,
  png: z
    .base64()
    .min(1)
    .max(4 * 1024 * 1024),
});
const signature = Buffer.from("89504e470d0a1a0a", "hex");
export function pixels(encoded: string) {
  const bytes = Buffer.from(encoded, "base64");
  valid(
    bytes.length >= 45 &&
      bytes.subarray(0, 8).equals(signature) &&
      bytes.readUInt32BE(8) === 13 &&
      bytes.toString("latin1", 12, 16) === "IHDR" &&
      bytes[24] === 8 &&
      (bytes[25] === 2 || bytes[25] === 6) &&
      bytes[28] === 0,
    "Expected non-interlaced RGB or RGBA PNG",
  );
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20);
  valid(
    width > 0 && width <= 8192 && height > 0 && height <= 8192,
    "Invalid canvas size",
  );
  // Ensure the decoder cannot see a second header after the size check.
  let offset = 33;
  while (offset + 12 <= bytes.length) {
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const length = bytes.readUInt32BE(offset);
    valid(type !== "IHDR" && offset + 12 + length <= bytes.length);
    offset += length + 12;
    if (type === "IEND") {
      valid(!length && offset === bytes.length);
      return width * height;
    }
  }
  throw new Failure(400, "INVALID_REQUEST");
}

export function encodeDiagram(encoded: string) {
  try {
    const image = PNG.sync.read(Buffer.from(encoded, "base64"), {
      checkCRC: true,
    });
    return PNG.sync.write(image);
  } catch {
    throw new Failure(400, "INVALID_REQUEST", ["Invalid PNG"]);
  }
}
