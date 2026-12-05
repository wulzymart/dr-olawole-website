import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signUpPatient } from "@/app/(site)/signup/actions";
import { GET as verifyEmail } from "@/app/api/auth/verify-email/route";
import { requireAdmin } from "./auth";
import { initializeAdmin, getBootstrapAdmin } from "./auth-bootstrap";
import { getAuth } from "./better-auth";
import { getDb } from "./db";
import { account, admins, appConfig, bookings, passwordResetGrants, passwordResetRequests, user } from "./db/schema";
import { sendAuthEmail } from "./notify/send";
import { getPatientBooking, getPatientBookings, getPatientProfile, linkGuestBookingsToUser, requirePatient, tryClaimGuestBookingsForEmail } from "./patient-auth";
import { claimPasswordResetRequest } from "./password-reset-limit";
import { exchangeRecoveryLink, issueRecoveryLink, resetAdminPassword, verifyRecoveryGrant } from "./recovery-grant";

const requestHeaders = new Headers();
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect ${path}`); } }));
vi.mock("./notify/send", () => ({ sendAuthEmail: vi.fn(async () => ({ ok: true })) }));

const exec = promisify(execFile);
const docker = (...args: string[]) => exec("docker", args, { timeout: 120_000 });
const adminEmail = "admin@example.test";
const adminPassword = "initial fixture password";
const patientEmail = "ada_p@example.test";
const patientPassword = "patient fixture password";
const origin = "http://localhost:3000";

async function authenticate(email: string, password: string) {
  const response = await getAuth().api.signInEmail({ body: { email, password }, asResponse: true });
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  expect(cookie).toContain("session_token=");
  return cookie;
}

describe.runIf(process.env.RUN_AUTH_INTEGRATION === "1")("PostgreSQL identity and authorization", () => {
  let container: string | undefined;
  let db: ReturnType<typeof getDb> | undefined;

  beforeAll(async () => {
    const launched = await docker("run", "-d", "--rm", "-p", "127.0.0.1::5432",
      "-e", "POSTGRES_PASSWORD=fixture-only", "-e", "POSTGRES_DB=auth_fixture", "postgres:18.7-bookworm");
    container = launched.stdout.trim();
    const binding = (await docker("port", container, "5432/tcp")).stdout.trim().split(":").at(-1);
    vi.stubEnv("DATABASE_URL", `postgresql://postgres:fixture-only@127.0.0.1:${binding}/auth_fixture`);
    vi.stubEnv("BETTER_AUTH_SECRET", "disposable-better-auth-signing-secret-fixture");
    vi.stubEnv("BETTER_AUTH_URL", origin);
    db = getDb();
    for (let attempt = 0; ; attempt++) {
      try { await db.execute(sql`select 1`); break; }
      catch (error) { if (attempt >= 100) throw error; await sleep(150); }
    }
    await migrate(db, { migrationsFolder: "drizzle" });
  }, 180_000);

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("USEREMAIL", adminEmail);
    vi.stubEnv("PASSWORD", adminPassword);
    requestHeaders.delete("cookie");
    await getDb().execute(sql`TRUNCATE TABLE "user", app_config, bookings CASCADE`);
  });

  afterAll(async () => {
    try { await db?.$client.end(); }
    finally { if (container) await docker("rm", "-f", "-v", container); vi.unstubAllEnvs(); }
  });

  it("fails closed for unexpected identities and rolls back every bootstrap write on failure", async () => {
    const db = getDb();
    await db.insert(user).values({ name: "Existing", email: adminEmail.toUpperCase() });
    await expect(initializeAdmin(db)).rejects.toThrow("without a bootstrap marker");
    expect(await db.select().from(account)).toHaveLength(0);
    expect(await db.select().from(admins)).toHaveLength(0);
    await db.delete(user);
    await db.insert(appConfig).values({ key: "admin_email", value: "prior" });
    await expect(initializeAdmin(db)).rejects.toThrow();
    expect(await db.select().from(user)).toHaveLength(0);
    expect(await db.select().from(account)).toHaveLength(0);
    expect(await db.select().from(admins)).toHaveLength(0);
    expect(await getBootstrapAdmin()).toBeNull();
  });

  it("allows only verified patient sessions and claims exactly matching, unowned bookings", async () => {
    await initializeAdmin(getDb());
    const admin = (await getBootstrapAdmin())!;
    const form = new FormData();
    form.set("name", "Ada"); form.set("email", patientEmail.toUpperCase()); form.set("password", patientPassword);
    form.set("next", "/account/bookings");
    expect(await signUpPatient({ ok: false, message: "" }, form)).toMatchObject({ ok: true });
    const [patient] = await getDb().select().from(user).where(eq(user.email, patientEmail));
    expect(patient.emailVerified).toBe(false);
    expect(await getPatientProfile(patient.id)).toMatchObject({ full_name: "Ada" });
    const makeBooking = (email: string, owner: string | null, hour: number) => ({
      reference: randomUUID(), access_token: randomUUID(), service_name: "Review", duration_minutes: 15, amount_minor: 0,
      patient_name: "Ada", patient_email: email, patient_phone: "test", meeting_mode: "phone" as const,
      consent_at: new Date().toISOString(), user_id: owner, start_at: `2030-01-01T${hour}:00:00Z`, end_at: `2030-01-01T${hour}:15:00Z`,
    });
    const rows = await getDb().insert(bookings).values([
      makeBooking(patientEmail.toUpperCase(), null, 11), makeBooking("adaxp@example.test", null, 12),
      makeBooking(patientEmail, admin.userId, 13),
    ]).returning({ id: bookings.id });
    expect(await tryClaimGuestBookingsForEmail(patientEmail)).toBe(0);
    await expect(getAuth().api.signInEmail({ body: { email: patientEmail, password: patientPassword } })).rejects.toMatchObject({ body: { code: "EMAIL_NOT_VERIFIED" } });
    const link = vi.mocked(sendAuthEmail).mock.calls[0][3].split(": ").at(-1)!;
    expect(new URL(link).pathname).toBe("/api/auth/verify-email");
    const verified = await verifyEmail(new Request(link));
    expect(verified.status).toBe(302);
    expect(verified.headers.get("location")).toContain("/signup?next=");
    const patientCookie = await authenticate(patientEmail, patientPassword);
    requestHeaders.set("cookie", patientCookie);
    expect((await requirePatient()).user.id).toBe(patient.id);
    await expect(requireAdmin()).rejects.toThrow("redirect /login?error=not-admin");
    expect(await linkGuestBookingsToUser({ email: patientEmail, userId: admin.userId })).toBe(0);
    expect(await tryClaimGuestBookingsForEmail(patientEmail)).toBe(1);
    expect(await getPatientBookings(patient.id)).toMatchObject([{ id: rows[0].id }]);
    expect(await getPatientBooking(patient.id, rows[2].id)).toBeNull();
    expect(await issueRecoveryLink(patient.id).then(() => "allowed", () => "denied")).toBe("denied");
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    expect((await requireAdmin()).user.id).toBe(admin.userId);
    await expect(requirePatient()).rejects.toThrow("redirect /dashboard");
    requestHeaders.delete("cookie");
    await expect(requirePatient()).rejects.toThrow("redirect /signup");
    await expect(requireAdmin()).rejects.toThrow("redirect /login");
  });

  it("throttles concurrent requests, expired links and reused forms, and revokes every session on reset", async () => {
    await initializeAdmin(getDb());
    const admin = (await getBootstrapAdmin())!;
    const cookies = [await authenticate(adminEmail, adminPassword), await authenticate(adminEmail, adminPassword)];
    const claims = await Promise.all([claimPasswordResetRequest(admin.userId), claimPasswordResetRequest(admin.userId)]);
    expect(claims.sort()).toEqual(["allowed", "throttled"]);
    await getDb().update(passwordResetRequests).set({ requested_at: sql`now() - interval '20 minutes'` });
    for (let i = 1; i <= 4; i++) await getDb().insert(passwordResetRequests).values({
      user_id: admin.userId, requested_at: sql`now() - ${i} * interval '1 hour'`, requested_minute: sql`now() - ${i} * interval '1 hour'`,
    });
    expect(await claimPasswordResetRequest(admin.userId)).toBe("throttled");
    const expired = await issueRecoveryLink(admin.userId);
    await getDb().update(passwordResetGrants).set({ expires_at: sql`now() - interval '1 minute'` });
    expect(await exchangeRecoveryLink(expired)).toBeNull();
    const oldLink = await issueRecoveryLink(admin.userId);
    const link = await issueRecoveryLink(admin.userId);
    expect(await exchangeRecoveryLink(oldLink)).toBeNull();
    expect(await verifyRecoveryGrant(link)).toBe(false);
    const exchanged = await Promise.all([exchangeRecoveryLink(link), exchangeRecoveryLink(link)]);
    expect(exchanged.filter(Boolean)).toHaveLength(1);
    const token = exchanged.find(Boolean)!;
    expect(await verifyRecoveryGrant(token)).toBe(true);
    const newPassword = "changed fixture password";
    const reset = await Promise.all([resetAdminPassword(token, newPassword), resetAdminPassword(token, newPassword)]);
    expect(reset.sort()).toEqual([false, true]);
    expect(await verifyRecoveryGrant(token)).toBe(false);
    for (const cookie of cookies) {
      requestHeaders.set("cookie", cookie);
      await expect(requireAdmin()).rejects.toThrow("redirect /login");
    }
    vi.stubEnv("PASSWORD", "another deployment password");
    await initializeAdmin(getDb());
    await expect(getAuth().api.signInEmail({ body: { email: adminEmail, password: adminPassword } })).rejects.toThrow();
    await authenticate(adminEmail, newPassword);
    vi.stubEnv("USEREMAIL", "changed@example.test");
    await expect(initializeAdmin(getDb())).rejects.toThrow("does not match");
  });

  it("exposes no public password or account mutation through the verification handler", async () => {
    for (const path of ["reset-password", "request-password-reset", "sign-up/email", "update-user", "change-password"]) {
      const response = await verifyEmail(new Request(`${origin}/api/auth/${path}`));
      expect(response.status).toBe(404);
    }
  });
});
