# Dashboard polish and site motion: design

Date: 2026-12-16
Status: proposed

## Intent and why

The dashboard works but feels unfinished: the sidebar scrollbar is the default
OS bar sitting on dark pine, the overview is a flat stack of plain cards, and
nothing moves. The public site has exactly one animation (the hero `rise`).
The goal is to make both surfaces feel considered and alive, without changing
what anything does or adding weight.

## Goals

- Sidebar: no default scrollbar; a themed, slim scrollbar with an edge fade;
  tighter spacing so less of the nav needs to scroll at all.
- Dashboard overview: a real visual hierarchy (greeting header, stat cards
  with identity, a today timeline, a setup progress meter) rather than a flat
  list of cards.
- A single, restrained motion language shared by dashboard and site:
  entrance stagger, scroll reveals, hover feedback, page transitions.
- Zero new dependencies. CSS-driven motion only.
- Respect `prefers-reduced-motion` everywhere; never hide content from users
  without JavaScript or with reduced motion enabled.
- No layout shift (animate only transform/opacity, never height/width).

## Non-goals

- No motion library (framer-motion / motion) in this round.
- No information architecture changes, new features, or data changes.
- No redesign of every dashboard screen; the visual refresh centres on the
  sidebar, the overview page, and shared primitives (PageHeader, Card usage).
- No changes to server logic, actions, or the database.
- No animation of the booking/payment flow's correctness-critical feedback
  beyond what tw-animate-css already does for dialogs and tabs.

## Anti-goals

- Motion that makes the interface feel slower: nothing should delay reading
  or block a click.
- Decorative animation on every element; if everything moves, nothing reads.
- Scroll-triggered reveals that flash (content visible then hidden then
  revealed) or that leave content invisible when JS fails.
- A new dependency or a client component where a CSS class would do.

## Constraints

- Next.js 16 App Router, React 19, Tailwind CSS 4 (`@utility`, `@theme`),
  `tw-animate-css` already imported in `src/app/globals.css`.
- Brand tokens already exist: pine, mint, coral, paper, cream, plus
  `--shadow-soft` / `--shadow-lift` and `rise`.
- Global reduced-motion rule already zeroes animation/transition durations in
  `globals.css`; new motion must work under it.
- `src/components/dashboard/nav.test.ts` asserts `NAV_GROUPS` shape: unique
  `/dashboard` hrefs including the studio surfaces. Keep the exported
  structure.
- Existing tests (vitest), `tsc --noEmit`, eslint and `next build` must pass.
- No new fonts, images, or assets required.

## Approaches considered

1. **CSS-first motion (chosen).** Extend the existing Tailwind 4 utilities
   with a small motion vocabulary, one tiny `Reveal` client component for
   scroll reveals, and `template.tsx` files for page transitions. Nothing new
   in `package.json`.
   - Pros: no bundle cost, no client components beyond one, works with the
     existing reduced-motion rule, easy to keep consistent.
   - Cons: no spring physics; orchestration is manual via `--i` / `--d`.
2. **Add Motion (framer-motion successor).** Springs, `AnimatePresence`,
   layout animations, orchestrated staggers.
   - Rejected for now: a new dependency and many new client components for
     an aesthetic gain that CSS covers at this scale. Revisit if the booking
     wizard or assistant later needs real state transitions.
3. **Visual refresh without motion.** Rejected: the request explicitly asks
   for animations; polish without motion would miss half the brief.

The refresh of the overview layout (part of the original idea list) is folded
into approach 1 because "more sophisticated and beautiful" is a visual ask,
not only a motion ask.

## Design

### 1. Motion vocabulary (`src/app/globals.css`)

Tokens:

- `--ease-soft: cubic-bezier(0.22, 0.61, 0.36, 1)` (decelerate, feels calm)
- `--ease-snap: cubic-bezier(0.2, 0.7, 0.2, 1)` (matches the existing `rise`)
- Durations: 180ms feedback, 400ms entrance, 700-900ms hero moments.

Keyframes and utilities:

- `rise` (exists): keep for hero moments.
- `fade-up`: opacity + 12px translate, 400ms, used by page transitions and
  staggered sections.
- `scale-in`: 0.97 to 1 with fade, for cards and media.
- `pulse-soft`: a slow, low-opacity coral ring for "needs attention" dots
  (one cycle of 2.4s, not infinite on every badge; infinite only on the
  unread consultation badge).
