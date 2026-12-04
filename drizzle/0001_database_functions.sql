CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
ALTER TABLE public.bookings ADD CONSTRAINT no_double_booking
  EXCLUDE USING gist (tstzrange(start_at, end_at, '[)') WITH &&)
  WHERE (status IN ('pending_payment', 'awaiting_verification', 'confirmed'));
--> statement-breakpoint

CREATE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER site_settings_updated BEFORE UPDATE ON public.site_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER private_settings_updated BEFORE UPDATE ON public.private_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER services_updated BEFORE UPDATE ON public.services
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER bookings_updated BEFORE UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER posts_updated BEFORE UPDATE ON public.posts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER patient_profiles_updated BEFORE UPDATE ON public.patient_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.set_updated_at() FROM PUBLIC;
--> statement-breakpoint

CREATE FUNCTION public.expire_stale_holds()
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.bookings
     SET status = 'expired', payment_status = 'unpaid'
   WHERE status = 'pending_payment'
     AND hold_expires_at IS NOT NULL
     AND hold_expires_at < now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.expire_stale_holds() FROM PUBLIC;
--> statement-breakpoint

CREATE FUNCTION public.set_date_hours(p_on_date date, p_is_closed boolean, p_windows jsonb, p_note text)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Serializes complete replacements, including dates with no existing rows.
  PERFORM pg_advisory_xact_lock(1827340652, p_on_date - DATE '2000-01-01');
  DELETE FROM public.availability_exceptions WHERE on_date = p_on_date;

  IF p_is_closed THEN
    INSERT INTO public.availability_exceptions (on_date, is_closed, start_time, end_time, note)
    VALUES (p_on_date, true, NULL, NULL, nullif(p_note, ''));
  ELSE
    INSERT INTO public.availability_exceptions (on_date, is_closed, start_time, end_time, note)
    SELECT p_on_date, false, (w->>'start_time')::time, (w->>'end_time')::time, nullif(p_note, '')
    FROM jsonb_array_elements(p_windows) AS w;
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.set_date_hours(date, boolean, jsonb, text) FROM PUBLIC;
--> statement-breakpoint

CREATE FUNCTION public.claim_password_reset_request(
  p_user_id uuid,
  p_cooldown_seconds integer DEFAULT 60,
  p_daily_cap integer DEFAULT 5,
  p_retention_days integer DEFAULT 7
)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
BEGIN
  IF p_cooldown_seconds < 0 OR p_daily_cap < 1 OR p_retention_days < 1 THEN
    RAISE EXCEPTION 'invalid password reset rate limit configuration';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  v_now := clock_timestamp();

  DELETE FROM public.password_reset_requests
   WHERE user_id = p_user_id
     AND requested_at < v_now - make_interval(days => p_retention_days);

  IF EXISTS (
    SELECT 1
      FROM public.password_reset_requests
     WHERE user_id = p_user_id
       AND requested_at > v_now - make_interval(secs => p_cooldown_seconds)
  ) THEN
    RETURN 'cooldown';
  END IF;

  IF (
    SELECT count(*)
      FROM public.password_reset_requests
     WHERE user_id = p_user_id
       AND requested_at > v_now - interval '24 hours'
  ) >= p_daily_cap THEN
    RETURN 'daily_cap';
  END IF;

  INSERT INTO public.password_reset_requests (user_id, requested_minute, requested_at)
  VALUES (p_user_id, date_trunc('minute', v_now), v_now)
  ON CONFLICT (user_id, requested_minute) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'cooldown';
  END IF;
  RETURN 'allowed';
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.claim_password_reset_request(uuid, integer, integer, integer) FROM PUBLIC;
--> statement-breakpoint

CREATE FUNCTION public.save_consultation_record(
  p_booking_id uuid,
  p_expected_revision integer,
  p_note_ciphertext text,
  p_draft_ciphertext text,
  p_published_ciphertext text
)
RETURNS TABLE (revision integer, published_at timestamptz)
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_expected_revision = 0 THEN
    RETURN QUERY
      INSERT INTO public.consultation_records AS recorded (
        booking_id, note_ciphertext, draft_ciphertext, published_ciphertext, published_at
      )
      VALUES (
        p_booking_id, p_note_ciphertext, p_draft_ciphertext, p_published_ciphertext,
        CASE WHEN p_published_ciphertext IS NOT NULL THEN statement_timestamp() END
      )
      ON CONFLICT (booking_id) DO NOTHING
      RETURNING recorded.revision, recorded.published_at;
  ELSE
    RETURN QUERY
      UPDATE public.consultation_records AS recorded
      SET note_ciphertext = p_note_ciphertext,
          draft_ciphertext = p_draft_ciphertext,
          published_ciphertext = coalesce(p_published_ciphertext, recorded.published_ciphertext),
          published_at = CASE WHEN p_published_ciphertext IS NULL THEN recorded.published_at ELSE statement_timestamp() END,
          revision = recorded.revision + 1
      WHERE recorded.booking_id = p_booking_id AND recorded.revision = p_expected_revision
      RETURNING recorded.revision, recorded.published_at;
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.save_consultation_record(uuid, integer, text, text, text) FROM PUBLIC;
