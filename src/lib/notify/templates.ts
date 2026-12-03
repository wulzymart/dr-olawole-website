import { DateTime } from "luxon";
import { formatMoney } from "../money";
import { buildIcs } from "../booking/calendar";
import { MODE_LABEL, type Booking, type SiteSettings } from "../types";
import { siteUrl } from "../utils";

export function whenText(startIso: string, tz: string) {
  return DateTime.fromISO(startIso).setZone(tz).toFormat("cccc d LLLL yyyy, h:mm a") + ` (${tz.replace("_", " ")})`;
}

function shell(site: SiteSettings, title: string, body: string) {
  return `<!doctype html><html><body style="margin:0;background:#faf7f0;font-family:Georgia,serif;color:#0b3b3c">
<div style="max-width:560px;margin:0 auto;padding:32px 20px">
<p style="font-family:Arial,sans-serif;font-size:14px;color:#4b6667;margin:0 0 24px">${site.doctor_name}</p>
<h1 style="font-size:26px;line-height:1.2;margin:0 0 16px">${title}</h1>
<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.6">${body}</div>
<p style="font-family:Arial,sans-serif;font-size:12px;color:#4b6667;margin-top:32px;border-top:1px solid #dcd6c8;padding-top:16px">
This service is for non-emergency advice. If you think you are having a medical emergency, go to the nearest hospital or call your local emergency number.</p>
</div></body></html>`;
}

/** Inline "Add to Google Calendar" link: our email + .ics is the patient's
 * only invite (Google's own invites are suppressed), so the mail links out
 * instead of promising a duplicate invite that never arrives. */
