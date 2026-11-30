# Email and Password Authentication Design

**Date:** 2026-11-30  
**Status:** Proposed for approval  
**Scope:** Personal dashboard authentication and password recovery

## Intent

Replace magic-link sign-in with email and password authentication for the single personal website administrator. On a fresh deployment, create the administrator automatically from `USEREMAIL` and `PASSWORD`. Provide a complete password-reset flow whose email is delivered by Resend using server-only environment variables.

The account bootstrap is **create-only after its first successful initialization**. Changing `PASSWORD` later must not overwrite a password chosen through the reset flow.

## Current state

- `src/app/login/actions.ts` sends a Supabase magic link and intentionally avoids creating users for unknown addresses.
- `src/app/login/login-form.tsx` collects only an email address.
- `src/app/auth/callback/route.ts` exchanges a PKCE code or verifies a magic-link OTP.
- Administrator access is represented by a row in `public.admins`; `public.handle_new_user()` grants it when the new user's email matches `public.app_config.admin_email`.
- `supabase/seed.sql` currently hard-codes an administrator email.
- Resend credentials for booking notifications are stored in the dashboard's encrypted `integration_secrets` table. Those credentials are unavailable before the first dashboard login, so authentication email cannot depend on them.
- There is no existing password-reset flow or environment example.

## Goals

1. Sign in with email and password through Supabase Auth.
2. Automatically create and confirm the `USEREMAIL` account on a fresh deployment, using `PASSWORD`.
3. Make the account an administrator without requiring a manual seed edit.
4. Migrate an existing magic-link administrator to password login safely on the first run.
5. Let the administrator request a reset link and choose a new password.
6. Deliver reset email through `RESEND_API_KEY` and `EMAIL_FROM` environment variables.
7. Keep restarts and redeployments idempotent; never reset an initialized password from `PASSWORD`.
8. Avoid revealing account eligibility through response content and leaking credentials or recovery links into logs or client bundles.
9. Restrict password changes to a temporary authorization created by a verified recovery email, not an ordinary dashboard session.

## Non-goals

- Public registration or multiple administrator accounts.
- Changing the account email through the dashboard.
- Custom reset-token storage or a custom authentication system.
- Replacing Supabase sessions, cookies, RLS, or the existing `is_admin()` authorization check.
- Changing booking-notification email configuration.
- A full account-management screen.

## Anti-goals

- A redeployment silently restoring an old password after a reset.
- A fresh deployment that requires editing SQL or signing in once before the account exists.
- Password recovery that fails because dashboard email settings have not been configured.
- Service-role keys, bootstrap passwords, or recovery links appearing in browser code, URLs in logs, or error messages.
- Creating a second administrator accidentally because `USEREMAIL` changed after initialization.

## Constraints

- This project uses Next.js 16.4.2 App Router. Implementation must follow the version-pinned guides in `node_modules/next/dist/docs/`, especially Server Actions, Route Handlers, environment variables, and instrumentation.
- Supabase Auth remains the identity provider. The installed `@supabase/auth-js` supports `admin.createUser`, `admin.updateUserById`, `admin.generateLink`, `signInWithPassword`, `verifyOtp`, and `updateUser`.
- The service-role client is server-only and bypasses RLS.
- `USEREMAIL`, `PASSWORD`, `RESEND_API_KEY`, and `EMAIL_FROM` must not use the `NEXT_PUBLIC_` prefix.
- Recovery links must use the configured canonical site URL, not an untrusted request `Host` header.
- Existing dashboard authorization continues to require both a valid Supabase user and an `admins` row.

## Approaches considered

### 1. Supabase recovery links delivered by Resend — selected

Generate a Supabase recovery link with the Admin API, send it using Resend's HTTP API, validate it in the existing auth callback, and update the password through the recovery session.

**Advantages:** Supabase owns reset-token creation, expiry, verification, and one-time use. No custom reset-token cryptography is required. A small service-role-only grant record binds the verified recovery session to the new-password page. Resend configuration stays entirely in environment variables.

**Cost:** Requires a forgot-password page, a reset-password page, callback changes, and a small environment-backed email helper.

### 2. Custom database reset tokens

Generate, hash, store, expire, and invalidate reset tokens in the application database; change the password with the service-role client after validation.

**Advantages:** Full control over token lifetime and reset presentation.

**Cost:** Duplicates security-sensitive authentication behavior, adds schema and cleanup work, and creates more failure modes. Rejected as unnecessary for one administrator.

### 3. Supabase-delivered email through Supabase SMTP settings

