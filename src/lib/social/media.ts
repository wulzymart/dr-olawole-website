import "server-only";
import { inArray } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { media } from "@/lib/db/schema";
import { signedEditorialMediaUrl } from "@/lib/media/storage";
import type { PublishMedia } from "./adapters/types";

type MediaRow = Pick<typeof media.$inferSelect, "id" | "content_type" | "alt" | "completed_at">;

export interface ResolveMediaOptions {
  publicOrigin?: string;
  sign?: (id: string) => Promise<string>;
}

export async function resolvePublishMedia(rows: MediaRow[], options: ResolveMediaOptions = {}): Promise<PublishMedia[]> {
  return Promise.all(rows.map(async (row) => {
    if (!row.completed_at) throw new Error(`Media ${row.id} is not ready.`);
    let url: string;
    if (options.publicOrigin) url = `${options.publicOrigin}/media/${row.id}`;
    else if (options.sign) url = await options.sign(row.id);
    else throw new Error("No public media origin or media signer is configured.");
    return { id: row.id, url, type: row.content_type, alt: row.alt };
  }));
}

export async function targetMedia(mediaIds: string[]): Promise<PublishMedia[]> {
  const rows = await getDb().select().from(media).where(inArray(media.id, mediaIds));
  return resolvePublishMedia(rows, {
    publicOrigin: process.env.MEDIA_PUBLIC_ORIGIN,
    sign: signedEditorialMediaUrl,
  });
}
