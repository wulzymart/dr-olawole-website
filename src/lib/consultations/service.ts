import "server-only";
import { getSchema, type JSONContent } from "@tiptap/core";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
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
type Db = ReturnType<typeof createAdminClient>;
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
  const session = await createClient();
  const { data: { user }, error } = await session.auth.getUser();
  if (error || !user || user.id !== process.env.CONSULTATION_CLINICIAN_USER_ID) return false;
  const { data, error: adminError } = await session.rpc("is_admin");
  return !adminError && data === true;
}

function lookupBooking(db: Db, bookingId: string) {
  return db.from("bookings").select("user_id, start_at").eq("id", bookingId);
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

function lookupWork(db: Db, bookingId: string) {
  return db.from("consultation_records").select("note_ciphertext, draft_ciphertext, revision, published_at")
    .eq("booking_id", bookingId).maybeSingle();
}

async function loadWork(db: Db, bookingId: string): Promise<Work> {
  const record = await lookupWork(db, bookingId);
  if (record.error) throw record.error;
  if (record.data) return unpackWork(bookingId, record.data);
  return { note: null, draft: "", revision: 0, publishedAt: null };
}

async function readHistory(db: Db, userId: string, startAt: string): Promise<HistoryEntry[]> {
  const { data, error } = await db.from("bookings")
    .select("id, start_at, service_name, consultation_records!inner()")
    .eq("user_id", userId)
    .lt("start_at", startAt)
    .order("start_at", { ascending: false });
  if (error) throw error;
  return data.map((row) => ({ bookingId: row.id, startAt: row.start_at, serviceName: row.service_name }));
}

export async function readConsultationWorkspace(rawId: string): Promise<WorkspaceResult> {
  try {
    const id = idSchema.safeParse(rawId);
    if (!id.success || !await isClinician()) return { status: "forbidden" };
    const bookingId = id.data;
    const db = createAdminClient();
    const booking = await lookupBooking(db, bookingId).maybeSingle();
    if (booking.error) return { status: "unavailable" };
    if (!booking.data) return { status: "forbidden" };
    const { user_id: userId, start_at: startAt } = booking.data;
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
    const db = createAdminClient();
    const current = await lookupBooking(db, id.data).maybeSingle();
    if (current.error) return { status: "unavailable" };
    if (!current.data?.user_id) return { status: "forbidden" };
    const prior = await lookupBooking(db, priorId.data)
      .eq("user_id", current.data.user_id).lt("start_at", current.data.start_at).maybeSingle();
    if (prior.error) return { status: "unavailable" };
    if (!prior.data) return { status: "forbidden" };
    const { note } = await loadWork(db, priorId.data);
    return note ? { status: "ok", note } : { status: "forbidden" };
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
    const db = createAdminClient();
    const booking = await lookupBooking(db, bookingId).maybeSingle();
    if (booking.error) return { status: "unavailable" };
    if (!booking.data) return { status: "forbidden" };
    const { data, error } = await db.rpc("save_consultation_record", {
      p_booking_id: bookingId,
      p_expected_revision: revision,
      p_note_ciphertext: seal(bookingId, "note", note),
      p_draft_ciphertext: seal(bookingId, "draft", draft),
      p_published_ciphertext: publish ? seal(bookingId, "publication", draft) : null,
    }).maybeSingle<{ revision: number; published_at: string | null }>();
    if (error) return { status: "unavailable" };
    if (!data) return { status: "conflict" };
    return { status: "ok", revision: data.revision, publishedAt: data.published_at };
  } catch {
    return { status: "unavailable" };
  }
}

export async function readPublishedSummary(rawId: string): Promise<SummaryResult> {
  const id = idSchema.safeParse(rawId);
  if (!id.success) return { status: "absent" };
  const bookingId = id.data;
  try {
    const session = await createClient();
    const { data: { user } } = await session.auth.getUser();
    if (!user?.email_confirmed_at) return { status: "absent" };
    const { data, error } = await createAdminClient().from("consultation_records")
      .select("published_ciphertext, bookings!inner()")
      .eq("booking_id", bookingId)
      .eq("bookings.user_id", user.id)
      .not("published_ciphertext", "is", null)
      .maybeSingle();
    if (error) return { status: "unavailable" };
    if (!data?.published_ciphertext) return { status: "absent" };
    return { status: "available", text: open(bookingId, "publication", data.published_ciphertext) };
  } catch {
    return { status: "unavailable" };
  }
}
