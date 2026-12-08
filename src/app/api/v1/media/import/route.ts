import { z } from "zod";
import { audit } from "@/lib/api/audit";
import { withApiKey } from "@/lib/api/auth";
import { ApiHttpError, apiJson, readJson } from "@/lib/api/http";
import { getBootstrapAdmin } from "@/lib/auth-bootstrap";
import { fetchImportCandidate } from "@/lib/media/import";
import { MediaError } from "@/lib/media/errors";
import { completeUpload, initiateUpload, receiveUpload } from "@/lib/media/storage";

export const dynamic = "force-dynamic";

const importInput = z.object({
  url: z.string().trim().min(1).max(2048),
  alt: z.string().trim().max(200).default(""),
});

/** Downloads a public image or video URL into the editorial media pipeline. */
export function POST(request: Request, _context: RouteContext<"/api/v1/media/import">): Promise<Response> {
  return withApiKey(request, "media:write", async (ctx) => {
    const input = await readJson(request, importInput);
    const candidate = await fetchImportCandidate(input.url);

    const admin = await getBootstrapAdmin();
    if (!admin) throw new ApiHttpError(503, "unavailable", "The administrator account is not configured.");

    try {
      const id = await initiateUpload(admin.userId, {
        name: candidate.name,
        type: candidate.type,
        size: candidate.file.length,
        alt: input.alt,
      });
      await receiveUpload(id, admin.userId, new Request("http://media.local/upload", {
        method: "PUT",
        headers: { "content-type": candidate.type },
        body: new Uint8Array(candidate.file),
      }));
      const item = await completeUpload(id, admin.userId);
      await audit({
        actor: `api:${ctx.prefix}`,
        action: "media.import",
        resource: "media",
        resourceId: id,
        detail: { type: candidate.type, size: candidate.file.length },
        ip: ctx.ip,
      });
      return apiJson({ id: item.id, url: item.url }, { status: 201 });
    } catch (error) {
      if (error instanceof MediaError) throw new ApiHttpError(error.status, "media_error", error.message);
      throw error;
    }
  });
}
