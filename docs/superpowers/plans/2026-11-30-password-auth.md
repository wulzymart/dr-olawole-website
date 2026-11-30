# Email and Password Authentication Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace magic-link sign-in with email/password login, automatically initialize one administrator from environment variables, and provide Resend-delivered, recovery-only password reset.

**Architecture:** Supabase remains the identity provider and session manager. A server-only, idempotent bootstrap creates or initializes the administrator once; Supabase recovery links are delivered by Resend; a short-lived service-role-only grant binds each verified recovery session to one password-change attempt.

**Tech Stack:** Next.js 16.4.2 App Router, React 19.3.0, Supabase Auth/Postgres, Resend HTTP API, Zod, Vitest, TypeScript.

**Spec:** `docs/superpowers/specs/2026-11-30-password-auth-design.md`

## Global Constraints

- Read the relevant version-pinned Next.js guide in `node_modules/next/dist/docs/` before writing framework code.
- Use the installed Supabase SDK source and types as the canonical API reference.
- `USEREMAIL`, `PASSWORD`, `RESEND_API_KEY`, and `EMAIL_FROM` are server-only and must never use a `NEXT_PUBLIC_` prefix.
- Bootstrap passwords and new passwords must contain at least 12 characters and no more than 72 UTF-8 bytes; password values are opaque and must not be trimmed.
- Bootstrap is create-only after `bootstrap_admin_user_id` is recorded; later `PASSWORD` changes must not alter the account.
- Only the recorded administrator may receive a recovery email or change a password.
- Password changes require a verified recovery session plus an unexpired, unused grant; ordinary dashboard sessions are insufficient.
- Recovery links and redirects use `siteUrl()`, never a request `Host` or `Origin` header.
- Generic login/reset responses must not reveal account eligibility through their content; constant-time behavior is not claimed.
- Never log passwords, API keys, recipient addresses, grant tokens, recovery links, or provider response bodies.
- Preserve existing RLS, `is_admin()`, `requireAdmin()`, dashboard styling, and booking-notification secret behavior.
- Execute in an isolated worktree created through `superpowers:using-git-worktrees`; do not include pre-existing unrelated working-tree changes.
- Every commit ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

- Concurrent first boots or a changed/removed `PASSWORD` after initialization must never create duplicates or overwrite the current password; pinned by Task 4 bootstrap tests.
- Unknown reset addresses and Resend failures must produce identical response content without sending mail or exposing provider details; pinned by Task 6 action tests.
- Wrong-type, malformed, expired, or reused recovery links must never reach the reset page; pinned by Task 7 callback tests.
- Ordinary authenticated sessions, missing grants, mismatched users, and concurrent grant reuse must not change a password; pinned by Task 8 access/action tests.
- Host-header or origin manipulation must not alter emailed recovery links or callback redirects; pinned by Task 6 and Task 7 canonical-URL tests.

## File Structure

### Create

- `src/lib/auth-validation.ts` — email normalization and new-password validation.
- `src/lib/auth-bootstrap.ts` — idempotent administrator initialization.
- `src/lib/recovery-grant.ts` — grant issuance, verification, and atomic consumption.
- `src/instrumentation.ts` — Node.js startup bootstrap.
- `src/app/forgot-password/page.tsx` — noindex reset-request page.
- `src/app/forgot-password/actions.ts` — generic reset-request Server Action.
- `src/app/forgot-password/forgot-password-form.tsx` — client form and success state.
- `src/app/reset-password/page.tsx` — noindex recovery-only new-password page.
- `src/app/reset-password/actions.ts` — validated, grant-consuming password update.
- `src/app/reset-password/reset-password-form.tsx` — client new-password form.
- `src/app/reset-password/access.ts` — shared recovery-session/grant authorization.
- `supabase/migrations/20261130000001_password_reset_grants.sql` — service-role-only grant table.
- `.env.example` — placeholder environment configuration.
- Focused `*.test.ts` files beside each unit above.

### Modify

