import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ApiHttpError } from "@/lib/api/http";
import { assertImportUrl, isPublicAddress } from "./import-url";
import { isMediaType, mediaSizeLimit, type MediaType } from "./types";

const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 30_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const EXTENSIONS: Record<MediaType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

/** A downloaded media file, ready for the editorial upload pipeline. */
export interface ImportCandidate {
  /** The URL the bytes actually came from, after redirects. */
  url: URL;
  name: string;
  type: MediaType;
  file: Buffer;
}

function invalidUrl(message = "Enter a public http(s) URL."): ApiHttpError {
  return new ApiHttpError(400, "invalid_request", message);
}

/** Re-checks a URL's host right before each request: every resolved address must be public. */
async function assertResolvesPublic(url: URL): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw invalidUrl();
    return;
  }

  let addresses: { address: string; family: number }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw invalidUrl("That URL could not be resolved.");
  }
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw invalidUrl("That URL is not allowed.");
  }
}

/** Fetches a URL without following redirects automatically, validating every hop. */
async function fetchGuarded(url: URL): Promise<{ response: Response; finalUrl: URL }> {
  let current = url;
  for (let redirects = 0; ; redirects += 1) {
    await assertResolvesPublic(current);

    let response: Response;
    try {
      response = await fetch(current, {
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw new ApiHttpError(502, "import_failed", "That URL could not be fetched.");
    }

    if (!REDIRECT_STATUSES.has(response.status)) return { response, finalUrl: current };
    await response.body?.cancel();
    if (redirects >= MAX_REDIRECTS) throw invalidUrl("That URL redirects too many times.");

    const location = response.headers.get("location");
    if (!location) throw invalidUrl("That URL redirected without a destination.");
    try {
      current = assertImportUrl(new URL(location, current).toString());
    } catch (error) {
      if (error instanceof ApiHttpError) throw error;
      throw invalidUrl();
    }
  }
}

/** Reads a response body, refusing anything past `limit` bytes even without a content-length. */
async function readCapped(response: Response, limit: number): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    throw new ApiHttpError(413, "payload_too_large", "The file is too large.");
  }
  if (!response.body) throw new ApiHttpError(502, "import_failed", "That URL returned no content.");

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new ApiHttpError(413, "payload_too_large", "The file is too large.");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ApiHttpError) throw error;
    throw new ApiHttpError(502, "import_failed", "That URL could not be fetched.");
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function importName(url: URL, type: MediaType): string {
  const segment = url.pathname.split("/").filter(Boolean).pop() ?? "";
  let name = segment;
  try {
    name = decodeURIComponent(segment);
  } catch {
    // Keep the raw path segment when it is not valid percent-encoding.
  }
  name = name.replace(/[\0-\x1f\x7f]/g, "").trim().slice(0, 255);
  return name || `imported.${EXTENSIONS[type]}`;
}

/**
 * Downloads a public image or video URL through the guarded importer: the URL
 * and every redirect hop are validated against the private-address rules, the
 * response must be a supported media type, and the body is capped at that
 * type's size limit.
 */
export async function fetchImportCandidate(value: string): Promise<ImportCandidate> {
  const url = assertImportUrl(value);
  const { response, finalUrl } = await fetchGuarded(url);
  if (!response.ok) {
    await response.body?.cancel();
    throw new ApiHttpError(502, "import_failed", "That URL could not be fetched.");
  }

  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!isMediaType(type)) {
    await response.body?.cancel();
    throw new ApiHttpError(415, "unsupported_media_type", "That URL is not a supported image or video.");
  }

  const file = await readCapped(response, mediaSizeLimit(type));
  if (!file.length) throw new ApiHttpError(422, "invalid_media", "That URL returned an empty file.");
  return { url: finalUrl, name: importName(finalUrl, type), type, file };
}
