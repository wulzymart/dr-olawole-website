import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPatientBookings, requirePatient } from "@/lib/patient-auth";
import { getSite } from "@/lib/data";
import { BookingDetail } from "@/components/account/account-client";

export const metadata: Metadata = { title: "Appointment details", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase, user } = await requirePatient(`/account/bookings/${id}`);
  const bookings = await getPatientBookings(supabase, user.id);
  const booking = bookings.find((b) => b.id === id);
  if (!booking) notFound();
  const site = await getSite();

  return (
    <div className="grid gap-6">
      <Link href="/account" className="text-sm text-muted-foreground underline underline-offset-4">
        ← Back to my appointments
      </Link>
      <h1 className="display-2">{booking.service_name}</h1>
      <BookingDetail booking={booking} timezone={site.timezone} />
    </div>
  );
}
