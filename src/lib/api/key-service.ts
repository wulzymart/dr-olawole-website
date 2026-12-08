import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { apiKeys } from "@/lib/db/schema";
import { audit } from "./audit";
import type { ApiKeyInput } from "./key-input";
import { generateApiKey } from "./keys";

/** Who is recording the change: the dashboard session or the CLI script. */
export type ApiKeyActor = "admin" | "cli";

/**
 * Creates a key, stores only its prefix and hash, and audits the change.
 * The plaintext key is returned exactly once and never stored.
 */
export async function createApiKeyRecord(
  input: ApiKeyInput,
  actor: ApiKeyActor = "admin",
): Promise<{ id: string; key: string }> {
  const { key, prefix, hash } = generateApiKey();
  const db = getDb();
  const id = await db.transaction(async (tx) => {
    const [row] = await tx.insert(apiKeys).values({
      name: input.name,
      prefix,
      key_hash: hash,
      scopes: input.scopes,
    }).returning({ id: apiKeys.id });
    await audit({
      actor,
      action: "api_key.create",
      resource: "api_key",
      resourceId: row.id,
      detail: { name: input.name, scopes: input.scopes, prefix },
    }, tx);
    return row.id;
  });
  return { id, key };
}

/** Destructive: a revoked key can never authenticate again. Keeps the first revocation time. */
export async function revokeApiKeyRecord(id: string, actor: ApiKeyActor = "admin"): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    const [row] = await tx.update(apiKeys)
      .set({ revoked_at: sql`now()` })
      .where(and(eq(apiKeys.id, id), isNull(apiKeys.revoked_at)))
      .returning({ id: apiKeys.id });
    if (row) await audit({ actor, action: "api_key.revoke", resource: "api_key", resourceId: id }, tx);
  });
}
