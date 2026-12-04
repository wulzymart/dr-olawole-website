import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import BookingDetailPage from "./page";

const { readPublishedSummary, getPatientBooking, linkGuestBookingsToUser } = vi.hoisted(() => ({
  readPublishedSummary: vi.fn(),
  getPatientBooking: vi.fn(),
  linkGuestBookingsToUser: vi.fn(),
}));

vi.mock("next/link", () => ({ default: "a" }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("Not found"); } }));
vi.mock("@/lib/patient-auth", () => ({
  requirePatient: async () => ({
    supabase: {}, user: { id: "patient", email: "patient@example.com", email_confirmed_at: "2026-12-03" },
  }),
  getPatientBooking,
  linkGuestBookingsToUser,
}));
vi.mock("@/lib/consultations/service", () => ({ readPublishedSummary }));
vi.mock("@/lib/data", () => ({ getSite: async () => ({ timezone: "Africa/Lagos" }) }));
vi.mock("@/components/account/account-client", () => ({ BookingDetail: () => null }));

beforeAll(() => vi.stubGlobal("React", React));
afterAll(() => vi.unstubAllGlobals());

it("renders the shared summary as text on the owned booking", async () => {
  getPatientBooking.mockResolvedValue({ id: "booking", service_name: "Follow-up" });
  readPublishedSummary.mockResolvedValue({ status: "available", text: "First paragraph\n\n<em>Second paragraph</em>" });
  const page = await BookingDetailPage({ params: Promise.resolve({ id: "booking" }) });
  const html = renderToStaticMarkup(page);
  expect(readPublishedSummary).toHaveBeenCalledWith("booking");
  expect(html).toContain("Consultation summary");
  expect(html).toContain("&lt;em&gt;Second paragraph&lt;/em&gt;");
});

it("omits the summary section when nothing is shared", async () => {
  getPatientBooking.mockResolvedValue({ id: "booking", service_name: "Follow-up" });
  readPublishedSummary.mockResolvedValue({ status: "absent" });
  const page = await BookingDetailPage({ params: Promise.resolve({ id: "booking" }) });
  expect(renderToStaticMarkup(page)).not.toContain("Consultation summary");
});

it("rejects an unowned booking before reading documentation", async () => {
  getPatientBooking.mockResolvedValue(null);
  linkGuestBookingsToUser.mockResolvedValue(0);
  readPublishedSummary.mockClear();
  await expect(BookingDetailPage({ params: Promise.resolve({ id: "other-booking" }) })).rejects.toThrow("Not found");
  expect(readPublishedSummary).not.toHaveBeenCalled();
});

it("automatically links a verified guest's booking before reading its shared summary", async () => {
  getPatientBooking.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "booking", service_name: "Follow-up" });
  linkGuestBookingsToUser.mockResolvedValueOnce(1);
  readPublishedSummary.mockResolvedValue({ status: "available", text: "Shared with you" });

  const page = await BookingDetailPage({ params: Promise.resolve({ id: "booking" }) });
  expect(linkGuestBookingsToUser).toHaveBeenCalledWith({ email: "patient@example.com", userId: "patient" });
  expect(renderToStaticMarkup(page)).toContain("Shared with you");
});
