"use client";

import { useCallback, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarPlus, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cancelAction, getRescheduleSlots, rescheduleAction } from "@/app/actions/booking";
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

export function BookingDetail({ booking, timezone, nowIso }: { booking: Booking; timezone: string; nowIso: string }) {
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
              <p className="rounded-xl bg-mint-100 p-4 text-sm">
                {booking.calendar_status === "failed"
                  ? "Your video link could not be created automatically. I have been alerted and will send it before the session."
                  : "Your video link is being prepared and will be emailed to you."}
              </p>
            ))}
          <Button asChild size="lg" variant="outline">
            <a href={`/booking/${booking.reference}/calendar.ics?t=${booking.access_token}`}>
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

      <ManageBooking booking={booking} timezone={timezone} nowIso={nowIso} />
    </div>
  );
}

function dayKeyLocal(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function keyInZone(iso: string, tz: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

function timeInZone(iso: string, tz: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso)).toUpperCase();
}

/** Self-serve reschedule + cancel for a confirmed booking. Reschedule offers
 * real availability (grid + double-booking exclusion, same as a fresh
 * booking) and moves the patient to /account with a toast; cancel confirms
 * twice, then reports the refund outcome inline. */
function ManageBooking({ booking, timezone, nowIso }: { booking: Booking; timezone: string; nowIso: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [moving, setMoving] = useState(false);
  const [slotsByDay, setSlotsByDay] = useState<Record<string, string[]>>({});
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [newStart, setNewStart] = useState<string | null>(null);
  const reqId = useRef(0);

  const now = new Date(nowIso).getTime();
  const upcoming = booking.status === "confirmed" && new Date(booking.start_at).getTime() > now;
  const inside5h = upcoming && new Date(booking.start_at).getTime() - now < 5 * 3600 * 1000;

  const loadSlots = useCallback(async () => {
    const my = ++reqId.current;
    setLoadingSlots(true);
    const from = new Date();
    const pad = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
    const fmt = (d: Date) => dayKeyLocal(d);
    const res = await getRescheduleSlots({
      bookingId: booking.id,
      from: fmt(from),
      to: fmt(pad(from, 61)),
    });
    if (my !== reqId.current) return;
    if ("slots" in res) {
      const grouped: Record<string, string[]> = {};
      for (const iso of Object.values(res.slots).flat()) (grouped[keyInZone(iso, timezone)] ??= []).push(iso);
      for (const k of Object.keys(grouped)) grouped[k].sort();
      setSlotsByDay(grouped);
    } else {
      setNotice(res.error);
    }
    setLoadingSlots(false);
  }, [booking.id, timezone]);

  function beginMove() {
    setMoving(true);
    if (Object.keys(slotsByDay).length === 0 && !loadingSlots) void loadSlots();
  }

  function doReschedule() {
    if (!newStart) return;
    start(async () => {
      const r = await rescheduleAction({ bookingId: booking.id, newStartIso: newStart });
      if (r.ok) {
        window.location.assign(r.redirect);
        return;
      }
      setNotice(r.error);
    });
  }

  function doCancel() {
    start(async () => {
      const r = await cancelAction({ bookingId: booking.id });
      if (r.ok) {
        router.push("/account");
        return;
      }
      setNotice(r.error);
      setConfirmingCancel(false);
    });
  }

  if (!upcoming) {
    return (
      <section className="rounded-3xl border border-border bg-white p-6">
        <h2 className="font-display text-xl font-semibold">Change this appointment</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          This appointment can no longer be moved or cancelled online. To book again, pick a new time.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button asChild size="sm" variant="outline">
            <Link href="/book">Book another time</Link>
          </Button>
        </div>
      </section>
    );
  }

  const dayKeys = Object.keys(slotsByDay).sort();

  return (
    <section className="rounded-3xl border border-border bg-white p-6" aria-label="Change this appointment">
      <h2 className="font-display text-xl font-semibold">Change this appointment</h2>
      {notice && (
        <p role="alert" className="mt-3 rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
          {notice}
        </p>
      )}
      <div className="mt-4 grid gap-6">
        {inside5h ? (
          <p className="text-sm text-muted-foreground">
            This appointment starts within 5 hours, so it can no longer be moved online. You can still cancel below,
            or reply to your confirmation email and I will help.
          </p>
        ) : (
          <div className="grid gap-3">
            <h3 className="font-semibold">Move to another time</h3>
            {!moving ? (
              <Button size="sm" variant="outline" className="w-fit" onClick={beginMove}>
                Choose a new time
              </Button>
            ) : (
              <div className="grid gap-3">
                {loadingSlots && <p className="text-sm text-muted-foreground" aria-live="polite">Checking open times…</p>}
                {!loadingSlots && dayKeys.length === 0 && (
                  <p className="text-sm text-muted-foreground">No open times in the next 60 days. Try again later.</p>
                )}
                {dayKeys.slice(0, 14).map((day) => (
                  <details key={day} className="rounded-xl border border-border">
                    <summary className="cursor-pointer px-4 py-2 text-sm font-semibold">
                      {new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
                    </summary>
                    <div className="grid grid-cols-3 gap-2 p-4 sm:grid-cols-4">
                      {slotsByDay[day].map((iso) => (
                        <button
                          key={iso}
                          type="button"
                          onClick={() => setNewStart(iso)}
                          aria-pressed={newStart === iso}
                          className={
                            newStart === iso
                              ? "h-10 cursor-pointer rounded-lg border-2 border-pine-900 bg-pine-900 text-sm font-semibold tabular-nums text-cream"
                              : "h-10 cursor-pointer rounded-lg border-2 border-border bg-white text-sm font-semibold tabular-nums hover:border-pine-700"
                          }
                        >
                          {timeInZone(iso, timezone)}
                        </button>
                      ))}
                    </div>
                  </details>
                ))}
                <div className="flex flex-wrap gap-3">
                  <Button size="sm" disabled={pending || !newStart} onClick={doReschedule}>
                    {pending ? "Moving…" : "Move to this time"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => { setMoving(false); setNewStart(null); }}>
                    Keep my time
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
        <div className="grid gap-3 border-t border-border pt-6">
          <h3 className="font-semibold">Cancel this appointment</h3>
          <p className="text-sm text-muted-foreground">
            {booking.amount_minor === 0
              ? "Cancelling is free — no payment was taken."
              : "Cancel more than 24 hours before and you get a full refund; inside 24 hours a 20% fee applies."}
          </p>
          {!confirmingCancel ? (
            <Button size="sm" variant="outline" className="w-fit" disabled={pending} onClick={() => setConfirmingCancel(true)}>
              Cancel appointment
            </Button>
          ) : (
            <div className="grid gap-2">
              <p id="patient-cancel-confirm" className="text-sm font-semibold">Are you sure? This cannot be undone.</p>
              <div className="flex flex-wrap gap-3">
                <Button size="sm" variant="destructive" disabled={pending} onClick={doCancel}>
                  {pending ? "Cancelling…" : "Yes, cancel it"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmingCancel(false)}>
                  Keep my appointment
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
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