- `src/app/login/actions.ts` — password sign-in; remove magic-link sending.
- `src/app/login/login-form.tsx` — email/password form and reset link.
- `src/app/login/page.tsx` — password copy and reset-success notice.
- `src/app/auth/callback/route.ts` — recovery-token callback and grant issuance.
- `src/lib/notify/send.ts` — shared Resend transport plus environment-backed auth email.
- `supabase/seed.sql` — remove hard-coded administrator bootstrap.
- `.gitignore` — permit `.env.example`.
- `README.md` — environment, bootstrap, reset, and deployment instructions.

---

### Task 1: Authentication input validation

**Files:**
- Create: `src/lib/auth-validation.ts`
- Test: `src/lib/auth-validation.test.ts`

**Interfaces:**
- Consumes: Zod already installed.
- Produces: `normaliseEmail(raw: string): string`, `isValidEmail(raw: string): boolean`, `validateNewPassword(password: string, confirmation: string): { ok: true; password: string } | { ok: false; message: string }`.

- [ ] **Step 1: Write failing validation tests**

Cover these exact assertions:

```ts
expect(normaliseEmail("  ADMIN@Example.COM ")).toBe("admin@example.com");
expect(isValidEmail("admin@example.com")).toBe(true);
expect(isValidEmail("not-an-email")).toBe(false);
expect(validateNewPassword("123456789012", "123456789012")).toEqual({ ok: true, password: "123456789012" });
expect(validateNewPassword("short", "short")).toEqual({ ok: false, message: "Use at least 12 characters for your new password." });
expect(validateNewPassword("x".repeat(73), "x".repeat(73))).toEqual({ ok: false, message: "Use no more than 72 bytes for your new password." });
expect(validateNewPassword("é".repeat(37), "é".repeat(37))).toEqual({ ok: false, message: "Use no more than 72 bytes for your new password." });
expect(validateNewPassword("123456789012", "different-password")).toEqual({ ok: false, message: "The passwords do not match." });
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- src/lib/auth-validation.test.ts`
Expected: FAIL because `auth-validation.ts` does not exist.

- [ ] **Step 3: Implement the validation interface**

Use `z.email()` for email validation. Lower-case and trim only email values. Enforce at least 12 characters, at most 72 UTF-8 bytes via `TextEncoder`, and equality without trimming password values.

- [ ] **Step 4: Run the test and verify it passes**

Run: `npm test -- src/lib/auth-validation.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/auth-validation.ts src/lib/auth-validation.test.ts
git commit -m "feat: add authentication input validation" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: Environment-backed Resend delivery

**Files:**
- Modify: `src/lib/notify/send.ts`
- Test: `src/lib/notify/send.test.ts`

**Interfaces:**
- Consumes: Existing `getSecret()` and `sendEmail()` behavior.
- Produces: `sendAuthEmail(to: string, subject: string, html: string, text: string): Promise<{ ok: true } | { ok: false; reason: string }>`.

- [ ] **Step 1: Write failing Resend tests**

Mock `server-only`, `getSecret`, and global `fetch`. Assert:

```ts
expect(fetch).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({
  method: "POST",
  headers: { Authorization: "Bearer re_test", "Content-Type": "application/json" },
  body: expect.stringContaining('"to":["admin@example.com"]'),
}));
```

Also assert: missing `RESEND_API_KEY` or `EMAIL_FROM` returns `{ ok: false, reason: "Email is not configured." }` without fetching or calling `getSecret`; a non-2xx response and a network rejection each return a typed failure without throwing; existing `sendEmail()` still obtains its key/sender from `getSecret` and preserves its provider-status reason.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- src/lib/notify/send.test.ts`
Expected: FAIL because `sendAuthEmail` is not exported.

- [ ] **Step 3: Implement the shared transport and auth helper**

Extract the current Resend POST into an internal helper that catches network failures and returns a typed failure. Keep `sendEmail()` precedence unchanged. Implement `sendAuthEmail()` using only `process.env.RESEND_API_KEY` and `process.env.EMAIL_FROM`; do not log request or response bodies.

- [ ] **Step 4: Run the tests and verify they pass**

