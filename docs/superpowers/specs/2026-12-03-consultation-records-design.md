# Consultation records

Each booking, including a guest booking, can have one consultation. The sole clinician opens it from the dashboard booking page and documents the visit in a Tiptap rich-text editor. Signing in as the designated clinician unlocks the workspace. Patients can read only summaries explicitly shared for their own bookings.

## Approaches

We considered writing each summary from scratch and starting it from selected note text. The clinician chose selection because it reuses relevant passages. Copying creates an independent editable draft and adds a review step before publication. The clinician liked the mockup with prior visits alongside the current note.

## Clinician workflow

Opening a booking does not create a record until the clinician saves documentation. Show the note editor and summary draft together. Add selection to summary appends the selected text without overwriting earlier passages. Preview shows only the proposed patient text. Share publishes a snapshot. Subsequent note or draft edits leave that snapshot intact until the clinician shares again.

Show prior consultations for the linked patient newest first, collapsed by default, labelled with date and service. Opening a previous note preserves the current draft. For an unlinked guest, show only the current booking until account linkage establishes history.

## Access and storage

Keep documentation in a separate booking-linked record with a unique booking ID. Authorize clinician operations on the server against the sole clinician identity. Encrypt note, summary draft and published snapshot on the server with authenticated encryption before database writes. Use fresh nonces and bind ciphertext to the booking and field. Keep versioned keys outside the database, recoverable by the operator. Exclude document contents from logs, analytics and shared caches. Validate editor data and render only supported formatting.

The patient-facing route checks the signed-in account owns the booking before reading its published summary. Keep drafts and private notes out of patient responses and public booking-reference pages. Reuse the existing verified-email guest-booking claim. When the booking is linked, any published summary appears automatically and its consultation joins the clinician’s patient history.

## Proposed implementation details for approval

Use an explicit save action for private work, show unsaved changes and warn before leaving. Preserve edits on save failure and detect stale revisions so a second tab cannot silently overwrite work. Publishing saves the reviewed draft and published snapshot atomically. On small screens keep history in a collapsible section.

## Acceptance

Verify guest documentation before registration and automatic linkage afterward. Verify clinician-only access, cross-patient denial, database ciphertext, selection append, preview, initial share and independent later edits. Verify opening history preserves in-progress work and failed saves or shares accurately report their status.
