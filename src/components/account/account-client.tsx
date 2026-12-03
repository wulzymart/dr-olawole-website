"use client";

import Link from "next/link";
import { CalendarPlus, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/money";
import { MODE_LABEL, type Booking } from "@/lib/types";

export function BookingCard({ booking, timezone }: { booking: Booking; timezone: string }) {
  const when = new Date(booking.start_at).toLocaleString("en-NG", {
    timeZone: timezone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  return (
    <article className="rounded-3xl border border-border bg-white p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-xl font-semibold">{booking.service_name}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{when}</p>
        </div>
        <StatusBadge status={booking.status} />
      </div>
      <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">How</dt>
          <dd className="font-semibold">{MODE_LABEL[booking.meeting_mode]}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Amount</dt>
          <dd className="font-semibold">
            {booking.payment_status === "waived" ? "No charge" : formatMoney(booking.amount_minor, booking.currency)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Reference</dt>
          <dd className="font-semibold">{booking.reference}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Payment</dt>
          <dd className="font-semibold">{paymentLabel(booking)}</dd>
        </div>
      </dl>
      <div className="mt-5 flex flex-wrap gap-3">
        <Button asChild size="sm" variant="outline">
          <Link href={`/account/bookings/${booking.id}`}>View details</Link>
        </Button>
        {booking.status === "confirmed" && booking.meeting_mode === "meet" && booking.meeting_url && (
          <Button asChild size="sm" variant="coral">
            <a href={booking.meeting_url} target="_blank" rel="noopener noreferrer">
              <Video /> Join video call
            </a>
          </Button>
        )}
      </div>
    </article>
  );
}

export function BookingList({ bookings, timezone, empty }: { bookings: Booking[]; timezone: string; empty: string }) {
  if (bookings.length === 0) return <p className="text-muted-foreground">{empty}</p>;
  return (
    <div className="grid gap-5">
      {bookings.map((b) => (
        <BookingCard key={b.id} booking={b} timezone={timezone} />
      ))}
    </div>
  );
}

export function BookingDetail({ booking, timezone }: { booking: Booking; timezone: string }) {
  const when = new Date(booking.start_at).toLocaleString("en-NG", {
    timeZone: timezone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const paidAt = booking.paid_at
    ? new Date(booking.paid_at).toLocaleString("en-NG", {
        timeZone: timezone,
        day: "numeric",
        month: "long",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : null;

  return (
    <div className="grid gap-8">
      <dl className="divide-y divide-border rounded-3xl border border-border bg-white px-6">
        {(
          [
            ["Consultation", `${booking.service_name}, ${booking.duration_minutes} minutes`],
            ["When", when],
            ["How", MODE_LABEL[booking.meeting_mode]],
            ["Amount", booking.payment_status === "waived" ? "No charge" : formatMoney(booking.amount_minor, booking.currency)],
            ["Payment", paymentLabel(booking)],
            ["Reference", booking.reference],
          ] as [string, string][]
        ).map(([k, v]) => (
          <div key={k} className="grid gap-1 py-4 sm:grid-cols-[11rem_1fr] sm:gap-6">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-semibold">{v}</dd>
          </div>
        ))}
      </dl>

      {booking.status === "confirmed" && (
        <div className="flex flex-wrap gap-3">
          {booking.meeting_mode === "meet" &&
            (booking.meeting_url ? (
              <Button asChild size="lg" variant="coral">
                <a href={booking.meeting_url} target="_blank" rel="noopener noreferrer">
                  <Video /> Join video call
                </a>
              </Button>
            ) : (
              <p className="rounded-xl bg-mint-100 p-4 text-sm">Your video link is being prepared and will be emailed to you.</p>
            ))}
          <Button asChild size="lg" variant="outline">
            <a href={`/booking/${booking.reference}/calendar.ics`}>
              <CalendarPlus /> Add to calendar
            </a>
          </Button>
        </div>
      )}

      <section aria-labelledby="receipt" className="rounded-3xl border border-border bg-white p-6">
        <h2 id="receipt" className="font-display text-xl font-semibold">
          Receipt
        </h2>
        <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">Amount charged</dt>
            <dd className="font-semibold">
              {booking.payment_status === "waived" ? "No charge" : formatMoney(booking.amount_minor, booking.currency)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Currency</dt>
            <dd className="font-semibold">{booking.currency}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Payment method</dt>
            <dd className="font-semibold">{booking.payment_method ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Payment status</dt>
            <dd className="font-semibold">{paymentLabel(booking)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Payment reference</dt>
            <dd className="font-semibold">{booking.payment_reference ?? booking.reference}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Date paid</dt>
            <dd className="font-semibold">{paidAt ?? "—"}</dd>
          </div>
        </dl>
      </section>

      <section className="rounded-3xl border border-border bg-white p-6">
        <h2 className="font-display text-xl font-semibold">Change this appointment</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Self-serve reschedule and cancellation arrive in the next update. To move or cancel for now, reply to your
          confirmation email.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button asChild size="sm" variant="outline">
            <Link href="/book">Book another time</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}

function StatusBadge({ status }: { status: Booking["status"] }) {
  const tones: Record<Booking["status"], string> = {
    confirmed: "bg-emerald-100 text-emerald-900",
    completed: "bg-mint-100 text-pine-800",
    pending_payment: "bg-amber-100 text-amber-900",
    awaiting_verification: "bg-amber-100 text-amber-900",
    cancelled: "bg-stone-200 text-stone-700",
    expired: "bg-stone-200 text-stone-700",
    no_show: "bg-stone-200 text-stone-700",
  };
  const labels: Record<Booking["status"], string> = {
    confirmed: "Confirmed",
    completed: "Completed",
    pending_payment: "Payment pending",
    awaiting_verification: "Awaiting verification",
    cancelled: "Cancelled",
    expired: "Expired",
    no_show: "No show",
  };
  return (
    <span className={`rounded-full px-3 py-1 text-xs font-semibold ${tones[status]}`}>{labels[status]}</span>
  );
}

function paymentLabel(booking: Booking): string {
  if (booking.payment_status === "paid") return "Paid";
  if (booking.payment_status === "refunded") return "Refunded";
  if (booking.payment_status === "waived") return "Not required";
  if (booking.payment_status === "pending_verification") return "Awaiting verification";
  if (booking.payment_status === "failed") return "Failed";
  return "Not yet paid";
}
