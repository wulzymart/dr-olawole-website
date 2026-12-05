import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { nextCookies } from "better-auth/next-js";
import { getDb } from "./db";
import { account, session, user, verification } from "./db/schema";
import { ensurePatientProfile } from "./patient-profile";
import { sendAuthEmail } from "./notify/send";

function createAuth() {
  const secret = process.env.BETTER_AUTH_SECRET;
  const baseURL = process.env.BETTER_AUTH_URL;
  if (!secret || secret.length < 32 || !baseURL) throw new Error("Set BETTER_AUTH_URL and a BETTER_AUTH_SECRET of at least 32 characters.");
  return betterAuth({
    baseURL,
    secret,
    database: drizzleAdapter(getDb(), { provider: "pg", schema: { user, session, account, verification }, transaction: true }),
    advanced: { database: { generateId: "uuid" } },
    emailAndPassword: { enabled: true, requireEmailVerification: true, autoSignIn: false },
    databaseHooks: { user: { create: { after: ensurePatientProfile } } },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      async sendVerificationEmail({ user, url }) {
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
