"use server";

import { headers } from "next/headers";
import { claimSpeakingEnquiry } from "@/lib/auth-attempt-limit";
import { getSite } from "@/lib/data";
import { sendEmail } from "@/lib/notify/send";
import { speakingEnquiryInput } from "@/lib/speaking";

export type SpeakingEnquiryResult = { ok: true } | { ok: false; error: string };

function escapeHtml(value: string) {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return value.replace(/[&<>"']/g, (char) => entities[char] ?? char);
}

/**
 * Public speaking enquiry. The honeypot is part of the schema, and the
 * DB-backed limiter runs before anything is sent, so a bot or an exhausted
 * source never causes an email.
 */
export async function sendSpeakingEnquiry(raw: unknown): Promise<SpeakingEnquiryResult> {
  const parsed = speakingEnquiryInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Check the form and try again." };
  if (!(await claimSpeakingEnquiry(await headers()))) {
    return { ok: false, error: "Too many requests. Try again later." };
  }

  const site = await getSite();
  const to = site.speaking.enquiry_email || site.contact_email;
  if (!to) return { ok: false, error: "Enquiries are not configured yet." };

  const { name, email, organisation, topic, message } = parsed.data;
  const subject = `Speaking enquiry: ${(topic || organisation || name).replace(/\s+/g, " ").trim()}`;
  const details = [
    ["Name", name],
    ["Email", email],
    ["Organisation", organisation],
    ["Topic", topic],
  ].filter(([, value]) => value) as [string, string][];
  const text = [
    ...details.map(([label, value]) => `${label}: ${value}`),
    "",
    message,
    "",
    `Reply to: ${email}`,
  ].join("\n");
  const html = [
    "<h1>Speaking enquiry</h1>",
    "<dl>",
    ...details.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`),
    "</dl>",
    `<p>${escapeHtml(message).replace(/\n/g, "<br>")}</p>`,
    `<p>Reply to <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>.</p>`,
  ].join("");

  const sent = await sendEmail(to, subject, html, text);
  return sent.ok ? { ok: true } : { ok: false, error: "Could not send the enquiry. Please email me directly." };
}
