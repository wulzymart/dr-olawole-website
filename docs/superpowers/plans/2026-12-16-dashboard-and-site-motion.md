# Dashboard Polish and Site Motion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the dashboard sidebar scrollbar and spacing, make the dashboard overview feel sophisticated, and give the dashboard and public site one shared, restrained CSS motion language.

**Architecture:** A motion vocabulary of Tailwind 4 utilities and keyframes in `globals.css`, one small client `Reveal` component for scroll entrances, and CSS-only `template.tsx` files for page transitions. The sidebar gets a themed scrollbar, overflow-aware edge fade and tighter rhythm. The overview gets a hierarchy rebuild (eyebrow header, stat cards, timeline, setup progress). No new dependencies.

**Tech Stack:** Next.js 16 App Router, React 19, Tailwind CSS 4 (`@utility`, `@theme`), tw-animate-css, Vitest (node environment, pure logic only, no DOM testing library).

**Spec:** `docs/superpowers/specs/2026-12-16-dashboard-and-site-motion-design.md`

## Global Constraints

- No new dependencies. `package.json` and `bun.lock` stay unchanged.
- Animate only `transform`, `opacity`, `box-shadow` and `background-color`. Never `height` or `width` (the setup progress bar's width is a one-off state change, not an animation loop, and uses a transition on a decorative element).
- Use only the existing brand tokens: pine, mint, coral, paper, cream. No new colours, fonts or assets.
- Every animation must be a no-op or instant under `prefers-reduced-motion: reduce` (the global rule in `globals.css` already zeroes durations; reveals additionally must never hide content when reduced motion is on).
- Reveals must never hide content when JavaScript is unavailable: hiding is only ever armed from `useEffect`.
- Keep the exported `NAV_GROUPS` shape in `src/components/dashboard/nav.tsx` intact (`src/components/dashboard/nav.test.ts` asserts it).
- All existing tests, `tsc --noEmit`, eslint and `next build` must pass.
- Visual checks require the dev stack (PostgreSQL and the app env). Start it with `docker compose up -d` if it is not already running, then `bun run dev`.
- Commit style follows the repo: conventional commits, lower case after the prefix.

## Review Focus

The five failure modes most likely to bite, most likely first. Each is pinned to the task that owns the code.

1. **Reduced motion hides content.** With `prefers-reduced-motion: reduce`, `Reveal` must never arm its hidden state, so section content stays visible. Pinned in Task 2 (`shouldArmReveal` test: reduced motion returns false).
2. **Already-scrolled-past elements get re-hidden.** An element whose top is above the viewport but whose bottom is still visible must count as in view, not be armed hidden. Pinned in Task 2 (`isInViewport` test with a negative top and positive bottom).
3. **Sub-pixel overflow arms the sidebar fade on a nav that fits.** Browsers report rounding differences of 1px; a 1px difference must not be treated as overflow. Pinned in Task 4 (`navOverflow` test: 501 vs 500 returns null).
4. **No-JS.** With JavaScript disabled, reveal-wrapped content must render fully visible. Manual check in Task 9.
5. **First-load double entrance.** The template fade (250ms, opacity only) plus the hero `rise` / stat-card stagger must read as one motion, not two. Manual check in Task 9.

---

### Task 1: Motion foundation in `globals.css`

**Files:**
- Modify: `src/app/globals.css` (`:root` block, lines 8-42; append after the `rise` utility, lines 352-366)

**Interfaces:**
- Consumes: nothing.
- Produces (used by every later task): CSS custom properties `--ease-soft`, `--dur-feedback`, `--dur-enter`; utilities `fade-up`, `scale-in`, `pulse-soft`, `hover-lift`, `scrollbar-theme`, `scrollbar-none`, `page-enter`; attribute styles for `[data-reveal="pending" | "in"]` and `[data-nav-overflow]`.

- [ ] **Step 1: Commit the design and this plan**

The spec and plan are untracked. Commit them first so the implementation commits stay focused.

```bash
git add docs/superpowers/specs/2026-12-16-dashboard-and-site-motion-design.md docs/superpowers/plans/2026-12-16-dashboard-and-site-motion.md
git commit -m "docs: add the dashboard and site motion design and plan"
```

- [ ] **Step 2: Add the motion tokens to `:root`**

In `src/app/globals.css`, inside the existing `:root` block (after `--radius: 0.75rem;`):

```css
  --ease-soft: cubic-bezier(0.22, 0.61, 0.36, 1);
  --dur-feedback: 180ms;
  --dur-enter: 400ms;
```

- [ ] **Step 3: Append the keyframes and utilities**

Append to the end of `src/app/globals.css` (after the existing `rise` utility). The `--i` index and `--d` delay are set inline by later tasks; the 60ms stagger interval is deliberate.

```css
/* ------------------------------------------------------------------ */
/* Motion vocabulary. Entrance motion is slow and calm; feedback is    */
/* quick. Everything is transform/opacity only so nothing reflows.      */
/* ------------------------------------------------------------------ */
@keyframes fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes fade-up {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: none; }
}
@keyframes scale-in {
  from { opacity: 0; transform: scale(0.97); }
  to { opacity: 1; transform: none; }
}
@keyframes pulse-soft {
  0%, 100% { box-shadow: 0 0 0 0 rgb(255 138 102 / 0.5); }
  60% { box-shadow: 0 0 0 6px rgb(255 138 102 / 0); }
}

@utility page-enter {
  animation: fade-in 250ms var(--ease-soft) both;
}
@utility fade-up {
  animation: fade-up var(--dur-enter) var(--ease-soft) both;
  animation-delay: calc(var(--d, 0ms) + var(--i, 0) * 60ms);
}
@utility scale-in {
  animation: scale-in var(--dur-enter) var(--ease-soft) both;
  animation-delay: calc(var(--d, 0ms) + var(--i, 0) * 60ms);
}
@utility pulse-soft {
  animation: pulse-soft 2.4s var(--ease-soft) infinite;
}
@utility hover-lift {
  transition: transform var(--dur-feedback) var(--ease-soft), box-shadow var(--dur-feedback) var(--ease-soft);
  &:hover {
    transform: translateY(-2px);
    box-shadow: var(--shadow-lift);
  }
  &:focus-visible {
    transform: translateY(-2px);
    box-shadow: var(--shadow-lift);
  }
}
@utility scrollbar-theme {
  scrollbar-width: thin;
  scrollbar-color: rgb(255 255 255 / 0.18) transparent;
  &::-webkit-scrollbar { width: 6px; height: 6px; }
  &::-webkit-scrollbar-track { background: transparent; }
  &::-webkit-scrollbar-thumb { background: rgb(255 255 255 / 0.18); border-radius: 999px; }
  &::-webkit-scrollbar-thumb:hover { background: rgb(255 255 255 / 0.3); }
}
@utility scrollbar-none {
  scrollbar-width: none;
  &::-webkit-scrollbar { display: none; }
}

/* Scroll reveal states, driven by the Reveal component. */
[data-reveal="pending"] {
  opacity: 0;
  transform: translateY(14px);
}
[data-reveal="in"] {
  opacity: 1;
  transform: none;
  transition: opacity 500ms var(--ease-soft), transform 500ms var(--ease-soft);
  transition-delay: var(--d, 0ms);
}

/* Edge fade for the dashboard nav, only while it actually overflows. */
@media (max-width: 1023.98px) {
  [data-nav-overflow="x"],
  [data-nav-overflow="both"] {
    mask-image: linear-gradient(to right, #000 calc(100% - 2.5rem), transparent);
  }
}
@media (min-width: 1024px) {
  [data-nav-overflow="y"],
  [data-nav-overflow="both"] {
    mask-image: linear-gradient(to bottom, #000 calc(100% - 2.5rem), transparent);
  }
}
```

- [ ] **Step 4: Verify the CSS compiles**

Run: `bun run build`
Expected: the build completes. (No component uses the utilities yet; this proves the Tailwind 4 syntax is valid.)

- [ ] **Step 5: Commit**

```bash
git add src/app/globals.css
git commit -m "feat: add the motion vocabulary and themed scrollbars"
```

---

### Task 2: `Reveal` component with tested helpers

**Files:**
- Create: `src/components/ui/reveal.ts`
- Create: `src/components/ui/reveal.test.ts`
- Create: `src/components/ui/reveal.tsx`

**Interfaces:**
- Consumes: `[data-reveal]` styles and the `--d` custom property from Task 1.
- Produces: `isInViewport(rect: { top: number; bottom: number }, viewportHeight: number): boolean`, `shouldArmReveal(input: { reducedMotion: boolean; inViewport: boolean }): boolean`, and `Reveal({ children, className, delay }: { children: React.ReactNode; className?: string; delay?: number })` (a client component rendering a `<div>`).

- [ ] **Step 1: Write the failing tests**

`src/components/ui/reveal.test.ts`:

```ts
import { expect, it } from "vitest";
import { isInViewport, shouldArmReveal } from "./reveal";

it("treats a fully visible element as in view", () => {
  expect(isInViewport({ top: 100, bottom: 300 }, 800)).toBe(true);
});

it("treats an element below the fold as out of view", () => {
  expect(isInViewport({ top: 900, bottom: 1100 }, 800)).toBe(false);
});

it("treats an element scrolled past the top as out of view", () => {
  expect(isInViewport({ top: -500, bottom: -100 }, 800)).toBe(false);
});

it("keeps a partially scrolled-past element in view", () => {
  expect(isInViewport({ top: -200, bottom: 100 }, 800)).toBe(true);
});

it("never arms when motion is reduced", () => {
  expect(shouldArmReveal({ reducedMotion: true, inViewport: false })).toBe(false);
});

it("never arms what is already in view", () => {
  expect(shouldArmReveal({ reducedMotion: false, inViewport: true })).toBe(false);
});

it("arms only what is off-screen and allowed to move", () => {
  expect(shouldArmReveal({ reducedMotion: false, inViewport: false })).toBe(true);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `bunx vitest run src/components/ui/reveal.test.ts`
Expected: FAIL, cannot resolve `./reveal`.

- [ ] **Step 3: Implement the helpers**

`src/components/ui/reveal.ts`:

```ts
export function isInViewport(rect: { top: number; bottom: number }, viewportHeight: number): boolean {
  return rect.top < viewportHeight && rect.bottom > 0;
}

export function shouldArmReveal(input: { reducedMotion: boolean; inViewport: boolean }): boolean {
  return !input.reducedMotion && !input.inViewport;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `bunx vitest run src/components/ui/reveal.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Implement the component**

`src/components/ui/reveal.tsx`:

```tsx
"use client";

import { useEffect, useRef, useState } from "react";
import { isInViewport, shouldArmReveal } from "./reveal";

export function Reveal({ children, className, delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"idle" | "pending" | "in">("idle");

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const rect = el.getBoundingClientRect();
    if (!shouldArmReveal({ reducedMotion, inViewport: isInViewport(rect, window.innerHeight) })) return;
    setState("pending");
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setState("in");
          observer.disconnect();
        }
      },
      { rootMargin: "0px 0px -10% 0px", threshold: 0.15 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} data-reveal={state === "idle" ? undefined : state} className={className} style={{ "--d": `${delay}ms` } as React.CSSProperties}>
      {children}
    </div>
  );
}
```

- [ ] **Step 6: Verify types**

Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add src/components/ui/reveal.ts src/components/ui/reveal.test.ts src/components/ui/reveal.tsx
git commit -m "feat: add the scroll reveal component"
```

