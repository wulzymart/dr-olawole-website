import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { consultationRecords } from "@/lib/db/schema";
import { querySql, stubRows } from "@/lib/db/test-query";
import {
  readConsultationWorkspace, readPriorConsultation, readPublishedSummary, writeConsultation,
} from "./service";

const { open, seal } = vi.hoisted(() => ({
  open: vi.fn((_id: string, _field: string, data: string) => data.slice(7)),
  seal: vi.fn((_id: string, _field: string, value: string) => "sealed:" + value),
}));
vi.mock("server-only", () => ({}));
vi.mock("./crypto", () => ({ open, seal }));
vi.mock("@/lib/auth", () => ({ getSessionUser: vi.fn(), isBootstrapAdmin: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

const clinicianId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const patientId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const bookingId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const previousId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const note = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Private" }] }] };
const input = { bookingId, revision: 0, note, draft: "Patient summary" };

function session(id: string | null, admin = false, verified = true) {
  vi.mocked(getSessionUser).mockResolvedValue(id ? { id, emailVerified: verified } as never : null);
  vi.mocked(isBootstrapAdmin).mockResolvedValue(admin);
}

function query(...rows: unknown[]) {
  return stubRows(() => rows);
}

function database(...queries: ReturnType<typeof query>[]) {
  const execute = vi.fn();
  const from = vi.fn();
  for (const builder of queries) from.mockReturnValueOnce(builder);
  const select = vi.fn<(columns?: object) => { from: typeof from }>().mockReturnValue({ from });
  vi.mocked(getDb).mockReturnValue({ select, execute } as never);
  return { execute, from, select };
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
      expect(getDb).not.toHaveBeenCalled();
    },
  );

  it("has no cross-booking history for an unlinked guest", async () => {
    session(clinicianId, true);
    const { from } = database(query({ user_id: null, start_at: "2026-12-03" }), query());
    expect(await readConsultationWorkspace(bookingId)).toEqual({
      status: "ok", note: null, draft: "", revision: 0, publishedAt: null, history: [],
    });
    expect(from).toHaveBeenCalledTimes(2);
  });

  it("lists only prior recorded appointments for the linked account without opening their contents", async () => {
    session(clinicianId, true);
    const prior = query({ bookingId: previousId, startAt: "2026-12-01", serviceName: "Initial visit" });
    const { select } = database(query({ user_id: patientId, start_at: "2026-12-03" }), query(), prior);
    expect(await readConsultationWorkspace(bookingId)).toMatchObject({
      status: "ok", history: [{ bookingId: previousId, startAt: "2026-12-01", serviceName: "Initial visit" }],
    });
    expect(querySql(prior.where.mock.calls[0][0]).params).toEqual([patientId, "2026-12-03"]);
    expect(Object.keys(select.mock.calls.at(-1)?.[0] as unknown as object)).toEqual(["bookingId", "startAt", "serviceName"]);
    expect(open).not.toHaveBeenCalled();
  });

  it("checks the relationship before querying or decrypting a requested prior note", async () => {
    session(clinicianId, true);
    const prior = query();
    database(prior);
    expect(await readPriorConsultation(bookingId, previousId)).toEqual({ status: "forbidden" });
    const relationship = querySql(prior.innerJoin.mock.calls[1][1]!);
    expect(relationship.sql).toContain('"current_booking"."user_id" = "bookings"."user_id"');
    expect(relationship.params).toEqual([bookingId]);
    expect(querySql(prior.where.mock.calls[0][0]).params).toEqual([previousId]);
    expect(open).not.toHaveBeenCalled();
  });

  it("rejects an unsupported node before writing", async () => {
    session(clinicianId, true);
    expect(await writeConsultation({
      ...input, note: { type: "doc", content: [{ type: "image", attrs: { src: "https://example.com" } }] },
    }, false)).toEqual({ status: "invalid" });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("encrypts note, draft and published snapshot individually for the booking", async () => {
    session(clinicianId, true);
    const { execute } = database(query({ user_id: null, start_at: "2026-12-03" }));
    execute.mockResolvedValue({ rows: [{ revision: 1, published_at: "2026-12-03" }] });
    expect(await writeConsultation({ ...input, bookingId: bookingId.toUpperCase() }, true)).toEqual({
      status: "ok", revision: 1, publishedAt: "2026-12-03T00:00:00.000Z",
    });
    expect(querySql(execute.mock.calls[0][0]).params).toEqual([
      bookingId, 0, expect.stringMatching(/^sealed:/), "sealed:Patient summary", "sealed:Patient summary",
    ]);
    expect(seal.mock.calls.map(([, field]) => field)).toEqual(["note", "draft", "publication"]);
  });
});

describe("patient publication", () => {
  it("checks the linked owner in the publication query and never decrypts an absent or guessed record", async () => {
    session(patientId);
    const notLinked = query();
    const linked = query({ publication: "sealed:Published text" });
    const { from, select } = database(notLinked, linked);
    expect(await readPublishedSummary(bookingId)).toEqual({ status: "absent" });
    expect(open).not.toHaveBeenCalled();
    expect(querySql(notLinked.where.mock.calls[0][0]).params).toEqual([bookingId, patientId]);
    expect(await readPublishedSummary(bookingId)).toEqual({ status: "available", text: "Published text" });
    expect(from).toHaveBeenCalledWith(consultationRecords);
    expect(select).toHaveBeenCalledWith({ publication: consultationRecords.published_ciphertext });
    expect(open).toHaveBeenCalledWith(bookingId, "publication", "sealed:Published text");
  });

  it("does not query publication storage for an unverified session", async () => {
    session(patientId, false, false);
    expect(await readPublishedSummary(bookingId)).toEqual({ status: "absent" });
    expect(getDb).not.toHaveBeenCalled();
  });
});
