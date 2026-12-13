import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { csvField, newToken, newsletterInput, normaliseSubscriberEmail, subscriberStatusAfter } from "./newsletter";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth-attempt-limit", () => ({ claimNewsletter: vi.fn() }));

const db = vi.hoisted(() => {
  const selectWhere = vi.fn();
  const selectFrom = vi.fn(() => ({ where: selectWhere }));
  const select = vi.fn(() => ({ from: selectFrom }));

  const updateWhere = vi.fn();
  const updateSet = vi.fn((_patch: Record<string, unknown>) => ({ where: updateWhere }));
  const update = vi.fn(() => ({ set: updateSet }));

  const insertReturning = vi.fn();
  const insertOnConflictDoNothing = vi.fn(() => ({ returning: insertReturning }));
  const insertValues = vi.fn(() => ({ onConflictDoNothing: insertOnConflictDoNothing }));
  const insert = vi.fn(() => ({ values: insertValues }));

  return {
    select, selectFrom, selectWhere,
    update, updateSet, updateWhere,
    insert, insertValues, insertOnConflictDoNothing, insertReturning,
  };
});
vi.mock("@/lib/db", () => ({ getDb: () => db }));

vi.mock("@/lib/notify/send", () => ({ sendEmail: vi.fn() }));

import { claimNewsletter } from "@/lib/auth-attempt-limit";
import { sendEmail } from "@/lib/notify/send";
import { subscribeToNewsletter } from "@/app/actions/newsletter";
import { GET as confirm } from "@/app/newsletter/confirm/route";
import { GET as unsubscribe } from "@/app/newsletter/unsubscribe/route";

const TOKEN = /^[0-9a-f]{64}$/;

/** A Drizzle update chain resolves the rows and also exposes `returning`. */
function updateResult(rows: { id: string }[]) {
  const result = Promise.resolve(rows);
  return Object.assign(result, { returning: () => result });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(claimNewsletter).mockResolvedValue(true);
  vi.mocked(sendEmail).mockResolvedValue({ ok: true });
  db.selectWhere.mockResolvedValue([]);
  db.updateWhere.mockImplementation(() => updateResult([]));
  db.insertReturning.mockResolvedValue([{ id: "new-id" }]);
});

describe("normaliseSubscriberEmail", () => {
  it("trims and lowercases", () => {
    expect(normaliseSubscriberEmail("  A@B.com ")).toBe("a@b.com");
  });
});

describe("newsletterInput", () => {
  it("rejects a filled honeypot and a bad email", () => {
    expect(newsletterInput.safeParse({ email: "a@b.com", honeypot: "bot" }).success).toBe(false);
    expect(newsletterInput.safeParse({ email: "nope", honeypot: "" }).success).toBe(false);
    expect(newsletterInput.safeParse({ email: "a@b.com", honeypot: "" }).success).toBe(true);
  });

  it("accepts only a plain source label", () => {
    expect(newsletterInput.safeParse({ email: "a@b.com", source: "watch" }).success).toBe(true);
    expect(newsletterInput.safeParse({ email: "a@b.com", source: "=cmd|' /C calc'!A0" }).success).toBe(false);
    expect(newsletterInput.safeParse({ email: "a@b.com", source: "has space" }).success).toBe(false);
  });
});

describe("subscriberStatusAfter", () => {
  it("always needs reconfirmation, including after unsubscribe", () => {
    expect(subscriberStatusAfter(null)).toBe("pending");
    expect(subscriberStatusAfter("pending")).toBe("pending");
    expect(subscriberStatusAfter("unsubscribed")).toBe("pending");
  });
});

describe("newToken", () => {
  it("is a 64-char random hex", () => {
    const a = newToken();
    expect(a).toMatch(TOKEN);
    expect(a).not.toBe(newToken());
  });
});

describe("csvField", () => {
  it("always quotes and doubles embedded quotes", () => {
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
  });

  it("keeps commas and newlines inside the quoted cell", () => {
    expect(csvField("a,b")).toBe('"a,b"');
    expect(csvField("a\nb")).toBe('"a\nb"');
  });

  it("neutralises spreadsheet formulas", () => {
    expect(csvField("=1+1")).toBe("\"'=1+1\"");
    expect(csvField("+SUM(A1)")).toBe("\"'+SUM(A1)\"");
    expect(csvField("-2+3")).toBe("\"'-2+3\"");
    expect(csvField("@cmd")).toBe("\"'@cmd\"");
    expect(csvField("=cmd\r\nnext")).toBe("\"'=cmd  next\"");
  });

  it("leaves ordinary values and nulls alone", () => {
    expect(csvField("watch")).toBe('"watch"');
    expect(csvField(null)).toBe('""');
  });
});

