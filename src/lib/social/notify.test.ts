import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/site-url", () => ({ siteUrl: () => "https://clinic.example" }));

const { loadSettings, sendEmail } = vi.hoisted(() => ({
  loadSettings: vi.fn(),
  sendEmail: vi.fn(),
}));
vi.mock("@/lib/booking/core", () => ({ loadSettings }));
vi.mock("@/lib/notify/send", () => ({ sendEmail }));

import { notifyPublishFailure, publishFailureEmail } from "./notify";

beforeEach(() => {
  loadSettings.mockReset();
  sendEmail.mockReset();
  sendEmail.mockResolvedValue({ ok: true });
});

it("builds a short, escaped failure email", () => {
  const email = publishFailureEmail({ platform: "x", title: "<b>Hello</b>", error: "Token expired" });
  expect(email.subject).toContain("X");
  expect(email.html).not.toContain("<b>Hello</b>");
  expect(email.html).toContain("&lt;b&gt;Hello&lt;/b&gt;");
  expect(email.text).toContain("Token expired");
  expect(`${email.html} ${email.text}`).toContain("https://clinic.example/dashboard/social");
});

it("emails the owner when a contact address is configured", async () => {
  loadSettings.mockResolvedValue({ site: { contact_email: "owner@clinic.example" }, priv: {} });

  await notifyPublishFailure({ platform: "instagram", title: "Launch", error: "Token expired" });

  expect(sendEmail).toHaveBeenCalledWith(
    "owner@clinic.example",
    expect.stringContaining("Instagram"),
    expect.stringContaining("Launch"),
    expect.stringContaining("Token expired"),
  );
});

it("does nothing when no contact address is configured", async () => {
  loadSettings.mockResolvedValue({ site: { contact_email: null }, priv: {} });

  await notifyPublishFailure({ platform: "x", title: "Launch", error: "Token expired" });

  expect(sendEmail).not.toHaveBeenCalled();
});

it("never throws when settings or delivery fail", async () => {
  loadSettings.mockRejectedValueOnce(new Error("db down"));
  await expect(notifyPublishFailure({ platform: "x", title: "t", error: "e" })).resolves.toBeUndefined();

  loadSettings.mockResolvedValueOnce({ site: { contact_email: "owner@clinic.example" }, priv: {} });
  sendEmail.mockRejectedValueOnce(new Error("provider down"));
  await expect(notifyPublishFailure({ platform: "x", title: "t", error: "e" })).resolves.toBeUndefined();

  loadSettings.mockResolvedValueOnce({ site: { contact_email: "owner@clinic.example" }, priv: {} });
  sendEmail.mockResolvedValueOnce({ ok: false, reason: "Email is not configured." });
  await expect(notifyPublishFailure({ platform: "x", title: "t", error: "e" })).resolves.toBeUndefined();
});
