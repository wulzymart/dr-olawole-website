import "server-only";
import { normaliseEmail } from "./auth-validation";
import { getDb } from "./db";
import { patientProfiles } from "./db/schema";

export async function ensurePatientProfile(user: { id: string; email: string; name: string }) {
  await getDb().insert(patientProfiles).values({
    user_id: user.id, email: normaliseEmail(user.email), full_name: user.name.trim() || null,
  }).onConflictDoNothing();
}
