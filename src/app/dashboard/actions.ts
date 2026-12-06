"use server";

import { revalidatePath } from "next/cache";
import { DateTime } from "luxon";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { postgresCode } from "@/lib/db/errors";
import {
  availabilityExceptions,
  availabilityRules,
  bookings,
  posts,
  privateSettings,
  scheduleBlockDays,
  scheduleBlocks,
  scheduleBlockWindows,
  services,
  siteSettings,
} from "@/lib/db/schema";
import { setSecret, SECRET_KEYS, type SecretKey } from "@/lib/secrets";
import { afterConfirmed, cancelBooking, executeRefund, loadSettings, rescheduleBooking as moveBooking } from "@/lib/booking/core";
import { cancellationMessage, rescheduleMessage } from "@/lib/notify/templates";
import { notifyPatient } from "@/lib/notify/send";
import { REMINDER_OFFSETS } from "@/lib/notify/reminders";
import { majorToMinor } from "@/lib/money";
import { readingMinutes, slugify } from "@/lib/utils";
import { sanitizeRich, toPlainText } from "@/lib/sanitize";
import { readArticleDocument, renderArticleDocument } from "@/lib/article-content";
import { isArticleImageUrl } from "@/lib/article-urls";
import { getEditorialMedia } from "@/lib/media/storage";
import { isGridHHMM, validateWindows } from "@/lib/booking/grid";
import { blocksOverlap, validateBlockDays, validateBlockRange } from "@/lib/booking/schedule-blocks";

export type ActionResult = { ok: true; message?: string; id?: string; slug?: string } | { ok: false; error: string };

const ok = (message?: string, extra: { id?: string; slug?: string } = {}): ActionResult => ({ ok: true, message, ...extra });
const fail = (error: string): ActionResult => ({ ok: false, error });
const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "Check the form and try again.";

function refreshPublic() {
  revalidatePath("/", "layout");
}

/* ------------------------------------------------------------------ */
/* Profile                                                             */
/* ------------------------------------------------------------------ */
const titled = z.array(z.object({ title: z.string().trim().max(120), detail: z.string().trim().max(400) })).max(20);

const profileSchema = z.object({
  doctor_name: z.string().trim().min(2, "Enter your full name").max(120),
  short_name: z.string().trim().min(2, "Enter a short name").max(60),
  post_nominals: z.string().trim().max(60),
  specialty: z.string().trim().min(2, "Enter your specialty line").max(140),
  headline: z.string().trim().min(2).max(140),
  tagline: z.string().trim().max(300),
  short_bio: z.string().trim().max(900),
  about_html: z.string().max(60_000),
  credentials: titled,
  experience: z
    .array(
      z.object({
        role: z.string().trim().max(140),
        place: z.string().trim().max(200),
        period: z.string().trim().max(80),
        summary: z.string().trim().max(700),
      }),
    )
    .max(20),
  education: z
    .array(z.object({ title: z.string().trim().max(160), place: z.string().trim().max(200), year: z.string().trim().max(20) }))
    .max(20),
  interests: titled,
  approach: titled,
  engagements: z.array(z.string().trim().max(200)).max(20),
  mdcn_number: z.string().trim().max(40).nullable(),
  photo_url: z.string().trim().max(500).nullable(),
  contact_email: z.email("Enter a valid contact email").or(z.literal("")).nullable(),
  phone: z.string().trim().max(30).nullable(),
  whatsapp_number: z.string().trim().max(30).nullable(),
  location: z.string().trim().max(120).nullable(),
  socials: z.record(z.string(), z.string().trim().max(300)),
  seo_description: z.string().trim().max(300).nullable(),
  timezone: z.string().trim().min(3).max(64),
});
export type ProfileInput = z.infer<typeof profileSchema>;

export async function saveProfile(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = profileSchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  if (!DateTime.local().setZone(p.data.timezone).isValid) return fail("That time zone is not recognised. Use a name like Africa/Lagos.");

  const clean = {
    ...p.data,
    about_html: sanitizeRich(p.data.about_html),
    contact_email: p.data.contact_email || null,
    mdcn_number: p.data.mdcn_number || null,
    photo_url: p.data.photo_url || null,
    seo_description: p.data.seo_description || null,
    socials: Object.fromEntries(Object.entries(p.data.socials).filter(([, v]) => v)),
    credentials: p.data.credentials.filter((c) => c.title),
    experience: p.data.experience.filter((c) => c.role),
    education: p.data.education.filter((c) => c.title),
    interests: p.data.interests.filter((c) => c.title),
    approach: p.data.approach.filter((c) => c.title),
    engagements: p.data.engagements.filter(Boolean),
  };
  try {
    await getDb().update(siteSettings).set(clean).where(eq(siteSettings.id, 1));
  } catch {
    return fail("Could not save your profile. Please try again.");
  }
  refreshPublic();
  return ok("Profile saved");
}

