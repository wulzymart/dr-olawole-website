import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { CalendarPlus, CheckCircle2, Clock, Video, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResumePayment } from "@/components/booking/resume-payment";
import { getBookingByToken, loadSettings, settlePayment, enabledMethods } from "@/lib/booking/core";
import { paystackVerify } from "@/lib/payments/paystack";
import { flutterwaveVerifyByReference } from "@/lib/payments/flutterwave";
import { formatMoney } from "@/lib/money";
import { MODE_LABEL, type Booking } from "@/lib/types";

export const metadata: Metadata = { title: "Your booking", robots: { index: false, follow: false } };

async function refreshIfPaid(b: Booking): Promise<Booking> {
  if (!["pending_payment", "expired"].includes(b.status) || (b.payment_method !== "paystack" && b.payment_method !== "flutterwave")) return b;
  try {
    const v = b.payment_method === "paystack" ? await paystackVerify(b.reference) : await flutterwaveVerifyByReference(b.reference);
    if (v?.paid) {
      await settlePayment({ reference: b.reference, provider: b.payment_method, paidAmountMinor: v.amountMinor, paidCurrency: v.currency, providerReference: v.providerReference });
      const fresh = await getBookingByToken(b.reference, b.access_token);
      return fresh ?? b;
    }
  } catch {}
  return b;
}