---

### Task 3: Page transition templates

**Files:**
- Create: `src/app/(site)/template.tsx`
- Create: `src/app/dashboard/template.tsx`

**Interfaces:**
- Consumes: the `page-enter` utility from Task 1.
- Produces: nothing other tasks import; it is a route convention.

- [ ] **Step 1: Create both templates**

`src/app/(site)/template.tsx` and `src/app/dashboard/template.tsx` get the same content (Next 16 remounts templates with a unique key on every navigation, so the CSS animation replays):

```tsx
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="page-enter">{children}</div>;
}
```

The dashboard template lives inside `<main>`, so it wraps page content only, never the sidebar.

- [ ] **Step 2: Verify**

Run: `bun run typecheck && bun run lint`
Expected: both pass.

Run: `bun run dev`, open the site and the dashboard, navigate between pages.
Expected: each route change fades in over ~250ms; nothing shifts position; the hero `rise` still reads on first load.

- [ ] **Step 3: Commit**

```bash
git add "src/app/(site)/template.tsx" src/app/dashboard/template.tsx
git commit -m "feat: fade page transitions with route templates"
```

---

### Task 4: Sidebar polish and overflow-aware fade

**Files:**
- Create: `src/components/dashboard/nav-helpers.ts`
- Create: `src/components/dashboard/nav-helpers.test.ts`
- Modify: `src/components/dashboard/nav.tsx` (nav element line 71; group label line 75; item classes lines 86-89; badge lines 93-95)
- Modify: `src/app/dashboard/layout.tsx` (aside line 23; scroll wrapper lines 38-40)

