"use server";

import { headers } from "next/headers";
import { eq, sql } from "drizzle-orm";
import { claimNewsletter } from "@/lib/auth-attempt-limit";
import { getDb } from "@/lib/db";
import { subscribers } from "@/lib/db/schema";
import { newToken, newsletterInput, normaliseSubscriberEmail, subscriberStatusAfter } from "@/lib/newsletter";
import { newsletterConfirmation } from "@/lib/notify/templates";
import { sendEmail } from "@/lib/notify/send";
import { absoluteSiteUrl } from "@/lib/site-metadata";

export type NewsletterResult = { ok: true } | { ok: false; error: string };

/**
 * Public sign-up. Always answers success for an address that is already on the
 * list, so the form cannot be used to check who is subscribed.
 */
export async function subscribeToNewsletter(raw: unknown): Promise<NewsletterResult> {
  const parsed = newsletterInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Enter a valid email address." };
  if (!(await claimNewsletter(await headers()))) {
    return { ok: false, error: "Too many requests. Try again in a few minutes." };
  }
  const email = normaliseSubscriberEmail(parsed.data.email);
  try {
    const db = getDb();
    const [existing] = await db
      .select({ id: subscribers.id, status: subscribers.status })
      .from(subscribers)
      .where(sql`lower(${subscribers.email}) = ${email}`);
    if (existing?.status === "confirmed") return { ok: true };

    const confirmToken = newToken();
    const unsubscribeToken = newToken();
    const status = subscriberStatusAfter(existing?.status ?? null);
    const row = {
      email,
      status,
      confirm_token: confirmToken,
      unsubscribe_token: unsubscribeToken,
      confirmed_at: null,
      unsubscribed_at: null,
      updated_at: new Date().toISOString(),
    };
    if (existing) {
      await db.update(subscribers).set(row).where(eq(subscribers.id, existing.id));
    } else {
      const inserted = await db
        .insert(subscribers)
        .values({ ...row, source: parsed.data.source })
        .onConflictDoNothing()
        .returning({ id: subscribers.id });
      // Another request won the race; rotate that row instead of failing.
      if (inserted.length === 0) {
        await db.update(subscribers).set(row).where(sql`lower(${subscribers.email}) = ${email}`);
      }
    }

    const message = newsletterConfirmation(absoluteSiteUrl(`/newsletter/confirm?token=${confirmToken}`));
    const sent = await sendEmail(email, message.subject, message.html, message.text);
    if (!sent.ok) {
      console.error("Newsletter confirmation email failed:", sent.reason);
      return { ok: false, error: "Could not send the confirmation email. Please try again." };
    }
  } catch {
    console.error("Newsletter subscription failed.");
    return { ok: false, error: "Could not save your subscription. Please try again." };
  }
  return { ok: true };
}
