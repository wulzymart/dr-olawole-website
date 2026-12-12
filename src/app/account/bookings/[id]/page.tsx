import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPatientBooking, linkGuestBookingsToUser, requirePatient } from "@/lib/patient-auth";
import { getSite } from "@/lib/data";
import { BookingDetail } from "@/components/account/account-client";
import { readPublishedSummary } from "@/lib/consultations/service";

export const metadata: Metadata = { title: "Appointment details", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user } = await requirePatient(`/account/bookings/${id}`);
  let booking = await getPatientBooking(user.id, id);
  if (!booking && user.email && user.emailVerified) {
    await linkGuestBookingsToUser({ email: user.email, userId: user.id });
    booking = await getPatientBooking(user.id, id);
  }
  if (!booking) notFound();
  const [site, summary] = await Promise.all([getSite(), readPublishedSummary(booking.id)]);

  return (
    <div className="grid gap-6">
      <Link href="/account" className="text-sm text-muted-foreground underline underline-offset-4">
        ← Back to my appointments
      </Link>
      <h1 className="display-2">{booking.service_name}</h1>
      <BookingDetail booking={booking} timezone={site.timezone} nowIso={new Date().toISOString()} />
      {summary.status === "available" && (
        <section aria-labelledby="consultation-summary" className="grid gap-3 rounded-2xl border bg-white p-6">
          <h2 id="consultation-summary" className="font-display text-xl font-semibold">Consultation summary</h2>
          <p className="whitespace-pre-wrap break-words">{summary.text}</p>
        </section>
      )}
      {summary.status === "unavailable" && (
        <p className="text-sm text-muted-foreground">We couldn’t load your consultation summary. Please try again later.</p>
      )}
    </div>
  );
}
