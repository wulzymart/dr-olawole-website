import "server-only";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { encrypt, randomToken } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { socialWebhooks } from "@/lib/db/schema";

/** Every event a webhook can subscribe to. */
export const WEBHOOK_EVENTS = ["post.published", "post.failed", "article.published", "inbox.message"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** The create form: an absolute http(s) URL and at least one known event. */
export const webhookInput = z.object({
  url: z.url({ protocol: /^https?$/ }),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
});
export type WebhookInput = z.infer<typeof webhookInput>;

/** A new webhook and its secret. The secret is shown once and never listed again. */
export interface CreatedWebhook {
  id: string;
  secret: string;
}

/** Stores a webhook with a fresh encrypted secret and returns the plaintext once. */
export async function createWebhook(input: WebhookInput): Promise<CreatedWebhook> {
  const secret = randomToken(32);
  const [row] = await getDb().insert(socialWebhooks).values({
    url: input.url,
    events: input.events,
    secret_ciphertext: encrypt(secret),
  }).returning({ id: socialWebhooks.id });
  return { id: row.id, secret };
}

/** Every webhook, deliberately without the secret ciphertext. */
export async function listWebhooks() {
  return getDb().select({
    id: socialWebhooks.id,
    url: socialWebhooks.url,
    events: socialWebhooks.events,
    active: socialWebhooks.active,
    last_delivery_at: socialWebhooks.last_delivery_at,
    last_status: socialWebhooks.last_status,
    created_at: socialWebhooks.created_at,
  }).from(socialWebhooks).orderBy(desc(socialWebhooks.created_at));
}

/** Removes a webhook; its deliveries go with it through the cascade. */
export async function deleteWebhook(id: string): Promise<void> {
  await getDb().delete(socialWebhooks).where(eq(socialWebhooks.id, id));
}