**Interfaces:**
- Consumes: `scrollbar-theme`, `scrollbar-none` and `[data-nav-overflow]` from Task 1.
- Produces: `navOverflow(el: { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number }): "x" | "y" | "both" | null` and the `data-nav-overflow` attribute on the nav element.

- [ ] **Step 1: Write the failing test**

`src/components/dashboard/nav-helpers.test.ts`:

```ts
import { expect, it } from "vitest";
import { navOverflow } from "./nav-helpers";

it("reports no overflow when everything fits", () => {
  expect(navOverflow({ scrollWidth: 300, clientWidth: 300, scrollHeight: 500, clientHeight: 500 })).toBe(null);
});

it("ignores one-pixel rounding differences", () => {
  expect(navOverflow({ scrollWidth: 300, clientWidth: 300, scrollHeight: 501, clientHeight: 500 })).toBe(null);
});

it("reports horizontal overflow for the mobile row", () => {
  expect(navOverflow({ scrollWidth: 900, clientWidth: 360, scrollHeight: 44, clientHeight: 44 })).toBe("x");
});

it("reports vertical overflow for the desktop column", () => {
  expect(navOverflow({ scrollWidth: 250, clientWidth: 250, scrollHeight: 900, clientHeight: 640 })).toBe("y");
});

it("reports both when both axes overflow", () => {
  expect(navOverflow({ scrollWidth: 900, clientWidth: 360, scrollHeight: 900, clientHeight: 640 })).toBe("both");
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bunx vitest run src/components/dashboard/nav-helpers.test.ts`
Expected: FAIL, cannot resolve `./nav-helpers`.

