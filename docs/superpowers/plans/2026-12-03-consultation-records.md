# Consultation records implementation plan

**Execution** — Use superpowers:subagent-driven-development or superpowers:executing-plans after the owner selects a method.

**Goal** — Document a consultation from any booking and share a clinician-reviewed summary with its registered patient.

**Architecture** — Keep one encrypted record per booking. Server operations authorize callers before accessing documentation. The dashboard edits a working copy and the patient account reads a separately encrypted published snapshot.

**Stack** — Next.js App Router, Supabase/PostgreSQL, Node crypto, the installed Tiptap packages and Vitest.

**Spec** — [Approved consultation records design](../specs/2026-12-03-consultation-records-design.md)

## Global constraints

Reuse clinician login and verified guest booking linkage. Keep plaintext out of database writes, telemetry, shared caches and browser storage. Preserve the public booking-reference flow. Read the installed Next.js guides on server components, mutations and caching before coding.

Retire the old consultation editor and its save and email actions. Apply the removal migration to purge the old plaintext table and copies imported from it. Remove old editor uploads through the Storage API.

## Review focus

Test cross-booking ciphertext substitution, concurrent first saves, guessed booking IDs, edits after preview and guest account linkage. Use fictional records throughout verification.

## 1. Protect consultation content

- [ ] Create src/lib/consultations/crypto.test.ts. Test round trip, tampering, field and booking swaps, fresh ciphertext on repeated encryption, old-key reads and missing-key failure. Run the targeted Vitest file and confirm the missing implementation fails.
- [ ] Create server-only src/lib/consultations/crypto.ts. Expose seal(bookingId, field, plaintext) and open(bookingId, field, envelope) for note, draft and publication. Use AES-256-GCM, fresh 12-byte nonces, authenticated booking and field context, and a versioned envelope with key ID. Use dedicated server-side keys. Preserve the existing settings encryption format.
- [ ] Document key generation, retention for backups and a restore check in README.md without recording live keys. Run the crypto tests and commit once green.

## 2. Store drafts and publish atomically

- [ ] Add supabase/tests/consultation_records.sql for concurrent creation, stale updates, failed publication and direct client access. Run against a disposable database and confirm failure before adding the table.
- [ ] Add supabase/migrations/20261206000001_consultation_records.sql. Match the booking ID type and use it as both primary and foreign key. Store three ciphertext fields, revision and publication timestamp. Enable RLS, revoke direct browser-role access and restrict mutation RPC execution to the server service role. Inspect booking deletion paths and prevent accidental cascading loss of documented records.
- [ ] Implement conditional writes with expected revision zero for creation. Later writes must match and increment the stored revision. Save updates private work only. Share writes the reviewed draft and published snapshot in one transaction. Return a distinct conflict result on stale writes. Opening a booking performs no insert.
- [ ] Run the database tests, including rollback preserving the prior publication. Commit the migration and tests.

## 3. Enforce ownership at server entry points

- [ ] Add src/lib/consultations/service.test.ts covering signed-out users, ordinary patients invoking clinician actions, a different admin identity, guessed booking IDs, unlinked guests and verified guest claim. Confirm failure before implementing.
- [ ] Create src/lib/consultations/service.ts and src/app/actions/consultations.ts. Guard every clinician operation with the existing admin check and a server-configured designated clinician user ID. Validate booking ID, document size and permitted Tiptap nodes and marks. Encrypt before database calls. Return content-free errors.
- [ ] Provide clinician workspace read, prior-note read, save and publish operations. Query prior documented visits by the current booking’s linked user ID and appointment time. Return only date, service and booking ID until a note is opened. Reauthorize the relationship on that read. Unlinked guests have no cross-booking history.
- [ ] Provide a separate readPublishedSummary(bookingId) operation. Resolve identity from the patient session and constrain the query to the owned booking and published field before decrypting. Resolve current ownership on each read so verified guest linkage immediately applies.
- [ ] Run service tests and existing patient-auth tests. Commit once green.

## 4. Build the clinician workspace

- [ ] Mount src/components/dashboard/consultation-workspace.tsx on src/app/dashboard/bookings/[id]/page.tsx. Use the existing rich editor as a reference and restrict formatting to the approved schema. Provide explicit Save, an unsaved-changes warning and conflict feedback. Preserve in-memory edits on failure.
- [ ] Append selected note text to the editable summary draft, preserving existing text and paragraph breaks. Disable the action for an empty selection. Preview the exact draft being published. Editing it again requires a fresh preview.
- [ ] Show previous visits newest first, collapsed beside the editor and in a collapsible section on small screens. Opening history must preserve the active draft.
- [ ] Exercise keyboard selection, repeated appends, canceled preview, simulated save failure, two-tab conflicts and mobile history with fictional records. Commit the workspace.

## 5. Deliver and verify the patient view

- [ ] Update src/app/account/bookings/[id]/page.tsx to render the published summary through the ownership-checked reader. Render text with paragraph breaks. Omit the section for unpublished visits.
- [ ] Document a guest booking, share its summary, verify the matching patient email and open the linked booking. Confirm the visit appears in clinician history at the next appointment. Repeat access checks using another account, an unverified address and the public booking reference. Inspect rendered responses for private content and database rows for ciphertext.
- [ ] Edit the private note and draft after sharing. Verify the original patient publication survives until another share succeeds. Run bun run test, bun run typecheck, bun run lint and bun run build. Record any outstanding environment checks and commit the verified patient view.
