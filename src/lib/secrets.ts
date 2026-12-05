import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "./db";
import { integrationSecrets } from "./db/schema";
import { decrypt, encrypt, hintFor } from "./crypto";

/** Every API key the dashboard can store. Values are encrypted at rest. */
import { SECRET_KEYS, type SecretKey } from "./secrets-meta";
export { SECRET_KEYS, type SecretKey };

export async function getSecret(key: SecretKey): Promise<string | null> {
  try {
    const [data] = await getDb().select({ ciphertext: integrationSecrets.ciphertext })
      .from(integrationSecrets).where(eq(integrationSecrets.key, key));
    return data ? decrypt(data.ciphertext) : null;
  } catch {
    return null;
  }
}

export async function setSecret(
  key: SecretKey,
  value: string,
  db: Pick<ReturnType<typeof getDb>, "delete" | "insert"> = getDb(),
) {
  const clean = value.trim();
  if (!clean) {
    await db.delete(integrationSecrets).where(eq(integrationSecrets.key, key));
    return;
  }
  const encrypted = { ciphertext: encrypt(clean), hint: hintFor(clean), updated_at: new Date().toISOString() };
  await db.insert(integrationSecrets).values({ key, ...encrypted })
    .onConflictDoUpdate({ target: integrationSecrets.key, set: encrypted });
}

/** Which keys are saved, with a masked hint. Never returns the secret itself. */
export async function secretStatus(): Promise<Record<SecretKey, { saved: boolean; hint: string | null }>> {
  const data = await getDb().select({ key: integrationSecrets.key, hint: integrationSecrets.hint }).from(integrationSecrets);
  const saved = new Map(data.map((r) => [r.key, r.hint]));
  const out = {} as Record<SecretKey, { saved: boolean; hint: string | null }>;
  for (const k of Object.keys(SECRET_KEYS) as SecretKey[]) {
    out[k] = { saved: saved.has(k), hint: saved.get(k) ?? null };
  }
  return out;
}