/* ------------------------------------------------------------------ */
/* Booking rules, payments, notifications                              */
/* ------------------------------------------------------------------ */
const rulesSchema = z.object({
  buffer_minutes: z.number().int().min(0).max(120),
  min_notice_hours: z.number().int().min(0).max(720),
  max_advance_days: z.number().int().min(1).max(365),
  hold_minutes: z.number().int().min(5).max(240),
  default_meet_url: z.url("Enter a full link starting with https://").or(z.literal("")).nullable(),
  phone_instructions: z.string().trim().max(500).nullable(),
});

export async function saveBookingRules(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = rulesSchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  try {
    await getDb().update(privateSettings)
      .set({ ...p.data, default_meet_url: p.data.default_meet_url || null, phone_instructions: p.data.phone_instructions || null })
      .where(eq(privateSettings.id, 1));
  } catch {
    return fail("Could not save the booking rules.");
  }
  return ok("Booking rules saved");
}

const paymentsSchema = z.object({
  payments: z.object({
    paystack: z.boolean(),
    flutterwave: z.boolean(),
    display_mode: z.enum(["both", "paystack_only", "flutterwave_only"]),
  }),
  bank_details: z.object({
    bank_name: z.string().trim().max(120).optional(),
    account_name: z.string().trim().max(120).optional(),
    account_number: z.string().trim().max(30).optional(),
    note: z.string().trim().max(300).optional(),
  }),
});

export async function savePayments(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = paymentsSchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  // Paid bookings are gateway-only: the update replaces the whole payments
  // JSON, so a legacy bank_transfer key stored from before is deleted
  // rather than carried forward. The object is built key-by-key so the
  // stale key can never be persisted, even if an old client still sends it.
  const payments = {
    paystack: p.data.payments.paystack,
    flutterwave: p.data.payments.flutterwave,
    display_mode: p.data.payments.display_mode,
  };
  try {
    await getDb().update(privateSettings).set({ ...p.data, payments }).where(eq(privateSettings.id, 1));
  } catch {
    return fail("Could not save the payment settings.");
  }
  return ok("Payment settings saved");
}

const notifySchema = z.object({
  email: z.boolean(),
  whatsapp: z.boolean(),
});

export async function saveNotifications(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = notifySchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  // Fixed reminder set: 24h, 1h, 2min. Custom hours are not accepted; the
  // cron follows REMINDER_OFFSETS, so the stored value matches it.
  const notify = { email: p.data.email, whatsapp: p.data.whatsapp, reminder_hours: [...REMINDER_OFFSETS] };
  try {
    await getDb().update(privateSettings).set({ notify }).where(eq(privateSettings.id, 1));
  } catch {
    return fail("Could not save the reminder settings.");
  }
  return ok("Reminder settings saved");
}