Run: `npm test -- src/lib/notify/send.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/notify/send.ts src/lib/notify/send.test.ts
git commit -m "feat: add environment-backed authentication email" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: One-time recovery grants

**Files:**
- Create: `supabase/migrations/20261130000001_password_reset_grants.sql`
- Create: `src/lib/recovery-grant.ts`
- Test: `src/lib/recovery-grant.test.ts`

**Interfaces:**
- Consumes: `createAdminClient()` from `src/lib/supabase/admin.ts`.
- Produces: `RECOVERY_GRANT_COOKIE = "dr_recovery_grant"`, `RECOVERY_GRANT_TTL_SECONDS = 900`, `issueRecoveryGrant(userId: string): Promise<string>`, `verifyRecoveryGrant(userId: string, token: string | undefined): Promise<boolean>`, `consumeRecoveryGrant(userId: string, token: string | undefined): Promise<boolean>`.

- [ ] **Step 1: Write the migration**

Create `public.password_reset_grants` with `id uuid default gen_random_uuid()`, `user_id uuid references auth.users(id) on delete cascade`, unique `token_hash text`, `expires_at timestamptz`, nullable `used_at timestamptz`, and `created_at timestamptz default now()`. Enable RLS, add an active-grant index on `user_id`, revoke access from `anon` and `authenticated`, and grant service-role access. Add no client policies.

- [ ] **Step 2: Write failing grant tests**

Mock `server-only` and `createAdminClient`. Assert: issuance stores a SHA-256 hash rather than the raw token and expires after 900 seconds; issuance marks older unused grants used; verification rejects missing, mismatched-user, expired, and used grants; consumption returns true only when the conditional update claims one row; a second consumption returns false.

- [ ] **Step 3: Run the tests and verify they fail**

Run: `npm test -- src/lib/recovery-grant.test.ts`
Expected: FAIL because `recovery-grant.ts` does not exist.

- [ ] **Step 4: Implement grant issuance, verification, and atomic consumption**

Use `randomBytes(32).toString("base64url")` and `createHash("sha256")`. Verification filters by hash, user, null `used_at`, and future `expires_at`. Consumption repeats those filters and succeeds only when `.update({ used_at }).is("used_at", null).gt("expires_at", now).select("id").maybeSingle()` returns a row.

- [ ] **Step 5: Run the tests and verify they pass**

Run: `npm test -- src/lib/recovery-grant.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261130000001_password_reset_grants.sql src/lib/recovery-grant.ts src/lib/recovery-grant.test.ts
git commit -m "feat: add single-use password recovery grants" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: Idempotent administrator bootstrap

**Files:**
- Create: `src/lib/auth-bootstrap.ts`
- Create: `src/instrumentation.ts`
- Modify: `supabase/seed.sql:5-14`
- Test: `src/lib/auth-bootstrap.test.ts`

**Interfaces:**
- Consumes: `createAdminClient()`, `normaliseEmail()`, `isValidEmail()`, `validateNewPassword()`.
- Produces: `ensureDefaultAdmin(): Promise<{ ok: true; userId: string; email: string } | { ok: false; reason: "missing-config" | "invalid-config" | "email-changed" | "conflicting-admin" | "database-error" }>`.

- [ ] **Step 1: Write failing bootstrap tests**

Use module resets between cases so the success cache cannot leak. Mock `server-only` and `createAdminClient`. Cover:

1. Fresh configuration creates a confirmed user with `PASSWORD`, records `bootstrap_admin_user_id`, and upserts the admin row.
2. An existing matching magic-link user receives the environment password once, is confirmed, and is recorded.
3. A recorded user is loaded and granted admin access without reading or applying `PASSWORD`.
4. A recorded account works when `PASSWORD` is absent.
5. A changed `USEREMAIL` returns `email-changed` and creates no user.
6. Existing administrators with a different user return `conflicting-admin` and create no user.
7. Missing/invalid first-run configuration returns a safe failure.
8. A create race (`email_exists`-like failure followed by a successful lookup) reuses the created user.
9. Repeated initialization does not call `updateUserById` after the marker exists.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- src/lib/auth-bootstrap.test.ts`
Expected: FAIL because `auth-bootstrap.ts` does not exist.

- [ ] **Step 3: Implement bootstrap and startup registration**

Read `bootstrap_admin_user_id` first. When present, load that user, verify any still-configured `USEREMAIL`, ensure the admin row, and never apply `PASSWORD`. On first run, validate both environment values, reject conflicting existing administrators, set `admin_email`, find/create the confirmed user, set the password once for an existing user, upsert the admin row, then record the marker. Cache only successful results per process. Return sanitized failure reasons.

In `src/instrumentation.ts`, export async `register()`; on `NEXT_RUNTIME === "nodejs"` and outside `phase-production-build`, dynamically import and await `ensureDefaultAdmin()`. Log only the failure reason and do not throw. Remove the hard-coded administrator email/admin insert from `supabase/seed.sql`, leaving public starter data unchanged.

- [ ] **Step 4: Run bootstrap tests and verify they pass**

Run: `npm test -- src/lib/auth-bootstrap.test.ts`
Expected: PASS.

- [ ] **Step 5: Run typecheck**

Run: `npm run typecheck`
Expected: PASS with no TypeScript errors.

- [ ] **Step 6: Commit**

```bash
git add src/lib/auth-bootstrap.ts src/lib/auth-bootstrap.test.ts src/instrumentation.ts supabase/seed.sql
git commit -m "feat: bootstrap administrator from environment" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: Password login

**Files:**
- Modify: `src/app/login/actions.ts`
- Modify: `src/app/login/login-form.tsx`
- Modify: `src/app/login/page.tsx`
- Test: `src/app/login/actions.test.ts`

**Interfaces:**
- Consumes: `ensureDefaultAdmin()`, `normaliseEmail()`, `isValidEmail()`, existing `createClient()`.
- Produces: `signIn(_: LoginState, formData: FormData): Promise<LoginState>` where `LoginState = { ok: false; message: string }`; existing `signOut()` remains unchanged.

- [ ] **Step 1: Write failing login-action tests**

Mock `server-only`, `next/navigation`, `createClient`, and `ensureDefaultAdmin`. Assert: invalid email/missing password do not call Supabase; bootstrap failure returns “Sign-in is temporarily unavailable. Please try again shortly.”; invalid credentials return exactly “Email or password is incorrect.”; success calls `signInWithPassword({ email, password })` and redirects to `/dashboard`.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- src/app/login/actions.test.ts`
Expected: FAIL because password `signIn` is not exported.

- [ ] **Step 3: Replace magic-link sign-in and update the UI**

Implement `signIn` with `supabase.auth.signInWithPassword`. Remove `sendSignInLink`, `createAdminClient`, `headers`, and `siteUrl` imports. Keep `signOut`.

Update `LoginForm` to use `signIn`, collect `email` and `password` with `autoComplete="email"` and `autoComplete="current-password"`, show the action error, disable while pending, and label the button “Sign in”. Add a “Forgot password?” link to `/forgot-password`. Remove the magic-link success card.

Update `/login` copy to “Enter your email and password to access the dashboard.” Remove the expired-link notice and add a password-reset success notice for `?reset=success`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- src/app/login/actions.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/login/actions.ts src/app/login/actions.test.ts src/app/login/login-form.tsx src/app/login/page.tsx
git commit -m "feat: replace magic link with password login" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: Forgot-password request and Resend email

**Files:**
- Create: `src/app/forgot-password/actions.ts`
- Create: `src/app/forgot-password/page.tsx`
- Create: `src/app/forgot-password/forgot-password-form.tsx`
- Test: `src/app/forgot-password/actions.test.ts`

**Interfaces:**
- Consumes: `ensureDefaultAdmin()`, `normaliseEmail()`, `isValidEmail()`, `sendAuthEmail()`, `siteUrl()`, `createAdminClient()`.
- Produces: `sendPasswordReset(_: ForgotPasswordState, formData: FormData): Promise<ForgotPasswordState>` where `ForgotPasswordState = { ok: boolean; message: string }`.

- [ ] **Step 1: Write failing reset-request tests**

Mock all server dependencies and `fetch` indirectly through `sendAuthEmail`. Use `NEXT_PUBLIC_SITE_URL=https://site.example` and a request-like environment with a different origin. Assert:

1. Invalid email returns “Enter a valid email address.” and sends nothing.
2. A valid non-admin address returns exactly “If that is the administrator address, a password-reset link is on its way. Check your inbox.” without `generateLink` or email.
3. Admin input calls `generateLink({ type: "recovery", ... })`, verifies `verification_type`, builds `https://site.example/auth/callback?token_hash=...&type=recovery`, and sends that URL through `sendAuthEmail`.
4. Thrown `generateLink` errors, returned `generateLink` errors, and `sendAuthEmail` failures all return the same generic success content and do not expose provider errors.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- src/app/forgot-password/actions.test.ts`
Expected: FAIL because the action does not exist.

- [ ] **Step 3: Implement the action and request page**

Call `ensureDefaultAdmin()` and compare the normalized submitted email to its recorded email. For a match, generate the recovery link, construct the callback with `new URL("/auth/callback", siteUrl())` and `URLSearchParams`, then send plain-text and HTML email through `sendAuthEmail`. Catch thrown and returned provider errors, log only a fixed failure message, and return generic content for every valid address and provider outcome.

Create a noindex page matching the login layout, with email input, pending state, generic success card, “Back to sign in” link, an expired-link notice for `?error=expired`, and “Password reset is temporarily unavailable. Please try again shortly.” for `?error=unavailable`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- src/app/forgot-password/actions.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/forgot-password
git commit -m "feat: add Resend password reset requests" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: Recovery-only callback

**Files:**
- Modify: `src/app/auth/callback/route.ts`
- Test: `src/app/auth/callback/route.test.ts`

**Interfaces:**
- Consumes: `createClient()`, `ensureDefaultAdmin()`, `issueRecoveryGrant()`, grant cookie constants, `siteUrl()`.
- Produces: `GET(request: NextRequest): Promise<NextResponse>` accepting only `token_hash` plus `type=recovery`.

- [ ] **Step 1: Write failing callback tests**

Use real `NextRequest`/`NextResponse` with mocked Supabase and grant helpers. Assert: missing token, wrong type, and generic `code` input redirect to `${siteUrl()}/forgot-password?error=expired` without verification; failed verification redirects there; bootstrap or grant issuance failure redirects to `${siteUrl()}/forgot-password?error=unavailable`; successful administrator verification issues a grant and redirects to `${siteUrl()}/reset-password`; the response cookie is HttpOnly, SameSite=Lax, path-scoped, 900 seconds, and Secure in production; a verified non-admin is signed out and redirected to `/login?error=not-admin`; a hostile request origin does not change the redirect or emailed callback host.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- src/app/auth/callback/route.test.ts`
Expected: FAIL because the route still implements magic-link/PKCE behavior.

- [ ] **Step 3: Implement recovery verification and grant cookie**

Remove `exchangeCodeForSession` and magic-link handling. Require exact `type=recovery`, call `verifyOtp`, verify the user against `ensureDefaultAdmin()`, issue the grant, and set its raw token in the defined cookie. Catch bootstrap/grant failures and redirect to the safe unavailable notice. Use `siteUrl()` for every redirect. Sign out verified non-administrators.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- src/app/auth/callback/route.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/auth/callback/route.ts src/app/auth/callback/route.test.ts
git commit -m "feat: complete recovery callback with one-time grant" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: Recovery-only new-password page

**Files:**
- Create: `src/app/reset-password/access.ts`
- Create: `src/app/reset-password/actions.ts`
- Create: `src/app/reset-password/page.tsx`
- Create: `src/app/reset-password/reset-password-form.tsx`
- Test: `src/app/reset-password/access.test.ts`
- Test: `src/app/reset-password/actions.test.ts`

**Interfaces:**
- Consumes: `createClient()`, `ensureDefaultAdmin()`, `verifyRecoveryGrant()`, `consumeRecoveryGrant()`, grant cookie constants, `validateNewPassword()`.
- Produces: `getRecoveryAccess(): Promise<{ supabase: SupabaseClient; user: User; grantToken: string } | null>` and `updatePassword(_: ResetPasswordState, formData: FormData): Promise<ResetPasswordState>` where `ResetPasswordState = { ok: false; message: string }`.

- [ ] **Step 1: Write failing access and action tests**

Access tests: no session, non-admin, bootstrap mismatch, missing cookie, and invalid grant return `null`; a matching administrator session with a valid grant returns the client/user/token.