Call `resetPasswordForEmail()` and configure Resend SMTP separately in the Supabase dashboard.

**Advantages:** Less application email code.

**Cost:** Recovery depends on external dashboard configuration and does not satisfy the requirement to provide Resend through application environment variables. Rejected.

## Selected design

### Environment configuration

Add a committed `.env.example` and an explicit `.gitignore` exception for it. Document:

```text
USEREMAIL=
PASSWORD=
RESEND_API_KEY=re_...
EMAIL_FROM=Dr Olawole <hello@example.com>
NEXT_PUBLIC_SITE_URL=https://your-site.example
```

`USEREMAIL` is trimmed and lower-cased. `PASSWORD` is treated as opaque and is not trimmed. New passwords, including the bootstrap password on first initialization, must contain at least 12 characters and no more than 72 UTF-8 bytes. Supabase Auth enforces a 72-byte bcrypt limit, so the byte check is required for non-ASCII passwords. These length rules are an implementation call chosen to reject weak credentials while remaining compatible with Supabase password limits.

`NEXT_PUBLIC_SITE_URL` is required in production for correct recovery links. Local development may use the existing `http://localhost:3000` fallback.

Once bootstrap has completed, `PASSWORD` is no longer required. `USEREMAIL` may also be removed; if it remains set, it must still match the initialized account. This permits operators to remove the initial password from deployment settings after the account exists without breaking login or recovery.

### Idempotent administrator bootstrap

Add a server-only `ensureDefaultAdmin()` helper, proposed for `src/lib/auth-bootstrap.ts`, and call it from Node.js server startup through `src/instrumentation.ts`.

The helper must also be called defensively by the login page/actions and forgot-password flow. This covers platforms that defer startup work and retries transient startup failures. Cache only successful initialization per server process; failures remain retryable. Startup failures are logged without secret values and do not take down the public website.

Use a new `public.app_config` key, `bootstrap_admin_user_id`, to record successful initialization. No new table is required.

Bootstrap order:

1. Read `bootstrap_admin_user_id`.
2. If present, load that user with `admin.getUserById`, verify it still exists, optionally verify a still-configured `USEREMAIL` matches, ensure its `admins` row exists, and return. **Do not read or apply `PASSWORD`.**
3. If absent, require valid `USEREMAIL` and `PASSWORD`.
4. Look for an existing user with that email, case-insensitively, using the Admin API.
5. If administrators already exist and none is the target user, stop with a configuration error rather than creating a second administrator.
6. Set `app_config.admin_email` to the target email so the existing new-user trigger recognizes it.
7. If no user exists, create one with `email_confirm: true` and the bootstrap password. If another server instance wins the creation race, re-read the user and continue.
8. If the user already exists but has never been initialized by this mechanism, set the bootstrap password once with `admin.updateUserById`, ensure the email is confirmed, and then record the user ID. This migrates the current magic-link account.
9. Upsert the user's `admins` row.
10. Upsert `bootstrap_admin_user_id` only after the password/user and administrator state are ready.

If the marker exists but its email differs from a still-configured `USEREMAIL`, bootstrap fails closed. It must not create another administrator. Changing the initialized email is deliberately out of scope and requires an explicit manual migration.

The existing `handle_new_user()` trigger remains in place. The seed should no longer require a hard-coded administrator email; bootstrap owns administrator creation. Existing seed data for the public site remains unchanged.

### Password login

Replace `sendSignInLink` with a `signIn` Server Action:

1. Normalize the email and validate the password is present.
2. Ensure the default administrator has been initialized.
3. Call `supabase.auth.signInWithPassword({ email, password })` using the cookie-bound server client.
4. On failure, return one generic message such as “Email or password is incorrect.” Do not reveal whether the account exists.
5. On success, redirect to `/dashboard`; the existing `requireAdmin()` check remains the final authorization boundary.

Update `/login` to collect email and current password, use appropriate autocomplete values, show a “Forgot password?” link, and remove all magic-link copy. Keep the existing visual layout. Preserve sign-out behavior.

The proxy continues to protect `/dashboard`; no public registration action is added.

### Forgot-password request

Add `/forgot-password` with a noindex page and a Server Action:

