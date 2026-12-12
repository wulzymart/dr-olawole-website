import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { Client } from "pg";
import { and, eq, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ArticlePage, { generateMetadata as articleMetadata } from "@/app/(site)/articles/[slug]/page";
import ArticlePreview from "@/app/dashboard/articles/[id]/preview/page";
import sitemap from "@/app/sitemap";
import AccountLayout from "@/app/account/layout";
import AccountPage from "@/app/account/page";
import { signIn } from "@/app/login/actions";
import { signInPatient, signUpPatient } from "@/app/(site)/signup/actions";
import { POST as paystackWebhook } from "@/app/api/webhooks/paystack/route";
import { GET as checkoutCallback } from "@/app/booking/callback/route";
import { GET as getKeywordResearch, POST as refreshKeywordResearch } from "@/app/api/seo/keywords/route";
import { GET as maintenance } from "@/app/api/cron/maintenance/route";
import { cancelAction } from "@/app/actions/booking";
import { markRefunded, saveDateHours, savePost, saveWeeklyHours } from "@/app/dashboard/actions";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import BookingsPage from "@/app/dashboard/bookings/page";
import { GET as verifyEmail } from "@/app/api/auth/verify-email/route";
import { requireAdmin } from "./auth";
import { createBooking, executeRefund, getBookingByToken, settlePayment } from "./booking/core";
import { hmacSha512Hex } from "./crypto";
import { getPost, getPosts, getServices } from "./data";
import { consumeOAuthState, newOAuthState } from "./google/oauth";
import { setSecret } from "./secrets";
import { readPublishedSummary, writeConsultation } from "./consultations/service";
import { initializeAdmin, getBootstrapAdmin } from "./auth-bootstrap";
import { claimAdminSignIn, claimPatientAuth, claimVerificationEmail } from "./auth-attempt-limit";
import { getAuth, signInAdminWithPassword } from "./better-auth";
import { getDb } from "./db";
import { account, admins, appConfig, authAttemptLimits, availabilityExceptions, availabilityRules, bookings, consultationRecords, integrationSecrets, keywordResearchCache, media, paymentEvents, posts, privateSettings, services, siteSettings, passwordResetGrants, passwordResetRequests, session, user } from "./db/schema";
import { notifyDoctor, notifyPatient, sendAuthEmail } from "./notify/send";
import { getPatientBooking, getPatientBookings, getPatientProfile, linkGuestBookingsToUser, requirePatient, tryClaimGuestBookingsForEmail } from "./patient-auth";
import { packCountryCode } from "./seo/free-provider";
import { claimPasswordResetRequest } from "./password-reset-limit";
import { exchangeRecoveryLink, issueRecoveryLink, resetPasswordWithGrant, verifyRecoveryGrant } from "./recovery-grant";

const requestHeaders = new Headers();
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => { throw new Error(`redirect ${path}`); },
  notFound: () => { throw new Error("not found"); },
}));
vi.mock("./notify/send", () => ({ sendAuthEmail: vi.fn(async () => ({ ok: true })), notifyDoctor: vi.fn(), notifyPatient: vi.fn() }));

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
    await db.insert(siteSettings).values({});
    await db.insert(privateSettings).values({});
  }, 180_000);

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("SETTINGS_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("SITE_URL", "");
    vi.stubEnv("CRON_SECRET", "disposable-cron-secret");
    vi.stubEnv("CONSULTATION_ENCRYPTION_ACTIVE_KEY_ID", "fixture");
    vi.stubEnv("CONSULTATION_ENCRYPTION_KEYS", JSON.stringify({ fixture: Buffer.alloc(32, 5).toString("base64") }));
    vi.stubEnv("CONSULTATION_CLINICIAN_USER_ID", "");
    vi.stubEnv("USEREMAIL", adminEmail);
    vi.stubEnv("PASSWORD", adminPassword);
    for (const name of Array.from(requestHeaders.keys())) requestHeaders.delete(name);
    vi.stubEnv("AUTH_TRUSTED_IP_HEADER", "");
    await getDb().execute(sql`TRUNCATE TABLE "user", app_config, bookings, auth_attempt_limits,
      integration_secrets, services, posts, availability_rules, availability_exceptions, payment_events CASCADE`);
  });

  afterAll(async () => {
    try { await db?.$client.end(); }
    finally { if (container) await docker("rm", "-f", "-v", container); vi.unstubAllEnvs(); }
  });

  const bookingFixture = (reference: string, startAt: string, endAt: string) => ({
    reference, access_token: randomUUID(), service_name: "Review", duration_minutes: 15, amount_minor: 2000,
    patient_name: "Ada", patient_email: patientEmail, patient_phone: "test", meeting_mode: "phone" as const,
    consent_at: new Date().toISOString(), start_at: startAt, end_at: endAt,
  });

  it("settles signed duplicate webhooks and a checkout callback with a single confirmation", async () => {
    const db = getDb();
    const row = bookingFixture("settle-duplicate", "2030-01-01T13:00:00Z", "2030-01-01T13:15:00Z");
    await db.insert(bookings).values({ ...row, payment_method: "paystack" });
    const key = "disposable-paystack-secret";
    await setSecret("paystack_secret", key);
    const gateway = vi.fn(async (url: unknown) => {
      expect(url).toBe(`https://api.paystack.co/transaction/verify/${row.reference}`);
      return Response.json({ status: true, data: { status: "success", amount: 2000, currency: "NGN", id: 44 } });
    });
    const event = JSON.stringify({ event: "charge.success", data: { reference: row.reference } });
    const deliver = () => paystackWebhook(new Request(origin, {
      method: "POST", body: event, headers: { "x-paystack-signature": hmacSha512Hex(key, event) },
    }));
    const callback = (token: string) => checkoutCallback(new NextRequest(
      `${origin}/booking/callback?provider=paystack&reference=${row.reference}&t=${token}`,
    ));
    vi.stubGlobal("fetch", gateway);
    try {
      const invalid = await callback("incorrect");
      expect(new URL(invalid.headers.get("location")!).pathname).toBe("/book");
      expect(gateway).not.toHaveBeenCalled();
      const [first, duplicate, redirect] = await Promise.all([deliver(), deliver(), callback(row.access_token)]);
      expect(first.status).toBe(200);
      expect(duplicate.status).toBe(200);
      expect(new URL(redirect.headers.get("location")!).pathname).toBe(`/booking/${row.reference}`);
      expect(gateway).toHaveBeenCalledTimes(3);
      expect(notifyPatient).toHaveBeenCalledTimes(1);
      expect(notifyDoctor).toHaveBeenCalledTimes(1);
      expect(await db.select().from(paymentEvents)).toHaveLength(2);
      const [saved] = await db.select().from(bookings).where(eq(bookings.reference, row.reference));
      expect(saved).toMatchObject({ payment_status: "paid", payment_reference: "44", status: "confirmed" });
      const [secret] = await db.select().from(integrationSecrets);
      expect(secret.ciphertext).not.toContain(key);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("accepts only one of two requests for the same consultation slot", async () => {
    const db = getDb();
    const when = DateTime.now().setZone("Africa/Lagos").plus({ days: 2 }).set({ hour: 10, minute: 0, second: 0, millisecond: 0 });
    const [service] = await db.insert(services).values({
      name: "Free consultation", slug: "free", duration_minutes: 15, price_ngn_kobo: 0, price_usd_cents: 0, modes: ["phone"],
    }).returning();
    await db.insert(availabilityRules).values({ weekday: when.weekday, start_time: "09:00", end_time: "13:00" });
    const input = {
      serviceId: service.id, start: when.toUTC().toISO()!, mode: "phone" as const, name: "Ada Test", email: patientEmail,
      phone: "+2348000000000", consent: true as const, age: 30, gender: "Female" as const, address: "Test address",
    };
    const attempts = await Promise.all([createBooking(input, "NGN"), createBooking(input, "NGN")]);
    expect(attempts.filter((result) => result.ok)).toHaveLength(1);
    expect(attempts).toContainEqual({ ok: false, error: "That time has just been taken. Please choose another.", field: "start" });
    const [saved] = await db.select().from(bookings);
    expect(saved).toMatchObject({ status: "confirmed", payment_status: "waived" });
    expect(notifyPatient).toHaveBeenCalledTimes(1);
    expect(await getBookingByToken(saved.reference, "incorrect")).toBeNull();
    expect(await getBookingByToken(saved.reference, saved.access_token)).toMatchObject({ id: saved.id });
  });

  it("exposes current articles and active services to anonymous visitors", async () => {
    const db = getDb();
    await db.insert(posts).values([
      { title: "Visible", slug: "visible", status: "published", published_at: "2000-01-01T00:00:00Z", content_html: "<p>Public</p>" },
      { title: "Draft", slug: "draft", status: "draft" },
      { title: "Scheduled", slug: "scheduled", status: "published", published_at: "2099-01-01T00:00:00Z" },
    ]);
    const service = { duration_minutes: 15, price_ngn_kobo: 0, price_usd_cents: 0 };
    await db.insert(services).values([
      { ...service, name: "Active", slug: "active" }, { ...service, name: "Inactive", slug: "inactive", is_active: false },
    ]);
    expect((await getServices()).map(({ slug }) => slug)).toEqual(["active"]);
    const list = await getPosts();
    expect(list.map(({ slug }) => slug)).toEqual(["visible"]);
    expect(list[0]).not.toHaveProperty("content_html");
    expect(await getPost("visible")).toMatchObject({ content_html: "<p>Public</p>" });
    expect(await getPost("scheduled")).toBeNull();
    expect(await getPost("draft")).toBeNull();
    expect((await sitemap()).map(({ url }) => url)).toEqual([
      `${origin}/`, `${origin}/about`, `${origin}/book`, `${origin}/articles`, `${origin}/articles/visible`,
    ]);
  });

  const articleInput = {
    title: "A new article",
    slug: "a-chosen-address",
    excerpt: "An article summary",
    cover_url: null,
    cover_alt: null,
    content_html: "<p>Article body.</p>",
    content_json: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Article body." }] }] },
    category: "Prevention",
    tags: ["health"],
    seo_title: null,
    seo_description: null,
    status: "draft",
    published_at: null,
  };

  it("publishes at the saved address and removes access when moved back to draft", async () => {
    await expect(savePost(articleInput)).rejects.toThrow("redirect /login");
    await initializeAdmin(getDb());
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    const draft = await savePost(articleInput);
    expect(draft).toMatchObject({ ok: true, slug: "a-chosen-address" });
    if (!draft.ok) throw new Error(draft.error);
    expect(await getPost("a-chosen-address")).toBeNull();
    await expect(ArticlePage({ params: Promise.resolve({ slug: "a-chosen-address" }) })).rejects.toThrow("not found");
    expect((await sitemap()).map(({ url }) => url)).not.toContain(`${origin}/articles/a-chosen-address`);

    const published = await savePost({
      ...articleInput, id: draft.id, status: "published", title: "Edited title", slug: "different-address",
    });
    expect(published).toMatchObject({ ok: true, slug: "a-chosen-address" });
    const post = await getPost("a-chosen-address");
    expect(post).toMatchObject({ title: "Edited title", content_html: "<p>Article body.</p>" });
    expect(await getPost("different-address")).toBeNull();
    expect((await sitemap()).map(({ url }) => url)).toContain(`${origin}/articles/a-chosen-address`);
    expect((await getPosts({ category: "Prevention" })).map(({ slug }) => slug)).toEqual(["a-chosen-address"]);

    await savePost({ ...articleInput, id: draft.id, status: "published", title: "Edited again" });
    expect((await getPost("a-chosen-address"))?.published_at).toBe(post?.published_at);
    await savePost({ ...articleInput, id: draft.id });
    expect(await getPost("a-chosen-address")).toBeNull();
    expect(await getPosts()).toEqual([]);
  });

  it("shows the saved draft preview to the administrator only", async () => {
    const db = getDb();
    await initializeAdmin(db);
    const [post] = await db.insert(posts).values({
      slug: "preview-only", title: "Private draft", content_html: "<p>Preview body.</p>",
    }).returning();
    const props = { params: Promise.resolve({ id: post.id }) };
    await expect(ArticlePreview(props)).rejects.toThrow("redirect /login");
    await getAuth().api.signUpEmail({ body: { name: "Patient", email: patientEmail, password: patientPassword } });
    await db.update(user).set({ emailVerified: true }).where(eq(user.email, patientEmail));
    requestHeaders.set("cookie", await authenticate(patientEmail, patientPassword));
    await expect(ArticlePreview(props)).rejects.toThrow("redirect /login?error=not-admin");

    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    const html = renderToStaticMarkup(await ArticlePreview(props));
    expect(html).toContain("<p>Preview body.</p>");
    expect(html).not.toContain("application/ld+json");
  });

  it("stores completed featured images and social overrides and rejects pending images", async () => {
    const db = getDb();
    await initializeAdmin(db);
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    const uploadedBy = (await getBootstrapAdmin())!.userId;
    const complete = randomUUID();
    const pending = randomUUID();
    await db.insert(media).values([
      { id: complete, object_key: `editorial/${complete}`, uploaded_by: uploadedBy, name: "cover.png",
        content_type: "image/png", size: 100, completed_at: new Date().toISOString(), object_etag: "fixture-etag" },
      { id: pending, object_key: `editorial/${pending}`, uploaded_by: uploadedBy, name: "pending.png",
        content_type: "image/png", size: 100 },
    ]);
    expect(await savePost({ ...articleInput, cover_media_id: pending })).toMatchObject({ ok: false });
    expect(await savePost({ ...articleInput, cover_url: `/media/${pending}` })).toMatchObject({ ok: false });
    expect(await savePost({ ...articleInput, og_image_url: "//external.example/image.png" })).toMatchObject({ ok: false });

    const result = await savePost({
      ...articleInput, cover_media_id: complete, cover_alt: "Cover alt", status: "published",
      og_title: "Share title", og_description: "Share description", og_image_url: "https://images.example/share.png",
    });
    expect(result).toMatchObject({ ok: true });
    expect(await getPost("a-chosen-address")).toMatchObject({
      cover_media_id: complete, cover_url: `/media/${complete}`, cover_alt: "Cover alt",
      og_title: "Share title", og_description: "Share description", og_image_url: "https://images.example/share.png",
    });
    expect(await articleMetadata({ params: Promise.resolve({ slug: "a-chosen-address" }) })).toMatchObject({
      title: "A new article",
      description: "An article summary",
      openGraph: {
        title: "Share title", description: "Share description", images: [{ url: "https://images.example/share.png" }],
      },
      twitter: {
        title: "Share title", description: "Share description", images: [{ url: "https://images.example/share.png" }],
      },
    });
  });

  it("validates article JSON and checks publication content after HTML cleaning", async () => {
    await initializeAdmin(getDb());
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    expect(await savePost({ ...articleInput, content_json: { type: "unknown" } })).toMatchObject({ ok: false });
    expect(await savePost({ ...articleInput, content_html: "<script>Removed text</script>", content_json: null, status: "published" }))
      .toMatchObject({ ok: false });
  });

  it("renders editor JSON in the preview and published article when the submitted HTML differs", async () => {
    await initializeAdmin(getDb());
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    const article = { ...articleInput, content_html: "<p>Conflicting client markup.</p>" };
    const draft = await savePost(article);
    if (!draft.ok || !draft.id) throw new Error("Draft save failed");
    const preview = renderToStaticMarkup(await ArticlePreview({ params: Promise.resolve({ id: draft.id }) }));
    expect(preview).toContain("<p>Article body.</p>");
    expect(preview).not.toContain("Conflicting client markup.");

    expect(await savePost({ ...article, id: draft.id, status: "published" })).toMatchObject({ ok: true });
    const post = await getPost("a-chosen-address");
    expect(post?.content_html).toBe("<p>Article body.</p>");
    expect(post?.content_json).toMatchObject(articleInput.content_json);
  });

  it("retains sanitized HTML when editing an existing article without editor JSON", async () => {
    const db = getDb();
    await initializeAdmin(db);
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    const [legacy] = await db.insert(posts).values({
      slug: "legacy-article", title: "Old title", content_html: "<p>Preserved legacy article.</p>",
    }).returning();
    expect(await savePost({
      ...articleInput, id: legacy.id, status: "published", content_json: null,
      content_html: "<p>Preserved legacy article.</p><script>Dropped markup</script>",
    })).toMatchObject({ ok: true });
    expect(await getPost("legacy-article")).toMatchObject({
      content_html: "<p>Preserved legacy article.</p>", content_json: null,
    });
  });

  it("keeps relative and approved absolute article links in drafts and published pages", async () => {
    const db = getDb();
    await initializeAdmin(db);
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    const links = [
      "../about", "?category=Prevention", "#guide", "/articles", "next-page",
      "https://example.test/guide", "http://example.test/guide", "mailto:editor@example.test", "tel:+2348000000000",
    ];
    const article = {
      ...articleInput,
      content_html: links.map((href) => `<p><a href="${href}">Read more</a></p>`).join(""),
      content_json: {
        type: "doc",
        content: links.map((href) => ({
          type: "paragraph",
          content: [{ type: "text", text: "Read more", marks: [{ type: "link", attrs: { href } }] }],
        })),
      },
    };
    const draft = await savePost(article);
    expect(draft).toMatchObject({ ok: true });
    if (!draft.ok || !draft.id) throw new Error("Draft save failed");
    const preview = renderToStaticMarkup(await ArticlePreview({ params: Promise.resolve({ id: draft.id }) }));

    expect(await savePost({ ...article, id: draft.id, status: "published" })).toMatchObject({ ok: true });
    const post = await getPost("a-chosen-address");
    const html = renderToStaticMarkup(await ArticlePage({ params: Promise.resolve({ slug: "a-chosen-address" }) }));
    for (const href of links) {
      expect(JSON.stringify(post?.content_json)).toContain(`"href":"${href}"`);
      expect(preview).toContain(`href="${href}"`);
      expect(html).toContain(`href="${href}"`);
    }
  });

  it("rejects disallowed anchor destinations in the editable article document", async () => {
    await initializeAdmin(getDb());
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    for (const href of ["//elsewhere.example.test", "/\\elsewhere.example.test", "#bad\nlink", "javascript:void(0)", "https://"]) {
      const input = {
        ...articleInput,
        content_json: {
          type: "doc",
          content: [{
            type: "paragraph",
            content: [{ type: "text", text: "Read more", marks: [{ type: "link", attrs: { href } }] }],
          }],
        },
      };
      expect(await savePost(input)).toMatchObject({ ok: false });
    }
  });

  it("round-trips an editor document with a YouTube embed and formatted text", async () => {
    await initializeAdmin(getDb());
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    const src = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=40";
    const content_json = {
      type: "doc",
      content: [
        { type: "paragraph", attrs: { textAlign: "center" }, content: [{ type: "text", marks: [{ type: "bold" }], text: "Article body." }] },
        { type: "videoEmbed", attrs: { src, kind: "iframe" } },
        { type: "paragraph", attrs: { textAlign: null } },
      ],
    };
    const content_html = `<p style="text-align: center"><strong>Article body.</strong></p><div data-video-embed="" data-src="${src}" data-kind="iframe"><iframe src="${src}"></iframe></div><p></p>`;
    expect(await savePost({ ...articleInput, content_json, content_html, status: "published" })).toMatchObject({ ok: true });
    const stored = await getPost("a-chosen-address");
    expect(stored?.content_json).toEqual(content_json);
    expect(stored?.content_html).toMatch(/<iframe[^>]*src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?start=40"/);
    expect(stored?.content_html).toContain("<strong>Article body.</strong>");
  });

  it("renders article titles as text and safely serializes article metadata", async () => {
    const title = "<b>Health & family</b> </script>";
    const props = { params: Promise.resolve({ slug: "health-family" }) };
    await getDb().insert(posts).values({
      slug: "health-family", title, excerpt: "Article excerpt", content_html: "<p>Body from PostgreSQL.</p>",
      cover_url: "/images/doctor.jpg", status: "published", published_at: "2000-01-01T00:00:00Z",
    });
    expect(await articleMetadata(props)).toMatchObject({
      title,
      alternates: { canonical: `${origin}/articles/health-family` },
      openGraph: { url: `${origin}/articles/health-family`, images: [{ url: `${origin}/images/doctor.jpg` }] },
    });
    const html = renderToStaticMarkup(await ArticlePage(props));
    expect(html).toContain("&lt;b&gt;Health &amp; family&lt;/b&gt;");
    expect(html).toContain("<p>Body from PostgreSQL.</p>");
    const jsonLd = html.match(/<script type="application\/ld\+json">([^]*?)<\/script>/)?.[1];
    expect(jsonLd).toBeTruthy();
    expect(JSON.parse(jsonLd!)).toMatchObject({ headline: title, image: `${origin}/images/doctor.jpg` });
  });

  it("binds Google OAuth state to its owner and consumes it exactly once", async () => {
    const db = getDb();
    await initializeAdmin(db);
    const admin = (await getBootstrapAdmin())!;
    const [other] = await db.insert(user).values({ name: "Other", email: "oauth-other@example.test" }).returning();
    const state = await newOAuthState(admin.userId);
    expect(await consumeOAuthState(state, other.id)).toBe(false);
    const replay = await Promise.all([consumeOAuthState(state, admin.userId), consumeOAuthState(state, admin.userId)]);
    expect(replay.sort()).toEqual([false, true]);
  });

  it("serializes complete availability replacements and requires an administrator session", async () => {
    const db = getDb();
    const weekly = [
      [{ weekday: 1, start_time: "09:00", end_time: "10:00" }],
      [{ weekday: 2, start_time: "11:00", end_time: "12:00" }],
    ];
    await expect(saveWeeklyHours(weekly[0])).rejects.toThrow("redirect /login");
    await initializeAdmin(db);
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    const edits = await Promise.all(weekly.map(saveWeeklyHours));
    expect(edits.every(({ ok }) => ok)).toBe(true);
    const weeklyRows = await db.select().from(availabilityRules);
    expect(weeklyRows).toHaveLength(1);
    expect([1, 2]).toContain(weeklyRows[0].weekday);

    const day = "2099-01-01";
    const dateHours = [
      { on_date: day, is_closed: false, windows: [{ start_time: "09:00", end_time: "10:00" }], note: "One window" },
      { on_date: day, is_closed: true, windows: [], note: "Closed" },
    ];
    const dateEdits = await Promise.all(dateHours.map(saveDateHours));
    expect(dateEdits.every(({ ok }) => ok)).toBe(true);
    const dateRows = await db.select().from(availabilityExceptions).where(eq(availabilityExceptions.on_date, day));
    expect(dateRows).toHaveLength(1);
    expect(dateRows[0].note).toBe(dateRows[0].is_closed ? "Closed" : "One window");
  });

  it("claims a due reminder once when maintenance requests overlap", async () => {
    const now = DateTime.utc();
    const reminder = bookingFixture("due-reminder", now.plus({ hours: 20 }).toISO()!, now.plus({ hours: 20, minutes: 15 }).toISO()!);
    const stale = bookingFixture("stale-hold", now.plus({ hours: 40 }).toISO()!, now.plus({ hours: 40, minutes: 15 }).toISO()!);
    await getDb().insert(bookings).values([
      { ...reminder, status: "confirmed" },
      { ...stale, hold_expires_at: now.minus({ minutes: 1 }).toISO()! },
    ]);
    const cron = () => maintenance(new Request(origin, { headers: { authorization: "Bearer disposable-cron-secret" } }));
    const replies = await Promise.all([cron(), cron()]);
    const reports = await Promise.all(replies.map((response) => response.json()));
    expect(reports.map((report) => report.remindersSent).sort()).toEqual([0, 1]);
    expect(reports.map((report) => report.expired).sort()).toEqual([0, 1]);
    expect(notifyPatient).toHaveBeenCalledTimes(1);
  });

  it("retains a late payment after an exclusion violation and alerts the doctor once", async () => {
    const db = getDb();
    const row = bookingFixture("late-payment", "2030-01-01T13:00:00Z", "2030-01-01T13:15:00Z");
    await db.insert(bookings).values([
      { ...row, payment_method: "paystack", status: "expired" },
      { ...row, reference: "competing-booking", status: "confirmed" },
    ]);
    const settle = () => settlePayment({
      reference: row.reference, provider: "paystack", paidAmountMinor: 2000, paidCurrency: "NGN",
    });
    const results = await Promise.all([settle(), settle()]);
    expect(results).toContainEqual({ ok: false, reason: "slot lost after payment" });
    expect(notifyPatient).not.toHaveBeenCalled();
    expect(notifyDoctor).toHaveBeenCalledTimes(1);
    const [saved] = await db.select().from(bookings).where(eq(bookings.reference, row.reference));
    expect(saved).toMatchObject({ payment_status: "paid", status: "cancelled", payment_reference: row.reference });
  });

  it("keeps a newly settled payment available for a dashboard refund after stale cancellation bookkeeping", async () => {
    const db = getDb();
    const [unpaid] = await db.insert(bookings).values({
      ...bookingFixture("cancelled-before-payment", "2030-01-01T13:00:00Z", "2030-01-01T13:15:00Z"),
      status: "cancelled", payment_status: "unpaid", payment_method: "paystack",
    }).returning();

    await expect(settlePayment({
      reference: unpaid.reference, provider: "paystack", paidAmountMinor: 2000, paidCurrency: "NGN", providerReference: "late-tx",
    })).resolves.toEqual({ ok: false, reason: "slot lost after payment" });
    await executeRefund(unpaid, 2000);

    const [current] = await db.select().from(bookings).where(eq(bookings.id, unpaid.id));
    expect(current).toMatchObject({ payment_status: "paid", payment_reference: "late-tx", refund_status: "none" });

    await initializeAdmin(db);
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    const queue = await BookingsPage({ searchParams: Promise.resolve({ tab: "action" }) });
    expect(renderToStaticMarkup(queue)).toContain(`/dashboard/bookings/${unpaid.id}`);
    await expect(markRefunded(unpaid.id)).resolves.toMatchObject({ ok: true });
    const [refunded] = await db.select().from(bookings).where(eq(bookings.id, unpaid.id));
    expect(refunded).toMatchObject({ payment_status: "refunded", refund_status: "succeeded", refund_amount_minor: 2000 });
  });

  it("retains a dashboard refund completed while the automatic gateway refund was pending", async () => {
    const db = getDb();
    const [booking] = await db.insert(bookings).values({
      ...bookingFixture("dashboard-refund-while-gateway-pending", "2030-01-01T13:00:00Z", "2030-01-01T13:15:00Z"),
      status: "cancelled", payment_status: "paid", payment_method: "paystack", payment_reference: "paid-tx",
    }).returning();
    await setSecret("paystack_secret", "disposable-paystack-secret");
    await initializeAdmin(db);
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));

    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn(() => {
      started.resolve();
      return response.promise;
    }));
    const automatic = executeRefund(booking, 2000);
    try {
      await Promise.race([started.promise, automatic.then(() => {
        throw new Error("Expected a gateway refund request.");
      })]);
      await expect(markRefunded(booking.id)).resolves.toMatchObject({ ok: true });
    } finally {
      response.resolve(Response.json({ status: false }));
      await automatic;
      vi.unstubAllGlobals();
    }

    const [current] = await db.select().from(bookings).where(eq(bookings.id, booking.id));
    expect(current).toMatchObject({ payment_status: "refunded", refund_status: "succeeded", refund_amount_minor: 2000 });
    expect(notifyDoctor).not.toHaveBeenCalled();
  });

  it("enforces consultation revisions and only exposes a published snapshot to its verified owner", async () => {
    const db = getDb();
    await initializeAdmin(db);
    const adminCookie = await authenticate(adminEmail, adminPassword);
    for (const email of [patientEmail, "other@example.test"]) {
      await getAuth().api.signUpEmail({ body: { name: "Patient", email, password: patientPassword } });
      await db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
    }
    const [patient] = await db.select().from(user).where(eq(user.email, patientEmail));
    const ownerCookie = await authenticate(patientEmail, patientPassword);
    const otherCookie = await authenticate("other@example.test", patientPassword);
    const [booking] = await db.insert(bookings).values({
      ...bookingFixture("consultation", "2030-01-01T13:00:00Z", "2030-01-01T13:15:00Z"), user_id: patient.id, status: "completed",
    }).returning();
    const input = { bookingId: booking.id, revision: 0, note: { type: "doc", content: [{ type: "paragraph" }] }, draft: "Patient snapshot" };
    requestHeaders.set("cookie", adminCookie);
    const concurrent = await Promise.all([writeConsultation(input, true), writeConsultation(input, true)]);
    expect(concurrent).toEqual(expect.arrayContaining([{ status: "conflict" }, expect.objectContaining({ status: "ok", revision: 1 })]));
    expect(await writeConsultation({ ...input, revision: 1, draft: "Private draft" }, false)).toMatchObject({ status: "ok", revision: 2 });
    expect(await writeConsultation({ ...input, revision: 1, draft: "Stale publication" }, true)).toEqual({ status: "conflict" });
    const [stored] = await db.select().from(consultationRecords);
    expect(JSON.stringify(stored)).not.toMatch(/Patient snapshot|Private draft/);
    await expect(db.delete(bookings).where(eq(bookings.id, booking.id))).rejects
      .toMatchObject({ cause: { code: expect.stringMatching(/^(23001|23503)$/) } });
    await expect(db.execute(sql`
      select public.save_consultation_record(${booking.id}::uuid, 2, null, 'failed draft', 'failed publication')
    `)).rejects.toMatchObject({ cause: { code: "23502" } });
    const [afterFailure] = await db.select().from(consultationRecords);
    expect(afterFailure).toEqual(stored);
    for (const cookie of [adminCookie, otherCookie, ""]) {
      requestHeaders.set("cookie", cookie);
      expect(await readPublishedSummary(booking.id)).toEqual({ status: "absent" });
      expect(await writeConsultation(input, true)).toMatchObject(cookie === adminCookie ? { status: "conflict" } : { status: "forbidden" });
    }
    requestHeaders.set("cookie", otherCookie);
    expect(await cancelAction({ bookingId: booking.id })).toEqual({ ok: false, error: "Booking not found." });
    requestHeaders.set("cookie", ownerCookie);
    expect(await readPublishedSummary(booking.id)).toEqual({ status: "available", text: "Patient snapshot" });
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
    const landing = new URL(verified.headers.get("location")!, origin);
    expect(landing.pathname).toBe("/account");
    expect(landing.searchParams.get("next")).toBe("/account/bookings");
    expect(await AccountLayout({ children: "child" })).toBe("child");
    await expect(AccountPage({ searchParams: Promise.resolve({ next: landing.searchParams.get("next")! }) }))
      .rejects.toThrow("redirect /signup?next=%2Faccount%2Fbookings");
    const patientCookie = await authenticate(patientEmail, patientPassword);
    requestHeaders.set("cookie", patientCookie);
    expect((await requirePatient()).user.id).toBe(patient.id);
    await expect(requireAdmin()).rejects.toThrow("redirect /login?error=not-admin");
    expect(await linkGuestBookingsToUser({ email: patientEmail, userId: admin.userId })).toBe(0);
    expect(await tryClaimGuestBookingsForEmail(patientEmail)).toBe(1);
    expect(await getPatientBookings(patient.id)).toMatchObject([{ id: rows[0].id }]);
    expect(await getPatientBooking(patient.id, rows[2].id)).toBeNull();
    // Recovery is available to patients too, not just the administrator.
    const patientForm = (await exchangeRecoveryLink(await issueRecoveryLink(patient.id)))!;
    expect(await resetPasswordWithGrant(patientForm, "patient replacement password")).toEqual({ userId: patient.id });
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
    const reset = await Promise.all([resetPasswordWithGrant(token, newPassword), resetPasswordWithGrant(token, newPassword)]);
    expect(reset.filter(Boolean)).toEqual([{ userId: admin.userId }]);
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

  it("revokes an old-password session whose insertion overlaps a reset", async () => {
    await initializeAdmin(getDb());
    const admin = (await getBootstrapAdmin())!;
    const grant = (await exchangeRecoveryLink(await issueRecoveryLink(admin.userId)))!;
    const blocker = new Client({ connectionString: process.env.DATABASE_URL });
    await blocker.connect();
    const waitForQuery = async (pattern: string) => {
      await expect.poll(async () => {
        const result = await getDb().execute<{ blocked: boolean }>(sql`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
          AND wait_event_type = 'Lock' AND query ILIKE ${pattern}
        ) AS blocked`);
        return result.rows[0].blocked;
      }, { timeout: 4000, interval: 25 }).toBe(true);
    };
    let login: ReturnType<typeof signInAdminWithPassword> | undefined;
    let reset: ReturnType<typeof resetPasswordWithGrant> | undefined;
    try {
      await blocker.query(`CREATE FUNCTION pause_session_insert() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(392287); RETURN NEW; END $$;
        CREATE TRIGGER pause_session_insert BEFORE INSERT ON "session" FOR EACH ROW EXECUTE FUNCTION pause_session_insert();
        SELECT pg_advisory_lock(392287)`);
      login = signInAdminWithPassword(admin.userId, adminEmail, adminPassword, new Headers());
      await waitForQuery('insert into "session"%');
      reset = resetPasswordWithGrant(grant, "replacement fixture password");
      await waitForQuery('update "account"%');
      await blocker.query("SELECT pg_advisory_unlock(392287)");
      expect((await login).token).toBeTruthy();
      expect(await reset).toEqual({ userId: admin.userId });
      expect(await getDb().select().from(session)).toHaveLength(0);
      await expect(signInAdminWithPassword(admin.userId, adminEmail, adminPassword, new Headers())).rejects.toThrow();
      expect(await authenticate(adminEmail, "replacement fixture password")).toBeTruthy();
    } finally {
      await blocker.end();
      await Promise.allSettled([login, reset]);
      await getDb().execute(sql`DROP FUNCTION IF EXISTS pause_session_insert() CASCADE`);
    }
  }, 15_000);

  it("limits patient signup, login and mail, and restores expired budgets", async () => {
    await initializeAdmin(getDb());
    const form = new FormData();
    form.set("email", patientEmail);
    form.set("name", "Ada");
    form.set("password", patientPassword);
    const initial = { ok: false as const, message: "" };
    const signup = await signUpPatient(initial, form);
    expect(signup).toMatchObject({ ok: true });
    expect(signup.message).not.toContain("We sent");
    expect(await signUpPatient(initial, form)).toEqual(signup);
    expect(vi.mocked(sendAuthEmail)).toHaveBeenCalledTimes(1);
    // Correct-password attempts on an unverified address may request verification mail again.
    await signInPatient(initial, form);
    expect(vi.mocked(sendAuthEmail)).toHaveBeenCalledTimes(1);
    await signUpPatient(initial, form);
    expect(await signUpPatient(initial, form)).toMatchObject({ ok: false, message: expect.stringContaining("Too many") });
    form.set("email", patientEmail.toUpperCase());
    await Promise.all(Array.from({ length: 4 }, () => signInPatient(initial, form)));
    expect(await signInPatient(initial, form)).toMatchObject({ ok: false, message: expect.stringContaining("Too many") });
    const allowed = await Promise.all(Array.from({ length: 8 }, () => claimPatientAuth("login", adminEmail, new Headers())));
    expect(allowed.filter(Boolean)).toHaveLength(5);
    await getDb().update(authAttemptLimits).set({ attempts: 20 }).where(eq(authAttemptLimits.key, "verification:site"));
    expect(await claimVerificationEmail("different@example.test")).toBe(false);
    await getDb().update(authAttemptLimits).set({ expires_at: sql`now() - interval '1 minute'` });
    expect(await claimVerificationEmail("different@example.test")).toBe(true);
    expect(await claimPatientAuth("login", adminEmail, new Headers())).toBe(true);

    form.set("email", "mail-failure@example.test");
    vi.mocked(sendAuthEmail).mockResolvedValueOnce({ ok: false, reason: "Email provider unavailable." });
    expect(await signUpPatient(initial, form)).toEqual(signup);
  });

  it("isolates administrator attempts from patient, wrong-role and other-source requests", async () => {
    await initializeAdmin(getDb());
    vi.stubEnv("AUTH_TRUSTED_IP_HEADER", "x-ingress-client-ip");
    requestHeaders.set("x-ingress-client-ip", "192.0.2.1");
    const initial = { ok: false as const, message: "" };
    const form = new FormData();
    form.set("email", patientEmail);
    form.set("password", "wrong password");
    for (let i = 0; i < 6; i++) {
      expect(await signIn(initial, form)).toMatchObject({ ok: false, message: "Email or password is incorrect." });
      await signInPatient(initial, form);
    }
    expect(await signInPatient(initial, form)).toMatchObject({ ok: false, message: expect.stringContaining("Too many") });
    form.set("email", adminEmail);
    for (let i = 0; i < 6; i++) {
      await expect(signInPatient(initial, form)).rejects.toThrow("redirect /login");
      expect(await signUpPatient(initial, form)).toMatchObject({ ok: false });
    }
    form.set("password", adminPassword);
    await expect(signIn(initial, form)).rejects.toThrow("redirect /dashboard");
    const rest = await Promise.all(Array.from({ length: 8 }, () => claimAdminSignIn(requestHeaders)));
    expect(rest.filter(Boolean)).toHaveLength(4);
    expect(await signIn(initial, form)).toMatchObject({ ok: false, message: "Email or password is incorrect." });
    requestHeaders.set("x-ingress-client-ip", "192.0.2.2");
    await expect(signIn(initial, form)).rejects.toThrow("redirect /dashboard");
  });

  it("ignores untrusted source headers and limits missing or malformed IPs together", async () => {
    const forwarded = new Headers({ "x-forwarded-for": "203.0.113.10", "x-real-ip": "192.0.2.1" });
    expect(await claimAdminSignIn(forwarded)).toBe(true);
    vi.stubEnv("AUTH_TRUSTED_IP_HEADER", "x-ingress-client-ip");
    for (const bad of ["192.0.2.1, 192.0.2.2", "unknown", "192.0.2.1:443", "fe80::1%eth0"]) {
      forwarded.set("x-ingress-client-ip", bad);
      expect(await claimAdminSignIn(forwarded)).toBe(true);
    }
    expect(await claimAdminSignIn(new Headers())).toBe(false);
    forwarded.set("x-ingress-client-ip", "2001:db8::1");
    for (let i = 0; i < 5; i++) expect(await claimAdminSignIn(forwarded)).toBe(true);
    forwarded.set("x-ingress-client-ip", "2001:db8:0:0:0:0:0:1");
    expect(await claimAdminSignIn(forwarded)).toBe(false);
  });

  it("exposes no public password or account mutation through the verification handler", async () => {
    for (const path of ["reset-password", "request-password-reset", "sign-up/email", "update-user", "change-password"]) {
      const response = await verifyEmail(new Request(`${origin}/api/auth/${path}`));
      expect(response.status).toBe(404);
    }
  });

  it("offers saved research markets when the provider is unavailable before the editor opens", async () => {
    await initializeAdmin(getDb());
    requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));
    const target = { country: "Nigeria", countryCode: 2566, language: "English", languageCode: "en" };
    const query = "sleep quality";
    const url = `${origin}/api/seo/keywords`;
    await getDb().insert(keywordResearchCache).values({ ...target, query, target, keywords: [] });
    const provider = vi.fn<(url: string) => Promise<Response>>(async () => new Response(null, { status: 500 }));
    vi.stubEnv("KEYWORD_SIDECAR_URL", "http://sidecar.test");
    vi.stubEnv("KEYWORD_SIDECAR_TOKEN", "test-token");
    vi.stubGlobal("fetch", provider);
    try {
      for (const configured of [true, false]) {
        if (!configured) vi.stubEnv("KEYWORD_SIDECAR_URL", "");
        const catalogue = await getKeywordResearch(new Request(url));
        expect(catalogue.status).toBe(200);
        expect(await catalogue.json()).toMatchObject({
          notice: expect.any(String),
          countries: [{ code: 2566, name: "Nigeria", languages: [{ code: "en", name: "English" }] }],
        });
        const saved = await getKeywordResearch(new Request(`${url}?query=sleep+quality&countryCode=2566&languageCode=en`));
        expect(await saved.json()).toMatchObject({ target, keywords: [] });
        const refresh = await refreshKeywordResearch(new Request(url, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ query, countryCode: 2566, languageCode: "en" }),
        }));
        expect(refresh.status).toBe(configured ? 502 : 503);
      }
      expect(provider.mock.calls.every(([url]) => String(url).includes("/catalogue"))).toBe(true);
    } finally {
      await getDb().delete(keywordResearchCache).where(eq(keywordResearchCache.query, query));
      vi.unstubAllGlobals();
    }
  });

  it("protects live keyword refresh and isolates cached metrics for the same phrase by country", async () => {
    vi.stubEnv("KEYWORD_SIDECAR_URL", "http://sidecar.test");
    vi.stubEnv("KEYWORD_SIDECAR_TOKEN", "test-token");
    const NG = packCountryCode("NG");
    const US = packCountryCode("US");
    const keywordUrl = `${origin}/api/seo/keywords`;
    const refresh = (countryCode: number, requestOrigin = origin, languageCode = "en") => refreshKeywordResearch(new Request(keywordUrl, {
      method: "POST",
      headers: { origin: requestOrigin, "content-type": "application/json" },
      body: JSON.stringify({ query: "  Sleep   Health  ", countryCode, languageCode }),
    }));
    const cached = (countryCode: number, query = "SLEEP health") => getKeywordResearch(new Request(
      `${keywordUrl}?query=${encodeURIComponent(query)}&countryCode=${countryCode}&languageCode=en`,
    ));
    const catalogue = {
      countries: [
        { name: "Nigeria", code: "NG", iso: "NGA", languages: [{ code: "en", name: "English" }] },
        { name: "United States", code: "US", iso: "USA", languages: [{ code: "en", name: "English" }] },
      ],
    };
    let ideasCalls = 0;
    let ideasMode: "ok" | "http500" | "rateLimited" | "empty" = "ok";
    const authorizations: Array<string | null> = [];
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (String(url).includes("/catalogue")) {
        authorizations.push(new Headers(init.headers).get("authorization"));
        return Response.json(catalogue);
      }
      if (String(url).includes("/ideas")) {
        authorizations.push(new Headers(init.headers).get("authorization"));
        ideasCalls += 1;
        if (ideasCalls === 1) {
          started.resolve();
          await finish.promise;
        }
        if (ideasMode === "http500") return new Response(null, { status: 500 });
        if (ideasMode === "rateLimited") return new Response(null, { status: 429 });
        if (ideasMode === "empty") return Response.json({ ideas: [] });
        const gl = new URL(String(url)).searchParams.get("gl");
        return Response.json({
          ideas: gl === "US"
            ? [{ keyword: "sleep health" }, { keyword: "sleep health tips" }]
            : [{ keyword: "sleep health" }],
        });
      }
      if (String(url).includes("/trends")) {
        authorizations.push(new Headers(init.headers).get("authorization"));
        const params = new URL(String(url)).searchParams;
        const interest = params.get("geo") === "US" ? 77 : 62;
        return Response.json({
          interest: [
            { keyword: "sleep health", interest, rising: ["sleep hygiene"] },
            { keyword: "sleep health tips", interest: 41, rising: [] },
          ],
        });
      }
      throw new Error(`unexpected sidecar fetch: ${url}`);
    }));

    try {
      expect((await refresh(NG)).status).toBe(401);
      await initializeAdmin(getDb());
      requestHeaders.set("cookie", await authenticate(adminEmail, adminPassword));

      // A legacy DataForSEO-era row stays readable through GET with its saved metrics.
      await getDb().insert(keywordResearchCache).values({
        countryCode: 2566, languageCode: "en", query: "sleep health",
        target: { country: "Nigeria", countryCode: 2566, language: "English", languageCode: "en" },
        keywords: [{
          keyword: "sleep health", monthlySearches: 700, organicDifficulty: 12,
          advertiserCompetition: 0.4, competitionLevel: "MEDIUM", adsUpdatedAt: null,
          reportingPeriod: null, trendInterest: null, rising: null,
        }],
      });
      expect(await (await cached(2566)).json()).toMatchObject({
        provider: "DataForSEO", keywords: [{ keyword: "sleep health", monthlySearches: 700 }],
      });

      expect((await refresh(NG, "https://outside.example")).status).toBe(403);
      expect((await refresh(NG, origin, "fr")).status).toBe(400);
      expect(await (await cached(NG)).json()).toBeNull();
      expect(ideasCalls).toBe(0);

      const first = refresh(NG);
      await Promise.race([started.promise, first.then(() => { throw new Error("Provider was not called"); })]);
      const duplicate = await refresh(NG);
      finish.resolve();
      expect(duplicate.status).toBe(409);
      expect(await (await first).json()).toMatchObject({
        provider: "FreeSuggest", target: { country: "Nigeria", language: "English" },
        keywords: [{ keyword: "sleep health", monthlySearches: null, trendInterest: 62 }],
      });
      expect(authorizations.length).toBeGreaterThan(0);
      expect(new Set(authorizations)).toEqual(new Set(["Bearer test-token"]));
      expect(await (await refresh(US)).json()).toMatchObject({
        target: { country: "United States", language: "English" },
        keywords: [
          { keyword: "sleep health", monthlySearches: null, trendInterest: 77 },
          { keyword: "sleep health tips", monthlySearches: null, trendInterest: 41 },
        ],
      });
      expect(await (await cached(NG)).json()).toMatchObject({
        keywords: [{ keyword: "sleep health", monthlySearches: null, trendInterest: 62 }],
      });
      expect(await (await cached(US)).json()).toMatchObject({
        keywords: [{ trendInterest: 77 }, { trendInterest: 41 }],
      });
      expect(ideasCalls).toBe(2);

      const original = await (await cached(NG)).json();
      ideasMode = "http500";
      expect((await refresh(NG)).status).toBe(502);
      expect(await (await cached(NG)).json()).toEqual(original);
      ideasMode = "rateLimited";
      expect((await refresh(NG)).status).toBe(429);
      expect(await (await cached(NG)).json()).toEqual(original);

      ideasMode = "empty";
      const emptyReport = await refresh(NG);
      expect(emptyReport.status).toBe(200);
      expect(await emptyReport.json()).toMatchObject({ provider: "FreeSuggest", keywords: [] });
      expect(await (await cached(NG)).json()).toMatchObject({ keywords: [] });
      expect(ideasCalls).toBe(5);

      await getDb().update(keywordResearchCache)
        .set({ fetchedAt: sql`now() - interval '15 days'` })
        .where(and(eq(keywordResearchCache.countryCode, NG), eq(keywordResearchCache.query, "sleep health")));
      expect(await (await cached(NG)).json()).toMatchObject({ stale: true, keywords: [] });
    } finally {
      finish.resolve();
      await getDb().delete(keywordResearchCache).where(eq(keywordResearchCache.query, "sleep health"));
      vi.unstubAllGlobals();
    }
  });

});
