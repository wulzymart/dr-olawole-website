import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { SubscriberStatus } from "./types";

export const newsletterInput = z.object({
  email: z.email().max(254),
  source: z.string().trim().max(40).default("site"),
  website: z.string().max(0).optional().default(""),
});

export function normaliseSubscriberEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function newToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Every new sign-up needs a fresh confirmation mail, even when the address was
 * subscribed before: an unsubscribe must not be undone by a stale click, and a
 * pending row must be able to rotate its tokens.
 */
export function subscriberStatusAfter(_current: SubscriberStatus | null): "pending" {
  return "pending";
}
