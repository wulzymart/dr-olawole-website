"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { faqs, testimonials, videos } from "@/lib/db/schema";
import { faqInput } from "@/lib/faqs";
import { testimonialInput } from "@/lib/testimonials";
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

export async function saveFaq(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const parsed = faqInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { id, ...data } = parsed.data;
  const row = { ...data, category: data.category || null };
  try {
    if (id) {
      const updated = await getDb().update(faqs).set({ ...row, updated_at: new Date().toISOString() }).where(eq(faqs.id, id)).returning({ id: faqs.id });
      if (updated.length === 0) return { ok: false, error: "That FAQ could not be found." };
    } else {
      await getDb().insert(faqs).values(row);
    }
  } catch (error) {
    console.error("saveFaq failed", error);
    return { ok: false, error: "Could not save this FAQ." };
  }
  revalidatePath("/", "layout");
  return { ok: true, message: id ? "FAQ updated" : "FAQ added", id };
}

export async function deleteFaq(id: string): Promise<ActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "That FAQ could not be found." };
  try {
    const deleted = await getDb().delete(faqs).where(eq(faqs.id, id)).returning({ id: faqs.id });
    if (deleted.length === 0) return { ok: false, error: "That FAQ could not be found." };
  } catch (error) {
    console.error("deleteFaq failed", error);
    return { ok: false, error: "Could not delete this FAQ." };
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "FAQ deleted" };
}

export async function saveTestimonial(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const parsed = testimonialInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { id, ...data } = parsed.data;
  try {
    if (id) {
      const updated = await getDb().update(testimonials).set({ ...data, updated_at: new Date().toISOString() }).where(eq(testimonials.id, id)).returning({ id: testimonials.id });
      if (updated.length === 0) return { ok: false, error: "That testimonial could not be found." };
    } else {
      await getDb().insert(testimonials).values(data);
    }
  } catch (error) {
    console.error("saveTestimonial failed", error);
    return { ok: false, error: "Could not save this testimonial." };
  }
  revalidatePath("/", "layout");
  return { ok: true, message: id ? "Testimonial updated" : "Testimonial added", id };
}

export async function deleteTestimonial(id: string): Promise<ActionResult> {
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "That testimonial could not be found." };
  try {
    const deleted = await getDb().delete(testimonials).where(eq(testimonials.id, id)).returning({ id: testimonials.id });
    if (deleted.length === 0) return { ok: false, error: "That testimonial could not be found." };
  } catch (error) {
    console.error("deleteTestimonial failed", error);
    return { ok: false, error: "Could not delete this testimonial." };
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Testimonial deleted" };
}
