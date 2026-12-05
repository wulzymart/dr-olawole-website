import { MediaError } from "./errors";
import type { MediaType } from "./types";

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG_END = Buffer.from("ffd9", "hex");
const MP4_BRAND = /^(isom|iso[2-9]|mp4[12]|avc1|av01|dash|M4V |MSNV|cmfc|cmfs|hvc1|hev1)$/;

function isoMediaType(file: Buffer): MediaType | null {
  const size = file.readUInt32BE(0);
  if (size < 16 || size > file.length || size % 4 !== 0) return null;
  const brands = [file.toString("ascii", 8, 12)];
  for (let offset = 16; offset < size; offset += 4) {
    brands.push(file.toString("ascii", offset, offset + 4));
  }
  if (brands.includes("avif") || brands.includes("avis")) return "image/avif";
  if (brands.some((brand) => MP4_BRAND.test(brand))) return "video/mp4";
  return null;
}

// EBML integers encode their own width in the first set bit.
function ebmlSize(file: Buffer, offset: number, end: number) {
  const first = file[offset];
  if (!first || offset >= end) return null;
  const width = Math.clz32(first) - 23;
  if (width > 4 || offset + width > end) return null;
  let size = first & (0xff >>> width);
  for (let index = 1; index < width; index++) size = size * 256 + file[offset + index];
  return { size, next: offset + width };
}

function isWebm(file: Buffer): boolean {
  const header = ebmlSize(file, 4, file.length);
  if (!header) return false;
  const end = header.next + header.size;
  if (end > file.length || header.size > 4096) return false;
  // EBML header fields have two-byte IDs. DocType distinguishes WebM from Matroska.
  for (let offset = header.next; offset + 2 < end;) {
    const id = file.readUInt16BE(offset);
    const field = ebmlSize(file, offset + 2, end);
    if (!field || field.next + field.size > end) return false;
    if (id === 0x4282) return field.size === 4 && file.toString("ascii", field.next, field.next + 4) === "webm";
    offset = field.next + field.size;
  }
  return false;
}

export function detectMediaType(file: Buffer): MediaType | null {
  if (file.length >= 12 && file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff && file.includes(JPEG_END, 3)) {
    return "image/jpeg";
  }
  if (file.length >= 33 && file.subarray(0, 8).equals(PNG_SIGNATURE) && file.toString("ascii", 12, 16) === "IHDR") {
    return "image/png";
  }
  if (file.length >= 14 && /^GIF8[79]a$/.test(file.toString("ascii", 0, 6))) return "image/gif";
  if (file.length >= 20 && file.toString("ascii", 0, 4) === "RIFF" && file.toString("ascii", 8, 12) === "WEBP"
    && file.readUInt32LE(4) + 8 === file.length) return "image/webp";
  if (file.length >= 16 && file.toString("ascii", 4, 8) === "ftyp") return isoMediaType(file);
  if (file.length >= 5 && file.readUInt32BE(0) === 0x1a45dfa3 && isWebm(file)) return "video/webm";
  return null;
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
