-- =====================================================================
-- Booking full-build fix wave: all-mode sync backfill, refund bookkeeping.
--
-- Gateway-only is enforced in the creation path (bookingInput enum,
-- enabledMethods, submitBooking) — NOT by tightening CHECK constraints
-- here, because legacy bank-transfer / awaiting_verification rows must
-- keep updating (confirm, cancel, refund) without tripping the database.
-- - One-shot backfill: future confirmed bookings (all modes) without an
--   event go to the retry queue so the cron creates their Google event
--   (phone/WhatsApp carry call details, no Meet link). Past rows untouched.
-- - Null seed: `refund_amount_minor` defaults on already-cancelled rows so
--   the dashboard refund line never shows a blank on old rows.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Backfill: future confirmed bookings without an event go to the retry
--    queue. Past bookings are history — untouched.
-- ---------------------------------------------------------------------
update public.bookings
   set calendar_status = 'pending'
 where status = 'confirmed'
   and google_event_id is null
   and calendar_status = 'none'
   and end_at > now();

-- ---------------------------------------------------------------------
-- 2. Null seed: cancelled rows whose refund was recorded before the amount
--    column existed get the booking amount, so the dashboard refund line
--    and markRefunded reconcile by reference instead of showing blank.
-- ---------------------------------------------------------------------
update public.bookings
   set refund_amount_minor = amount_minor
 where status = 'cancelled'
   and payment_status = 'refunded'
   and refund_amount_minor is null;