Action tests: no access redirects to `/forgot-password?error=recovery-required`; invalid or mismatched passwords do not consume/update; expired or reused grants do not call `updateUser`; success validates, consumes the grant before updating, calls `updateUser({ password })`, expires the cookie with path `/reset-password`, calls `signOut({ scope: "global" })`, and redirects to `/login?reset=success`; update failure returns a safe message and does not sign in.

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- src/app/reset-password/access.test.ts src/app/reset-password/actions.test.ts`
Expected: FAIL because the reset modules do not exist.

- [ ] **Step 3: Implement shared access control, action, and UI**

`getRecoveryAccess()` validates the Supabase user, initialized administrator ID, `is_admin()`, cookie presence, and grant. It never trusts page rendering as authorization.

`updatePassword()` repeats that authorization through `getRecoveryAccess()`, validates input, atomically consumes the grant, updates the password, expires the cookie at path `/reset-password`, signs out globally, and redirects. A consumed grant is not restored if Supabase rejects the update.

Create a noindex page that calls `getRecoveryAccess()` and redirects ordinary sessions to the recovery-required notice. Render new-password and confirmation fields with `autoComplete="new-password"`, server error text, and a link to request another email.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- src/app/reset-password/access.test.ts src/app/reset-password/actions.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/reset-password
git commit -m "feat: add recovery-only password changes" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9: Environment documentation and whole-project verification

**Files:**
- Create: `.env.example`
- Modify: `.gitignore:33-34`
- Modify: `README.md`

**Interfaces:**
- Consumes: All completed tasks.
- Produces: Documented local/deployment configuration and a verified branch.

- [ ] **Step 1: Add the environment example and gitignore exception**

Document placeholders for `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SETTINGS_ENCRYPTION_KEY`, `NEXT_PUBLIC_SITE_URL`, `USEREMAIL`, `PASSWORD`, `RESEND_API_KEY`, `EMAIL_FROM`, and `CRON_SECRET`. Add `!.env.example` after `.env*`; never add real values.

- [ ] **Step 2: Replace README boilerplate with project setup instructions**

Include dependency installation, environment setup, Supabase migration order, local development, first-run bootstrap behavior, the 12-character minimum and 72-byte maximum, Resend sender verification, recovery flow, and the fact that `PASSWORD` may be removed after successful initialization. Explain that a changed `USEREMAIL` after initialization fails closed and requires an explicit manual migration.

- [ ] **Step 3: Run the complete automated verification suite**

Run:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Expected: all commands exit 0. Fix any failures before proceeding; do not claim success from partial output.

- [ ] **Step 4: Review the complete diff against the spec**

Confirm there are no magic-link login paths, client-side service-role imports, secret values, arbitrary redirect hosts, password updates without grant consumption, or unrelated working-tree changes. Run `git diff --check` and require no output.

- [ ] **Step 5: Commit documentation**

```bash
git add .env.example .gitignore README.md
git commit -m "docs: document password authentication setup" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

## Post-deployment Verification

These checks require a test Supabase project and Resend credentials. If they cannot be run, mark them blocked rather than claiming they passed.

- [ ] Apply both existing migrations and `20261130000001_password_reset_grants.sql` to a fresh test project.
- [ ] Deploy with all environment values and confirm the administrator exists, is confirmed, and has an `admins` row.
- [ ] Sign in with email/password, visit `/dashboard`, and sign out.
- [ ] Request a reset for a different address and confirm no email is sent.
- [ ] Request a reset for the administrator and confirm Resend delivery.
- [ ] Open the link, set a new password, and confirm redirect to login plus global sign-out.
- [ ] Confirm the old password fails and the new password succeeds.
- [ ] Reopen the same recovery link and confirm it is rejected.
- [ ] Visit `/reset-password` with an ordinary dashboard session and confirm it redirects to `/forgot-password?error=recovery-required`.
- [ ] Restart/redeploy with a different `PASSWORD` and confirm the reset password remains valid.
- [ ] Remove `PASSWORD`, restart, and confirm login and reset still work.
- [ ] Inspect browser bundles and server logs for credentials, tokens, and recovery links; expect none.