/** API keys. Each value is encrypted before it is written; an empty value removes the key. */
export async function saveSecrets(values: Partial<Record<SecretKey, string>>): Promise<ActionResult> {
  await requireAdmin();
  const entries = Object.entries(values).filter(([k, v]) => k in SECRET_KEYS && typeof v === "string") as [SecretKey, string][];
  if (entries.length === 0) return ok("Nothing to change");
  try {
    await getDb().transaction(async (tx) => {
      for (const [key, value] of entries) await setSecret(key, value, tx);
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (/SETTINGS_ENCRYPTION_KEY/.test(msg)) {
      return fail("The encryption key is missing on the server. Add SETTINGS_ENCRYPTION_KEY to the environment, then try again.");
    }
    return fail("Could not save the keys. Please try again.");
  }
  return ok("Keys saved securely");
}

export async function removeSecret(key: SecretKey): Promise<ActionResult> {
  await requireAdmin();
  if (!(key in SECRET_KEYS)) return fail("Unknown key.");
  try {
    await setSecret(key, "");
    return ok("Key removed");
  } catch {
    return fail("Could not remove the key.");
  }
}

/* ------------------------------------------------------------------ */
/* Google Calendar                                                     */
/* ------------------------------------------------------------------ */

/** Connection status for the Google Calendar card (no secret material). */
export async function getGoogleStatusAction(): Promise<{ connected: boolean; email: string | null; calendarId: string | null }> {
  await requireAdmin();
  const { getGoogleStatus } = await import("@/lib/google/calendar");
  return getGoogleStatus();
}

/** Disconnects Google: secrets deleted, calendar unlinked, old events kept. */
export async function disconnectGoogleAction(): Promise<ActionResult> {
  await requireAdmin();
  const { disconnectGoogle } = await import("@/lib/google/calendar");
  await disconnectGoogle();
  revalidatePath("/dashboard/settings");
  return ok("Google disconnected. Old events and links stay as they are.");
}

/* ------------------------------------------------------------------ */
/* Consultation types                                                  */
/* ------------------------------------------------------------------ */
const serviceSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(2, "Give the consultation a name").max(80),
  summary: z.string().trim().max(160),
  description: z.string().trim().max(1200),
  duration_minutes: z.number().int().min(15, "Minimum 15 minutes").max(480).refine((n) => n % 15 === 0, "Consultation length must be in 15-minute steps."),
  price_ngn: z.string().trim().min(1, "Enter a price in naira (0 for free)"),
  price_usd: z.string().trim().min(1, "Enter a price in dollars"),
  modes: z.array(z.enum(["meet", "phone", "whatsapp"])).min(1, "Choose at least one way to meet"),
  is_active: z.boolean(),
  sort_order: z.number().int().min(0).max(999),
});

export async function saveService(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = serviceSchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  const d = p.data;
  if (d.price_usd.trim() === "") return fail("Enter a price in dollars");
  // majorToMinor strips everything but digits, so a minus sign would be
  // silently dropped ("-5" → 500): reject negatives on the raw input.
  if (d.price_ngn.trim().startsWith("-") || d.price_usd.trim().startsWith("-")) {
    return fail("Prices cannot be negative (0 for free).");
  }
  const ngn = majorToMinor(d.price_ngn);
  const usd = majorToMinor(d.price_usd);
  const row = {
    name: d.name,
    summary: d.summary,
    description: d.description,
    duration_minutes: d.duration_minutes,
    price_ngn_kobo: ngn,
    price_usd_cents: usd,
    modes: d.modes,
    is_active: d.is_active,
    sort_order: d.sort_order,
  };

  if (d.id) {
    try {
      await getDb().update(services).set(row).where(eq(services.id, d.id));
    } catch {
      return fail("Could not save this consultation type.");
    }
    refreshPublic();
    return ok("Saved", { id: d.id });
  }

  const base = slugify(d.name) || "consultation";
  for (let i = 0; i < 5; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`;
    try {
      const [created] = await getDb().insert(services).values({ ...row, slug }).returning({ id: services.id });
      refreshPublic();
      return ok("Consultation type added", { id: created.id });
    } catch (error) {
      if (postgresCode(error) !== "23505") return fail("Could not add this consultation type.");
    }
  }
  return fail("Could not create a unique name. Try a different one.");
}

export async function deleteService(id: string): Promise<ActionResult> {
  await requireAdmin();
  // Past bookings keep their own copy of the name, price and length, so deleting is safe.
  try {
    await getDb().delete(services).where(eq(services.id, id));
  } catch {
    return fail("Could not delete this consultation type.");
  }
  refreshPublic();
  return ok("Deleted");
}

/* ------------------------------------------------------------------ */
/* Availability                                                        */
/* ------------------------------------------------------------------ */
const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
const weeklySchema = z
  .array(
    z.object({
      weekday: z.number().int().min(1).max(7),
      start_time: z.string().regex(hhmm, "Use 24 hour times like 09:00"),
      end_time: z.string().regex(hhmm, "Use 24 hour times like 17:00"),
    }),
  )
  .max(60);

export async function saveWeeklyHours(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = weeklySchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  for (const r of p.data) {
    if (!isGridHHMM(r.start_time) || !isGridHHMM(r.end_time)) return fail("Use quarter-hour times like 16:45.");
    if (r.end_time <= r.start_time) return fail("Each period must end after it starts.");
  }
  // Overlapping periods on one day would double-list slots.
  for (const day of [1, 2, 3, 4, 5, 6, 7]) {
    const list = p.data.filter((r) => r.weekday === day).sort((a, b) => a.start_time.localeCompare(b.start_time));
    for (let i = 1; i < list.length; i++) if (list[i].start_time < list[i - 1].end_time) return fail("Periods on the same day cannot overlap.");
  }
  try {
    await getDb().transaction(async (tx) => {
      // Serialize complete replacements even when the current template is empty.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('weekly availability rules', 0))`);
      await tx.delete(availabilityRules);
      if (p.data.length) await tx.insert(availabilityRules).values(p.data);
    });
  } catch {
    return fail("Could not update your hours.");
  }
  return ok("Weekly hours saved");
}

