import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { ApiHttpError, apiJson, readJson } from "@/lib/api/http";
import { getBootstrapAdmin } from "@/lib/auth-bootstrap";
import { MediaError } from "@/lib/media/errors";
import { assertImportUrl, isPublicAddress } from "@/lib/media/import-url";
import { completeUpload, initiateUpload, receiveUpload } from "@/lib/media/storage";
import { isMediaType, mediaSizeLimit, type MediaType } from "@/lib/media/types";

export const dynamic = "force-dynamic";

const importInput = z.object({
  url: z.string().trim().min(1).max(2048),
  alt: z.string().trim().max(200).default(""),
});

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

/** Downloads a public image or video URL into the editorial media pipeline. */
export function POST(request: Request, _context: RouteContext<"/api/v1/media/import">): Promise<Response> {
  return withApiKey(request, "media:write", async (ctx) => {
    const input = await readJson(request, importInput);
    const url = assertImportUrl(input.url);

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

    const admin = await getBootstrapAdmin();
    if (!admin) throw new ApiHttpError(503, "unavailable", "The administrator account is not configured.");

    try {
      const id = await initiateUpload(admin.userId, {
        name: importName(finalUrl, type),
        type,
        size: file.length,
        alt: input.alt,
      });
      await receiveUpload(id, admin.userId, new Request("http://media.local/upload", {
        method: "PUT",
        headers: { "content-type": type },
        body: new Uint8Array(file),
      }));
      const item = await completeUpload(id, admin.userId);
      await audit({
        actor: `api:${ctx.prefix}`,
        action: "media.import",
        resource: "media",
        resourceId: id,
        detail: { type, size: file.length },
        ip: ctx.ip,
      });
      return apiJson({ id: item.id, url: item.url }, { status: 201 });
    } catch (error) {
      if (error instanceof MediaError) throw new ApiHttpError(error.status, "media_error", error.message);
      throw error;
    }
  });
}
