import "server-only";
import { and, eq } from "drizzle-orm";
import { claimAuthAttempt } from "./auth-attempt-limit";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { nextCookies } from "better-auth/next-js";
import { getDb } from "./db";
import { account, session, user, verification } from "./db/schema";
import { ensurePatientProfile } from "./patient-profile";
import { sendAuthEmail } from "./notify/send";

type Database = ReturnType<typeof getDb>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

function createAuth(db: Database | Transaction = getDb()) {
  const secret = process.env.BETTER_AUTH_SECRET;
  const baseURL = process.env.BETTER_AUTH_URL;
  if (!secret || secret.length < 32 || !baseURL) throw new Error("Set BETTER_AUTH_URL and a BETTER_AUTH_SECRET of at least 32 characters.");
  return betterAuth({
    baseURL,
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification }, transaction: true }),
    advanced: { database: { generateId: "uuid" } },
    emailAndPassword: { enabled: true, requireEmailVerification: true, autoSignIn: false },
    databaseHooks: { user: { create: { after: ensurePatientProfile } } },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      async sendVerificationEmail({ user, url }) {
        if (!await claimAuthAttempt("verification", user.email)) return;
        const href = url.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
        const result = await sendAuthEmail(user.email, "Confirm your patient account",
          `<p><a href="${href}">Verify your email address</a> to manage your appointments.</p>`,
          `Verify your email address to manage your appointments: ${url}`);
        if (!result.ok) throw new Error("Could not deliver verification email.");
      },
    },
    plugins: [nextCookies()],
  });
}

let auth: ReturnType<typeof createAuth> | undefined;
export function getAuth() {
  return auth ??= createAuth();
}

/** Hold the credential row through authentication and session insertion. A concurrent reset
 * either changes the password before this reads it, or deletes this session after commit. */
export function signInAdminWithPassword(userId: string, email: string, password: string, requestHeaders: Headers) {
  return getDb().transaction(async (tx) => {
    const [credential] = await tx.select({ id: account.id }).from(account)
      .where(and(eq(account.providerId, "credential"), eq(account.userId, userId))).for("update");
    if (!credential) throw new Error("Administrator credential unavailable.");
    return createAuth(tx).api.signInEmail({ headers: requestHeaders, body: { email, password } });
  });
}
