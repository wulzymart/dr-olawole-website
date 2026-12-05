import { expect, it, vi } from "vitest";
import { getRecoveryAccess } from "./access";
import { verifyRecoveryGrant } from "@/lib/recovery-grant";

const cookie = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: cookie }) }));
vi.mock("@/lib/recovery-grant", () => ({ RECOVERY_GRANT_COOKIE: "dr_recovery_grant", verifyRecoveryGrant: vi.fn() }));

it("requires an active form cookie even for an existing login", async () => {
  cookie.mockReturnValue(undefined);
  expect(await getRecoveryAccess()).toBeNull();
  expect(verifyRecoveryGrant).not.toHaveBeenCalled();
  cookie.mockReturnValue({ value: "form-token" });
  vi.mocked(verifyRecoveryGrant).mockResolvedValue(false);
  expect(await getRecoveryAccess()).toBeNull();
  vi.mocked(verifyRecoveryGrant).mockResolvedValue(true);
  expect(await getRecoveryAccess()).toBe("form-token");
});
