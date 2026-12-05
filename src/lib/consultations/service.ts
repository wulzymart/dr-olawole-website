import "server-only";
import { getSchema, type JSONContent } from "@tiptap/core";
import { z } from "zod";
import { alias } from "drizzle-orm/pg-core";
import { and, desc, eq, isNotNull, lt, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { bookings, consultationRecords } from "@/lib/db/schema";
import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { open, seal } from "./crypto";
import { consultationExtensions } from "./editor";

const idSchema = z.uuid().transform((id) => id.toLowerCase());
const editSchema = z.object({
  bookingId: idSchema,
  revision: z.number().int().min(0).max(2_147_483_646),
  note: z.unknown(),
  draft: z.string().max(300_000),
});
const noteSchema = getSchema(consultationExtensions);
type Db = ReturnType<typeof getDb>;
type Work = { note: JSONContent | null; draft: string; revision: number; publishedAt: string | null };
type HistoryEntry = { bookingId: string; startAt: string; serviceName: string };
type Unavailable = { status: "unavailable" };
type Forbidden = { status: "forbidden" };

export type ConsultationInput = { bookingId: string; revision: number; note: JSONContent; draft: string };
type WorkspaceResult = ({ status: "ok"; history: HistoryEntry[] } & Work) | Unavailable | Forbidden;
type PriorResult = { status: "ok"; note: JSONContent } | Unavailable | Forbidden;
type WriteResult = { status: "ok"; revision: number; publishedAt: string | null }
  | { status: "invalid" | "conflict" } | Unavailable | Forbidden;
type SummaryResult = { status: "available"; text: string } | { status: "absent" } | Unavailable;

async function isClinician(): Promise<boolean> {
  const user = await getSessionUser();
  const configuredId = process.env.CONSULTATION_CLINICIAN_USER_ID?.trim();
  if (!user?.emailVerified || (configuredId && user.id !== configuredId)) return false;
  return isBootstrapAdmin(user.id);
}

function lookupBooking(db: Db, bookingId: string) {
  return db.select({ user_id: bookings.user_id, start_at: bookings.start_at }).from(bookings).where(eq(bookings.id, bookingId));
}

function validateNote(raw: unknown): string | null {
  try {
    const serialized = JSON.stringify(raw);
    if (!serialized || Buffer.byteLength(serialized) > 450_000) return null;
    const document = noteSchema.nodeFromJSON(raw);
    if (document.type !== noteSchema.topNodeType) return null;
    document.check();
    document.descendants((node) => {
      if (node.type.name === "orderedList" && (
        !Number.isSafeInteger(node.attrs.start) ||
        ![null, "1", "a", "A", "i", "I"].includes(node.attrs.type)
      )) throw new Error("Invalid ordered list");
    });
    return JSON.stringify(document.toJSON());
  } catch {
    return null;
  }
}

function unpackWork(
  bookingId: string,
  row: { note_ciphertext: string; draft_ciphertext: string; revision: number; published_at: string | null },
): Work {
  return {
    note: JSON.parse(open(bookingId, "note", row.note_ciphertext)),
    draft: open(bookingId, "draft", row.draft_ciphertext),
    revision: row.revision,
    publishedAt: row.published_at,
  };
}

const workColumns = {
  note_ciphertext: consultationRecords.note_ciphertext,
  draft_ciphertext: consultationRecords.draft_ciphertext,
  revision: consultationRecords.revision,
  published_at: consultationRecords.published_at,
};

async function loadWork(db: Db, bookingId: string): Promise<Work> {
  const [record] = await db.select(workColumns).from(consultationRecords)
    .where(eq(consultationRecords.booking_id, bookingId));
  if (record) return unpackWork(bookingId, record);
  return { note: null, draft: "", revision: 0, publishedAt: null };
}

function readHistory(db: Db, userId: string, startAt: string): Promise<HistoryEntry[]> {
  return db.select({ bookingId: bookings.id, startAt: bookings.start_at, serviceName: bookings.service_name })
    .from(bookings).innerJoin(consultationRecords, eq(consultationRecords.booking_id, bookings.id))
    .where(and(eq(bookings.user_id, userId), lt(bookings.start_at, startAt)))
    .orderBy(desc(bookings.start_at));
}

export async function readConsultationWorkspace(rawId: string): Promise<WorkspaceResult> {
  try {
    const id = idSchema.safeParse(rawId);
    if (!id.success || !await isClinician()) return { status: "forbidden" };
    const bookingId = id.data;
    const db = getDb();
    const [booking] = await lookupBooking(db, bookingId);
    if (!booking) return { status: "forbidden" };
    const { user_id: userId, start_at: startAt } = booking;
    const [work, history] = await Promise.all([loadWork(db, bookingId), userId ? readHistory(db, userId, startAt) : []]);
    return { status: "ok", ...work, history };
  } catch {
    return { status: "unavailable" };
  }
}

export async function readPriorConsultation(rawId: string, rawPriorId: string): Promise<PriorResult> {
  try {
    const id = idSchema.safeParse(rawId);
    const priorId = idSchema.safeParse(rawPriorId);
    if (!id.success || !priorId.success || !await isClinician()) {
      return { status: "forbidden" };
    }
    const current = alias(bookings, "current_booking");
    const [prior] = await getDb().select({ note: consultationRecords.note_ciphertext })
      .from(consultationRecords).innerJoin(bookings, eq(consultationRecords.booking_id, bookings.id))
      .innerJoin(current, and(eq(current.id, id.data), eq(current.user_id, bookings.user_id),
        lt(bookings.start_at, current.start_at)))
      .where(eq(bookings.id, priorId.data));
    if (!prior) return { status: "forbidden" };
    return { status: "ok", note: JSON.parse(open(priorId.data, "note", prior.note)) };
  } catch {
    return { status: "unavailable" };
  }
}

export async function writeConsultation(raw: unknown, publish: boolean): Promise<WriteResult> {
  try {
    if (!await isClinician()) return { status: "forbidden" };
    const parsed = editSchema.safeParse(raw);
    if (!parsed.success) return { status: "invalid" };
    const { bookingId, revision, draft } = parsed.data;
    const note = validateNote(parsed.data.note);
    if (note === null || Buffer.byteLength(draft) > 450_000 || (publish && !draft.trim())) return { status: "invalid" };
    const db = getDb();
    const [booking] = await lookupBooking(db, bookingId);
    if (!booking) return { status: "forbidden" };
    const encryptedNote = seal(bookingId, "note", note);
    const encryptedDraft = seal(bookingId, "draft", draft);
    const publication = publish ? seal(bookingId, "publication", draft) : null;
    const { rows: [saved] } = await db.execute<{ revision: number; published_at: string | null }>(sql`
      select revision, published_at
      from public.save_consultation_record(${bookingId}::uuid, ${revision}::integer,
        ${encryptedNote}::text, ${encryptedDraft}::text, ${publication}::text)
    `);
    if (!saved) return { status: "conflict" };
    return { status: "ok", revision: saved.revision, publishedAt: saved.published_at ? new Date(saved.published_at).toISOString() : null };
  } catch {
    return { status: "unavailable" };
  }
}

export async function readPublishedSummary(rawId: string): Promise<SummaryResult> {
  const id = idSchema.safeParse(rawId);
  if (!id.success) return { status: "absent" };
  const bookingId = id.data;
  try {
    const user = await getSessionUser();
    if (!user?.emailVerified) return { status: "absent" };
    const [record] = await getDb().select({ publication: consultationRecords.published_ciphertext })
      .from(consultationRecords).innerJoin(bookings, eq(consultationRecords.booking_id, bookings.id))
      .where(and(eq(bookings.id, bookingId), eq(bookings.user_id, user.id),
        isNotNull(consultationRecords.published_ciphertext)));
    if (!record?.publication) return { status: "absent" };
    return { status: "available", text: open(bookingId, "publication", record.publication) };
  } catch {
    return { status: "unavailable" };
  }
}