- [ ] **Step 3: Implement `nav-helpers.ts`**

```ts
export type NavOverflow = "x" | "y" | "both" | null;

export function navOverflow(el: { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number }): NavOverflow {
  const x = el.scrollWidth > el.clientWidth + 1;
  const y = el.scrollHeight > el.clientHeight + 1;
  if (x && y) return "both";
  if (x) return "x";
  if (y) return "y";
  return null;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `bunx vitest run src/components/dashboard/nav-helpers.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Update `nav.tsx`**

Keep `NAV_GROUPS` unchanged. In `DashboardNav`:

- Add `useEffect`, `useRef`, `useState` imports from `react`, and `navOverflow` from `./nav-helpers`.
- Track overflow:

```tsx
const navRef = useRef<HTMLElement>(null);
const [overflow, setOverflow] = useState<ReturnType<typeof navOverflow>>(null);
useEffect(() => {
  const el = navRef.current;
  if (!el) return;
  const measure = () => setOverflow(navOverflow(el));
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(el);
  return () => observer.disconnect();
}, []);
```

- The nav element (line 71) becomes:

```tsx
<nav
  ref={navRef}
  aria-label="Dashboard"
  data-nav-overflow={overflow ?? undefined}
  className="scrollbar-none flex gap-1 overflow-x-auto pb-1 lg:h-full lg:flex-col lg:overflow-y-auto lg:overflow-x-hidden lg:pb-0 lg:pr-2 scrollbar-theme"
>
```

(`scrollbar-none` styles the mobile row; `scrollbar-theme` overrides it on the desktop column. Keep `lg:pr-2` so the thumb does not sit on the labels.)

- Tighter rhythm: group label `pt-4` becomes `pt-3` (line 75); item `py-2.5` becomes `py-2` (line 87).
- Item link gets `group` and icon motion:

```tsx
className={cn(
  "group flex shrink-0 items-center gap-3 rounded-xl px-3.5 py-2 text-[0.95rem] font-semibold transition-[background-color,color] duration-200",
  active ? "bg-cream text-pine-900" : "text-mint-200/85 hover:bg-white/10 hover:text-cream",
)}
```

