import Link from "next/link";
import { notFound } from "next/navigation";
import { DateTime } from "luxon";
import { ArrowLeft, Video } from "lucide-react";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { bookings } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { readConsultationWorkspace } from "@/lib/consultations/service";
import { fmtDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { MODE_LABEL, type CalendarStatus, type RefundStatus } from "@/lib/types";
import { PageHeader } from "@/components/dashboard/page-header";
import { BookingStatusBadge, PaymentBadge } from "@/components/dashboard/status";
import { BookingActions } from "@/components/dashboard/booking-actions";
import { ConsultationWorkspace } from "@/components/dashboard/consultation-workspace";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

const CALENDAR: Record<CalendarStatus, { label: string; variant: "success" | "warning" | "danger" | "muted" } > = {
  none: { label: "No calendar event", variant: "muted" },
  pending: { label: "Sync pending", variant: "warning" },
  synced: { label: "On your calendar", variant: "success" },
  failed: { label: "Sync failed", variant: "danger" },
};

const REFUND: Record<RefundStatus, { label: string; variant: "success" | "warning" | "danger" | "muted" | "soft" }> = {
  none: { label: "No refund", variant: "muted" },
  pending: { label: "Refund in progress", variant: "warning" },
  succeeded: { label: "Refunded", variant: "success" },
  failed: { label: "Refund failed", variant: "danger" },
  manual: { label: "Refund by hand", variant: "warning" },
};

export default async function BookingDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) notFound();
  const { site } = await loadSettings();
  const [b] = await getDb().select().from(bookings).where(eq(bookings.id, id));
  if (!b) notFound();
  const consultation = await readConsultationWorkspace(b.id);
  const start = DateTime.fromISO(b.start_at).setZone(site.timezone);

  const rows: [string, React.ReactNode][] = [
    ["Email", <a key="e" className="underline underline-offset-4" href={`mailto:${b.patient_email}`}>{b.patient_email}</a>],
    ["Phone", <a key="p" className="underline underline-offset-4" href={`tel:${b.patient_phone}`}>{b.patient_phone}</a>],
    ["WhatsApp", b.patient_whatsapp ?? "Same as phone"],
    ["How", MODE_LABEL[b.meeting_mode]],
    ["Reference", b.reference],
    ["Fee", formatMoney(b.amount_minor, b.currency)],
    ["Paid with", b.payment_method ? b.payment_method.replace("_", " ") : "Not paid yet"],
    [
      "Video call",
      b.meeting_mode === "meet" ? (
        b.meeting_url ? (
          <Button key="j" asChild size="sm" variant="coral">
            <a href={b.meeting_url} target="_blank" rel="noopener noreferrer">
              <Video /> Join video call
            </a>
          </Button>
        ) : b.calendar_status === "failed" ? (
          "Link failed — Google could not create the Meet link. Send the patient a link manually."
        ) : (
          "Link on its way — the Meet link appears here once Google creates it."
        )
      ) : (
        "Not a video consultation"
      ),
    ],
    [
      "Google event",
      <span key="g" className="inline-flex flex-wrap items-center gap-2">
        <Badge variant={CALENDAR[b.calendar_status].variant}>{CALENDAR[b.calendar_status].label}</Badge>
        {b.google_event_id && b.meeting_mode !== "meet" && <span className="text-sm text-muted-foreground">Event {b.google_event_id} (no video link needed)</span>}
        {b.google_event_id && b.meeting_mode === "meet" && <span className="text-sm text-muted-foreground">Event {b.google_event_id}</span>}
      </span>,
    ],
    [
      "Refund",
      <span key="r" className="inline-flex flex-wrap items-center gap-2">
        <Badge variant={REFUND[b.refund_status].variant}>{REFUND[b.refund_status].label}</Badge>
        {b.refund_amount_minor != null && <span className="text-sm tabular-nums">{formatMoney(b.refund_amount_minor, b.currency)}</span>}
      </span>,
    ],
  ];

  return (
    <>
      <Link href="/dashboard/bookings" className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-coral-700 underline-offset-4 hover:underline">
        <ArrowLeft className="size-4" aria-hidden /> All consultations
      </Link>
      <PageHeader title={b.patient_name} description={`${b.service_name}, ${b.duration_minutes} min, ${fmtDateTime(b.start_at, site.timezone)}`}>
        <BookingStatusBadge status={b.status} />
        <PaymentBadge status={b.payment_status} />
      </PageHeader>

      {consultation.status === "ok" && (
        <ConsultationWorkspace key={b.id} bookingId={b.id} timezone={site.timezone} initial={consultation} />
      )}
      {consultation.status === "unavailable" && (
        <p role="status" className="mb-6 rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
          Consultation documentation is currently unavailable.
        </p>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card>
          <CardContent className="p-6">
            <dl className="grid gap-3">
              {rows.map(([k, v]) => (
                <div key={k} className="grid grid-cols-[7rem_1fr] gap-3">
                  <dt className="text-sm font-semibold text-muted-foreground">{k}</dt>
                  <dd className="break-words">{v}</dd>
                </div>
              ))}
            </dl>
            {b.reason && (
              <div className="mt-5 border-t pt-5">
                <p className="text-sm font-semibold text-muted-foreground">Reason for the visit</p>
                <p className="mt-1 whitespace-pre-wrap">{b.reason}</p>
              </div>
            )}
            {b.cancelled_reason && (
              <div className="mt-5 border-t pt-5">
                <p className="text-sm font-semibold text-muted-foreground">Cancelled</p>
                <p className="mt-1">{b.cancelled_reason}</p>
              </div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-6">
            <BookingActions
              id={b.id}
              status={b.status}
              paymentStatus={b.payment_status}
              refundStatus={b.refund_status}
              meetingMode={b.meeting_mode}
              meetingUrl={b.meeting_url}
              isUpcoming={DateTime.fromISO(b.start_at) > DateTime.now()}
              dateValue={start.toFormat("yyyy-MM-dd")}
              timeValue={start.toFormat("HH:mm")}
            />
          </CardContent>
        </Card>
      </div>
    </>
  );
}
