import "server-only";
import { hashPassword } from "better-auth/crypto";
import { and, eq, sql } from "drizzle-orm";
import { isValidEmail, normaliseEmail, validateNewPassword } from "./auth-validation";
import { getDb } from "./db";
import { account, admins, appConfig, user } from "./db/schema";

const MARKER = "bootstrap_admin_user_id";
type Database = ReturnType<typeof getDb>;
type Connection = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

export class BootstrapConfigurationError extends Error {}

export async function getBootstrapAdmin(db: Connection = getDb()): Promise<{ userId: string; email: string } | null> {
  const [admin] = await db.select({ userId: user.id, email: user.email })
    .from(user).innerJoin(admins, eq(admins.user_id, user.id))
    .innerJoin(appConfig, and(eq(appConfig.key, MARKER), eq(appConfig.value, sql`${user.id}::text`)))
    .where(eq(user.emailVerified, true)).limit(1);
  return admin ?? null;
}

/** Runs on the deployment lock connection. A failed setup rolls back every identity write. */
export async function initializeAdmin(db: Database) {
  await db.transaction(async (tx) => {
    const configuredEmail = normaliseEmail(process.env.USEREMAIL ?? "");
    const [marker] = await tx.select().from(appConfig).where(eq(appConfig.key, MARKER));
    if (marker) {
      const admin = await getBootstrapAdmin(tx);
      if (!admin) {
        throw new BootstrapConfigurationError("Restore the recorded administrator identity. It is missing or unverified.");
      }
      if (configuredEmail && normaliseEmail(admin.email) !== configuredEmail) {
        throw new BootstrapConfigurationError("USEREMAIL does not match the bootstrapped administrator. Restore its original value or leave USEREMAIL unset.");
      }
      return;
    }

    const password = process.env.PASSWORD ?? "";
    if (!isValidEmail(configuredEmail)) {
      throw new BootstrapConfigurationError("Set USEREMAIL to a valid administrator email for the first deployment.");
    }
    if (!validateNewPassword(password, password).ok) {
      throw new BootstrapConfigurationError("Set PASSWORD to at least 12 characters and at most 72 UTF-8 bytes for the first deployment.");
    }
    const [existingUser] = await tx.select({ id: user.id }).from(user)
      .where(eq(sql`lower(${user.email})`, configuredEmail)).limit(1);
    const [existingAdmin] = await tx.select({ id: admins.user_id }).from(admins).limit(1);
    if (existingUser || existingAdmin) {
      throw new BootstrapConfigurationError("Administrator identity already exists without a bootstrap marker. Review the administrator records before retrying initialization.");
    }

    const [created] = await tx.insert(user).values({
      name: "Administrator", email: configuredEmail, emailVerified: true,
    }).returning({ id: user.id });
    await tx.insert(account).values({
      providerId: "credential", accountId: created.id, userId: created.id, password: await hashPassword(password),
    });
    await tx.insert(admins).values({ user_id: created.id });
    await tx.insert(appConfig).values([
      { key: "admin_email", value: configuredEmail }, { key: MARKER, value: created.id },
    ]);
  });
}
