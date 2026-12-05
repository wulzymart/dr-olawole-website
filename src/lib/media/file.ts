import sharp from "sharp";
import { MediaError } from "./errors";
import type { MediaType } from "./types";
import { isValidVideo, isoBoxes } from "./video";

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex");
const JPEG_END = Buffer.from("ffd9", "hex");
const MAX_DECODED_PIXELS = 64_000_000;
const IMAGE_FORMAT = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "heif",
} as const;

function hasImageEnvelope(file: Buffer, type: keyof typeof IMAGE_FORMAT): boolean {
  switch (type) {
    case "image/jpeg":
      return file.length >= 12 && file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff
        && file.subarray(-2).equals(JPEG_END);
    case "image/png":
      return file.length >= 45 && file.subarray(0, 8).equals(PNG_SIGNATURE) && file.subarray(-12).equals(PNG_END);
    case "image/gif":
      return /^GIF8[79]a$/.test(file.toString("latin1", 0, 6)) && file.at(-1) === 0x3b;
    case "image/webp":
      return file.length >= 20 && file.toString("latin1", 0, 4) === "RIFF" && file.toString("latin1", 8, 12) === "WEBP"
        && file.readUInt32LE(4) + 8 === file.length;
    case "image/avif": {
      if (file.toString("latin1", 4, 8) !== "ftyp") return false;
      let avif = false;
      for (const box of isoBoxes(file)) {
        if (box.type !== "ftyp") continue;
        if (box.end - box.start < 8 || (box.end - box.start) % 4 !== 0) return false;
        for (let offset = box.start; offset < box.end; offset += 4) {
          if (offset === box.start + 4) continue;
          const brand = file.toString("latin1", offset, offset + 4);
          avif ||= brand === "avif" || brand === "avis";
        }
      }
      return avif;
    }
  }
}

export async function validateMediaFile(file: Buffer, type: MediaType): Promise<boolean> {
  try {
    if (type === "video/mp4" || type === "video/webm") return await isValidVideo(file, type);
    if (!hasImageEnvelope(file, type)) return false;

    const image = sharp(file, { animated: true, failOn: "warning", limitInputPixels: MAX_DECODED_PIXELS });
    const metadata = await image.metadata();
    if (metadata.format !== IMAGE_FORMAT[type] || (type === "image/avif" && metadata.compression !== "av1")) return false;
    if (metadata.width * (metadata.pageHeight ?? metadata.height) * (metadata.pages ?? 1) > MAX_DECODED_PIXELS) return false;
    // Force pixel decoding. Header or metadata reads alone accept truncated or corrupt image data.
    await image.stats();
    return true;
  } catch {
    return false;
  }
}

export async function readUpload(request: Request, size: number): Promise<Buffer> {
  const incomplete = () => new MediaError(422, "The upload size did not match the expected file. Please try again.");
  const length = request.headers.get("content-length");
  if (!request.body || (length !== null && length !== String(size))) throw incomplete();

  const reader = request.body.getReader();
  const file = Buffer.allocUnsafe(size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > size) {
        await reader.cancel();
        throw incomplete();
      }
      file.set(value, offset);
      offset += value.byteLength;
    }
  } catch {
    throw incomplete();
  } finally {
    reader.releaseLock();
  }
  if (offset !== size) throw incomplete();
  return file;
}