- `stagger`: a utility that reads `--i` (index) and sets
  `animation-delay: calc(var(--i) * 60ms)`.
- `reveal`: the transition-based scroll reveal, driven by
  `data-reveal="pending" | "in"` (see next section).
- `hover-lift`: `transition: transform/box-shadow`; `hover:-translate-y-0.5`
  plus `--shadow-lift`. Applied only to interactive elements: links, buttons,
  and cards or rows that are themselves links. Non-interactive cards (stat
  cards, testimonial cards) never lift; they get entrance motion only. A
  hover response on something unclickable is a false affordance.
- `scrollbar-none` and `scrollbar-theme`: themed scrollbar for the sidebar,
  hidden scrollbar for the horizontal mobile nav.

All keyframe animations are wrapped so they are no-ops (or end states) under
`prefers-reduced-motion`, relying on the existing global override plus the
`Reveal` component's own check.

### 2. `Reveal` (new, `src/components/ui/reveal.tsx`)

A minimal client component:

- Renders a plain wrapper element with children.
- On mount: if `matchMedia("(prefers-reduced-motion: reduce)")` matches, do
  nothing. Otherwise, if the element is below the viewport, set
  `data-reveal="pending"` (hidden, translated) and observe it with an
  `IntersectionObserver` (rootMargin about `0px 0px -10% 0px`, threshold
  ~0.15). On intersect: set `data-reveal="in"`, unobserve.
- Elements already in view are never hidden, so there is no flash.
- Without JavaScript, nothing is ever hidden: the content simply renders.
- Accepts `delay` (ms) and `as`/`className` props; delay maps to `--d`.
- One observer instance per element is fine at this scale; no shared
  observer registry is required.

Used on the public homepage sections and on the dashboard overview sections.

### 3. Page transitions (`template.tsx`)

Add `src/app/(site)/template.tsx` and `src/app/dashboard/template.tsx`.
App Router remounts templates on navigation, so a CSS entrance animation
gives every route change a soft transition. No exit animation (not possible
without a library), which is acceptable: the incoming page fades in.

Templates also animate on first load (the segment mounts), so the transition
must compose with what already animates inside: the hero `rise` on the site
and the overview stagger on the dashboard. Call: the template animation is
opacity-only, ~250ms, with no translate. It reads as the page settling while
the inner motion (hero rise, card stagger) carries the movement. No first-load
guard and no client component for this.

The dashboard template must not wrap the sidebar (it lives inside the layout's
`main`, so it only wraps page content).

### 4. Sidebar (`src/app/dashboard/layout.tsx`, `src/components/dashboard/nav.tsx`)

- **Scrollbar:** style the aside's scroll container with
  `scrollbar-width: thin; scrollbar-color: rgb(255 255 255 / 0.18) transparent`
  and `::-webkit-scrollbar` (width 6px, rounded thumb, transparent track).
  Thumb brightens on hover. This is scoped to the sidebar via a class, not
  global.
- **Edge fade:** a `mask-image` linear gradient at the bottom of the scroll
  area, but only while the nav actually overflows. A permanent mask would dim
  the last item (Settings) on exactly the laptops the spacing change is meant
  to fit. Detection lives in the already-client `DashboardNav`: a
  `ResizeObserver` toggles a data attribute when `scrollHeight > clientHeight`.
  No scroll listener is added. On the mobile horizontal nav the fade is always
  on (overflow is guaranteed there) and the scrollbar is hidden.
- **Tighter rhythm:** reduce group heading padding (`pt-4` to `pt-3`), item
  padding (`py-2.5` to `py-2`), and small gaps so most laptops show the whole
  nav without scrolling. Scrolling remains the fallback.
- **Active state:** keep the cream pill; add a small coral dot indicator and
  a smooth background/colour transition. Icons scale slightly (1.05) on hover.
- **Mobile:** horizontal nav hides its scrollbar (`scrollbar-none`) and gets
  the same edge-fade treatment.
- **Sidebar surface:** a very subtle radial mint glow in the top corner of the
  pine background, and the badge on "Consultations" gets the slow
  `pulse-soft` ring when count > 0.
- Bottom links (View website, Sign out) get the same hover transition as nav
  items.

### 5. Overview page (`src/app/dashboard/page.tsx`, `src/components/dashboard/page-header.tsx`)