```tsx
<Icon className={cn("size-[1.15rem] transition-transform duration-200 group-hover:scale-105", active && "text-coral-500")} aria-hidden />
```

- Active indicator dot after the label, only when there is no badge:

```tsx
{active && !(href === "/dashboard/bookings" && badge) ? (
  <span aria-hidden className="ml-auto size-1.5 rounded-full bg-coral-500" />
) : null}
```

- Badge gets the slow pulse when it has a count:

```tsx
<span className="pulse-soft ml-auto grid min-w-6 place-items-center rounded-full bg-coral-400 px-2 py-0.5 text-xs font-bold text-pine-950">{badge}</span>
```

- [ ] **Step 6: Update `layout.tsx`**

- Aside (line 23) becomes `relative overflow-hidden` in addition to its existing classes, with a decorative glow as the first child:

```tsx
<div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-56 bg-[radial-gradient(ellipse_at_top_left,rgb(169_217_196/0.14),transparent_70%)]" />
```

- Bottom links (View website, Sign out) get `transition-colors duration-200` added to their class lists.
- The scroll wrapper (lines 38-40) keeps its classes; the nav itself is the scroll container.

- [ ] **Step 7: Run the tests**

Run: `bun run test`
Expected: all pass, including the existing `src/components/dashboard/nav.test.ts`.

- [ ] **Step 8: Verify types and lint**

Run: `bun run typecheck && bun run lint`
Expected: both pass.

- [ ] **Step 9: Visual check**

With the dev stack running, open the dashboard at a tall window (1440x900) and a short one (1280x640).
Expected: settings visible with no fade on the tall window; on the short one the thin white scrollbar appears and the bottom edge fades; the active item shows the cream pill with a coral icon and dot; the badge pulses slowly when there are pending consultations.

- [ ] **Step 10: Commit**

```bash
git add src/components/dashboard/nav.tsx src/components/dashboard/nav-helpers.ts src/components/dashboard/nav-helpers.test.ts src/app/dashboard/layout.tsx
git commit -m "feat: polish the dashboard sidebar"
```

---

### Task 5: Overview header and stat cards

**Files:**
- Create: `src/components/dashboard/stat-card.tsx`
- Modify: `src/components/dashboard/page-header.tsx` (whole component, lines 1-11)
- Modify: `src/app/dashboard/page.tsx` (stats array lines 81-86; stats render lines 99-111; header lines 90-97)

**Interfaces:**
- Consumes: `fade-up` from Task 1.
- Produces: `PageHeader({ title, description, eyebrow, children })` with an optional `eyebrow?: string`, and `StatCard({ label, value, hint, icon, alert, index }: { label: string; value: number; hint: string; icon: LucideIcon; alert?: boolean; index: number })`.

- [ ] **Step 1: Add the eyebrow to `PageHeader`**

`src/components/dashboard/page-header.tsx`:

```tsx
export function PageHeader({ title, description, eyebrow, children }: { title: string; description?: string; eyebrow?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div>
        {eyebrow && <p className="text-[0.7rem] font-semibold uppercase tracking-[0.14em] text-coral-700">{eyebrow}</p>}
        <h1 className="mt-1 font-display text-[clamp(1.75rem,1.4rem+1.2vw,2.5rem)] font-semibold leading-tight tracking-tight">{title}</h1>
        {description && <p className="mt-1.5 max-w-[60ch] text-muted-foreground">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-3">{children}</div>}
    </div>
  );
}
```

- [ ] **Step 2: Create `StatCard`**

`src/components/dashboard/stat-card.tsx`:

```tsx
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Card, CardContent } from "@/components/ui/card";

export function StatCard({ label, value, hint, icon: Icon, alert, index }: { label: string; value: number; hint: string; icon: LucideIcon; alert?: boolean; index: number }) {
  return (
    <Card className={cn("fade-up relative overflow-hidden", alert && "border-coral-400 bg-coral-400/10")} style={{ "--i": index } as React.CSSProperties}>
      <span aria-hidden className={cn("absolute inset-x-0 top-0 h-1", alert ? "bg-coral-400" : "bg-mint-300")} />
      <CardContent className="p-5">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-sm font-semibold text-muted-foreground">{label}</dt>
          <span className={cn("grid size-9 shrink-0 place-items-center rounded-full", alert ? "bg-coral-400/20 text-coral-700" : "bg-mint-100 text-pine-800")}>
            <Icon className="size-4" aria-hidden />
          </span>
        </div>
        <dd className="mt-2 flex items-baseline gap-2">
          <span className="font-display text-4xl font-semibold tabular-nums">{value}</span>
          <span className="text-sm text-muted-foreground">{hint}</span>
        </dd>
      </CardContent>
    </Card>
  );
}
```

