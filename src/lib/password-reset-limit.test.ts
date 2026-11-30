import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminClient } from "./supabase/admin";
import { claimPasswordResetRequest } from "./password-reset-limit";

vi.mock("server-only", () => ({}));
vi.mock("./supabase/admin", () => ({ createAdminClient: vi.fn() }));

const userId = "11111111-1111-4111-8111-111111111111";

function mockRpc(result: { data: unknown; error: unknown }) {
  const rpc = vi.fn().mockResolvedValue(result);
  vi.mocked(createAdminClient).mockReturnValue({
    rpc,
  } as unknown as ReturnType<typeof createAdminClient>);
  return rpc;
}

describe("claimPasswordResetRequest", () => {
  beforeEach(() => {
    vi.mocked(createAdminClient).mockReset();
  });

  it("allows a request when the database claim succeeds", async () => {
    const rpc = mockRpc({ data: "allowed", error: null });

    await expect(claimPasswordResetRequest(userId)).resolves.toBe("allowed");
    expect(rpc).toHaveBeenCalledWith("claim_password_reset_request", { p_user_id: userId });
  });

  it("treats a cooldown rejection as throttled", async () => {
    mockRpc({ data: "cooldown", error: null });

    await expect(claimPasswordResetRequest(userId)).resolves.toBe("throttled");
  });

  it("treats a daily-cap rejection as throttled", async () => {
    mockRpc({ data: "daily_cap", error: null });

    await expect(claimPasswordResetRequest(userId)).resolves.toBe("throttled");
  });

  it("fails closed on an unknown database result", async () => {
    mockRpc({ data: null, error: null });

    await expect(claimPasswordResetRequest(userId)).resolves.toBe("throttled");
  });

  it("returns a safe error result when the database call fails", async () => {
    mockRpc({ data: null, error: { message: "database unavailable" } });

    await expect(claimPasswordResetRequest(userId)).resolves.toBe("error");
  });

  it("returns a safe error result when the database call throws", async () => {
    const rpc = vi.fn().mockRejectedValue(new Error("network unavailable"));
    vi.mocked(createAdminClient).mockReturnValue({
      rpc,
    } as unknown as ReturnType<typeof createAdminClient>);

    await expect(claimPasswordResetRequest(userId)).resolves.toBe("error");
  });
});
