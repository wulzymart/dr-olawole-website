import "server-only";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3ServiceException } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { and, desc, eq, ilike, isNotNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { media } from "@/lib/db/schema";
import { createObjectStorage } from "@/lib/storage/s3";
import { MediaError } from "./errors";
import { readUpload, validateMediaFile } from "./file";
import { isMediaType, MEDIA_TYPES, mediaSizeLimit, mediaSizeMessage, mediaUrl, type MediaItem, type MediaKind, type MediaPage } from "./types";

const idSchema = z.uuid();
export const uploadMetadata = z.object({
  name: z.string().trim().min(1).max(255).refine((value) => !value.includes("\0")),
  type: z.enum(MEDIA_TYPES),
  size: z.number().int().positive(),
  alt: z.string().trim().max(200).refine((value) => !value.includes("\0")).default(""),
}).superRefine(({ size, type }, context) => {
  if (size > mediaSizeLimit(type)) {
    context.addIssue({ code: "custom", path: ["size"], message: mediaSizeMessage(type) });
  }
});

type MediaRow = typeof media.$inferSelect;
type UploadMetadata = z.infer<typeof uploadMetadata>;
const PAGE_SIZE = 24;
const CACHE_CONTROL = "public, max-age=31536000, immutable";

let storage: ReturnType<typeof createObjectStorage> | undefined;
function objectStorage() {
  return storage ??= createObjectStorage();
}

function item(row: MediaRow): MediaItem {
  return {
    id: row.id,
    name: row.name,
    type: row.content_type,
    size: row.size,
    alt: row.alt,
    url: mediaUrl(row.id),
    createdAt: row.created_at,
  };
}

const completed = isNotNull(media.completed_at);
const kindFilter = (kind: MediaKind | undefined) => kind ? ilike(media.content_type, `${kind}/%`) : undefined;

export async function getEditorialMedia(id: string, kind?: MediaKind): Promise<MediaItem | null> {
  if (!idSchema.safeParse(id).success) return null;
  const [row] = await getDb().select().from(media).where(and(eq(media.id, id), completed, kindFilter(kind)));
  return row ? item(row) : null;
}

export async function listEditorialMedia(query: string, kind: MediaKind | undefined, page: number): Promise<MediaPage> {
  const escaped = query.replace(/[\\%_]/g, "\\$&");
  const search = `%${escaped}%`;
  const rows = await getDb().select().from(media).where(and(
    completed,
    kindFilter(kind),
    query ? or(ilike(media.name, search), ilike(media.alt, search)) : undefined,
  )).orderBy(desc(media.created_at), desc(media.id)).limit(PAGE_SIZE + 1).offset((page - 1) * PAGE_SIZE);
  return { items: rows.slice(0, PAGE_SIZE).map(item), nextPage: rows.length > PAGE_SIZE ? page + 1 : null };
}

export async function initiateUpload(owner: string, metadata: UploadMetadata): Promise<string> {
  const id = crypto.randomUUID();
  await getDb().insert(media).values({
    id,
    object_key: `editorial/${id}`,
    uploaded_by: owner,
    name: metadata.name,
    content_type: metadata.type,
    size: metadata.size,
    alt: metadata.alt,
  });
  return id;
}

function ownedUpload(id: string, owner: string) {
  if (!idSchema.safeParse(id).success) throw missingUpload();
  return and(eq(media.id, id), eq(media.uploaded_by, owner));
}

function missingUpload() {
  return new MediaError(404, "Upload not found.");
}

export async function receiveUpload(id: string, owner: string, request: Request): Promise<void> {
  const where = ownedUpload(id, owner);
  const db = getDb();
  const [pending] = await db.select().from(media).where(where);
  if (!pending) throw missingUpload();
  if (pending.completed_at) throw new MediaError(409, "This upload is already complete.");
  if (pending.size > mediaSizeLimit(pending.content_type)) throw new MediaError(413, mediaSizeMessage(pending.content_type));
  if (request.headers.get("content-type") !== pending.content_type) {
    throw new MediaError(422, "The upload type did not match the expected file.");
  }
  const file = await readUpload(request, pending.size);
  if (!await validateMediaFile(file, pending.content_type)) {
    throw new MediaError(422, "The contents do not match a supported image or video of that type.");
  }

  // Serialize object replacement and completion for this upload ID.
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(media).where(where).for("update");
    if (!row) throw missingUpload();
    if (row.completed_at) throw new MediaError(409, "This upload is already complete.");
    const { bucket, client } = objectStorage();
    const result = await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: row.object_key,
      Body: file,
      ContentLength: row.size,
      ContentType: row.content_type,
    }), { abortSignal: AbortSignal.timeout(60_000) });
    if (!result.ETag) throw new Error("Object store did not return the uploaded ETag.");
    await tx.update(media).set({ object_etag: result.ETag }).where(where);
  });
}

