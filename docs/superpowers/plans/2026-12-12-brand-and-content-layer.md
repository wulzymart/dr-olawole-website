# Brand and content layer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the public site from a clinic shell into a personal-brand hub: a watch library, FAQs, consent-gated testimonials, a double opt-in newsletter and a speaking page, all managed from the dashboard.

**Architecture:** Six small features layered on the existing Next.js app. Each adds one Drizzle table, a pure validation/helper module with unit tests, a dashboard manager under `/dashboard/content`, and a public section or page that only reads active rows through `src/lib/data.ts`. The existing clinic, articles and social studio are untouched.

**Tech Stack:** Next.js 16.4.6, React 19, TypeScript, PostgreSQL 18 + Drizzle, Tailwind 4, Vitest, Resend via `src/lib/notify/send.ts`.

**Spec:** `docs/superpowers/specs/2026-12-12-personal-brand-and-care-plan-design.md` (this plan covers sections 1-3 and the speaking part of section 5; the care plan product and partner pipeline are separate plans).

## Global Constraints

- Read `node_modules/next/dist/docs/` before writing Next.js code; heed deprecations (AGENTS.md).
- Dashboard is admin-only: every page and action starts with `await requireAdmin()`.
- Public reads go through `src/lib/data.ts` and return only active/consented rows.
- Rich text is sanitized with `sanitizeRich`; plain text is rendered as JSX text (never `dangerouslySetInnerHTML`).
- NGN for Nigeria, USD everywhere else; this plan adds no pricing.
- No identifiable patient information in any public content; testimonials need explicit consent before they render.
- Every email link is absolute via `absoluteSiteUrl`; every marketing email can be unsubscribed from.
- Placeholders never ship: the owner sets real copy and media from the dashboard.
- Existing invariants stay: server-side price derivation, verified webhooks, no double booking, encrypted consultation records.
- Verify with `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.

## Review Focus

The spec implies these but no task's happy path exercises them. Each gets its test in the owning task.

1. **Resubscribe after unsubscribe.** A person who unsubscribed and later submits the form again must return to `pending` and reconfirm, never be silently resubscribed (Task 4).
2. **Consent withdrawn.** A testimonial saved with consent off, or edited to off, must disappear from the public page immediately (Task 3).
3. **Wrong-platform video URL.** A YouTube link saved under Instagram (or a malformed URL) must render as an outbound link, never a broken iframe or a crash (Task 1).
4. **Duplicate newsletter submits.** The same email submitted twice must not create two rows, and must not send a second confirmation once confirmed (Task 4).
5. **Enquiry spam.** A filled honeypot or a burst of speaking enquiries from one source must be dropped before any email is sent (Task 5).

---

### Task 1: Video library

**Files:**
- Modify: `src/lib/db/schema.ts` (new `videos` table)
- Modify: `src/lib/types.ts` (`VideoPlatform`, `ContentPillar`, `Video`)
- Create: `src/lib/videos.ts`
- Create: `src/lib/videos.test.ts`
- Modify: `src/lib/data.ts` (`getVideos`)
- Modify: `src/lib/site-metadata.ts` (add `/watch`)
- Modify: `src/app/dashboard/nav.tsx` (Content entry)
- Create: `src/app/dashboard/content/page.tsx`
- Create: `src/app/dashboard/content/actions.ts`
- Create: `src/components/dashboard/content-tabs.tsx`
- Create: `src/components/dashboard/video-manager.tsx`
- Create: `src/components/site/video-card.tsx`
- Create: `src/app/(site)/watch/page.tsx`
- Modify: `src/app/(site)/page.tsx` (watch strip after the booking steps)

**Interfaces:**
- Consumes: `getDb`, `requireAdmin`, `PageHeader`, `absoluteSiteUrl`, `revalidatePath`.
- Produces:
  - `type VideoPlatform = "youtube" | "instagram" | "tiktok" | "linkedin" | "x" | "threads" | "facebook" | "other"`
  - `type ContentPillar = "everyday" | "condition" | "family" | "navigation" | "profession"`
  - `interface Video { id: string; title: string; description: string; platform: VideoPlatform; url: string; thumbnail_url: string | null; pillar: ContentPillar | null; published_at: string | null; is_featured: boolean; is_active: boolean; sort_order: number }`
  - `getVideos(opts?: { limit?: number; featured?: boolean }): Promise<Video[]>`
  - `videoInput` (zod), `youtubeId(url: string): string | null`, `embedFor(platform: VideoPlatform, url: string): { kind: "iframe"; src: string } | { kind: "link" }`, `videoJsonLd(videos: Video[]): object`
  - `saveVideo(raw: unknown): Promise<ActionResult>`, `deleteVideo(id: string): Promise<ActionResult>`
  - `VideoManager({ videos }: { videos: Video[] })`, `ContentTabs(...)`

- [ ] **Step 1: Write the failing tests** in `src/lib/videos.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { embedFor, videoJsonLd, youtubeId } from "./videos";
import type { Video } from "./types";