export default async function BookingPage({
  params,
  searchParams,
}: {
  params: Promise<{ reference: string }>;
  searchParams: Promise<{ t?: string }>;
}) {
  const [{ reference }, { t }] = await Promise.all([params, searchParams]);
  const found = t ? await getBookingByToken(reference, t) : null;
  if (!found) notFound();
  const b = await refreshIfPaid(found);
  const { site, priv } = await loadSettings();
  const methods = await enabledMethods(priv, b.currency);

  const when = DateTime.fromISO(b.start_at).setZone(site.timezone);
  const patientZone = b.patient_timezone && b.patient_timezone !== site.timezone ? DateTime.fromISO(b.start_at).setZone(b.patient_timezone) : null;

  const state = (() => {
    switch (b.status) {
      case "confirmed":
        return { icon: CheckCircle2, tone: "text-emerald-700", title: "You are booked in", body: "A confirmation has been sent to your email." };
      case "completed":
        return { icon: CheckCircle2, tone: "text-emerald-700", title: "Consultation complete", body: "A confirmation has been sent to your email." };
      case "pending_payment":
        return { icon: Clock, tone: "text-pine-700", title: "Payment not completed yet", body: "Your time is held for a short while." };
      case "awaiting_verification":
        return { icon: Clock, tone: "text-pine-700", title: "Payment is being verified", body: "We are checking your payment. You will be confirmed once it clears." };
      case "no_show":
        return { icon: XCircle, tone: "text-destructive", title: "Marked as not attended", body: "This consultation was recorded as a no-show. Reply to your confirmation email if that is wrong." };
      case "expired":
        return { icon: XCircle, tone: "text-destructive", title: "This hold has expired", body: "You are welcome to book another time." };
      case "cancelled":
        return b.payment_status === "paid"
          ? { icon: XCircle, tone: "text-destructive", title: "This booking was cancelled", body: "Your payment arrived after the time was taken. I have been notified and will contact you about a refund." }
          : { icon: XCircle, tone: "text-destructive", title: "This booking was cancelled", body: "You are welcome to book another time." };
    }
  })();
  const Icon = state.icon;

  return (
    <div className="mx-auto max-w-3xl px-5 py-14 sm:px-8 lg:py-20">
      <div className="flex items-start gap-4">
        <Icon className={`mt-1.5 size-9 shrink-0 ${state.tone}`} />
        <div>
          <h1 className="display-2">{state.title}</h1>
          <p className="lede mt-3">{state.body}</p>
        </div>
      </div>

      <dl className="mt-10 divide-y divide-border rounded-3xl border border-border bg-white px-6">
        {[
          ["Consultation", `${b.service_name}, ${b.duration_minutes} minutes`],
          ["When", `${when.toFormat("cccc d LLLL yyyy, h:mm a")} (${site.timezone.replace("_", " ")})`],
          ...(patientZone ? [["In your time zone", patientZone.toFormat("cccc d LLLL, h:mm a")]] : []),
          ["How", MODE_LABEL[b.meeting_mode]],
          ["Amount", b.payment_status === "waived" ? "No charge" : formatMoney(b.amount_minor, b.currency)],
          ["Payment", b.payment_status === "paid" ? "Paid" : b.payment_status === "pending_verification" ? "Awaiting verification" : b.payment_status === "waived" ? "Not required" : "Not yet paid"],
          ["Reference", b.reference],
        ].map(([k, v]) => (
          <div key={k} className="grid gap-1 py-4 sm:grid-cols-[11rem_1fr] sm:gap-6">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-semibold">{v}</dd>
          </div>
        ))}
      </dl>

      {b.status === "confirmed" && (
        <div className="mt-8 flex flex-wrap gap-3">
          {b.meeting_mode === "meet" && b.meeting_url && (
            <Button asChild size="lg" variant="coral"><a href={b.meeting_url} target="_blank" rel="noopener noreferrer"><Video />Join video call</a></Button>
          )}
          {b.meeting_mode === "meet" && !b.meeting_url && b.calendar_status === "failed" && (
            <p className="rounded-xl bg-mint-100 p-4 text-sm">Your video link could not be created automatically. I have been alerted and will send it before the session.</p>
          )}
          {b.meeting_mode === "meet" && !b.meeting_url && b.calendar_status !== "failed" && (
            <p className="rounded-xl bg-mint-100 p-4 text-sm">Your video link is being prepared and will be emailed before the session.</p>
          )}
          {b.meeting_mode === "phone" && <p className="rounded-xl bg-mint-100 p-4 text-sm">I will call you on {b.patient_phone}.{priv.phone_instructions ? ` ${priv.phone_instructions}` : ""}</p>}
          {b.meeting_mode === "whatsapp" && <p className="rounded-xl bg-mint-100 p-4 text-sm">I will call you on WhatsApp ({b.patient_whatsapp || b.patient_phone}).</p>}
          <Button asChild size="lg" variant="outline"><a href={`/booking/${b.reference}/calendar.ics?t=${b.access_token}`}><CalendarPlus />Add to calendar</a></Button>
        </div>
      )}

      {b.status === "pending_payment" && (
        <div className="mt-8 grid gap-4">
          <p className="text-sm text-muted-foreground">
            Your time is held{b.hold_expires_at ? ` until ${DateTime.fromISO(b.hold_expires_at).setZone(site.timezone).toFormat("h:mm a")} (${site.timezone.replace("_", " ")})` : ""}.
            Pay to confirm it, or release it if you want to choose another time.
          </p>
          {(b.payment_method === "paystack" || b.payment_method === "flutterwave") && methods.includes(b.payment_method) ? (
            <ResumePayment
              reference={b.reference}
              token={b.access_token}
              method={b.payment_method}
              methodLabel={b.payment_method === "paystack" ? "Paystack" : "Flutterwave"}
            />
          ) : (
            <p className="rounded-xl bg-mint-100 p-4 text-sm">
              Online payment is not available right now. Please contact the doctor to complete this booking.
            </p>
          )}
          <div>
            <Button asChild size="lg" variant="outline"><Link href={`/booking/${b.reference}?t=${b.access_token}`}>Check payment status</Link></Button>
          </div>
        </div>
      )}

      {(b.status === "expired" || b.status === "cancelled") && (
        <Button asChild size="lg" className="mt-8"><Link href="/book">Book another time</Link></Button>
      )}

      <p className="mt-12 text-sm text-muted-foreground">
        Need to change something? {site.contact_email ? <>Email <a className="underline" href={`mailto:${site.contact_email}`}>{site.contact_email}</a>.</> : "Reply to your confirmation email."} For emergencies, go to the nearest hospital.
      </p>
    </div>
  );
}