const exceptionSchema = z
  .object({
    on_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
    is_closed: z.boolean(),
    start_time: z.string().regex(hhmm).nullable(),
    end_time: z.string().regex(hhmm).nullable(),
    note: z.string().trim().max(160).nullable(),
  })
  .refine((v) => v.is_closed || (v.start_time && v.end_time && v.end_time > v.start_time), {
    message: "Set start and end times, with the end after the start.",
  });

export async function addException(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = exceptionSchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  const d = p.data;
  if (!d.is_closed && (!isGridHHMM(d.start_time!) || !isGridHHMM(d.end_time!))) {
    return fail("Use quarter-hour times like 16:45.");
  }
  try {
    await getDb().insert(availabilityExceptions).values({
      on_date: d.on_date,
      is_closed: d.is_closed,
      start_time: d.is_closed ? null : d.start_time,
      end_time: d.is_closed ? null : d.end_time,
      note: d.note || null,
    });
  } catch {
    return fail("Could not add that date.");
  }
  return ok(d.is_closed ? "Day marked as time off" : "Special hours added");
}

export async function deleteException(id: string): Promise<ActionResult> {
  await requireAdmin();
  try {
    await getDb().delete(availabilityExceptions).where(eq(availabilityExceptions.id, id));
  } catch {
    return fail("Could not remove that date.");
  }
  return ok("Removed");
}

/** Sets a date's hours: one row per window, or a single closed row. Date-only, never touches the weekly template. */
const dateHoursSchema = z.object({
  on_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  is_closed: z.boolean(),
  windows: z
    .array(z.object({ start_time: z.string().regex(hhmm), end_time: z.string().regex(hhmm) }))
    .max(8),
  note: z.string().trim().max(160).nullable().optional(),
});

export async function saveDateHours(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = dateHoursSchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  const d = p.data;
  const { site } = await loadSettings();
  if (d.on_date < DateTime.now().setZone(site.timezone).toFormat("yyyy-MM-dd")) {
    return fail("That date has passed.");
  }
  if (!d.is_closed && d.windows.length === 0) return fail("Add at least one time window, or mark the day as closed.");
  const gridErr = d.is_closed ? null : validateWindows(d.windows);
  if (gridErr) return fail(gridErr);
  try {
    await getDb().execute(sql`
      select public.set_date_hours(${d.on_date}::date, ${d.is_closed}::boolean,
        ${JSON.stringify(d.windows)}::jsonb, ${d.note || null}::text)
    `);
  } catch {
    return fail("Could not update that date.");
  }
  return ok(d.is_closed ? "Day marked as time off" : "Hours saved for that date");
}

/* ------------------------------------------------------------------ */
/* Articles                                                            */
/* ------------------------------------------------------------------ */
const articleImageInput = z.string().trim().max(600)
  .refine((value) => !value || isArticleImageUrl(value), "Enter an HTTPS image link or choose an image from the library.")
  .nullish();

const postSchema = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(3, "Give the article a title").max(160),
  slug: z.string().trim().max(90).optional(),
  excerpt: z.string().trim().max(300),
  cover_url: articleImageInput,
  cover_media_id: z.uuid().nullish(),
  cover_alt: z.string().trim().max(200).nullable(),
  content_html: z.string().max(400_000).default(""),
  content_json: z.unknown(),
  category: z.string().trim().max(60).nullable(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12),
  seo_title: z.string().trim().max(120).nullable(),
  seo_description: z.string().trim().max(300).nullable(),
  og_title: z.string().trim().max(120).nullish(),
  og_description: z.string().trim().max(300).nullish(),
  og_image_url: articleImageInput,
  status: z.enum(["draft", "published"]),
});

