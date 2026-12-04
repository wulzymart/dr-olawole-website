import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  readConsultationWorkspace, readPriorConsultation, readPublishedSummary, writeConsultation,
} from "./service";

const { open, seal } = vi.hoisted(() => ({
  open: vi.fn((_id: string, _field: string, data: string) => data.slice(7)),
  seal: vi.fn((_id: string, _field: string, value: string) => "sealed:" + value),
}));
vi.mock("server-only", () => ({}));
vi.mock("./crypto", () => ({ open, seal }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const clinicianId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const patientId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const bookingId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const previousId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const note = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Private" }] }] };
const input = { bookingId, revision: 0, note, draft: "Patient summary" };

function session(id: string | null, admin = false, verified = true) {
  const rpc = vi.fn().mockResolvedValue({ data: admin, error: null });
  vi.mocked(createClient).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({
      data: { user: id && { id, email_confirmed_at: verified ? "2026-12-03" : null } },
    }) },
    rpc,
  } as never);
  return rpc;
}

function query(data: unknown, error: unknown = null) {
  const result = { data, error };
  const builder = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    lt: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
  return builder;
}

function database(...queries: ReturnType<typeof query>[]) {
  const rpc = vi.fn();
  const from = vi.fn();
  for (const builder of queries) from.mockReturnValueOnce(builder);
  vi.mocked(createAdminClient).mockReturnValue({ from, rpc } as never);
  return { from, rpc };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONSULTATION_CLINICIAN_USER_ID", clinicianId);
});
afterEach(() => vi.unstubAllEnvs());

describe("clinician consultations", () => {
  it.each([[null, false], [patientId, false], [patientId, true], [clinicianId, false]] as const)(
    "denies %s with admin result %s before reaching privileged storage",
    async (id, admin) => {
      session(id, admin);
      expect(await readConsultationWorkspace(bookingId)).toEqual({ status: "forbidden" });
      expect(await readPriorConsultation(bookingId, previousId)).toEqual({ status: "forbidden" });
      expect(await writeConsultation(input, true)).toEqual({ status: "forbidden" });
      expect(createAdminClient).not.toHaveBeenCalled();
    },
  );

  it("has no cross-booking history for an unlinked guest", async () => {
    session(clinicianId, true);
    const { from } = database(query({ user_id: null, start_at: "2026-12-03" }), query(null));
    expect(await readConsultationWorkspace(bookingId)).toEqual({
      status: "ok", note: null, draft: "", revision: 0, publishedAt: null, history: [],
    });
    expect(from).toHaveBeenCalledTimes(2);
  });

  it("lists only prior recorded appointments for the linked account without opening their contents", async () => {
    session(clinicianId, true);
    const prior = query([{ id: previousId, start_at: "2026-12-01", service_name: "Initial visit" }]);
    database(query({ user_id: patientId, start_at: "2026-12-03" }), query(null), prior);
    expect(await readConsultationWorkspace(bookingId)).toMatchObject({
      status: "ok", history: [{ bookingId: previousId, startAt: "2026-12-01", serviceName: "Initial visit" }],
    });
    expect(prior.eq).toHaveBeenCalledWith("user_id", patientId);
    expect(prior.lt).toHaveBeenCalledWith("start_at", "2026-12-03");
    expect(prior.select).toHaveBeenCalledWith("id, start_at, service_name, consultation_records!inner()");
    expect(open).not.toHaveBeenCalled();
  });

  it("checks the relationship before querying or decrypting a requested prior note", async () => {
    session(clinicianId, true);
    const prior = query(null);
    const { from } = database(query({ user_id: patientId, start_at: "2026-12-03" }), prior);
    expect(await readPriorConsultation(bookingId, previousId)).toEqual({ status: "forbidden" });
    expect(prior.eq).toHaveBeenCalledWith("id", previousId);
    expect(prior.eq).toHaveBeenCalledWith("user_id", patientId);
    expect(prior.lt).toHaveBeenCalledWith("start_at", "2026-12-03");
    expect(from).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled();
  });

  it("rejects an unsupported node before writing", async () => {
    session(clinicianId, true);
    expect(await writeConsultation({
      ...input, note: { type: "doc", content: [{ type: "image", attrs: { src: "https://example.com" } }] },
    }, false)).toEqual({ status: "invalid" });
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("encrypts note, draft and published snapshot individually for the booking", async () => {
    session(clinicianId, true);
    const { rpc } = database(query({ user_id: null, start_at: "2026-12-03" }), query(null));
    rpc.mockReturnValue(query({ revision: 1, published_at: "2026-12-03" }));
    expect(await writeConsultation({ ...input, bookingId: bookingId.toUpperCase() }, true)).toEqual({
      status: "ok", revision: 1, publishedAt: "2026-12-03",
    });
    expect(rpc).toHaveBeenCalledWith("save_consultation_record", {
      p_booking_id: bookingId, p_expected_revision: 0,
      p_note_ciphertext: expect.stringMatching(/^sealed:/),
      p_draft_ciphertext: "sealed:Patient summary",
      p_published_ciphertext: "sealed:Patient summary",
    });
    expect(seal.mock.calls.map(([, field]) => field)).toEqual(["note", "draft", "publication"]);
  });
});

describe("patient publication", () => {
  it("checks the linked owner in the publication query and never decrypts an absent or guessed record", async () => {
    session(patientId);
    const notLinked = query(null);
    const linked = query({ published_ciphertext: "sealed:Published text" });
    const { from } = database(notLinked, linked);
    expect(await readPublishedSummary(bookingId)).toEqual({ status: "absent" });
    expect(open).not.toHaveBeenCalled();
    expect(notLinked.eq).toHaveBeenCalledWith("bookings.user_id", patientId);
    expect(notLinked.eq).toHaveBeenCalledWith("booking_id", bookingId);
    expect(await readPublishedSummary(bookingId)).toEqual({ status: "available", text: "Published text" });
    expect(from).toHaveBeenCalledWith("consultation_records");
    expect(linked.select).toHaveBeenCalledWith("published_ciphertext, bookings!inner()");
    expect(open).toHaveBeenCalledWith(bookingId, "publication", "sealed:Published text");
  });

  it("does not query publication storage for an unverified session", async () => {
    session(patientId, false, false);
    expect(await readPublishedSummary(bookingId)).toEqual({ status: "absent" });
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
