import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { exchangeRecoveryLink } from "@/lib/recovery-grant";
import { GET } from "./route";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/recovery-grant", () => ({
  RECOVERY_GRANT_COOKIE: "dr_recovery_grant", RECOVERY_GRANT_TTL_SECONDS: 900, exchangeRecoveryLink: vi.fn(),
}));
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

const request = (query: string) => new NextRequest(`https://incoming.example/auth/callback?${query}`);

it.each(["type=recovery", "type=signup&token=abc", "code=123"])("rejects malformed callback %s", async (query) => {
  expect((await GET(request(query))).headers.get("location")).toContain("/forgot-password?error=expired");
  expect(exchangeRecoveryLink).not.toHaveBeenCalled();
});

it("handles an invalid link or unavailable database without leaking details", async () => {
  vi.mocked(exchangeRecoveryLink).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("sensitive detail"));
  expect((await GET(request("token=abc&type=recovery"))).headers.get("location")).toContain("error=expired");
  expect((await GET(request("token=abc&type=recovery"))).headers.get("location")).toContain("error=unavailable");
});

it("sets a short-lived form-only cookie and uses the configured origin", async () => {
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://build.example");
  vi.stubEnv("BETTER_AUTH_URL", "https://auth.example");
  vi.stubEnv("SITE_URL", "https://site.example/");
  vi.mocked(exchangeRecoveryLink).mockResolvedValueOnce("form-grant");
  const response = await GET(request("token=abc&type=recovery"));
  expect(response.headers.get("location")).toBe("https://site.example/reset-password");
  expect(response.cookies.get("dr_recovery_grant")).toMatchObject({
    value: "form-grant", path: "/reset-password", httpOnly: true, sameSite: "lax", maxAge: 900,
  });
});

it("uses the runtime Better Auth origin when SITE_URL is unset", async () => {
  vi.stubEnv("SITE_URL", "");
  vi.stubEnv("BETTER_AUTH_URL", "https://auth.example/");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://build.example");
  const response = await GET(request("type=recovery"));
  expect(response.headers.get("location")).toBe("https://auth.example/forgot-password?error=expired");
});
