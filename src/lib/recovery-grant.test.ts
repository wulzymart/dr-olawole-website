import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminClient } from "./supabase/admin";
import {
  RECOVERY_GRANT_COOKIE,
  RECOVERY_GRANT_TTL_SECONDS,
  consumeRecoveryGrant,
  issueRecoveryGrant,
  verifyRecoveryGrant,
} from "./recovery-grant";

vi.mock("server-only", () => ({}));
vi.mock("./supabase/admin", () => ({ createAdminClient: vi.fn() }));

type Query = Record<string, ReturnType<typeof vi.fn>>;

function mockQuery() {
  const query: Query = {};
  for (const name of ["update", "eq", "is", "gt", "insert", "select"]) {
    query[name] = vi.fn(() => query);
  }
  query.maybeSingle = vi.fn();
  const from = vi.fn(() => query);
  vi.mocked(createAdminClient).mockReturnValue({ from } as unknown as ReturnType<typeof createAdminClient>);
  return { query, from };
}

const userId = "8f91c1ce-149f-4c72-a1f7-6f97d147f50e";
const now = new Date("2026-11-30T12:00:00.000Z");

describe("password recovery grants", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.mocked(createAdminClient).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exports the callback cookie contract", () => {
    expect(RECOVERY_GRANT_COOKIE).toBe("dr_recovery_grant");
    expect(RECOVERY_GRANT_TTL_SECONDS).toBe(900);
  });

  it("stores only a SHA-256 hash and expires the grant after 900 seconds", async () => {
    const { query, from } = mockQuery();
    query.is.mockResolvedValueOnce({ error: null });
    query.insert.mockResolvedValueOnce({ error: null });

    const token = await issueRecoveryGrant(userId);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(from).toHaveBeenCalledWith("password_reset_grants");
    expect(query.update).toHaveBeenCalledWith({ used_at: now.toISOString() });
    expect(query.eq).toHaveBeenCalledWith("user_id", userId);
    expect(query.is).toHaveBeenCalledWith("used_at", null);
    expect(query.insert).toHaveBeenCalledWith({
      user_id: userId,
      token_hash: createHash("sha256").update(token).digest("hex"),
      expires_at: new Date(now.getTime() + 900_000).toISOString(),
    });
    const stored = query.insert.mock.calls[0][0] as { token_hash: string };
    expect(stored.token_hash).not.toBe(token);
  });

  it("marks older unused grants used before issuing a replacement", async () => {
    const { query } = mockQuery();
    query.is.mockResolvedValueOnce({ error: null });
    query.insert.mockResolvedValueOnce({ error: null });

    await issueRecoveryGrant(userId);

    expect(query.update).toHaveBeenCalledWith({ used_at: now.toISOString() });
    expect(query.eq).toHaveBeenCalledWith("user_id", userId);
    expect(query.is).toHaveBeenCalledWith("used_at", null);
    expect(query.insert).toHaveBeenCalledOnce();
  });

  it("throws a safe error when a grant cannot be stored", async () => {
    const { query } = mockQuery();
    query.is.mockResolvedValueOnce({ error: null });
    query.insert.mockResolvedValueOnce({ error: { message: "database unavailable" } });

    await expect(issueRecoveryGrant(userId)).rejects.toThrow("Could not create a password recovery grant.");
  });

  it("rejects a missing token without touching the database", async () => {
    const { from } = mockQuery();

    await expect(verifyRecoveryGrant(userId, undefined)).resolves.toBe(false);
    expect(from).not.toHaveBeenCalled();
  });

  it("verifies only an unexpired, unused grant belonging to the user", async () => {
    const { query } = mockQuery();
    query.maybeSingle.mockResolvedValueOnce({ data: { id: "grant-id" }, error: null });
    const token = "raw-token";

    await expect(verifyRecoveryGrant(userId, token)).resolves.toBe(true);

    expect(query.select).toHaveBeenCalledWith("id");
    expect(query.eq).toHaveBeenNthCalledWith(1, "token_hash", createHash("sha256").update(token).digest("hex"));
    expect(query.eq).toHaveBeenNthCalledWith(2, "user_id", userId);
    expect(query.is).toHaveBeenCalledWith("used_at", null);
    expect(query.gt).toHaveBeenCalledWith("expires_at", now.toISOString());
  });

  it.each(["mismatched user", "expired grant", "used grant", "database error"])(
    "rejects verification for %s",
    async (reason) => {
      const { query } = mockQuery();
      query.maybeSingle.mockResolvedValueOnce(
        reason === "database error" ? { data: null, error: { message: "failed" } } : { data: null, error: null },
      );

      await expect(verifyRecoveryGrant(userId, "raw-token")).resolves.toBe(false);
    },
  );

  it("atomically consumes an active grant once", async () => {
    const { query } = mockQuery();
    query.maybeSingle
      .mockResolvedValueOnce({ data: { id: "grant-id" }, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    const token = "raw-token";

    await expect(consumeRecoveryGrant(userId, token)).resolves.toBe(true);
    await expect(consumeRecoveryGrant(userId, token)).resolves.toBe(false);

    expect(query.update).toHaveBeenCalledTimes(2);
    expect(query.update).toHaveBeenCalledWith({ used_at: now.toISOString() });
    expect(query.eq).toHaveBeenNthCalledWith(1, "token_hash", createHash("sha256").update(token).digest("hex"));
    expect(query.eq).toHaveBeenNthCalledWith(2, "user_id", userId);
    expect(query.is).toHaveBeenCalledWith("used_at", null);
    expect(query.gt).toHaveBeenCalledWith("expires_at", now.toISOString());
    expect(query.select).toHaveBeenCalledWith("id");
  });

  it("rejects consumption without a token", async () => {
    const { from } = mockQuery();

    await expect(consumeRecoveryGrant(userId, undefined)).resolves.toBe(false);
    expect(from).not.toHaveBeenCalled();
  });
});
