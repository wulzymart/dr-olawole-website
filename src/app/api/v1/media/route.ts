import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { apiError, apiJson } from "@/lib/api/http";
import { getBootstrapAdmin } from "@/lib/auth-bootstrap";
import { MediaError } from "@/lib/media/errors";
import { completeUpload, initiateUpload, listEditorialMedia, receiveUpload, uploadMetadata } from "@/lib/media/storage";
import { MAX_MEDIA_SIZE, mediaSizeMessage } from "@/lib/media/types";

export const dynamic = "force-dynamic";

/** Room for multipart boundaries, the filename and the `alt` field on top of the file itself. */
const MULTIPART_OVERHEAD = 1024 * 1024;
const MAX_UPLOAD_SIZE = MAX_MEDIA_SIZE + MULTIPART_OVERHEAD;

const listQuery = z.object({
  q: z.string().trim().max(200).default(""),
  kind: z.enum(["image", "video"]).optional(),
  page: z.coerce.number().int().positive().max(10_000).default(1),
});

function mediaError(error: MediaError): Response {
  return apiError(error.status, "media_error", error.message);
}

function missingAdmin(): Response {
  return apiError(503, "unavailable", "The administrator account is not configured.");
}

/** Lists completed editorial media, newest first, with optional search, kind and page. */
export function GET(request: Request, _context: RouteContext<"/api/v1/media">): Promise<Response> {
  return withApiKey(request, "media:read", async () => {
    const query = listQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) {
      return apiError(400, "invalid_request", "Check the media filters.", query.error.issues);
    }
    const { q, kind, page } = query.data;
    return apiJson(await listEditorialMedia(q, kind, page));
  });
}

/** Uploads one multipart file: `file` plus an optional `alt` description. */
export function POST(request: Request, _context: RouteContext<"/api/v1/media">): Promise<Response> {
  return withApiKey(request, "media:write", async (ctx) => {
    // Bound the multipart body before parsing it: formData() materializes the whole upload.
    const declaredLength = request.headers.get("content-length");
    if (declaredLength === null) {
      return apiError(411, "length_required", "Send the file with a Content-Length header.");
    }
    const contentLength = Number(declaredLength);
    if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
      return apiError(400, "invalid_request", "Check the Content-Length header.");
    }
    if (contentLength > MAX_UPLOAD_SIZE) {
      return apiError(413, "payload_too_large", mediaSizeMessage("video/mp4"));
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return apiError(400, "invalid_request", "Send the file as multipart form data.");
    }

    const file = form.get("file");
    if (!(file instanceof File)) {
      return apiError(400, "invalid_request", "Attach the file as \"file\".");
    }
    const alt = form.get("alt");
    const parsed = uploadMetadata.safeParse({
      name: file.name,
      type: file.type,
      size: file.size,
      alt: typeof alt === "string" ? alt : "",
    });
    if (!parsed.success) {
      const sizeIssue = parsed.error.issues.find((issue) => issue.code === "custom" && issue.path[0] === "size");
      if (sizeIssue) return apiError(413, "payload_too_large", sizeIssue.message);
      return apiError(400, "invalid_request", "Choose a supported image or video and enter a description of 200 characters or fewer.");
    }

    const admin = await getBootstrapAdmin();
    if (!admin) return missingAdmin();

    try {
      const id = await initiateUpload(admin.userId, parsed.data);
      await receiveUpload(id, admin.userId, new Request(request.url, {
        method: "PUT",
        headers: { "content-type": file.type },
        body: file,
      }));
      const item = await completeUpload(id, admin.userId);
      await audit({
        actor: `api:${ctx.prefix}`,
        action: "media.upload",
        resource: "media",
        resourceId: id,
        detail: { type: file.type, size: file.size },
        ip: ctx.ip,
      });
      return apiJson({ id: item.id, url: item.url }, { status: 201 });
    } catch (error) {
      if (error instanceof MediaError) return mediaError(error);
      throw error;
    }
  });
}