describe("youtubeId", () => {
  it("reads watch, shorts and short links", () => {
    expect(youtubeId("https://www.youtube.com/watch?v=abc123")).toBe("abc123");
    expect(youtubeId("https://youtube.com/shorts/xyz789")).toBe("xyz789");
    expect(youtubeId("https://youtu.be/q1w2e3")).toBe("q1w2e3");
  });
  it("returns null for other hosts and malformed input", () => {
    expect(youtubeId("https://example.com/watch?v=abc123")).toBeNull();
    expect(youtubeId("not a url")).toBeNull();
  });
});

describe("embedFor", () => {
  it("embeds only youtube", () => {
    expect(embedFor("youtube", "https://youtu.be/q1w2e3")).toEqual({
      kind: "iframe",
      src: "https://www.youtube-nocookie.com/embed/q1w2e3",
    });
    expect(embedFor("instagram", "https://www.instagram.com/reel/abc")).toEqual({ kind: "link" });
  });
  it("links out when a youtube url is saved under another platform", () => {
    expect(embedFor("tiktok", "https://youtu.be/q1w2e3")).toEqual({ kind: "link" });
  });
});

describe("videoJsonLd", () => {
  it("skips videos without a thumbnail or date", () => {
    const base = { title: "A", description: "d", url: "https://youtu.be/a", platform: "youtube", pillar: null, is_featured: true, is_active: true, sort_order: 0, id: "1" } as Video;
    const json = videoJsonLd([
      { ...base, thumbnail_url: "https://x/y.jpg", published_at: "2026-12-01T00:00:00.000Z" },
      { ...base, id: "2", thumbnail_url: null, published_at: null },
    ]) as { mainEntity: unknown[] };
    expect(json.mainEntity).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/lib/videos.test.ts`
Expected: FAIL, cannot resolve `./videos`.

- [ ] **Step 3: Add the types and table**

In `src/lib/types.ts` add the three types from the Interfaces block. In `src/lib/db/schema.ts` add:

```ts
export const videos = pgTable("videos", {
  id: uuid().primaryKey().defaultRandom(),
  title: text().notNull(),
  description: text().notNull().default(""),
  platform: text().$type<VideoPlatform>().notNull(),
  url: text().notNull(),
  thumbnail_url: text(),
  pillar: text().$type<ContentPillar>(),
  published_at: isoTimestamp(),
  is_featured: boolean().notNull().default(false),
  is_active: boolean().notNull().default(true),
  sort_order: integer().notNull().default(0),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  check("videos_platform_check", sql`${t.platform} in ('youtube','instagram','tiktok','linkedin','x','threads','facebook','other')`),
  check("videos_pillar_check", sql`${t.pillar} is null or ${t.pillar} in ('everyday','condition','family','navigation','profession')`),
  index("videos_public_idx").on(t.is_active, t.sort_order),
]);
```

- [ ] **Step 4: Implement `src/lib/videos.ts`**

```ts
import { z } from "zod";
import type { ContentPillar, Video, VideoPlatform } from "./types";

export const VIDEO_PLATFORMS = ["youtube", "instagram", "tiktok", "linkedin", "x", "threads", "facebook", "other"] as const satisfies readonly VideoPlatform[];
export const CONTENT_PILLARS = ["everyday", "condition", "family", "navigation", "profession"] as const satisfies readonly ContentPillar[];

export const videoInput = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(600).default(""),
  platform: z.enum(VIDEO_PLATFORMS),
  url: z.url().max(500),
  thumbnail_url: z.url().max(500).or(z.literal("")).nullable().default(null),
  pillar: z.enum(CONTENT_PILLARS).nullable().default(null),
  published_at: z.iso.datetime().or(z.literal("")).nullable().default(null),
  is_featured: z.boolean().default(false),
  is_active: z.boolean().default(true),
  sort_order: z.number().int().min(0).max(9999).default(0),
});

export function youtubeId(url: string): string | null {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  const host = parsed.hostname.replace(/^www\./, "");
  if (host === "youtu.be") return parsed.pathname.slice(1).split("/")[0] || null;
  if (host !== "youtube.com" && host !== "m.youtube.com") return null;
  if (parsed.pathname === "/watch") return parsed.searchParams.get("v");
  const match = parsed.pathname.match(/^\/(shorts|embed)\/([^/]+)/);
  return match ? match[2] : null;
}

export function embedFor(platform: VideoPlatform, url: string): { kind: "iframe"; src: string } | { kind: "link" } {
  if (platform !== "youtube") return { kind: "link" };
  const id = youtubeId(url);
  return id ? { kind: "iframe", src: `https://www.youtube-nocookie.com/embed/${id}` } : { kind: "link" };
}

export function videoJsonLd(videos: Video[]) {
  const mainEntity = videos
    .filter((v) => v.thumbnail_url && v.published_at)
    .map((v) => ({
      "@type": "VideoObject",
      name: v.title,
      description: v.description,
      thumbnailUrl: v.thumbnail_url,
      uploadDate: v.published_at,
      contentUrl: v.url,
      embedUrl: v.url,
    }));
  return { "@context": "https://schema.org", "@type": "ItemList", mainEntity };
}
```

- [ ] **Step 5: Run the tests**

Run: `npx vitest run src/lib/videos.test.ts`
Expected: PASS (3 files of assertions).

- [ ] **Step 6: Generate the migration**

Run: `npm run db:generate -- --name videos`
Expected: a new SQL file under `drizzle/` plus journal/meta updates. Read it and confirm it only creates `videos` and its constraints/index.

- [ ] **Step 7: Add the public read** in `src/lib/data.ts`

```ts
export async function getVideos(opts: { limit?: number; featured?: boolean } = {}): Promise<Video[]> {
  try {
    const query = getDb().select().from(videos)
      .where(and(eq(videos.is_active, true), opts.featured ? eq(videos.is_featured, true) : undefined))
      .orderBy(videos.sort_order, desc(videos.published_at));
    return await (opts.limit ? query.limit(opts.limit) : query);
  } catch {
    return [];
  }
}
```

- [ ] **Step 8: Add the dashboard surface**

- `src/app/dashboard/content/actions.ts`: `"use server"`; `saveVideo` and `deleteVideo` for this task (the FAQ and testimonial actions are added in Tasks 2-3). Each requires admin, parses with its zod schema, writes with Drizzle, calls `revalidatePath("/", "layout")`, returns `ActionResult` imported type-only from `@/app/dashboard/actions`.
- `src/app/dashboard/content/page.tsx`: `requireAdmin`, load all videos, faqs, testimonials and the latest 100 subscribers plus the total count; render `PageHeader` and `ContentTabs initialTab={tab ?? "videos"}`.
- `src/components/dashboard/content-tabs.tsx`: client tabs (Videos, FAQs, Testimonials, Newsletter) mirroring `settings-tabs.tsx`.
- `src/components/dashboard/video-manager.tsx`: client form (title, platform, URL, thumbnail URL, pillar, published date, featured/active switches, order) and a list with edit/delete. On submit call `saveVideo`, toast via the existing `useSave` pattern.
- `src/app/dashboard/nav.tsx`: add `{ href: "/dashboard/content", label: "Website content", icon: Globe }` to the Studio group.

- [ ] **Step 9: Add the public pages**

- `src/components/site/video-card.tsx`: given a `Video`, render the iframe when `embedFor` returns one (lazy, `title` set), otherwise a card linking to the URL with the platform label and thumbnail.
- `src/app/(site)/watch/page.tsx`: `generateMetadata` via `websiteMetadata`, `getVideos()`, group by pillar, render `VideoCard`s, include `videoJsonLd` in a `<script type="application/ld+json">` via `serializeJsonLd`, and a newsletter placeholder block (filled in Task 4).
- `src/app/(site)/page.tsx`: after the "Booking takes about two minutes" section, if videos exist, show the first 3 with a link to `/watch`.
- `src/lib/site-metadata.ts`: add `"/watch"` to `INDEXABLE_SITE_PATHS`.

- [ ] **Step 10: Verify and commit**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass.

```bash
git add src/lib/db/schema.ts src/lib/types.ts src/lib/videos.ts src/lib/videos.test.ts src/lib/data.ts src/lib/site-metadata.ts src/app/dashboard src/components/dashboard src/components/site/video-card.tsx "src/app/(site)/watch" "src/app/(site)/page.tsx" drizzle
git commit -m "feat: video library with dashboard manager and watch page"
```

---

### Task 2: FAQs

**Files:**
- Modify: `src/lib/db/schema.ts` (`faqs`)
- Modify: `src/lib/types.ts` (`Faq`)
- Create: `src/lib/faqs.ts`, `src/lib/faqs.test.ts`
- Modify: `src/lib/data.ts` (`getFaqs`)
- Modify: `src/app/dashboard/content/actions.ts` (`saveFaq`, `deleteFaq`)
- Create: `src/components/dashboard/faq-manager.tsx`
- Modify: `src/components/dashboard/content-tabs.tsx` (FAQs tab)
- Modify: `src/app/(site)/page.tsx` (FAQ section before the closing CTA)

**Interfaces:**
- Consumes: `ActionResult`, `requireAdmin`, `getDb`, `revalidatePath`.
- Produces: `interface Faq { id: string; question: string; answer: string; category: string | null; is_active: boolean; sort_order: number }`, `getFaqs(): Promise<Faq[]>`, `faqInput`, `faqJsonLd(faqs: Pick<Faq, "question" | "answer">[]): object`, `FaqManager({ faqs }: { faqs: Faq[] })`.

- [ ] **Step 1: Write the failing tests** in `src/lib/faqs.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { faqInput, faqJsonLd } from "./faqs";

describe("faqInput", () => {
  it("requires a question and a real answer", () => {
    expect(faqInput.safeParse({ question: "Can I book online?", answer: "Yes, from the booking page.", is_active: true, sort_order: 0 }).success).toBe(true);
    expect(faqInput.safeParse({ question: "Hi", answer: "Too short", is_active: true, sort_order: 0 }).success).toBe(false);
  });
});

describe("faqJsonLd", () => {
  it("builds a FAQPage", () => {
    const json = faqJsonLd([{ question: "Q?", answer: "A." }]) as { "@type": string; mainEntity: { "@type": string; name: string; acceptedAnswer: { text: string } }[] };
    expect(json["@type"]).toBe("FAQPage");
    expect(json.mainEntity[0]).toMatchObject({ "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A." } });
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/lib/faqs.test.ts`
Expected: FAIL, cannot resolve `./faqs`.

- [ ] **Step 3: Add the type and table**

`Faq` in `src/lib/types.ts`; in `src/lib/db/schema.ts`:

```ts
export const faqs = pgTable("faqs", {
  id: uuid().primaryKey().defaultRandom(),
  question: text().notNull(),
  answer: text().notNull(),
  category: text(),
  is_active: boolean().notNull().default(true),
  sort_order: integer().notNull().default(0),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [index("faqs_public_idx").on(t.is_active, t.sort_order)]);
```

- [ ] **Step 4: Implement `src/lib/faqs.ts`**

```ts
import { z } from "zod";
import type { Faq } from "./types";

export const faqInput = z.object({
  id: z.uuid().optional(),
  question: z.string().trim().min(5).max(200),
  answer: z.string().trim().min(10).max(2000),
  category: z.string().trim().max(60).nullable().default(null),
  is_active: z.boolean().default(true),
  sort_order: z.number().int().min(0).max(9999).default(0),
});

export function faqJsonLd(faqs: Pick<Faq, "question" | "answer">[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };
}
```

- [ ] **Step 5: Run the tests**

Run: `npx vitest run src/lib/faqs.test.ts`
Expected: PASS.

- [ ] **Step 6: Generate the migration and add the public read**

Run: `npm run db:generate -- --name faqs`
Add `getFaqs()` to `src/lib/data.ts`: select active rows ordered by `sort_order`, catch → `[]`.

- [ ] **Step 7: Dashboard manager**

`saveFaq`/`deleteFaq` in `src/app/dashboard/content/actions.ts` (same shape as the video actions). `src/components/dashboard/faq-manager.tsx`: question, answer textarea, category, active switch, order, list with edit/delete. Wire the FAQs tab.

- [ ] **Step 8: Public section**

In `src/app/(site)/page.tsx`, when `getFaqs()` is non-empty, render a "Questions people ask" section using native `<details>/<summary>` (no client JS), and include `faqJsonLd` only for the FAQs actually rendered.

- [ ] **Step 9: Verify and commit**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass.

```bash
git add src/lib/db/schema.ts src/lib/types.ts src/lib/faqs.ts src/lib/faqs.test.ts src/lib/data.ts src/app/dashboard/content src/components/dashboard "src/app/(site)/page.tsx" drizzle
git commit -m "feat: FAQ library with dashboard manager and FAQPage structured data"
```

---

### Task 3: Testimonials with consent gating

**Files:**
- Modify: `src/lib/db/schema.ts` (`testimonials`)
- Modify: `src/lib/types.ts` (`Testimonial`)
- Create: `src/lib/testimonials.ts`, `src/lib/testimonials.test.ts`
- Modify: `src/lib/data.ts` (`getTestimonials`)
- Modify: `src/app/dashboard/content/actions.ts` (`saveTestimonial`, `deleteTestimonial`)
- Create: `src/components/dashboard/testimonial-manager.tsx`
- Modify: `src/components/dashboard/content-tabs.tsx`
- Modify: `src/app/(site)/page.tsx` (testimonials section before the FAQ)

**Interfaces:**
- Produces: `interface Testimonial { id: string; author_name: string; context: string; quote: string; consent_confirmed: boolean; is_active: boolean; is_featured: boolean; sort_order: number }`, `getTestimonials(): Promise<Testimonial[]>`, `testimonialInput`, `isPublicTestimonial(t: Pick<Testimonial, "is_active" | "consent_confirmed">): boolean`, `TestimonialManager({ testimonials }: { testimonials: Testimonial[] })`.

- [ ] **Step 1: Write the failing test** in `src/lib/testimonials.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { isPublicTestimonial } from "./testimonials";

describe("isPublicTestimonial", () => {
  it("requires both an active row and recorded consent", () => {
    expect(isPublicTestimonial({ is_active: true, consent_confirmed: true })).toBe(true);
    expect(isPublicTestimonial({ is_active: true, consent_confirmed: false })).toBe(false);
    expect(isPublicTestimonial({ is_active: false, consent_confirmed: true })).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/lib/testimonials.test.ts`
Expected: FAIL, cannot resolve `./testimonials`.

- [ ] **Step 3: Add the type and table**

```ts
export const testimonials = pgTable("testimonials", {
  id: uuid().primaryKey().defaultRandom(),
  author_name: text().notNull(),
  context: text().notNull().default(""),
  quote: text().notNull(),
  consent_confirmed: boolean().notNull().default(false),
  is_active: boolean().notNull().default(true),
  is_featured: boolean().notNull().default(false),
  sort_order: integer().notNull().default(0),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [index("testimonials_public_idx").on(t.is_active, t.consent_confirmed, t.sort_order)]);
```

- [ ] **Step 4: Implement `src/lib/testimonials.ts`**

```ts
import { z } from "zod";
import type { Testimonial } from "./types";

export const testimonialInput = z.object({
  id: z.uuid().optional(),
  author_name: z.string().trim().min(2).max(80),
  context: z.string().trim().max(120).default(""),
  quote: z.string().trim().min(10).max(600),
  consent_confirmed: z.boolean().default(false),
  is_active: z.boolean().default(true),
  is_featured: z.boolean().default(false),
  sort_order: z.number().int().min(0).max(9999).default(0),
});

export function isPublicTestimonial(t: Pick<Testimonial, "is_active" | "consent_confirmed">): boolean {
  return t.is_active && t.consent_confirmed;
}
```

- [ ] **Step 5: Run the test**

Run: `npx vitest run src/lib/testimonials.test.ts`
Expected: PASS.

- [ ] **Step 6: Migration + public read**

Run: `npm run db:generate -- --name testimonials`
`getTestimonials()` in `src/lib/data.ts` filters `is_active` and `consent_confirmed`, orders by `is_featured desc, sort_order`, and catches → `[]`.

- [ ] **Step 7: Dashboard manager**

Actions and `TestimonialManager` as in Task 2. The consent switch is labelled "Written consent to publish" and the list shows a "Needs consent" badge for rows where it is off. Wire the tab.

- [ ] **Step 8: Public section**

A testimonial section on the home page that quotes the text and shows author + context. Never render medical outcome claims; this is a display of what the owner entered.

- [ ] **Step 9: Verify and commit**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass.

```bash
git add src/lib/db/schema.ts src/lib/types.ts src/lib/testimonials.ts src/lib/testimonials.test.ts src/lib/data.ts src/app/dashboard/content src/components/dashboard "src/app/(site)/page.tsx" drizzle
git commit -m "feat: consent-gated testimonials"
```

---

### Task 4: Newsletter with double opt-in

**Files:**
- Modify: `src/lib/db/schema.ts` (`subscribers`)
- Modify: `src/lib/types.ts` (`SubscriberStatus`, `Subscriber`)
- Create: `src/lib/newsletter.ts`, `src/lib/newsletter.test.ts`
- Modify: `src/lib/auth-attempt-limit.ts` (`claimNewsletter`)
- Modify: `src/lib/notify/templates.ts` (`newsletterConfirmation`)
- Create: `src/app/actions/newsletter.ts`
- Create: `src/app/newsletter/confirm/route.ts`
- Create: `src/app/newsletter/unsubscribe/route.ts`
- Create: `src/components/site/newsletter-form.tsx`
- Modify: `src/components/site/footer.tsx` (form)
- Modify: `src/app/(site)/articles/[slug]/page.tsx` (form at the end)
- Modify: `src/app/(site)/page.tsx` (newsletter section + `?newsletter=` notice)
- Modify: `src/app/dashboard/content/page.tsx` (subscriber list)
- Create: `src/components/dashboard/subscriber-list.tsx`
- Create: `src/app/dashboard/content/subscribers/export/route.ts`

**Interfaces:**
- Produces: `type SubscriberStatus = "pending" | "confirmed" | "unsubscribed"`, `interface Subscriber { id: string; email: string; name: string | null; status: SubscriberStatus; source: string; confirmed_at: string | null; unsubscribed_at: string | null; created_at: string }`, `newsletterInput`, `normaliseSubscriberEmail(email: string): string`, `newToken(): string`, `subscriberStatusAfter(current: SubscriberStatus | null): "pending"`, `subscribeToNewsletter(raw: unknown): Promise<{ ok: true } | { ok: false; error: string }>`, `claimNewsletter(headers: Headers): Promise<boolean>`, `NewsletterForm({ source, className }: { source: string; className?: string })`.

- [ ] **Step 1: Write the failing tests** in `src/lib/newsletter.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { newToken, newsletterInput, normaliseSubscriberEmail, subscriberStatusAfter } from "./newsletter";

describe("normaliseSubscriberEmail", () => {
  it("trims and lowercases", () => {
    expect(normaliseSubscriberEmail("  A@B.com ")).toBe("a@b.com");
  });
});

describe("newsletterInput", () => {
  it("rejects a filled honeypot and a bad email", () => {
    expect(newsletterInput.safeParse({ email: "a@b.com", website: "bot" }).success).toBe(false);
    expect(newsletterInput.safeParse({ email: "nope", website: "" }).success).toBe(false);
    expect(newsletterInput.safeParse({ email: "a@b.com", website: "" }).success).toBe(true);
  });
});

describe("subscriberStatusAfter", () => {
  it("always needs reconfirmation, including after unsubscribe", () => {
    expect(subscriberStatusAfter(null)).toBe("pending");
    expect(subscriberStatusAfter("pending")).toBe("pending");
    expect(subscriberStatusAfter("unsubscribed")).toBe("pending");
  });
});

describe("newToken", () => {
  it("is a 64-char random hex", () => {
    const a = newToken();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(newToken());
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/lib/newsletter.test.ts`
Expected: FAIL, cannot resolve `./newsletter`.

- [ ] **Step 3: Add the type and table**

```ts
export const subscribers = pgTable("subscribers", {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull(),
  name: text(),
  status: text().$type<SubscriberStatus>().notNull().default("pending"),
  source: text().notNull().default("site"),
  confirm_token: text().notNull().unique(),
  unsubscribe_token: text().notNull().unique(),
  confirmed_at: isoTimestamp(),
  unsubscribed_at: isoTimestamp(),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  uniqueIndex("subscribers_email_lower_idx").on(sql`lower(${t.email})`),
  check("subscribers_status_check", sql`${t.status} in ('pending','confirmed','unsubscribed')`),
]);
```

- [ ] **Step 4: Implement `src/lib/newsletter.ts`**

```ts
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { SubscriberStatus } from "./types";

export const newsletterInput = z.object({
  email: z.email().max(254),
  source: z.string().trim().max(40).default("site"),
  website: z.string().max(0).optional().default(""),
});

export function normaliseSubscriberEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function newToken(): string {
  return randomBytes(32).toString("hex");
}

export function subscriberStatusAfter(_current: SubscriberStatus | null): "pending" {
  return "pending";
}
```

- [ ] **Step 5: Run the tests**

Run: `npx vitest run src/lib/newsletter.test.ts`
Expected: PASS.

- [ ] **Step 6: Migration, rate limit and email template**

- `npm run db:generate -- --name subscribers`
- In `src/lib/auth-attempt-limit.ts`: `export function claimNewsletter(requestHeaders: Headers) { const source = trustedSource(requestHeaders); return claimCounters(10, [[`newsletter:source:${source ?? "unknown"}`, source ? 5 : 20]]); }`
- In `src/lib/notify/templates.ts`: `newsletterConfirmation(confirmUrl: string)` returning `{ subject, html, text }`, with the confirm link and a plain-text explanation.

- [ ] **Step 7: Implement the subscribe action** in `src/app/actions/newsletter.ts`

```ts
"use server";
// parse newsletterInput
// if (!(await claimNewsletter(await headers()))) return { ok: false, error: "Too many requests. Try again in a few minutes." };
// existing = select by lower(email)
// if existing?.status === "confirmed" return { ok: true }
// else upsert: status pending, rotate confirm_token/unsubscribe_token, clear unsubscribed_at
// send confirmation email with absoluteSiteUrl(`/newsletter/confirm?token=${token}`)
// return { ok: true } even when the address already exists (no enumeration)
```

- [ ] **Step 8: Add the routes**

- `src/app/newsletter/confirm/route.ts`: read `token`; update `status = 'confirmed', confirmed_at = now()` where `confirm_token = token and status = 'pending'` with `.returning({ id })`; redirect 303 to `/?newsletter=confirmed` or `/?newsletter=invalid`.
- `src/app/newsletter/unsubscribe/route.ts`: read `token`; update `status = 'unsubscribed', unsubscribed_at = now()` where `unsubscribe_token = token`; redirect 303 to `/?newsletter=unsubscribed` or `/?newsletter=invalid`.

- [ ] **Step 9: Add the forms and dashboard list**

- `NewsletterForm`: client component with an email input, a hidden honeypot named `website` (tabIndex -1, `aria-hidden`, off-screen), calls `subscribeToNewsletter`, shows a thank-you or the error.
- Place it in the footer, at the end of an article, and in a home section. Home reads `searchParams.newsletter` and shows a one-line notice for `confirmed`, `unsubscribed`, `invalid`.
- `SubscriberList`: status filter, latest 100 rows, and a link to `/dashboard/content/subscribers/export`.
- `export/route.ts`: `requireAdmin`, select all subscribers, emit CSV (`email,name,status,source,confirmed_at,unsubscribed_at,created_at,unsubscribe_url`) with quoted fields and an `unsubscribe_url` built from `absoluteSiteUrl`.

- [ ] **Step 10: Verify and commit**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass.

```bash
git add src/lib/db/schema.ts src/lib/types.ts src/lib/newsletter.ts src/lib/newsletter.test.ts src/lib/auth-attempt-limit.ts src/lib/notify/templates.ts src/app/actions/newsletter.ts src/app/newsletter src/components/site src/components/dashboard src/app/dashboard/content "src/app/(site)" drizzle
git commit -m "feat: double opt-in newsletter with unsubscribe and CSV export"
```

---

### Task 5: Speaking page and enquiry

**Files:**
- Modify: `src/lib/types.ts` (`SiteSettings.speaking`)
- Modify: `src/lib/db/schema.ts` (`site_settings.speaking`)
- Create: `src/lib/speaking.ts`, `src/lib/speaking.test.ts`
- Modify: `src/lib/data.ts` (`DEFAULT_SITE.speaking`)
- Modify: `src/app/dashboard/actions.ts` (`profileSchema` + `saveProfile` allow `speaking`)
- Modify: `src/components/dashboard/settings-forms.tsx` (speaking subsection in Profile)
- Modify: `src/lib/auth-attempt-limit.ts` (`claimSpeakingEnquiry`)
- Create: `src/app/actions/speaking.ts`
- Create: `src/components/site/speaking-enquiry-form.tsx`
- Create: `src/app/(site)/speaking/page.tsx`
- Modify: `src/lib/site-metadata.ts` (add `/speaking`)
- Modify: `src/components/site/footer.tsx` (Speaking link)

**Interfaces:**
- Produces: `type SpeakingSettings = { topics: Titled[]; formats: string[]; past: string[]; media_kit_url: string | null; enquiry_email: string | null }`, `speakingSettings` (zod), `speakingEnquiryInput` (zod), `sendSpeakingEnquiry(raw: unknown): Promise<{ ok: true } | { ok: false; error: string }>`, `claimSpeakingEnquiry(headers: Headers): Promise<boolean>`, `SpeakingEnquiryForm({ email }: { email: string })`.

- [ ] **Step 1: Write the failing tests** in `src/lib/speaking.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { speakingEnquiryInput, speakingSettings } from "./speaking";

describe("speakingSettings", () => {
  it("accepts an empty default and rejects a bad url", () => {
    expect(speakingSettings.safeParse({ topics: [], formats: [], past: [], media_kit_url: null, enquiry_email: null }).success).toBe(true);
    expect(speakingSettings.safeParse({ topics: [], formats: [], past: [], media_kit_url: "not a url", enquiry_email: null }).success).toBe(false);
  });
});

describe("speakingEnquiryInput", () => {
  it("requires name, email and message and rejects a filled honeypot", () => {
    const base = { name: "Ada", email: "ada@example.com", organisation: "", topic: "Talk", message: "Please come and speak at our event.", website: "" };
    expect(speakingEnquiryInput.safeParse(base).success).toBe(true);
    expect(speakingEnquiryInput.safeParse({ ...base, website: "bot" }).success).toBe(false);
    expect(speakingEnquiryInput.safeParse({ ...base, email: "nope" }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/lib/speaking.test.ts`
Expected: FAIL, cannot resolve `./speaking`.

- [ ] **Step 3: Implement `src/lib/speaking.ts`**

```ts
import { z } from "zod";

export const speakingSettings = z.object({
  topics: z.array(z.object({ title: z.string().trim().max(120), detail: z.string().trim().max(400) })).max(20).default([]),
  formats: z.array(z.string().trim().max(80)).max(20).default([]),
  past: z.array(z.string().trim().max(200)).max(40).default([]),
  media_kit_url: z.url().max(500).or(z.literal("")).nullable().default(null),
  enquiry_email: z.email().or(z.literal("")).nullable().default(null),
});

export const speakingEnquiryInput = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email().max(254),
  organisation: z.string().trim().max(160).default(""),
  topic: z.string().trim().max(160).default(""),
  message: z.string().trim().min(20).max(4000),
  website: z.string().max(0).optional().default(""),
});
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/lib/speaking.test.ts`
Expected: PASS.

- [ ] **Step 5: Persist speaking settings**

- `SiteSettings.speaking: SpeakingSettings` (type-only import from `./speaking` in `types.ts`).
- `siteSettings.speaking` jsonb column with a default of `{ topics: [], formats: [], past: [], media_kit_url: null, enquiry_email: null }`; `DEFAULT_SITE` gets the same.
- `profileSchema` in `src/app/dashboard/actions.ts` adds `speaking: speakingSettings`; `saveProfile`'s `clean` normalizes empty strings to null.
- `npm run db:generate -- --name speaking`

- [ ] **Step 6: Add the settings UI**

In the Profile form (`settings-forms.tsx`), a "Speaking" subsection: topics (`ListEditor`), formats, past engagements, media kit URL, enquiry email.

- [ ] **Step 7: Implement the enquiry action** in `src/app/actions/speaking.ts`

```ts
"use server";
// parse speakingEnquiryInput; honeypot handled by the schema
// if (!(await claimSpeakingEnquiry(await headers()))) return { ok: false, error: "Too many requests. Try again later." };
// const site = await getSite();
// const to = site.speaking.enquiry_email || site.contact_email;
// if (!to) return { ok: false, error: "Enquiries are not configured yet." };
// sendEmail(to, `Speaking enquiry: ${topic || organisation || name}`, html, text with reply-to email)
// return send.ok ? { ok: true } : { ok: false, error: "Could not send the enquiry. Please email me directly." };
```

Add `claimSpeakingEnquiry` to `auth-attempt-limit.ts`: `claimCounters(60, [[`speaking:source:${source ?? "unknown"}`, source ? 3 : 10]])`.

- [ ] **Step 8: Add the public page**

`src/app/(site)/speaking/page.tsx`: metadata via `websiteMetadata`, read `getSite()`, render topics, formats, past engagements, the media kit link and `SpeakingEnquiryForm` (client, same honeypot pattern, prefilled email shown as "or email me directly"). If no speaking settings exist, the page still renders with a short default paragraph and the enquiry form. Add `/speaking` to `INDEXABLE_SITE_PATHS` and a footer link.

- [ ] **Step 9: Verify and commit**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass.

```bash
git add src/lib/db/schema.ts src/lib/types.ts src/lib/speaking.ts src/lib/speaking.test.ts src/lib/data.ts src/lib/auth-attempt-limit.ts src/app/dashboard/actions.ts src/components/dashboard/settings-forms.tsx src/app/actions/speaking.ts src/components/site "src/app/(site)" src/lib/site-metadata.ts drizzle
git commit -m "feat: speaking page, settings and spam-limited enquiry form"
```

---

### Task 6: Home page conversion order and navigation

**Files:**
- Modify: `src/app/(site)/page.tsx`
- Modify: `src/components/site/header.tsx`
- Modify: `src/components/site/footer.tsx`

**Interfaces:**
- Consumes: everything produced in Tasks 1-5.
- Produces: the public composition only.

- [ ] **Step 1: Reorder the home page**

Final order: hero (unchanged, with "Watch" added as a text link), credentials, consultations, how booking works, watch strip, approach, articles, testimonials, FAQ, newsletter, closing CTA. The care plan section is added by the care plan plan, not this one.

- [ ] **Step 2: Navigation**

`NAV` becomes Consultations, Watch, Articles, About. Footer adds Watch, Speaking and the newsletter form.

- [ ] **Step 3: Verify the whole surface**

Run: `npm run typecheck && npm run lint && npm test && npm run build`
Expected: all pass; the build lists `/watch` and `/speaking` among the routes.

- [ ] **Step 4: Commit**

```bash
git add "src/app/(site)/page.tsx" src/components/site/header.tsx src/components/site/footer.tsx
git commit -m "feat: conversion-ordered home page and brand navigation"
```

---

## Self-review

- **Spec coverage:** brand copy (owner settings + nav/home), content pillars (types in Task 1), two-videos-a-week engine (operational, uses the existing studio), watch page (Task 1), FAQ (Task 2), testimonials (Task 3), newsletter (Task 4), speaking page/media kit (Task 5), SEO additions (Tasks 1 and 5 plus the FAQ JSON-LD in Task 2). Care plan, partner pipeline, brand summary and measurement remain for the next plans.
- **Type consistency:** `Video`, `Faq`, `Testimonial`, `SubscriberStatus`, `SpeakingSettings` are defined once and imported; `ActionResult` comes from the existing dashboard actions.
- **Review Focus:** each of the five lines maps to a test in its owning task.
- **Proportion:** tasks are one feature each; UI steps name the component and its fields instead of transcribing JSX.
