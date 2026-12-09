import "server-only";
import { loadSettings } from "@/lib/booking/core";
import { sendEmail } from "@/lib/notify/send";
import { siteUrl } from "@/lib/site-url";
import { PLATFORM_LABELS } from "./platforms";
import type { Platform } from "./types";

export interface PublishFailureInput {
  platform: Platform;
  title: string;
  error: string;
}

export interface PublishFailureEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Short owner-facing email for a target that ran out of retries. */
export function publishFailureEmail(input: PublishFailureInput): PublishFailureEmail {
  const platform = PLATFORM_LABELS[input.platform];
  const title = input.title.trim() || "Untitled post";
  const url = `${siteUrl()}/dashboard/social`;
  const subject = `Could not publish to ${platform}`;
  const html = [
    `<p><strong>${platform}</strong> could not publish “${escapeHtml(title)}”.</p>`,
    `<p>${escapeHtml(input.error)}</p>`,
    `<p><a href="${escapeHtml(url)}">Open the social calendar</a></p>`,
  ].join("");
  const text = [
    `Could not publish "${title}" to ${platform}.`,
    "",
    input.error,
    "",
    `Open the social calendar: ${url}`,
  ].join("\n");
  return { subject, html, text };
}

/**
 * Emails the site contact address about a failed publish. Best effort: this is
 * a side channel, so it never throws and never changes the publish outcome.
 * Does nothing when no contact address is configured.
 */
export async function notifyPublishFailure(input: PublishFailureInput): Promise<void> {
  try {
    const { site } = await loadSettings();
    const to = site.contact_email?.trim();
    if (!to) return;
    const email = publishFailureEmail(input);
    const result = await sendEmail(to, email.subject, email.html, email.text);
    if (!result.ok) console.warn("[social] publish failure email was not sent:", result.reason);
  } catch {
    console.error("[social] could not send the publish failure email.");
  }
}