export async function savePost(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = postSchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  const d = p.data;
  let document: ReturnType<typeof readArticleDocument>;
  let html: string;
  try {
    document = readArticleDocument(d.content_json);
    html = sanitizeRich(document ? renderArticleDocument(document) : d.content_html);
  } catch {
    return fail("Check the article body for an unsupported image, link or video.");
  }
  if (html.length > 400_000) return fail("The article body is too long.");

  const hasMedia = /<(?:img|iframe|video|source)\b[^>]*\bsrc="[^"]+"/.test(html);
  if (d.status === "published" && !hasMedia && !toPlainText(html).replace(/&nbsp;/gi, "").trim()) {
    return fail("Write something before publishing.");
  }

  const mediaId = (url: string | null | undefined) => {
    if (!url?.startsWith("/")) return undefined;
    return new URL(url, "https://local.invalid").pathname.match(/^\/media\/([^/]+)\/?$/)?.[1];
  };
  let coverItem;
  let socialItem;
  try {
    const coverId = d.cover_media_id ?? mediaId(d.cover_url);
    const socialId = mediaId(d.og_image_url);
    if (coverId) {
      coverItem = await getEditorialMedia(coverId, "image");
      if (!coverItem) return fail("Choose a completed cover image from the media library.");
    }
    if (socialId) {
      socialItem = coverItem?.id === socialId ? coverItem : await getEditorialMedia(socialId, "image");
      if (!socialItem) return fail("Choose a completed image for social sharing.");
    }
  } catch {
    return fail("Could not check the article images.");
  }

  const row = {
    title: d.title,
    excerpt: d.excerpt,
    cover_url: coverItem?.url ?? (d.cover_url || null),
    cover_media_id: coverItem?.id ?? null,
    cover_alt: d.cover_alt || null,
    content_html: html,
    content_json: document?.toJSON() ?? null,
    category: d.category || null,
    tags: d.tags,
    seo_title: d.seo_title || null,
    seo_description: d.seo_description || null,
    og_title: d.og_title || null,
    og_description: d.og_description || null,
    og_image_url: socialItem?.url ?? (d.og_image_url || null),
    status: d.status,
    reading_minutes: readingMinutes(html),
  };

  let id = d.id;
  let slug = "";
  const publishedAt = d.status === "published" ? sql`now()` : null;
  if (id) {
    try {
      const [saved] = await getDb().update(posts).set({
        ...row,
        published_at: d.status === "published" ? sql`coalesce(${posts.published_at}, now())` : null,
      }).where(eq(posts.id, id)).returning({ slug: posts.slug });
      if (!saved) return fail("This article could not be found.");
      slug = saved.slug;
    } catch {
      return fail("Could not save the article.");
    }
  } else {
    const base = slugify(d.slug || d.title) || "article";
    for (let i = 0; i < 6 && !id; i++) {
      slug = i === 0 ? base : `${base}-${i + 1}`;
      try {
        const [created] = await getDb().insert(posts).values({ ...row, slug, published_at: publishedAt }).returning({ id: posts.id });
        id = created.id;
      } catch (error) {
        if (postgresCode(error) !== "23505") return fail("Could not save the article.");
      }
    }
    if (!id) return fail("That web address is taken. Edit it and try again.");
  }
  revalidatePath("/dashboard/articles");
  revalidatePath(`/dashboard/articles/${id}/preview`);
  revalidatePath("/articles");
  revalidatePath(`/articles/${slug}`);
  revalidatePath("/");
  return ok(d.status === "published" ? "Published" : "Draft saved", { id, slug });
}

export async function deletePost(id: string): Promise<ActionResult> {
  await requireAdmin();
  try {
    await getDb().delete(posts).where(eq(posts.id, id));
  } catch {
    return fail("Could not delete the article.");
  }
  revalidatePath("/articles");
  revalidatePath("/");
  return ok("Article deleted");
}

/* ------------------------------------------------------------------ */
/* Bookings and consultation documentation                             */
/* ------------------------------------------------------------------ */
async function getBooking(id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [data] = await getDb().select().from(bookings).where(eq(bookings.id, id));
  return data ?? null;
}

