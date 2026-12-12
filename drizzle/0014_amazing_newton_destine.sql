ALTER TABLE "bookings" ADD COLUMN "calendar_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint

-- Legacy bank-transfer holds: a claimed transfer must not block its time
-- forever. awaiting_verification rows expire once their hold lapses, exactly
-- like unpaid gateway holds.
CREATE OR REPLACE FUNCTION public.expire_stale_holds()
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.bookings
     SET status = 'expired', payment_status = 'unpaid', hold_expires_at = NULL
   WHERE status IN ('pending_payment', 'awaiting_verification')
     AND hold_expires_at IS NOT NULL
     AND hold_expires_at < now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;