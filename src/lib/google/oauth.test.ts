import { afterEach, expect, it, vi } from "vitest";
import { getSecret } from "../secrets";
import { authorizeUrl, exchangeCodeForTokens } from "./oauth";

vi.mock("server-only", () => ({}));
vi.mock("../secrets", () => ({ getSecret: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("returns Google Calendar authorization to the dashboard origin in both OAuth steps", async () => {
  vi.stubEnv("SITE_URL", "https://public.example");
  vi.stubEnv("BETTER_AUTH_URL", "https://dashboard.example/");
  vi.mocked(getSecret).mockImplementation(async (key) => {
    if (key === "google_client_id") return "fixture-client";
    if (key === "google_client_secret") return "fixture-secret";
    return null;
  });
  const fetchToken = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: "fixture-token" }));
  vi.stubGlobal("fetch", fetchToken);
  const callback = "https://dashboard.example/api/auth/google/callback";

  const authorize = new URL(await authorizeUrl("fixture-state"));
  expect(authorize.searchParams.get("redirect_uri")).toBe(callback);

  await expect(exchangeCodeForTokens("fixture-code")).resolves.toEqual({ access_token: "fixture-token" });
  expect(fetchToken).toHaveBeenCalledOnce();
  const [url, request] = fetchToken.mock.calls[0];
  expect(url).toBe("https://oauth2.googleapis.com/token");
  expect(new URLSearchParams(String(request?.body)).get("redirect_uri")).toBe(callback);
});