describe("subscribeToNewsletter", () => {
  it("inserts a new address as pending with its source", async () => {
    expect(await subscribeToNewsletter({ email: "New@Example.com", source: "watch", honeypot: "" })).toEqual({ ok: true });

    expect(db.insertValues).toHaveBeenCalledWith(expect.objectContaining({
      email: "new@example.com",
      status: "pending",
      source: "watch",
    }));
    expect(db.update).not.toHaveBeenCalled();
    expect(sendEmail).toHaveBeenCalledOnce();
  });

  it("rotates tokens for a duplicate pending address instead of inserting", async () => {
    db.selectWhere.mockResolvedValue([{ id: "s1", status: "pending" }]);

    expect(await subscribeToNewsletter({ email: "a@b.com" })).toEqual({ ok: true });

    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).toHaveBeenCalled();
    const patch = db.updateSet.mock.calls[0][0];
    expect(patch).toMatchObject({ status: "pending", confirmed_at: null, unsubscribed_at: null });
    expect(patch.confirm_token).toMatch(TOKEN);
    expect(patch.unsubscribe_token).toMatch(TOKEN);
  });

  it("answers ok for an already confirmed address without touching rows", async () => {
    db.selectWhere.mockResolvedValue([{ id: "s1", status: "confirmed" }]);

    expect(await subscribeToNewsletter({ email: "a@b.com" })).toEqual({ ok: true });

    expect(db.update).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("returns an unsubscribed address to pending with fresh tokens", async () => {
    db.selectWhere.mockResolvedValue([{ id: "s1", status: "unsubscribed" }]);

    expect(await subscribeToNewsletter({ email: "a@b.com" })).toEqual({ ok: true });

    const patch = db.updateSet.mock.calls[0][0];
    expect(patch).toMatchObject({ status: "pending", confirmed_at: null, unsubscribed_at: null });
    expect(patch.confirm_token).toMatch(TOKEN);
    expect(patch.unsubscribe_token).toMatch(TOKEN);
  });

  it("reports a failed confirmation email instead of pretending it sent", async () => {
    vi.mocked(sendEmail).mockResolvedValue({ ok: false, reason: "Email is not configured." });

    expect(await subscribeToNewsletter({ email: "a@b.com" })).toEqual({
      ok: false,
      error: "Could not send the confirmation email. Please try again.",
    });
  });
});

const request = (path: string, token?: string) =>
  new NextRequest(`http://localhost${path}${token ? `?token=${token}` : ""}`);

describe("confirm route", () => {
  it("confirms a pending row with the correct token", async () => {
    db.updateWhere.mockReturnValue(updateResult([{ id: "s1" }]));

    const response = await confirm(request("/newsletter/confirm", "good-token"));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("newsletter=confirmed");
    expect(db.updateSet).toHaveBeenCalledWith(expect.objectContaining({ status: "confirmed" }));
  });

  it("does nothing with a wrong token", async () => {
    db.updateWhere.mockReturnValue(updateResult([]));

    const response = await confirm(request("/newsletter/confirm", "wrong-token"));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("newsletter=invalid");
  });

  it("is harmless on a repeat click", async () => {
    db.updateWhere
      .mockReturnValueOnce(updateResult([{ id: "s1" }]))
      .mockReturnValueOnce(updateResult([]));

    const first = await confirm(request("/newsletter/confirm", "good-token"));
    const second = await confirm(request("/newsletter/confirm", "good-token"));

    expect(first.headers.get("location")).toContain("newsletter=confirmed");
    expect(second.headers.get("location")).toContain("newsletter=invalid");
    expect(db.updateSet).toHaveBeenCalledTimes(2);
  });
});

describe("unsubscribe route", () => {
  it("unsubscribes with a valid token", async () => {
    db.updateWhere.mockReturnValue(updateResult([{ id: "s1" }]));

    const response = await unsubscribe(request("/newsletter/unsubscribe", "good-token"));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("newsletter=unsubscribed");
    expect(db.updateSet).toHaveBeenCalledWith(expect.objectContaining({ status: "unsubscribed" }));
  });

  it("does nothing with an invalid token", async () => {
    db.updateWhere.mockReturnValue(updateResult([]));

    const response = await unsubscribe(request("/newsletter/unsubscribe", "bad-token"));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("newsletter=invalid");
  });
});
