import "server-only";
import { getSecret } from "../secrets";
import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { siteSettings } from "../db/schema";
import type { PrivateSettings } from "../types";

type EmailDeliveryResult = { ok: true } | { ok: false; reason: string };

export interface EmailAttachment {
  /** Display name, e.g. `CON-ABC123.ics`. */
  filename: string;
  /** Raw file content; encoded to base64 for the provider. */
  content: string;
}

interface EmailOptions {
  attachments?: EmailAttachment[];
}

async function deliverWithResend(
  key: string,
  from: string,
  to: string,
  subject: string,
  html: string,
  text: string,
  opts?: EmailOptions,
): Promise<EmailDeliveryResult> {
  try {
    const attachments = opts?.attachments?.map((a) => ({
      filename: a.filename,
      content: Buffer.from(a.content, "utf8").toString("base64"),
    }));
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, html, text, ...(attachments ? { attachments } : {}) }),
    });
    if (!res.ok) return { ok: false, reason: `Email provider replied ${res.status}.` };
    return { ok: true };
  } catch {
    return { ok: false, reason: "Email provider could not be reached." };
  }
}

/** Never throws: every failure path resolves a typed failure, so a broken
 * mail key can never break a paid booking flow. */
export async function sendEmail(
  to: string,
  subject: string,
  html: string,
  text: string,
  opts?: EmailOptions,
): Promise<EmailDeliveryResult> {
  try {
    const [key, from] = await Promise.all([getSecret("resend_api_key"), getSecret("email_from")]);
    if (!key || !from) return { ok: false as const, reason: "Email is not configured." };
    return deliverWithResend(key, from, to, subject, html, text, opts);
  } catch (e) {
    console.error("sendEmail failed", e instanceof Error ? e.message : e);
    return { ok: false as const, reason: "Email is not configured." };
  }
}

/** Authentication email must work before dashboard integration settings exist. */
export async function sendAuthEmail(to: string, subject: string, html: string, text: string): Promise<EmailDeliveryResult> {
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!key || !from) return { ok: false, reason: "Email is not configured." };
  return deliverWithResend(key, from, to, subject, html, text);
}

/** Digits only, with a Nigerian 0-prefix converted to +234 form. */
export function normalizePhone(raw: string) {
  const d = raw.replace(/[^\d]/g, "");
  if (d.startsWith("0") && d.length === 11) return `234${d.slice(1)}`;
  return d;
}

export async function sendWhatsApp(to: string, message: string) {
  const [token, phoneId, template] = await Promise.all([
    getSecret("whatsapp_token"),
    getSecret("whatsapp_phone_id"),
    getSecret("whatsapp_template"),
  ]);
  if (!token || !phoneId) return { ok: false as const, reason: "WhatsApp is not configured." };
  // Messages we start ourselves must use an approved template (one body
  // variable). Free-form text only works inside a 24 hour reply window.
  const body = template
    ? {
        messaging_product: "whatsapp",
        to: normalizePhone(to),
        type: "template",
        template: {
          name: template,
          language: { code: "en" },
          components: [{ type: "body", parameters: [{ type: "text", text: message.replace(/\s*\n\s*/g, " | ").slice(0, 900) }] }],
        },
      }
    : { messaging_product: "whatsapp", to: normalizePhone(to), type: "text", text: { body: message } };
  const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) return { ok: false as const, reason: `WhatsApp replied ${res.status}.` };
  return { ok: true as const };
}

export interface PatientMessage {
  subject: string;
  html: string;
  text: string;
  /** Calendar invite attached to the email when present (Resend attachment). */
  ics?: EmailAttachment;
}

export interface DeliveryResult {
  ok: boolean;
  reason?: string;
}

export interface PatientDelivery {
  email?: DeliveryResult;
  whatsapp?: DeliveryResult;
}

/** Sends over each enabled channel. Failures are logged, never thrown, so a
 * broken email key can never block a paid booking from confirming. Returns
 * what each channel did, so callers that need to retry (reminders) can. */
export async function notifyPatient(
  settings: Pick<PrivateSettings, "notify">,
  patient: { email: string; whatsapp: string | null; phone: string },
  msg: PatientMessage,
): Promise<PatientDelivery> {
  const jobs: { channel: "email" | "whatsapp"; run: Promise<unknown> }[] = [];
  if (settings.notify.email) {
    jobs.push({ channel: "email", run: sendEmail(patient.email, msg.subject, msg.html, msg.text, msg.ics ? { attachments: [msg.ics] } : undefined) });
  }
  if (settings.notify.whatsapp) jobs.push({ channel: "whatsapp", run: sendWhatsApp(patient.whatsapp || patient.phone, msg.text) });
  const settled = await Promise.allSettled(jobs.map((job) => job.run));
  const delivery: PatientDelivery = {};
  settled.forEach((result, i) => {
    const channel = jobs[i].channel;
    if (result.status === "rejected") {
      console.error("notify failed", result.reason);
      delivery[channel] = { ok: false, reason: "Delivery failed." };
      return;
    }
    const value = result.value as { ok?: boolean; reason?: string } | undefined;
    const ok = value?.ok !== false;
    delivery[channel] = { ok, ...(value?.reason ? { reason: value.reason } : {}) };
    if (!ok) console.warn("notify skipped", value?.reason);
  });
  return delivery;
}

export async function notifyDoctor(subject: string, text: string) {
  try {
    const [data] = await getDb().select({ contact_email: siteSettings.contact_email })
      .from(siteSettings).where(eq(siteSettings.id, 1));
    if (!data?.contact_email) return;
    await sendEmail(data.contact_email, subject, `<p>${text.replace(/\n/g, "<br>")}</p>`, text);
  } catch {
    console.error("Could not send doctor notification.");
  }
}