function isMissingObject(error: unknown): boolean {
  return error instanceof S3ServiceException && [404, 412].includes(error.$metadata.httpStatusCode ?? 0);
}

export async function completeUpload(id: string, owner: string): Promise<MediaItem> {
  const where = ownedUpload(id, owner);
  return getDb().transaction(async (tx) => {
    const [row] = await tx.select().from(media).where(where).for("update");
    if (!row) throw missingUpload();
    if (row.completed_at) return item(row);
    const incomplete = new MediaError(409, "The file is incomplete. Upload it again before saving.");
    if (!row.object_etag) throw incomplete;

    const { bucket, client } = objectStorage();
    try {
      const result = await client.send(new HeadObjectCommand({
        Bucket: bucket,
        Key: row.object_key,
        IfMatch: row.object_etag,
      }), { abortSignal: AbortSignal.timeout(15_000) });
      if (result.ETag !== row.object_etag || result.ContentLength !== row.size || result.ContentType !== row.content_type) {
        throw incomplete;
      }
    } catch (error) {
      if (isMissingObject(error)) throw incomplete;
      throw error;
    }

    await tx.update(media).set({ completed_at: sql`now()` }).where(where);
    return item(row);
  });
}

export async function signedEditorialMediaUrl(id: string, expiresIn?: number): Promise<string> {
  if (!idSchema.safeParse(id).success) throw new MediaError(404, "Media not found.");
  const [row] = await getDb().select().from(media).where(and(eq(media.id, id), completed));
  if (!row) throw new MediaError(404, "Media not found.");
  const { bucket, client } = objectStorage();
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: row.object_key,
    ResponseContentType: row.content_type,
  });
  return getSignedUrl(client, command, { expiresIn });
}

function byteRange(value: string, size: number) {
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!parts || (!parts[1] && !parts[2])) return null;
  const start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
  const end = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1;
  return start <= end ? { start, end } : null;
}

export async function deliverEditorialMedia(id: string, request: Request): Promise<Response> {
  if (!idSchema.safeParse(id).success) return new Response(null, { status: 404 });
  const [row] = await getDb().select().from(media).where(and(eq(media.id, id), completed));
  if (!row?.object_etag || row.object_key !== `editorial/${id}` || !isMediaType(row.content_type)) {
    return new Response(null, { status: 404 });
  }

  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Content-Type": row.content_type,
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "X-Content-Type-Options": "nosniff",
  });
  const rangeHeader = request.method === "GET" ? request.headers.get("range") : null;
  const range = rangeHeader ? byteRange(rangeHeader, row.size) : null;
  if (rangeHeader && !range) {
    headers.set("Content-Range", `bytes */${row.size}`);
    return new Response(null, { status: 416, headers });
  }
  const { bucket, client } = objectStorage();
  const input = { Bucket: bucket, Key: row.object_key, IfMatch: row.object_etag };

  try {
    if (request.method === "HEAD") {
      const result = await client.send(new HeadObjectCommand(input), { abortSignal: request.signal });
      if (result.ETag !== row.object_etag) return new Response(null, { status: 404 });
      headers.set("Content-Length", String(row.size));
      headers.set("Cache-Control", CACHE_CONTROL);
      return new Response(null, { headers });
    }

    const length = range ? range.end - range.start + 1 : row.size;
    const contentRange = range ? `bytes ${range.start}-${range.end}/${row.size}` : undefined;
    const result = await client.send(new GetObjectCommand({
      ...input,
      Range: range ? `bytes=${range.start}-${range.end}` : undefined,
    }), { abortSignal: request.signal });
    if (!result.Body) throw new Error("Object store returned no media body.");
    const body = result.Body.transformToWebStream();
    if (result.ETag !== row.object_etag || result.ContentLength !== length || result.ContentRange !== contentRange) {
      await body.cancel();
      return new Response(null, { status: 404 });
    }
    headers.set("Content-Length", String(length));
    headers.set("Cache-Control", CACHE_CONTROL);
    if (contentRange) headers.set("Content-Range", contentRange);
    return new Response(body, { headers, status: range ? 206 : 200 });
  } catch (error) {
    if (isMissingObject(error)) return new Response(null, { status: 404 });
    throw error;
  }
}