- [ ] **Step 3: Use it in the overview**

In `src/app/dashboard/page.tsx`:

- Import `CalendarDays`, `CalendarRange`, `AlertTriangle`, `FileText` from `lucide-react` (merge with existing imports) and `StatCard`.
- Stats array gains an icon per item:

```ts
const stats = [
  { label: "Today", value: today, hint: "consultations", icon: CalendarDays },
  { label: "Next 7 days", value: week, hint: "consultations", icon: CalendarRange },
  { label: "To verify", value: toVerify.length, hint: "transfers to check", alert: toVerify.length > 0, icon: AlertTriangle },
  { label: "Drafts", value: drafts, hint: "articles", icon: FileText },
];
```

- The render block (lines 99-111) becomes:

```tsx
<dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
  {stats.map((s, index) => (
    <StatCard key={s.label} {...s} index={index} />
  ))}
</dl>
```

- The `PageHeader` call gains `eyebrow="Practice overview"`.

- [ ] **Step 4: Verify**

Run: `bun run typecheck && bun run lint`
Expected: both pass.

Visual check: the four cards enter with a 60ms stagger, each with a tinted icon circle and top accent line; the "To verify" card is coral when transfers are waiting.

- [ ] **Step 5: Commit**

```bash
git add src/components/dashboard/stat-card.tsx src/components/dashboard/page-header.tsx src/app/dashboard/page.tsx
git commit -m "feat: redesign the dashboard overview header and stats"
```

---

### Task 6: Overview body sections

**Files:**
- Modify: `src/app/dashboard/page.tsx` (setup computation lines 72-79; today section lines 113-146; attention lines 148-182; coming up lines 184-229; setup lines 231-254)

**Interfaces:**
- Consumes: `PageHeader` from Task 5, `Reveal` from Task 2.
- Produces: nothing imported elsewhere.

- [ ] **Step 1: Compute setup progress**

Replace the filtered `setup` computation (lines 72-79) with:

```ts
const setupItems = [ /* the same six objects, unchanged */ ];
const setupDone = setupItems.filter((s) => s.done).length;
const setup = setupItems.filter((s) => !s.done);
```

- [ ] **Step 2: Add a local `SectionTitle`**

At the bottom of `src/app/dashboard/page.tsx`:

```tsx
function SectionTitle({ id, kicker, title }: { id: string; kicker: string; title: string }) {
  return (
    <div className="mb-3">
      <p className="text-[0.7rem] font-semibold uppercase tracking-[0.14em] text-coral-700">{kicker}</p>
      <h2 id={id} className="mt-1 font-display text-2xl font-semibold">{title}</h2>
    </div>
  );
}
```

Use it for Today (`kicker="Today"`, `title="Today's schedule"`), Coming up (`kicker="Coming up"`, `title="Next consultations"`) and Setup (`kicker="Setup"`, `title={setup.length ? "Finish setting up" : "You are all set"}`). The attention section keeps its heading with the alert icon, wrapped in a `Reveal`.

- [ ] **Step 3: Rebuild the Today card**

Wrap the section content in `<Reveal>` (`<section>` stays the outer element; `Reveal` goes inside it). For the booked state, replace the `ul` with a timeline inside a `CardContent`:

```tsx
<CardContent className="p-6">
  <ol className="relative ml-1.5 border-l-2 border-mint-200">
    {todayView.bookings.map((b) => (
      <li key={b.id} className="relative pb-1 pl-6 last:pb-0">
        <span aria-hidden className="absolute -left-[7px] top-6 size-3 rounded-full border-2 border-card bg-mint-300" />
        <Link href={`/dashboard/bookings/${b.id}`} className="group -mx-2 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl px-2 py-4 transition-colors hover:bg-mint-50">
          <span className="w-14 shrink-0 font-display text-sm font-semibold tabular-nums text-pine-800">{fmtTime(b.start_at, zone)}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{b.patient_name}</span>
            <span className="block truncate text-sm text-muted-foreground">{b.service_name}</span>
          </span>
          <BookingStatusBadge status={b.status} />
        </Link>
      </li>
    ))}
  </ol>
</CardContent>
```