1. Validate and normalize the submitted email.
2. Ensure bootstrap is initialized and load the administrator identity from `bootstrap_admin_user_id`.
3. If the submitted email does not match that administrator, return the same generic success message without generating a link or calling Resend.
4. Atomically claim a database-backed reset-request slot. Enforce one request per 60 seconds and at most five per rolling 24 hours per administrator across server instances. Return the same generic success message when throttled or when the claim cannot be checked.
5. For the administrator, call `admin.generateLink({ type: "recovery", email, options: { redirectTo: `${siteUrl()}/auth/callback` } })`.
6. Build an application callback URL from the returned `hashed_token`, with `type=recovery` and a fixed reset destination. Do not email the Supabase project URL or trust a user-supplied redirect.
7. Send the link through an environment-backed Resend helper using `RESEND_API_KEY` and `EMAIL_FROM`.
8. Return the same generic success message for matching and non-matching valid addresses, including provider failures. Log operational failures server-side without the address, token, API key, or full provider response.

Supabase's own auth limits and the administrator-only eligibility check limit abuse, backed by the application's persisted reset-request cooldown and daily cap.

Response content is identical for matching and non-matching valid addresses. The design does not claim constant-time behavior: the administrator path performs additional network work. For this single-account site, identical content plus administrator-only delivery is the accepted enumeration trade-off.

Proposed user flow:

```text
/login
  ├─ email + password → /dashboard
  └─ Forgot password? → /forgot-password
                         └─ email → “If that is the administrator address…”
                                      └─ Resend recovery email
                                           └─ /auth/callback
                                                └─ /reset-password
                                                     └─ new password → /login?reset=success
```

### Recovery callback and one-time grant

Update `/auth/callback` to accept only `token_hash` links explicitly marked `type=recovery`:

1. Reject missing, malformed, expired, reused, or non-recovery parameters. Do not accept a generic PKCE `code`; the application sends its own recovery callback URL and therefore does not need the code branch.
2. Call `verifyOtp({ type: "recovery", token_hash })` with the cookie-bound server client.
3. Require the verified user to be the initialized administrator.
4. Generate a fresh random grant token, store only its SHA-256 hash in a service-role-only `public.password_reset_grants` row bound to the administrator, and expire it after 15 minutes. Invalidate older unused grants for that user.
5. Put the raw grant token in an HttpOnly, Secure-in-production, SameSite=Lax cookie scoped to `/reset-password`, with the same 15-minute maximum age.
6. Redirect success to the fixed `/reset-password` route.
7. Redirect invalid or expired links to `/forgot-password?error=expired`. Redirect bootstrap/grant storage failures to `/forgot-password?error=unavailable` with a safe retry notice and a sanitized server log.

The grant table stores `id`, `user_id`, `token_hash`, `expires_at`, `used_at`, and `created_at`. RLS is enabled with no policies, so only the service role can access it. This is not a replacement reset-token system: Supabase must first verify the actual recovery link. The grant only prevents an ordinary signed-in session from accessing the password form and makes the authorization single-use across server instances.

### New-password page

Add a noindex `/reset-password` page and Server Action:

1. Require a valid Supabase session, administrator access, the recovery-grant cookie, and an unexpired unused grant whose user ID matches the session. Direct navigation with an ordinary dashboard session redirects to `/forgot-password?error=recovery-required`.
2. Atomically consume the grant before changing the password. If the password update fails, the grant remains consumed and the user must request a fresh email; this prevents concurrent replay.
3. Collect a new password and confirmation.
4. Validate matching values, the 12-character minimum, and the 72-UTF-8-byte maximum on the server.
5. Call `supabase.auth.updateUser({ password })` with the verified recovery session.
6. On success, clear the grant cookie, sign out globally to invalidate existing refresh sessions, and redirect to `/login?reset=success`.
7. On failure, show a safe message and return the user to `/forgot-password` to request another link.

Supabase owns recovery-link expiry and one-time verification. The grant owns access to the new-password form and is independently single-use.

### Resend delivery

Add a server-only authentication-email helper that reads `RESEND_API_KEY` and `EMAIL_FROM` directly from the environment and calls Resend's HTTPS API. It must:

- Be used only for authentication email in this change.
- Avoid logging request headers, response bodies containing recipient data, or email content.
- Return a typed success/failure result rather than throwing provider details to the UI.
- Leave the existing dashboard-configured booking notification path unchanged.

Where practical, share the low-level Resend request code with `src/lib/notify/send.ts` without changing booking-secret precedence.

## Files and components affected

### Modify

- `src/app/login/actions.ts` — password sign-in; remove magic-link sending.
- `src/app/login/login-form.tsx` — email, password, submit/error states, reset link.
- `src/app/login/page.tsx` — password copy, reset notices, bootstrap availability.
- `src/app/auth/callback/route.ts` — recovery-only callback.
- `src/lib/notify/send.ts` — environment-backed Resend helper or shared provider request.
- `supabase/seed.sql` — remove dependence on a hard-coded administrator email.
- `.gitignore` — allow `.env.example`.
- `README.md` — setup, first deployment, reset usage, and environment reference.

