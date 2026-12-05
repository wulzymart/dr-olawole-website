import { z } from "zod";
import { withMediaAdmin } from "@/lib/media/admin";
import { MediaError } from "@/lib/media/errors";
import { initiateUpload, listEditorialMedia, uploadMetadata } from "@/lib/media/storage";

const searchParams = z.object({
  q: z.string().trim().max(200).default(""),
  kind: z.enum(["image", "video"]).optional(),
  page: z.coerce.number().int().positive().max(10_000).default(1),
});

export async function GET(request: Request) {
  return withMediaAdmin(request, async () => {
    const parsed = searchParams.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) throw new MediaError(400, "Invalid media search.");
    const { q, kind, page } = parsed.data;
    return Response.json(await listEditorialMedia(q, kind, page));
  });
}

export async function POST(request: Request) {
  return withMediaAdmin(request, async (owner) => {
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
      throw new MediaError(415, "Expected media details as JSON.");
    }
    const parsed = uploadMetadata.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      const sizeError = parsed.error.issues.find((issue) => issue.code === "custom" && issue.path[0] === "size");
      if (sizeError) throw new MediaError(413, sizeError.message);
      throw new MediaError(400, "Choose a supported image or video and enter a description of 200 characters or fewer.");
    }
    return Response.json({ id: await initiateUpload(owner, parsed.data) }, { status: 201 });
  });
}
