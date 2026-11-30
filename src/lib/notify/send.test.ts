import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSecret } from "../secrets";
import { sendAuthEmail, sendEmail } from "./send";

vi.mock("server-only", () => ({}));
vi.mock("../secrets", () => ({ getSecret: vi.fn() }));

const fetchMock = vi.fn<typeof fetch>();

describe("Resend delivery", () => {
  beforeEach(() => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Dr Olawole <hello@example.com>");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    vi.mocked(getSecret).mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends authentication email with environment credentials", async () => {
    await expect(sendAuthEmail("admin@example.com", "Reset password", "<p>Reset</p>", "Reset")).resolves.toEqual({ ok: true });

    expect(getSecret).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({
      method: "POST",
      headers: { Authorization: "Bearer re_test", "Content-Type": "application/json" },
      body: expect.stringContaining('"to":["admin@example.com"]'),
    }));
  });

  it.each(["RESEND_API_KEY", "EMAIL_FROM"])("does not send when %s is missing", async (name) => {
    vi.stubEnv(name, "");

    await expect(sendAuthEmail("admin@example.com", "Reset password", "<p>Reset</p>", "Reset")).resolves.toEqual({
      ok: false,
      reason: "Email is not configured.",
    });
    expect(getSecret).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a typed failure for provider errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));

    await expect(sendAuthEmail("admin@example.com", "Reset password", "<p>Reset</p>", "Reset")).resolves.toEqual({
      ok: false,
      reason: "Email provider replied 503.",
    });
  });

  it("returns a typed failure for network errors", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network unavailable"));

    await expect(sendAuthEmail("admin@example.com", "Reset password", "<p>Reset</p>", "Reset")).resolves.toEqual({
      ok: false,
      reason: "Email provider could not be reached.",
    });
  });

  it("keeps dashboard secrets and provider-status errors for booking email", async () => {
    vi.mocked(getSecret).mockImplementation(async (key) =>
      key === "resend_api_key" ? "re_dashboard" : "Dashboard <dashboard@example.com>",
    );
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));

    await expect(sendEmail("patient@example.com", "Booking", "<p>Booked</p>", "Booked")).resolves.toEqual({
      ok: false,
      reason: "Email provider replied 429.",
    });
    expect(getSecret).toHaveBeenCalledWith("resend_api_key");
    expect(getSecret).toHaveBeenCalledWith("email_from");
    expect(fetchMock).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({
      headers: { Authorization: "Bearer re_dashboard", "Content-Type": "application/json" },
    }));
  });
});