function refreshBooking(id: string) {
  revalidatePath("/dashboard", "layout");
  revalidatePath(`/dashboard/bookings/${id}`);
}

/** Legacy in-flight transfers only: the doctor has seen the transfer arrive.
 * New bookings are gateway-only, so this path only ever fires for rows
 * created before the cutover. Meet link seeds null (link-pending) and the
 * calendar sync mints the fresh link via afterConfirmed. */
export async function confirmBankPayment(id: string): Promise<ActionResult> {
  await requireAdmin();
  const b = await getBooking(id);
  if (!b) return fail("Booking not found.");
  if (b.payment_method !== "bank_transfer") return fail("Only legacy transfer bookings use this path.");
  if (b.payment_status === "paid") return ok("Already confirmed");
  try {
    const [confirmed] = await getDb().update(bookings).set({
      status: "confirmed",
      payment_status: "paid",
      paid_at: new Date().toISOString(),
      hold_expires_at: null,
      meeting_url: null,
    }).where(and(eq(bookings.id, id), eq(bookings.payment_method, "bank_transfer"),
      eq(bookings.status, b.status), eq(bookings.payment_status, b.payment_status))).returning();
    if (!confirmed) return fail("The booking changed. Reload and try again.");
    await afterConfirmed(confirmed);
  } catch (error) {
    if (postgresCode(error) === "23P01") return fail("That time has since been taken by another booking. Reschedule this patient first.");
    return fail("Could not confirm the booking.");
  }
  refreshBooking(id);
  return ok("Payment confirmed and the patient has been told");
}

const statusSchema = z.object({
  id: z.uuid(),
  status: z.enum(["completed", "no_show", "cancelled", "confirmed"]),
  reason: z.string().trim().max(300).optional(),
});

export async function setBookingStatus(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = statusSchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  const { id, status, reason } = p.data;
  const patch: Partial<typeof bookings.$inferInsert> = { status };
  if (status === "cancelled") {
    patch.cancelled_at = new Date().toISOString();
    patch.cancelled_reason = reason || "Cancelled by the doctor";
    patch.hold_expires_at = null;
  }
  try {
    await getDb().update(bookings).set(patch).where(eq(bookings.id, id));
  } catch (error) {
    return fail(postgresCode(error) === "23P01" ? "That time is no longer free, so this booking cannot be restored." : "Could not update the booking.");
  }
  refreshBooking(id);
  return ok(status === "cancelled" ? "Booking cancelled" : "Updated");
}

const doctorResched = z.object({ id: z.uuid(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), time: z.string().regex(hhmm), notify: z.boolean() });

/** The doctor moves any upcoming live booking, even inside the patient's 5h cutoff.
 * Runs the same grid + slot checks as a fresh booking, flags the calendar
 * pending, and syncs the Google event best-effort (the move stands even if
 * the sync fails). */