Keep the open and no-hours states, adding a small icon (`CalendarDays` / `CalendarRange`) beside the copy.

- [ ] **Step 4: Refine the attention card**

Card gets `border-l-4 border-l-coral-400`. Rows get `transition-colors hover:bg-coral-400/10` instead of `hover:bg-mint-50`. Keep the existing copy and badges.

- [ ] **Step 5: Refine Coming up**

Rows get `transition-colors hover:bg-mint-50`. Replace the date column with a date chip:

```tsx
<div className="grid size-14 shrink-0 place-items-center rounded-2xl bg-mint-100 leading-none">
  <div className="text-center">
    <div className="text-[0.65rem] font-semibold uppercase tracking-wide text-pine-700">{start.toFormat("ccc")}</div>
    <div className="mt-1 font-display text-xl font-semibold">{start.toFormat("d")}</div>
  </div>
</div>
```

Wrap the section in `Reveal delay={80}`.

- [ ] **Step 6: Add the setup progress bar**

Above the checklist inside the setup `Card`:

```tsx
{setup.length > 0 && (
  <div className="flex items-center gap-3 px-5 pt-5">
    <div role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={setupItems.length} aria-valuenow={setupDone} className="h-2 flex-1 overflow-hidden rounded-full bg-mint-100">
      <div className="h-full rounded-full bg-pine-800 transition-[width] duration-700 ease-out" style={{ width: `${(setupDone / setupItems.length) * 100}%` }} />
    </div>
    <span className="text-sm font-semibold tabular-nums text-muted-foreground">{setupDone} of {setupItems.length}</span>
  </div>
)}
```

Checklist rows keep their hover but gain `transition-colors`.

- [ ] **Step 7: Verify**

Run: `bun run test && bun run typecheck && bun run lint`
Expected: all pass.

Visual check: timeline with time gutter and status dots; progress bar shows the done/total count; sections reveal on scroll; empty states look intentional.

- [ ] **Step 8: Commit**

```bash
git add src/app/dashboard/page.tsx
git commit -m "feat: rebuild the dashboard overview body"
```

---

### Task 7: Shared site chrome

**Files:**
- Modify: `src/components/site/header.tsx` (nav links lines 21-27; book button lines 28-31)
- Modify: `src/components/site/footer.tsx` (link classes lines 24-31 and 32-46)
- Modify: `src/components/ui/button.tsx` (variants lines 10-18)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: nothing imported; visual behaviour only.

- [ ] **Step 1: Animate the header nav underline**

Header nav links become:

```tsx
<Link key={n.href} href={n.href} className="group relative text-[0.95rem] font-medium text-foreground/80 transition-colors hover:text-coral-700">
  {n.label}
  <span aria-hidden className="absolute inset-x-0 -bottom-1 h-px origin-left scale-x-0 bg-coral-500 transition-transform duration-300 group-hover:scale-x-100" />
</Link>
```

- [ ] **Step 2: Add the hover lift to the primary buttons**

In `button.tsx`, append `hover:-translate-y-0.5` to the `default` and `coral` variants only (the base transition already covers `transform`, and `active:translate-y-px` still presses the button down).

- [ ] **Step 3: Give footer links a colour transition**

Add `transition-colors` to every footer link class that uses `hover:text-coral-400`.

- [ ] **Step 4: Verify**

Run: `bun run typecheck && bun run lint`
Expected: both pass.

Visual check: nav underlines grow from the left on hover; primary buttons lift 2px and press back down on click; footer links ease into coral.

- [ ] **Step 5: Commit**

```bash
git add src/components/site/header.tsx src/components/site/footer.tsx src/components/ui/button.tsx
git commit -m "feat: refine the shared site chrome"
```

---

### Task 8: Homepage reveals and stagger

