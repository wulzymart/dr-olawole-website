import { expect, it, vi } from "vitest";
import { ensureFreshToken, type DirectAccount } from "./base";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/crypto", () => ({
  decrypt: (value: string) => value.replace(/^v1\./, ""),
  encrypt: (value: string) => `v1.${value}`,
}));

const NOW = () => new Date("2026-12-08T10:00:00Z");

function account(overrides: Partial<DirectAccount> = {}): DirectAccount {
  return {
    id: "a1", platform: "x", externalId: "x1", accessTokenCiphertext: "v1.old",
    refreshTokenCiphertext: null, tokenExpiresAt: null, metadata: {},
    ...overrides,
  };
}

it("refreshes a token that expires within five minutes", async () => {
  const save = vi.fn(async () => {});
  const refresh = vi.fn(async () => ({ access_token: "new", expires_in: 3600 }));
  const token = await ensureFreshToken({
    id: "a1", platform: "x", externalId: "x1", accessTokenCiphertext: "v1.old", refreshTokenCiphertext: "v1.refresh",
    tokenExpiresAt: "2026-12-08T10:02:00.000Z", metadata: {},
  }, { refresh, save, now: () => new Date("2026-12-08T10:00:00Z") });
  expect(token).toBe("new");
  expect(refresh).toHaveBeenCalledWith("refresh");
  expect(save).toHaveBeenCalledWith("a1", expect.objectContaining({ accessToken: "new" }));
});

it("reuses a token with more than five minutes left", async () => {
  const refresh = vi.fn();
  const token = await ensureFreshToken({
    id: "a1", platform: "x", externalId: "x1", accessTokenCiphertext: "v1.old", refreshTokenCiphertext: null,
    tokenExpiresAt: "2026-12-08T12:00:00.000Z", metadata: {},
  }, { refresh, now: () => new Date("2026-12-08T10:00:00Z") });
  expect(token).toBe("old");
  expect(refresh).not.toHaveBeenCalled();
});

it("asks for a reconnect when an expired token has no refresh token", async () => {
  const refresh = vi.fn();
  const error = await ensureFreshToken(
    account({ tokenExpiresAt: "2026-12-08T09:00:00.000Z" }),
    { refresh, now: NOW },
  ).catch((e: unknown) => e);
  expect(error).toMatchObject({ status: 409, message: "Reconnect this account to keep publishing." });
  expect(refresh).not.toHaveBeenCalled();
});

it("refreshes a token with no stored expiry when a refresh token exists", async () => {
  const refresh = vi.fn(async () => ({ access_token: "new", expires_in: 3600 }));
  const token = await ensureFreshToken(
    account({ refreshTokenCiphertext: "v1.refresh" }),
    { refresh, save: vi.fn(async () => {}), now: NOW },
  );
  expect(token).toBe("new");
  expect(refresh).toHaveBeenCalledWith("refresh");
});

it("reuses a token with no stored expiry and no refresh token", async () => {
  const refresh = vi.fn();
  const token = await ensureFreshToken(account(), { refresh, now: NOW });
  expect(token).toBe("old");
  expect(refresh).not.toHaveBeenCalled();
});

it("saves the new expiry and a rotated refresh token", async () => {
  const save = vi.fn(async () => {});
  const refresh = vi.fn(async () => ({ access_token: "new", refresh_token: "rotated", expires_in: 3600 }));
  await ensureFreshToken(
    account({ tokenExpiresAt: "2026-12-08T10:01:00.000Z", refreshTokenCiphertext: "v1.refresh" }),
    { refresh, save, now: NOW },
  );
  expect(save).toHaveBeenCalledWith("a1", {
    accessToken: "new",
    refreshToken: "rotated",
    expiresAt: "2026-12-08T11:00:00.000Z",
  });
});