export async function doctorReschedule(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = doctorResched.safeParse(raw);
  if (!p.success) return fail("Choose a date and a time.");
  if (!isGridHHMM(p.data.time)) return fail("Use quarter-hour times like 16:45.");
  const b = await getBooking(p.data.id);
  if (!b) return fail("Booking not found.");
  const { site, priv } = await loadSettings();
  const start = DateTime.fromISO(`${p.data.date}T${p.data.time}`, { zone: site.timezone });
  if (!start.isValid) return fail("That date or time is not valid.");
  try {
    const { calendarSyncHooks } = await import("@/lib/google/calendar");
    const moved = await moveBooking({ bookingId: b.id, actor: "doctor", newStartIso: start.toUTC().toISO()!, sync: calendarSyncHooks });
    if (p.data.notify && moved.booking.status === "confirmed") {
      const msg = rescheduleMessage(moved.booking, site, moved.booking.meeting_url ?? "", priv.phone_instructions);
      await notifyPatient(
        priv,
        { email: moved.booking.patient_email, whatsapp: moved.booking.patient_whatsapp, phone: moved.booking.patient_phone },
        { ...msg, ics: { filename: `${moved.booking.reference}.ics`, content: msg.ics } },
      );
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Could not move the booking.");
  }
  refreshBooking(b.id);
  return ok("Booking moved");
}

const doctorCancelInput = z.object({ id: z.uuid(), reason: z.string().trim().max(300).optional() });

/** The doctor cancels any upcoming live booking with a full refund. The
 * cancellation stands first; the gateway refund then runs best-effort — a
 * provider failure flags the booking for a manual refund but never
 * un-cancels it. The patient gets a cancellation email with the .ics. */
export async function doctorCancel(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = doctorCancelInput.safeParse(raw);
  if (!p.success) return fail("That booking could not be found.");
  try {
    const { calendarSyncHooks } = await import("@/lib/google/calendar");
    const { refundMinor } = await cancelBooking({
      bookingId: p.data.id, actor: "doctor", sync: calendarSyncHooks, reason: p.data.reason,
    });
    if (refundMinor > 0) {
      try {
        const cancelled = await getBooking(p.data.id);
        if (cancelled) await executeRefund(cancelled, refundMinor);
      } catch {
        // Best-effort: the cancellation stands; the doctor refunds manually.
      }
    }
    try {
      const cancelled = await getBooking(p.data.id);
      if (cancelled) {
        const { site, priv } = await loadSettings();
        const msg = cancellationMessage(cancelled, site, { refundMinor });
        await notifyPatient(
          priv,
          { email: cancelled.patient_email, whatsapp: cancelled.patient_whatsapp, phone: cancelled.patient_phone },
          { ...msg, ics: { filename: `${cancelled.reference}.ics`, content: msg.ics } },
        );
      }
    } catch {
      // Best-effort: the cancellation stands even if the mail fails.
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Could not cancel the booking.");
  }
  refreshBooking(p.data.id);
  return ok("Booking cancelled and refund started");
}

/** The doctor refunded from the provider dashboard: closes the loop so the
 * patient-facing state stops asking for a refund. */
export async function markManualRefundComplete(id: string): Promise<ActionResult> {
  await requireAdmin();
  const b = await getBooking(id);
  if (!b) return fail("Booking not found.");
  if (b.refund_status !== "manual") return fail("This booking is not waiting on a manual refund.");
  try {
    await getDb().update(bookings).set({ refund_status: "succeeded", payment_status: "refunded" })
      .where(and(eq(bookings.id, id), eq(bookings.refund_status, "manual")));
  } catch {
    return fail("Could not update the payment.");
  }
  refreshBooking(id);
  return ok("Refund recorded");
}

export async function markRefunded(id: string): Promise<ActionResult> {
  await requireAdmin();
  const b = await getBooking(id);
  if (!b) return fail("Booking not found.");
  // Reconcile by reference: a refund already recorded through the refund
  // path (succeeded or awaiting manual completion) is never overwritten —
  // this only closes the loop for rows the refund path never touched.
  if (b.refund_status === "succeeded" || b.refund_status === "manual") {
    return ok(b.refund_status === "manual" ? "Already flagged for a manual refund — complete it above" : "Already refunded");
  }
  const owed = b.refund_amount_minor ?? (b.status === "cancelled" ? b.amount_minor : null);
  try {
    await getDb().update(bookings).set({
      payment_status: "refunded",
      refund_status: "succeeded",
      ...(owed == null ? {} : { refund_amount_minor: owed }),
    }).where(and(eq(bookings.id, id), notInArray(bookings.refund_status, ["succeeded", "manual"])));
  } catch {
    return fail("Could not update the payment.");
  }
  refreshBooking(id);
  return ok("Marked as refunded");
}

export async function setMeetingUrl(id: string, url: string): Promise<ActionResult> {
  await requireAdmin();
  const clean = url.trim();
  if (clean && !z.url().safeParse(clean).success) return fail("Enter a full link starting with https://");
  try {
    await getDb().update(bookings).set({ meeting_url: clean || null }).where(eq(bookings.id, id));
  } catch {
    return fail("Could not save the link.");
  }
  refreshBooking(id);
  return ok("Meeting link saved");
}

/** Back-compat alias: the dashboard form posts the same shape `doctorReschedule` takes. */
export async function rescheduleBooking(raw: unknown): Promise<ActionResult> {
  return doctorReschedule(raw);
}

/* ------------------------------------------------------------------ */
/* Schedule blocks (week/month overrides)                              */
/* ------------------------------------------------------------------ */
const scheduleDaySchema = z.object({
  on_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  is_closed: z.boolean(),
  windows: z.array(z.object({ start_time: z.string().regex(hhmm, "Use 24 hour times like 09:00"), end_time: z.string().regex(hhmm, "Use 24 hour times like 17:00") })),
  // Admin-only; never shown to patients.
  note: z.string().trim().max(160).nullable().optional(),
});

const scheduleBlockSchema = z.object({
  id: z.uuid().optional(),
  scope: z.enum(["week", "month"]),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a start date"),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose an end date"),
  // Admin-only; never shown to patients.
  label: z.string().trim().max(160).nullable().optional(),
  days: z.array(scheduleDaySchema),
});

/** Serializes schedule-block writes so the same-scope overlap check is race-free. */
const SCHEDULE_BLOCKS_LOCK = sql`select pg_advisory_xact_lock(hashtextextended('schedule blocks',0))`;

class ScheduleBlockOverlapError extends Error {}

class ScheduleBlockNotFoundError extends Error {}

/**
 * Creates or replaces a week/month schedule block atomically: under a single
 * transaction + advisory lock, reject same-scope overlap, upsert the block
 * (`updated_at = now()` on update), delete its days (cascades windows), then
 * reinsert days + windows. Admin-only `label`/`note` (<=160).
 */
export async function saveScheduleBlock(raw: unknown): Promise<ActionResult> {
  await requireAdmin();
  const p = scheduleBlockSchema.safeParse(raw);
  if (!p.success) return fail(firstIssue(p.error));
  const d = p.data;

  const rangeError = validateBlockRange(d.scope, d.start_date, d.end_date);
  if (rangeError) return fail(rangeError);
  const daysError = validateBlockDays(d.days, d.start_date, d.end_date);
  if (daysError) return fail(daysError);

  const label = d.label ? d.label : null;

  let id: string;
  try {
    id = await getDb().transaction(async (tx) => {
      await tx.execute(SCHEDULE_BLOCKS_LOCK);

      const existing = await tx
        .select({ id: scheduleBlocks.id, scope: scheduleBlocks.scope, start_date: scheduleBlocks.start_date, end_date: scheduleBlocks.end_date })
        .from(scheduleBlocks);
      if (blocksOverlap(d.scope, d.start_date, d.end_date, existing, d.id)) throw new ScheduleBlockOverlapError();

      let blockId = d.id;
      if (blockId) {
        const updated = await tx.update(scheduleBlocks)
          .set({ scope: d.scope, start_date: d.start_date, end_date: d.end_date, label, updated_at: sql`now()` })
          .where(eq(scheduleBlocks.id, blockId))
          .returning({ id: scheduleBlocks.id });
        if (updated.length === 0) throw new ScheduleBlockNotFoundError();
      } else {
        const [created] = await tx.insert(scheduleBlocks)
          .values({ scope: d.scope, start_date: d.start_date, end_date: d.end_date, label })
          .returning({ id: scheduleBlocks.id });
        blockId = created.id;
      }

      // Replace the day set atomically; deleting days cascades to windows.
      await tx.delete(scheduleBlockDays).where(eq(scheduleBlockDays.block_id, blockId));

      for (const day of d.days) {
        const [dayRow] = await tx.insert(scheduleBlockDays)
          .values({ block_id: blockId, on_date: day.on_date, is_closed: day.is_closed, note: day.note ? day.note : null })
          .returning({ id: scheduleBlockDays.id });
        if (!day.is_closed && day.windows.length > 0) {
          await tx.insert(scheduleBlockWindows)
            .values(day.windows.map((w) => ({ block_day_id: dayRow.id, start_time: w.start_time, end_time: w.end_time })));
        }
      }

      return blockId;
    });
  } catch (e) {
    if (e instanceof ScheduleBlockOverlapError) return fail("Schedule blocks cannot overlap.");
    if (e instanceof ScheduleBlockNotFoundError) return fail("Could not save that schedule.");
    return fail("Could not save the schedule block.");
  }

  revalidatePath("/dashboard/schedule");
  return ok(d.id ? "Schedule block saved" : "Schedule block added", { id });
}

/** Deletes a schedule block; its days and windows are removed by ON DELETE CASCADE. */
export async function deleteScheduleBlock(id: string): Promise<ActionResult> {
  await requireAdmin();
  try {
    await getDb().delete(scheduleBlocks).where(eq(scheduleBlocks.id, id));
  } catch {
    return fail("Could not delete the schedule block.");
  }
  revalidatePath("/dashboard/schedule");
  return ok("Schedule block deleted");
}