**Files:**
- Modify: `src/app/(site)/page.tsx` (sections at lines 137-146, 149-191, 194-211, 214-226, 229-250, 253-282, 285-303, 306-329, 332-342, 345-352)
- Modify: `src/components/site/video-card.tsx` (link surface line 36)
- Modify: `src/app/globals.css` (append the details rule)

**Interfaces:**
- Consumes: `Reveal` from Task 2.
- Produces: nothing imported elsewhere.

- [ ] **Step 1: Add the FAQ open animation**

Append to `src/app/globals.css`:

```css
/* FAQ answers fade in when a details element opens. */
details[open] > p {
  animation: fade-up 300ms var(--ease-soft) both;
}
```

- [ ] **Step 2: Add reveals to the homepage**

Import `Reveal` in `src/app/(site)/page.tsx`. Leave the hero (lines 68-127) untouched: it already has the staggered `rise`.

For each section, wrap the heading row in `<Reveal>` and the content block in `<Reveal delay={80}>`:

- Credentials: wrap the whole `<dl>` in one `Reveal` (do not wrap the `dt`/`dd` pairs; they must stay inside a `dl` child).
- Consultations: left column `Reveal`, the services `<ul>` `Reveal delay={80}`.
- Steps: wrap the `<ol>` in `Reveal`.
- Watch: header row `Reveal`, video grid `Reveal delay={80}`.
- Approach: left column `Reveal`, `<dl>` `Reveal delay={80}`.
- Articles: header row `Reveal`, grid `Reveal delay={80}`.
- Testimonials: header block `Reveal`, `<ul>` `Reveal delay={80}`.
- FAQ: header block `Reveal`, grid `Reveal delay={80}`.
- Newsletter: text block `Reveal`, form wrapper `Reveal delay={80}`.
- Closing call: wrap the inner flex container in one `Reveal`.

Each `Reveal` renders a `div`; confirm no wrapper breaks a `ul`/`ol`/`dl` child contract (lists and grids get the wrapper around them, not inside them).

- [ ] **Step 3: Lift the interactive cards**

Interactive-only rule: only elements that are themselves links get `hover-lift`.

- Homepage article card: the outer `<Link>` (line 264) gets `hover-lift rounded-2xl` in addition to `group block`.
- Video card: the `<a>` surface in `src/components/site/video-card.tsx` (line 36) gets `hover-lift` (the `<iframe>` branch has no link surface and stays as it is).
- Testimonial cards stay motion-free on hover: they are `<li>` + `<blockquote>`, not links.

- [ ] **Step 4: Verify**

Run: `bun run typecheck && bun run lint`
Expected: both pass.

Visual check: scrolling the homepage reveals each section once, in order, without flashing; the FAQ answer fades open; nothing is hidden on first paint above the fold.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(site)/page.tsx" src/components/site/video-card.tsx src/app/globals.css
git commit -m "feat: reveal the homepage sections on scroll"
```

---

### Task 9: Final verification sweep

**Files:**
- No planned changes; fix whatever this finds, in the task that owns it.

**Interfaces:**
- Consumes: everything.
- Produces: a verified branch.

- [ ] **Step 1: Run the whole suite**

Run: `bun run test && bun run typecheck && bun run lint && bun run build`
Expected: all pass.

- [ ] **Step 2: Reduced motion check**

In dev tools, emulate `prefers-reduced-motion: reduce`, reload the homepage and the dashboard.
Expected: no reveals hide content, no fade or pulse plays, everything is instantly visible.

- [ ] **Step 3: No-JS check**

Disable JavaScript for the site origin, reload the homepage.
Expected: every section is visible; nothing is stuck at opacity 0.

- [ ] **Step 4: Sidebar check**

Dashboard at 1280x640, 1440x900 and mobile width.
Expected: no fade when the nav fits; themed thin scrollbar and bottom fade only when it overflows; mobile row scrolls horizontally with no visible scrollbar and a right edge fade.

- [ ] **Step 5: First-load and keyboard check**

Reload the homepage: the page fade and hero rise read as one motion. Tab through header, cards and sidebar.
Expected: focus rings remain visible; nothing moves under the cursor in a way that breaks focus.

- [ ] **Step 6: Commit any fixes**

If anything changed:

```bash
git add -A
git commit -m "fix: address motion review findings"
```