- **PageHeader:** gains an optional `eyebrow` (small uppercase label) and
  lays the date under the greeting as a subtle line. Actions stay right.
- **Stat cards:** a small local component (in the page or
  `src/components/dashboard/stat-card.tsx`) with:
  - an icon in a tinted circle (mint for normal, coral for alerts),
  - the value in display type, the hint below,
  - a faint top accent line,
  - entrance stagger (`--i` per card). No hover lift: the cards are not
    interactive and stay plain `<Card>`s in the `<dl>`.
- **Today's schedule:** a timeline: a time column (`09:00`) with a vertical
  rail and a status dot, patient name and service, status badge on the right.
  Empty/open states keep their copy but gain an icon.
- **Needs attention:** coral-tinted card, items with a left coral bar, hover
  slide of the arrow.
- **Coming up:** keep the date chip but refine it (day circle on mint), rows
  with hover background transition, mode icon with a label.
- **Setup checklist:** a progress bar at the top ("2 of 6 done") computed from
  all setup items (not only the incomplete ones), then the remaining items.
  When complete, show a calm success state with a check.
- **Section headings:** a shared small kicker (`text-xs uppercase tracking`)
  above the display heading for hierarchy.

### 6. Site-wide polish (`src/app/(site)/page.tsx`, shared components)

- Hero: keep the existing staggered `rise`; add the stagger to the
  credentials strip below.
- Sections: wrap section headers and card grids in `Reveal` with staggered
  delays on the homepage (consultations, steps, watch, approach, articles,
  testimonials, FAQ, newsletter). Other site pages get the template
  transition; reveals are applied where lists already exist, not forced.
- Cards: article and video cards (both real links) get `hover-lift`; the
  existing image zoom stays. Testimonial cards are not interactive, so they
  get the reveal motion only.
- Header: animated underline on nav links (a scale-x pseudo-element), and the
  primary button gets the hover lift.
- FAQ `details`: content fades in when opened (`details[open] p` animation).
- Footer links: colour transition to coral (already hover, add transition).

### 7. Accessibility

- All motion is decorative; nothing conveys information only through motion.
- Reduced motion: the global rule plus `Reveal`'s media query check mean
  content appears instantly and stays visible.
- Focus-visible outlines are untouched.
- The sidebar scrollbar keeps a visible thumb with adequate contrast on pine;
  scrollability is never removed on desktop.
- Hover-only effects are paired with focus states where the element is
  focusable (nav links, cards that contain links).

### 8. Performance

- Only `transform`, `opacity`, `box-shadow` and `background-color` animate.
- Reveals unobserve after firing; no scroll listeners.
- No new client components except `Reveal` (small, shared) and the templates
  (CSS-only).
- No new dependencies, no new assets.

## Files expected to change

- `src/app/globals.css`: motion tokens, keyframes, utilities, scrollbar
  utilities.
- `src/components/ui/reveal.tsx` (new).
- `src/app/(site)/template.tsx` (new), `src/app/dashboard/template.tsx` (new).
- `src/app/dashboard/layout.tsx`, `src/components/dashboard/nav.tsx`.
- `src/components/dashboard/page-header.tsx`.
- `src/app/dashboard/page.tsx` (and optionally a new
  `src/components/dashboard/stat-card.tsx`).
- `src/app/(site)/page.tsx`.
- `src/components/site/header.tsx`, `src/components/site/footer.tsx`.
- `src/components/ui/button.tsx` (hover lift on primary/coral variants only).

## Decisions already made

- CSS-first motion; no library this round.
- Redesign is centred on sidebar + overview + shared primitives.
- Motion feel: quietly polished with a few deliberate "alive" moments (badge
  pulse, hover lifts), not springy or playful.
- Progressive enhancement: reveals never hide content without JS or with
  reduced motion.
- Hover lift only on interactive elements; non-interactive cards get entrance
  motion instead.
- Sidebar edge fade appears only when the nav overflows (ResizeObserver in
  the existing client nav, no scroll listener).
- Template page transitions are an opacity-only 250ms fade so they compose
  with the hero rise and the dashboard stagger on first load.

## Left to the builder

- Exact keyframe timings, distances and stagger intervals; tune by eye.
- Whether every homepage section gets a reveal or only alternating ones.
- Whether the stat card becomes a shared component or stays local to the
  overview page.
- How much of the nav spacing to trim before scrolling still feels necessary.
