CREATE TABLE "account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_provider_id_account_id_key" UNIQUE("provider_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "admins" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_config" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "availability_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"on_date" date NOT NULL,
	"is_closed" boolean DEFAULT true NOT NULL,
	"start_time" time,
	"end_time" time,
	"note" text,
	CONSTRAINT "availability_exceptions_order" CHECK ("availability_exceptions"."is_closed" or (
    "availability_exceptions"."start_time" is not null and "availability_exceptions"."end_time" is not null and "availability_exceptions"."end_time" > "availability_exceptions"."start_time"
  )),
	CONSTRAINT "availability_exceptions_quarter_hour" CHECK ("availability_exceptions"."start_time" is null or (
    extract(minute from "availability_exceptions"."start_time") in (0, 15, 30, 45)
    and extract(minute from "availability_exceptions"."end_time") in (0, 15, 30, 45)
  ))
);
--> statement-breakpoint
CREATE TABLE "availability_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"weekday" smallint NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	CONSTRAINT "availability_rules_weekday_check" CHECK ("availability_rules"."weekday" between 1 and 7),
	CONSTRAINT "availability_rules_order" CHECK ("availability_rules"."end_time" > "availability_rules"."start_time"),
	CONSTRAINT "availability_rules_quarter_hour" CHECK (
    extract(minute from "availability_rules"."start_time") in (0, 15, 30, 45)
    and extract(minute from "availability_rules"."end_time") in (0, 15, 30, 45)
    and extract(second from "availability_rules"."start_time") = 0
    and extract(second from "availability_rules"."end_time") = 0
  )
);
--> statement-breakpoint
CREATE TABLE "bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"access_token" text NOT NULL,
	"service_id" uuid,
	"service_name" text NOT NULL,
	"duration_minutes" integer NOT NULL,
	"amount_minor" integer NOT NULL,
	"currency" text DEFAULT 'NGN' NOT NULL,
	"patient_name" text NOT NULL,
	"patient_email" text NOT NULL,
	"patient_phone" text NOT NULL,
	"patient_whatsapp" text,
	"patient_age" integer,
	"patient_gender" text,
	"patient_address" text,
	"reason" text,
	"meeting_mode" text NOT NULL,
	"patient_timezone" text,
	"patient_country" text,
	"user_id" uuid,
	"consent_at" timestamp with time zone NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending_payment' NOT NULL,
	"payment_status" text DEFAULT 'unpaid' NOT NULL,
	"payment_method" text,
	"payment_reference" text,
	"paid_at" timestamp with time zone,
	"meeting_url" text,
	"google_event_id" text,
	"calendar_status" text DEFAULT 'none' NOT NULL,
	"hold_expires_at" timestamp with time zone,
	"reminders_sent" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cancelled_reason" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" text,
	"refund_status" text DEFAULT 'none' NOT NULL,
	"refund_amount_minor" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookings_reference_unique" UNIQUE("reference"),
	CONSTRAINT "bookings_time_order" CHECK ("bookings"."end_at" > "bookings"."start_at"),
	CONSTRAINT "bookings_amount_minor_check" CHECK ("bookings"."amount_minor" >= 0),
	CONSTRAINT "bookings_currency_check" CHECK ("bookings"."currency" in ('NGN', 'USD')),
	CONSTRAINT "bookings_patient_age_check" CHECK ("bookings"."patient_age" between 0 and 130),
	CONSTRAINT "bookings_patient_gender_check" CHECK ("bookings"."patient_gender" in ('Female', 'Male', 'Other', 'Prefer not to say')),
	CONSTRAINT "bookings_meeting_mode_check" CHECK ("bookings"."meeting_mode" in ('meet', 'phone', 'whatsapp')),
	CONSTRAINT "bookings_status_check" CHECK ("bookings"."status" in ('pending_payment', 'awaiting_verification', 'confirmed', 'completed', 'cancelled', 'no_show', 'expired')),
	CONSTRAINT "bookings_payment_status_check" CHECK ("bookings"."payment_status" in ('unpaid', 'pending_verification', 'paid', 'failed', 'refunded', 'waived')),
	CONSTRAINT "bookings_payment_method_check" CHECK ("bookings"."payment_method" in ('paystack', 'flutterwave', 'bank_transfer', 'free')),
	CONSTRAINT "bookings_calendar_status_check" CHECK ("bookings"."calendar_status" in ('none', 'pending', 'synced', 'failed')),
	CONSTRAINT "bookings_refund_status_check" CHECK ("bookings"."refund_status" in ('none', 'pending', 'succeeded', 'failed', 'manual')),
	CONSTRAINT "bookings_refund_amount_minor_check" CHECK ("bookings"."refund_amount_minor" >= 0),
	CONSTRAINT "bookings_cancelled_by_check" CHECK ("bookings"."cancelled_by" in ('patient', 'doctor'))
);
--> statement-breakpoint
CREATE TABLE "consultation_records" (
	"booking_id" uuid PRIMARY KEY NOT NULL,
	"note_ciphertext" text NOT NULL,
	"draft_ciphertext" text NOT NULL,
	"published_ciphertext" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "consultation_records_revision_check" CHECK ("consultation_records"."revision" > 0),
	CONSTRAINT "consultation_records_published_check" CHECK (("consultation_records"."published_ciphertext" is null) = ("consultation_records"."published_at" is null))
);
--> statement-breakpoint
CREATE TABLE "google_oauth_states" (
	"state" text PRIMARY KEY NOT NULL,
	"admin_user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_secrets" (
	"key" text PRIMARY KEY NOT NULL,
	"ciphertext" text NOT NULL,
	"hint" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "password_reset_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_reset_grants_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "password_reset_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"requested_minute" timestamp with time zone NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_reset_requests_user_id_requested_minute_key" UNIQUE("user_id","requested_minute")
);
--> statement-breakpoint
CREATE TABLE "patient_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"full_name" text,
	"age" integer,
	"gender" text,
	"phone" text,
	"address" text,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "patient_profiles_age_check" CHECK ("patient_profiles"."age" between 0 and 130),
	CONSTRAINT "patient_profiles_gender_check" CHECK ("patient_profiles"."gender" in ('Female', 'Male', 'Other', 'Prefer not to say'))
);
--> statement-breakpoint
CREATE TABLE "payment_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"event_type" text,
	"reference" text,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"excerpt" text DEFAULT '' NOT NULL,
	"cover_url" text,
	"cover_alt" text,
	"content_html" text DEFAULT '' NOT NULL,
	"content_json" jsonb,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone,
	"category" text,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"seo_title" text,
	"seo_description" text,
	"reading_minutes" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posts_slug_unique" UNIQUE("slug"),
	CONSTRAINT "posts_status_check" CHECK ("posts"."status" in ('draft', 'published'))
);
--> statement-breakpoint
CREATE TABLE "private_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"buffer_minutes" integer DEFAULT 10 NOT NULL,
	"min_notice_hours" integer DEFAULT 6 NOT NULL,
	"max_advance_days" integer DEFAULT 60 NOT NULL,
	"hold_minutes" integer DEFAULT 20 NOT NULL,
	"bank_hold_hours" integer DEFAULT 24 NOT NULL,
	"default_meet_url" text,
	"phone_instructions" text,
	"payments" jsonb DEFAULT '{"paystack":false,"flutterwave":false,"display_mode":"both"}'::jsonb NOT NULL,
	"bank_details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"google_calendar" jsonb,
	"notify" jsonb DEFAULT '{"email":true,"whatsapp":false,"reminder_hours":[24,1]}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "private_settings_id_check" CHECK ("private_settings"."id" = 1),
	CONSTRAINT "private_settings_buffer_minutes_check" CHECK ("private_settings"."buffer_minutes" between 0 and 120),
	CONSTRAINT "private_settings_min_notice_hours_check" CHECK ("private_settings"."min_notice_hours" between 0 and 720),
	CONSTRAINT "private_settings_max_advance_days_check" CHECK ("private_settings"."max_advance_days" between 1 and 365),
	CONSTRAINT "private_settings_hold_minutes_check" CHECK ("private_settings"."hold_minutes" between 5 and 240),
	CONSTRAINT "private_settings_bank_hold_hours_check" CHECK ("private_settings"."bank_hold_hours" between 1 and 168)
);
--> statement-breakpoint
CREATE TABLE "seed_versions" (
	"version" integer PRIMARY KEY NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"duration_minutes" integer NOT NULL,
	"price_ngn_kobo" integer NOT NULL,
	"price_usd_cents" integer NOT NULL,
	"modes" text[] DEFAULT array['meet', 'whatsapp'] NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "services_slug_unique" UNIQUE("slug"),
	CONSTRAINT "services_duration_quarter_hour" CHECK ("services"."duration_minutes" between 15 and 480 and "services"."duration_minutes" % 15 = 0),
	CONSTRAINT "services_price_ngn_kobo_check" CHECK ("services"."price_ngn_kobo" >= 0),
	CONSTRAINT "services_price_usd_cents_check" CHECK ("services"."price_usd_cents" >= 0),
	CONSTRAINT "services_modes_check" CHECK (cardinality("services"."modes") >= 1 and "services"."modes" <@ array['meet', 'phone', 'whatsapp'])
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" uuid NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "site_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"doctor_name" text DEFAULT 'Dr Olawole Olawale Martins' NOT NULL,
	"short_name" text DEFAULT 'Dr Olawole' NOT NULL,
	"post_nominals" text DEFAULT 'MBBS' NOT NULL,
	"specialty" text DEFAULT 'Resident Doctor in Family Medicine' NOT NULL,
	"headline" text DEFAULT 'Know the facts. Live healthier.' NOT NULL,
	"tagline" text DEFAULT 'Clear, evidence-based guidance on prevention, chronic conditions and everyday health, in plain language.' NOT NULL,
	"short_bio" text DEFAULT '' NOT NULL,
	"about_html" text DEFAULT '' NOT NULL,
	"credentials" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"experience" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"education" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"interests" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approach" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"engagements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mdcn_number" text,
	"photo_url" text,
	"contact_email" text,
	"phone" text,
	"whatsapp_number" text,
	"location" text,
	"socials" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"seo_description" text,
	"timezone" text DEFAULT 'Africa/Lagos' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_settings_id_check" CHECK ("site_settings"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admins" ADD CONSTRAINT "admins_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultation_records" ADD CONSTRAINT "consultation_records_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_oauth_states" ADD CONSTRAINT "google_oauth_states_admin_user_id_user_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_reset_grants" ADD CONSTRAINT "password_reset_grants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_reset_requests" ADD CONSTRAINT "password_reset_requests_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patient_profiles" ADD CONSTRAINT "patient_profiles_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_user_id_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "availability_exceptions_date_idx" ON "availability_exceptions" USING btree ("on_date");--> statement-breakpoint
CREATE INDEX "bookings_start_idx" ON "bookings" USING btree ("start_at");--> statement-breakpoint
CREATE INDEX "bookings_status_idx" ON "bookings" USING btree ("status");--> statement-breakpoint
CREATE INDEX "bookings_email_idx" ON "bookings" USING btree (lower("patient_email"));--> statement-breakpoint
CREATE INDEX "bookings_user_idx" ON "bookings" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "password_reset_grants_active_user_idx" ON "password_reset_grants" USING btree ("user_id") WHERE "password_reset_grants"."used_at" is null;--> statement-breakpoint
CREATE INDEX "password_reset_requests_user_time_idx" ON "password_reset_requests" USING btree ("user_id","requested_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payment_events_reference_idx" ON "payment_events" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "posts_published_idx" ON "posts" USING btree ("published_at" DESC NULLS LAST) WHERE "posts"."status" = 'published';--> statement-breakpoint
CREATE INDEX "session_user_id_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_email_lower_idx" ON "user" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");