### Add

- `src/instrumentation.ts` — Node.js startup bootstrap call.
- `src/lib/auth-bootstrap.ts` — validation, initialization marker, create/update/admin reconciliation.
- `src/app/forgot-password/page.tsx`, `actions.ts`, and `forgot-password-form.tsx`.
- `src/app/reset-password/page.tsx`, `actions.ts`, and `reset-password-form.tsx`.
- `src/lib/recovery-grant.ts` — grant creation, cookie handling, validation, and atomic consumption.
- `src/lib/password-reset-limit.ts` — database-backed reset-request cooldown and daily-cap claim.
- `supabase/migrations/20261130000001_password_reset_grants.sql` — service-role-only grant table.
- `supabase/migrations/20261130000002_password_reset_rate_limit.sql` — reset-request throttling table and claim function.
- `.env.example`.
- Focused Vitest coverage for bootstrap, password validation, reset eligibility, callback behavior, and recovery grants.

## Security and failure behavior

- All bootstrap and Admin API operations remain in server-only modules.
- Generic login and forgot-password response content avoids account enumeration; timing is intentionally not claimed to be indistinguishable.
- Only the recorded administrator can receive a recovery email.
- Reset requests are throttled in PostgreSQL per administrator (60-second cooldown, five per rolling day) so repeated requests cannot flood email or create unbounded rows.
- Password changes require both a verified recovery session and a matching, unexpired, unused grant. An ordinary dashboard session cannot reset the password.
- No service-role key, password, API key, or recovery token is returned to the client or logged.
- Reset URLs come from `NEXT_PUBLIC_SITE_URL`, not request headers.
- Server Actions validate inputs independently of HTML form constraints.
- Existing RLS and `requireAdmin()` checks remain unchanged.
- A missing or invalid bootstrap configuration produces a safe sign-in unavailable message and a sanitized server log; it does not expose environment values.
- Resend outages do not reveal whether an address matched and do not crash the public site.

## Verification

Automated checks must cover:

1. Fresh bootstrap creates a confirmed user, applies the password once, and grants admin access.
2. Existing magic-link user receives the bootstrap password once and is initialized.
3. Repeated bootstrap with a different `PASSWORD` does not change the initialized password.
4. Missing initial configuration fails safely; initialized accounts work without `PASSWORD`.
5. A changed `USEREMAIL` after initialization does not create a second administrator.
6. Login calls `signInWithPassword` and uses a generic failure.
7. Reset requests for other addresses return the generic response without generating or sending email.
8. Administrator reset requests generate a recovery link and use environment Resend credentials.
9. Callback accepts only recovery token hashes and rejects invalid, expired, reused, wrong-type, and generic PKCE-code input.
10. A verified administrator recovery creates a short-lived grant; ordinary sessions, missing cookies, mismatched users, expired grants, and reused grants cannot access or submit the reset form.
11. New-password validation rejects short or mismatched passwords; success consumes the grant, updates the password, clears the cookie, and signs out.

Manual verification before completion:

- Run lint, typecheck, tests, and a production build.
- Against a test Supabase project, verify fresh bootstrap, login, logout, reset email receipt, expired/reused link handling, successful password change, and login with the new password.
- Redeploy or restart with a different `PASSWORD` and confirm the reset password remains valid.
- Confirm no secrets appear in client bundles or server logs.

## Rollout

1. Add `USEREMAIL`, `PASSWORD`, `RESEND_API_KEY`, `EMAIL_FROM`, and the production `NEXT_PUBLIC_SITE_URL` to the deployment environment.
2. Apply `supabase/migrations/20261130000001_password_reset_grants.sql` and `supabase/migrations/20261130000002_password_reset_rate_limit.sql`, deploy the application, and apply the seed cleanup. Bootstrap itself uses the existing `app_config` table; the migrations add the recovery-grant and reset-throttling tables.
3. On first startup, the existing magic-link administrator is initialized with the environment password once. On a truly fresh auth database, the user is created automatically.
4. Complete a reset once to verify email delivery, then optionally remove `PASSWORD` from the environment. Keep the account email unchanged unless performing an explicit manual migration.

## Builder decisions

The following are implementation choices made in this design and may be refined without changing the requested behavior:

- Exact helper and component filenames.
- Internal typed result/error shapes.
- How the existing Resend request code is shared.
- Exact copy and loading states, while preserving the current visual style.
- Focused test fixture structure and mocking approach.