function googleCalendarUrl(b: Booking, site: SiteSettings) {
  const fmt = (iso: string) => DateTime.fromISO(iso).toUTC().toFormat("yyyyLLdd'T'HHmmss'Z'");
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `${b.service_name} with ${site.short_name}`,
    dates: `${fmt(b.start_at)}/${fmt(b.end_at)}`,
    details: `${MODE_LABEL[b.meeting_mode]}${b.meeting_url ? `\n${b.meeting_url}` : ""}\nReference ${b.reference}`,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function details(b: Booking, site: SiteSettings, hostUrl: string) {
  const link = `${siteUrl()}/booking/${b.reference}?t=${b.access_token}`;
  const icsUrl = `${siteUrl()}/booking/${b.reference}/calendar.ics?t=${b.access_token}`;
  const gUrl = googleCalendarUrl(b, site);
  const rows: [string, string][] = [
    ["Consultation", `${b.service_name}, ${b.duration_minutes} minutes`],
    ["When", whenText(b.start_at, site.timezone)],
    ["How", MODE_LABEL[b.meeting_mode]],
    ["Reference", b.reference],
  ];
  if (b.meeting_mode === "meet" && hostUrl) rows.push(["Join link", hostUrl]);
  const accountLine = b.user_id
    ? `<p><a href="${siteUrl()}/account" style="color:#b8401c">Manage in your account</a></p>`
    : "";
  const html =
    `<table style="border-collapse:collapse;width:100%">` +
    rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:6px 12px 6px 0;color:#4b6667;vertical-align:top">${k}</td><td style="padding:6px 0"><strong>${v}</strong></td></tr>`,
      )
      .join("") +
    `</table><p><a href="${link}" style="color:#b8401c">View your booking</a>${b.user_id ? ` · <a href="${siteUrl()}/account" style="color:#b8401c">Your account</a>` : ""}</p>` +
    `<p><a href="${gUrl}" style="color:#b8401c">Add to Google Calendar</a> · <a href="${icsUrl}" style="color:#b8401c">Download invite (.ics)</a></p>` +
    accountLine;
  const text =
    rows.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\nView your booking: ${link}` +
    (b.user_id ? `\nYour account: ${siteUrl()}/account` : "") +
    `\nAdd to Google Calendar: ${gUrl}\nDownload invite: ${icsUrl}`;
  return { html, text };
}

function howToJoin(b: Booking, meetUrl: string, phoneNote?: string | null) {
  const note = phoneNote ? ` ${phoneNote}` : "";
  if (b.meeting_mode === "phone") return `I will call you on ${b.patient_phone}.`;
  if (b.meeting_mode === "whatsapp") return `I will call you on WhatsApp (${b.patient_whatsapp || b.patient_phone}).`;
  void meetUrl;
  return `Use the join link at the start time.${note}`;
}

export interface BookingEmail {
  subject: string;
  html: string;
  text: string;
  ics: string;
}

export function confirmationMessage(b: Booking, site: SiteSettings, meetUrl: string, phoneNote?: string | null): BookingEmail {
  const d = details(b, site, meetUrl);
  return {
    subject: `Confirmed: ${b.service_name} on ${DateTime.fromISO(b.start_at).setZone(site.timezone).toFormat("d LLL, h:mm a")}`,
    html: shell(
      site,
      `Your consultation is confirmed, ${b.patient_name.split(" ")[0]}`,
      `<p>${howToJoin(b, meetUrl, phoneNote)}</p>${d.html}<p>Need to change the time? Reply to this message or contact me before the session.</p>`,
    ),
    text: `Your consultation is confirmed.\n${howToJoin(b, meetUrl, phoneNote)}\n\n${d.text}`,
    ics: buildIcs(b, site),
  };
}

export function rescheduleMessage(b: Booking, site: SiteSettings, meetUrl: string, phoneNote?: string | null): BookingEmail {
  const d = details(b, site, meetUrl);
  return {
    subject: `New time for your consultation (${b.reference})`,
    html: shell(
      site,
      `Your consultation has a new time, ${b.patient_name.split(" ")[0]}`,
      `<p>Your consultation is now <strong>${whenText(b.start_at, site.timezone)}</strong>. ${howToJoin(b, meetUrl, phoneNote)}</p>${d.html}<p>The attached invite and download link carry the new time — please replace any old calendar entry.</p>`,
    ),
    text: `Your consultation has a new time: ${whenText(b.start_at, site.timezone)}.\n${howToJoin(b, meetUrl, phoneNote)}\n\n${d.text}`,
    ics: buildIcs(b, site),
  };
}

export function cancellationMessage(b: Booking, site: SiteSettings, opts?: { refundMinor?: number | null }): BookingEmail {
  const d = details(b, site, b.meeting_url ?? "");
  const refund =
    opts?.refundMinor && opts.refundMinor > 0
      ? ` A refund of ${formatMoney(opts.refundMinor, b.currency)} has been started to your original payment method.`
      : b.amount_minor === 0
        ? " No payment was taken for this booking."
        : "";
  return {
    subject: `Your consultation has been cancelled (${b.reference})`,
    html: shell(
      site,
      `Your consultation is cancelled, ${b.patient_name.split(" ")[0]}`,
      `<p>Your consultation scheduled for <strong>${whenText(b.start_at, site.timezone)}</strong> has been cancelled.${refund}</p>${d.html}<p>To book again, reply to this message or book a new time on the website.</p>`,
    ),
    text: `Your consultation scheduled for ${whenText(b.start_at, site.timezone)} has been cancelled.${refund}\n\n${d.text}`,
    ics: buildIcs(b, site),
  };
}

export function reminderMessage(b: Booking, site: SiteSettings, meetUrl: string, hoursBefore: number) {
  const d = details(b, site, meetUrl);
  const lead =
    hoursBefore >= 24 ? "tomorrow" : hoursBefore >= 1 ? `in about ${hoursBefore} hour${hoursBefore === 1 ? "" : "s"}` : "in about 2 minutes";
  return {
    subject: `Reminder: your consultation is ${lead}`,
    html: shell(site, `Your consultation is ${lead}`, d.html),
    text: `Reminder: your consultation is ${lead}.\n\n${d.text}`,
  };
}

export function bankTransferMessage(b: Booking, site: SiteSettings, bank: Record<string, string | undefined>, holdUntil: string) {
  const link = `${siteUrl()}/booking/${b.reference}?t=${b.access_token}`;
  const amount = formatMoney(b.amount_minor, b.currency);
  const lines = [
    `Amount: ${amount}`,
    bank.bank_name && `Bank: ${bank.bank_name}`,
    bank.account_name && `Account name: ${bank.account_name}`,
    bank.account_number && `Account number: ${bank.account_number}`,
    `Use this reference: ${b.reference}`,
  ].filter(Boolean) as string[];
  return {
    subject: `Complete your booking: bank transfer details`,
    html: shell(
      site,
      "Complete your booking",
      `<p>Your time is held until <strong>${whenText(holdUntil, site.timezone)}</strong>. Send the transfer, then confirm on your booking page.</p><p>${lines.join("<br>")}</p><p><a href="${link}" style="color:#b8401c">Open your booking</a></p>`,
    ),
    text: `Your time is held until ${whenText(holdUntil, site.timezone)}.\n\n${lines.join("\n")}\n\nConfirm here: ${link}`,
  };
}

export function summaryMessage(b: Booking, site: SiteSettings, summaryHtml: string, summaryText: string) {
  return {
    subject: `Your consultation summary, ${b.service_name}`,
    html: shell(site, "Your consultation summary", summaryHtml),
    text: `Your consultation summary\n\n${summaryText}`,
  };
}
