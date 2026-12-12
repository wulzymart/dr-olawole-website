"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { videos } from "@/lib/db/schema";
import { videoInput } from "@/lib/videos";
import type { ActionResult } from "@/app/dashboard/actions";

export async function saveVideo(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const parsed = videoInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { id, ...data } = parsed.data;
  const row = {
    ...data,
    thumbnail_url: data.thumbnail_url || null,
    published_at: data.published_at || null,
  };
  try {
    if (id) {
      await getDb().update(videos).set({ ...row, updated_at: new Date().toISOString() }).where(eq(videos.id, id));
    } else {
      await getDb().insert(videos).values(row);
    }
  } catch {
    return { ok: false, error: "Could not save this video." };
  }
  revalidatePath("/", "layout");
  return { ok: true, message: id ? "Video updated" : "Video added", id };
}

export async function deleteVideo(id: string): Promise<ActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "That video could not be found." };
  try {
    await getDb().delete(videos).where(eq(videos.id, id));
  } catch {
    return { ok: false, error: "Could not delete this video." };
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Video deleted" };
}
