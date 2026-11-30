import "server-only";
import type { User } from "@supabase/supabase-js";
import { isValidEmail, normaliseEmail, validateNewPassword } from "./auth-validation";
import { createAdminClient } from "./supabase/admin";

type FailureReason =
  | "missing-config"
  | "invalid-config"
  | "email-changed"
  | "conflicting-admin"
  | "database-error";

type BootstrapResult =
  | { ok: true; userId: string; email: string }
  | { ok: false; reason: FailureReason };

type Db = ReturnType<typeof createAdminClient>;

const ADMIN_EMAIL_KEY = "admin_email";
const BOOTSTRAP_USER_KEY = "bootstrap_admin_user_id";
let cached: Extract<BootstrapResult, { ok: true }> | null = null;

function failure(reason: FailureReason): BootstrapResult {
  return { ok: false, reason };
}

function configuredEmail(): string | null {
  const raw = process.env.USEREMAIL;
  return raw?.trim() ? normaliseEmail(raw) : null;
}

async function readConfig(db: Db, key: string): Promise<string | null> {
  const { data, error } = await db.from("app_config").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error("Could not read authentication configuration.");
  return (data?.value as string | undefined) ?? null;
}

async function writeConfig(db: Db, key: string, value: string): Promise<void> {
  const { error } = await db
    .from("app_config")
    .upsert({ key, value }, { onConflict: "key" })
    .select("key")
    .maybeSingle();
  if (error) throw new Error("Could not write authentication configuration.");
}

async function ensureAdminRow(db: Db, userId: string): Promise<void> {
  const { error } = await db
    .from("admins")
    .upsert({ user_id: userId }, { onConflict: "user_id" })
    .select("user_id")
    .maybeSingle();
  if (error) throw new Error("Could not grant administrator access.");
}

async function listAdminIds(db: Db): Promise<string[]> {
  const { data, error } = await db.from("admins").select("user_id");
  if (error) throw new Error("Could not read administrator accounts.");
  return ((data ?? []) as Array<{ user_id: string }>).map((row) => row.user_id);
}

async function findUserByEmail(db: Db, email: string): Promise<User | null> {
  const { data, error } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (error) throw new Error("Could not look up the administrator account.");
  return (data.users ?? []).find((user) => normaliseEmail(user.email ?? "") === email) ?? null;
}

async function bootstrap(): Promise<BootstrapResult> {
  const db = createAdminClient();
  const marker = await readConfig(db, BOOTSTRAP_USER_KEY);
  const envEmail = configuredEmail();

  if (marker) {
    const { data, error } = await db.auth.admin.getUserById(marker);
    if (error || !data.user) return failure("database-error");
    const user = data.user;
    const email = normaliseEmail(user.email ?? "");
    if (!email) return failure("database-error");
    if (envEmail && !isValidEmail(envEmail)) return failure("invalid-config");
    if (envEmail && envEmail !== email) return failure("email-changed");
    await ensureAdminRow(db, user.id);
    return { ok: true, userId: user.id, email };
  }

  const rawEmail = process.env.USEREMAIL;
  const password = process.env.PASSWORD;
  if (!rawEmail?.trim() || !password) return failure("missing-config");
  const email = normaliseEmail(rawEmail);
  if (!isValidEmail(email) || !validateNewPassword(password, password).ok) return failure("invalid-config");

  const existingAdmins = await listAdminIds(db);
  let user = await findUserByEmail(db, email);
  if (existingAdmins.length > 0 && !(existingAdmins.length === 1 && existingAdmins[0] === user?.id)) {
    return failure("conflicting-admin");
  }

  await writeConfig(db, ADMIN_EMAIL_KEY, email);

  let createdNow = false;
  if (!user) {
    const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) {
      const raced = error.code === "email_exists" || /already been registered|already exists/i.test(error.message);
      if (!raced) return failure("database-error");
      user = await findUserByEmail(db, email);
      if (!user) return failure("database-error");
    } else {
      user = data.user;
      createdNow = true;
    }
  }

  if (!user) return failure("database-error");

  if (!createdNow) {
    const { error: updateError } = await db.auth.admin.updateUserById(user.id, { password, email_confirm: true });
    if (updateError) return failure("database-error");
  }

  await ensureAdminRow(db, user.id);
  await writeConfig(db, BOOTSTRAP_USER_KEY, user.id);
  return { ok: true, userId: user.id, email };
}

/**
 * Creates or initializes the single dashboard administrator. Successful
 * initialization is cached per process; the database marker ensures later
 * deployments never reapply the bootstrap password.
 */
export async function ensureDefaultAdmin(): Promise<BootstrapResult> {
  if (cached) return cached;
  try {
    const result = await bootstrap();
    if (result.ok) cached = result;
    return result;
  } catch {
    return failure("database-error");
  }
}
