import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { Booking, ContentPillar, PatientGender, Post, PrivateSettings, Service, SiteSettings, SubscriberStatus, VideoPlatform } from "../types";
import type { KeywordMarket, KeywordMetrics } from "../seo/keyword-types";
import { MAX_MEDIA_SIZE, MEDIA_TYPES, type MediaType } from "../media/types";
import { PLATFORMS, TARGET_KINDS, type AccountStatus, type Platform, type PostStatus, type TargetKind, type TargetStatus } from "../social/types";

// PostgreSQL emits timestamps with a space separator. The application row
// types use ISO timestamps for scheduling, calendar and notification logic.
const isoTimestamp = customType<{ data: string; driverData: string }>({
  dataType: () => "timestamp with time zone",
  fromDriver: (value) => new Date(value).toISOString(),
});
const createdAt = () => isoTimestamp("created_at").notNull().default(sql`now()`);
const updatedAt = () => isoTimestamp("updated_at").notNull().default(sql`now()`);
const authTimestamp = (name: string) => timestamp(name, { withTimezone: true });

export const user = pgTable("user", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text(),
  createdAt: authTimestamp("created_at").notNull().defaultNow(),
  updatedAt: authTimestamp("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("user_email_lower_idx").on(sql`lower(${t.email})`)]);

export const session = pgTable("session", {
  id: uuid().primaryKey().defaultRandom(),
  token: text().notNull().unique(),
  expiresAt: authTimestamp("expires_at").notNull(),
  createdAt: authTimestamp("created_at").notNull().defaultNow(),
  updatedAt: authTimestamp("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
}, (t) => [index("session_user_id_idx").on(t.userId)]);

export const account = pgTable("account", {
  id: uuid().primaryKey().defaultRandom(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: authTimestamp("access_token_expires_at"),
  refreshTokenExpiresAt: authTimestamp("refresh_token_expires_at"),
  scope: text(),
  password: text(),
  createdAt: authTimestamp("created_at").notNull().defaultNow(),
  updatedAt: authTimestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("account_user_id_idx").on(t.userId),
  unique("account_provider_id_account_id_key").on(t.providerId, t.accountId),
]);

export const verification = pgTable("verification", {
  id: uuid().primaryKey().defaultRandom(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: authTimestamp("expires_at").notNull(),
  createdAt: authTimestamp("created_at").notNull().defaultNow(),
  updatedAt: authTimestamp("updated_at").notNull().defaultNow(),
}, (t) => [index("verification_identifier_idx").on(t.identifier)]);

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
}));
export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, { fields: [session.userId], references: [user.id] }),
}));
export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, { fields: [account.userId], references: [user.id] }),
}));

export const appConfig = pgTable("app_config", {
  key: text().primaryKey(),
  value: text().notNull(),
});

export const admins = pgTable("admins", {
  user_id: uuid().primaryKey().references(() => user.id, { onDelete: "cascade" }),
  created_at: createdAt(),
});

export const media = pgTable("media", {
  id: uuid().primaryKey(),
  object_key: text().notNull().unique(),
  uploaded_by: uuid().notNull().references(() => user.id, { onDelete: "restrict" }),
  name: text().notNull(),
  content_type: text().$type<MediaType>().notNull(),
  size: integer().notNull(),
  alt: text().notNull().default(""),
  object_etag: text(),
  created_at: createdAt(),
  completed_at: isoTimestamp("completed_at"),
}, (t) => [
  check("media_editorial_key_check", sql`${t.object_key} = 'editorial/' || ${t.id}::text`),
  check("media_type_check", sql`${t.content_type} in (${sql.join(MEDIA_TYPES.map((type) => sql.raw(`'${type}'`)), sql`, `)})`),
  check("media_size_check", sql`${t.size} between 1 and ${sql.raw(String(MAX_MEDIA_SIZE))}`),
  check("media_completion_check", sql`${t.completed_at} is null or ${t.object_etag} is not null`),
  index("media_completed_order_idx").on(t.created_at.desc(), t.id.desc()).where(sql`${t.completed_at} is not null`),
]);

export const siteSettings = pgTable("site_settings", {
  id: smallint().primaryKey().default(1),
  doctor_name: text().notNull().default("Dr Olawole Olawale Martins"),
  short_name: text().notNull().default("Dr Olawole"),
  post_nominals: text().notNull().default("MBBS"),
  specialty: text().notNull().default("Resident Doctor in Family Medicine"),
  headline: text().notNull().default("Know the facts. Live healthier."),
  tagline: text().notNull().default("Clear, evidence-based guidance on prevention, chronic conditions and everyday health, in plain language."),
  short_bio: text().notNull().default(""),
  about_html: text().notNull().default(""),
  credentials: jsonb().$type<SiteSettings["credentials"]>().notNull().default([]),
  experience: jsonb().$type<SiteSettings["experience"]>().notNull().default([]),
  education: jsonb().$type<SiteSettings["education"]>().notNull().default([]),
  interests: jsonb().$type<SiteSettings["interests"]>().notNull().default([]),
  approach: jsonb().$type<SiteSettings["approach"]>().notNull().default([]),
  engagements: jsonb().$type<SiteSettings["engagements"]>().notNull().default([]),
  mdcn_number: text(),
  photo_url: text(),
  contact_email: text(),
  phone: text(),
  whatsapp_number: text(),
  location: text(),
  socials: jsonb().$type<SiteSettings["socials"]>().notNull().default({}),
  seo_description: text(),
  timezone: text().notNull().default("Africa/Lagos"),
  speaking: jsonb().$type<SiteSettings["speaking"]>().notNull().default({
    topics: [], formats: [], past: [], media_kit_url: null, enquiry_email: null,
  }),
  updated_at: updatedAt(),
}, (t) => [check("site_settings_id_check", sql`${t.id} = 1`)]);

export const privateSettings = pgTable("private_settings", {
  id: smallint().primaryKey().default(1),
  buffer_minutes: integer().notNull().default(10),
  min_notice_hours: integer().notNull().default(6),
  max_advance_days: integer().notNull().default(60),
  hold_minutes: integer().notNull().default(20),
  bank_hold_hours: integer().notNull().default(24),
  default_meet_url: text(),
  phone_instructions: text(),
  payments: jsonb().$type<PrivateSettings["payments"]>().notNull().default({
    paystack: false, flutterwave: false, display_mode: "both",
  }),
  bank_details: jsonb().$type<PrivateSettings["bank_details"]>().notNull().default({}),
  google_calendar: jsonb().$type<NonNullable<PrivateSettings["google_calendar"]>>(),
  notify: jsonb().$type<PrivateSettings["notify"]>().notNull().default({
    email: true, whatsapp: false, reminder_hours: [24, 1],
  }),
  updated_at: updatedAt(),
}, (t) => [
  check("private_settings_id_check", sql`${t.id} = 1`),
  check("private_settings_buffer_minutes_check", sql`${t.buffer_minutes} between 0 and 120`),
  check("private_settings_min_notice_hours_check", sql`${t.min_notice_hours} between 0 and 720`),
  check("private_settings_max_advance_days_check", sql`${t.max_advance_days} between 1 and 365`),
  check("private_settings_hold_minutes_check", sql`${t.hold_minutes} between 5 and 240`),
  check("private_settings_bank_hold_hours_check", sql`${t.bank_hold_hours} between 1 and 168`),
]);

export const aiSettings = pgTable("ai_settings", {
  id: smallint().primaryKey().default(1),
  provider: text().notNull(),
  protocol: text().notNull(),
  model: text().notNull(),
  updated_at: updatedAt(),
}, (t) => [
  check("ai_settings_id_check", sql`${t.id} = 1`),
  check("ai_settings_provider_check", sql`${t.provider} in ('opencode-zen', 'opencode-go', 'openrouter')`),
  check("ai_settings_protocol_check", sql`${t.protocol} in ('chat', 'responses')`),
]);

export const integrationSecrets = pgTable("integration_secrets", {
  key: text().primaryKey(),
  ciphertext: text().notNull(),
  hint: text(),
  updated_at: updatedAt(),
});

export const services = pgTable("services", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  slug: text().notNull().unique(),
  summary: text().notNull().default(""),
  description: text().notNull().default(""),
  duration_minutes: integer().notNull(),
  price_ngn_kobo: integer().notNull(),
  price_usd_cents: integer().notNull(),
  modes: text().array().$type<Service["modes"]>().notNull().default(sql`array['meet', 'whatsapp']`),
  is_active: boolean().notNull().default(true),
  sort_order: integer().notNull().default(0),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  check("services_duration_quarter_hour", sql`${t.duration_minutes} between 15 and 480 and ${t.duration_minutes} % 15 = 0`),
  check("services_price_ngn_kobo_check", sql`${t.price_ngn_kobo} >= 0`),
  check("services_price_usd_cents_check", sql`${t.price_usd_cents} >= 0`),
  check("services_modes_check", sql`cardinality(${t.modes}) >= 1 and ${t.modes} <@ array['meet', 'phone', 'whatsapp']`),
]);

export const availabilityRules = pgTable("availability_rules", {
  id: uuid().primaryKey().defaultRandom(),
  weekday: smallint().notNull(),
  start_time: time().notNull(),
  end_time: time().notNull(),
}, (t) => [
  check("availability_rules_weekday_check", sql`${t.weekday} between 1 and 7`),
  check("availability_rules_order", sql`${t.end_time} > ${t.start_time}`),
  check("availability_rules_quarter_hour", sql`
    extract(minute from ${t.start_time}) in (0, 15, 30, 45)
    and extract(minute from ${t.end_time}) in (0, 15, 30, 45)
    and extract(second from ${t.start_time}) = 0
    and extract(second from ${t.end_time}) = 0
  `),
]);

export const availabilityExceptions = pgTable("availability_exceptions", {
  id: uuid().primaryKey().defaultRandom(),
  on_date: date().notNull(),
  is_closed: boolean().notNull().default(true),
  start_time: time(),
  end_time: time(),
  note: text(),
}, (t) => [
  index("availability_exceptions_date_idx").on(t.on_date),
  check("availability_exceptions_order", sql`${t.is_closed} or (
    ${t.start_time} is not null and ${t.end_time} is not null and ${t.end_time} > ${t.start_time}
  )`),
  check("availability_exceptions_quarter_hour", sql`${t.start_time} is null or (
    extract(minute from ${t.start_time}) in (0, 15, 30, 45)
    and extract(minute from ${t.end_time}) in (0, 15, 30, 45)
  )`),
]);

// The no_double_booking GiST exclusion constraint is maintained in SQL.
// Drizzle Kit generates the remaining table constraints and indexes here.
export const bookings = pgTable("bookings", {
  id: uuid().primaryKey().defaultRandom(),
  reference: text().notNull().unique(),
  access_token: text().notNull(),
  service_id: uuid().references(() => services.id, { onDelete: "set null" }),
  service_name: text().notNull(),
  duration_minutes: integer().notNull(),
  amount_minor: integer().notNull(),
  currency: text().$type<Booking["currency"]>().notNull().default("NGN"),
  patient_name: text().notNull(),
  patient_email: text().notNull(),
  patient_phone: text().notNull(),
  patient_whatsapp: text(),
  patient_age: integer(),
  patient_gender: text().$type<PatientGender>(),
  patient_address: text(),
  reason: text(),
  meeting_mode: text().$type<Booking["meeting_mode"]>().notNull(),
  patient_timezone: text(),
  patient_country: text(),
  user_id: uuid().references(() => user.id, { onDelete: "set null" }),
  consent_at: isoTimestamp().notNull(),
  start_at: isoTimestamp().notNull(),
  end_at: isoTimestamp().notNull(),
  status: text().$type<Booking["status"]>().notNull().default("pending_payment"),
  payment_status: text().$type<Booking["payment_status"]>().notNull().default("unpaid"),
  payment_method: text().$type<NonNullable<Booking["payment_method"]>>(),
  payment_reference: text(),
  paid_at: isoTimestamp(),
  meeting_url: text(),
  google_event_id: text(),
  calendar_status: text().$type<Booking["calendar_status"]>().notNull().default("none"),
  calendar_attempts: integer().notNull().default(0),
  hold_expires_at: isoTimestamp(),
  reminders_sent: jsonb().$type<Booking["reminders_sent"]>().notNull().default({}),
  cancelled_reason: text(),
  cancelled_at: isoTimestamp(),
  cancelled_by: text().$type<NonNullable<Booking["cancelled_by"]>>(),
  refund_status: text().$type<Booking["refund_status"]>().notNull().default("none"),
  refund_amount_minor: integer(),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  index("bookings_start_idx").on(t.start_at),
  index("bookings_status_idx").on(t.status),
  index("bookings_email_idx").on(sql`lower(${t.patient_email})`),
  index("bookings_user_idx").on(t.user_id),
  check("bookings_time_order", sql`${t.end_at} > ${t.start_at}`),
  check("bookings_amount_minor_check", sql`${t.amount_minor} >= 0`),
  check("bookings_currency_check", sql`${t.currency} in ('NGN', 'USD')`),
  check("bookings_patient_age_check", sql`${t.patient_age} between 0 and 130`),
  check("bookings_patient_gender_check", sql`${t.patient_gender} in ('Female', 'Male', 'Other', 'Prefer not to say')`),
  check("bookings_meeting_mode_check", sql`${t.meeting_mode} in ('meet', 'phone', 'whatsapp')`),
  check("bookings_status_check", sql`${t.status} in ('pending_payment', 'awaiting_verification', 'confirmed', 'completed', 'cancelled', 'no_show', 'expired')`),
  check("bookings_payment_status_check", sql`${t.payment_status} in ('unpaid', 'pending_verification', 'paid', 'failed', 'refunded', 'waived')`),
  check("bookings_payment_method_check", sql`${t.payment_method} in ('paystack', 'flutterwave', 'bank_transfer', 'free')`),
  check("bookings_calendar_status_check", sql`${t.calendar_status} in ('none', 'pending', 'synced', 'failed')`),
  check("bookings_refund_status_check", sql`${t.refund_status} in ('none', 'pending', 'succeeded', 'failed', 'manual')`),
  check("bookings_refund_amount_minor_check", sql`${t.refund_amount_minor} >= 0`),
  check("bookings_cancelled_by_check", sql`${t.cancelled_by} in ('patient', 'doctor')`),
]);

export const posts = pgTable("posts", {
  id: uuid().primaryKey().defaultRandom(),
  slug: text().notNull().unique(),
  title: text().notNull(),
  excerpt: text().notNull().default(""),
  cover_url: text(),
  cover_media_id: uuid().references(() => media.id, { onDelete: "set null" }),
  cover_alt: text(),
  content_html: text().notNull().default(""),
  content_json: jsonb(),
  status: text().$type<Post["status"]>().notNull().default("draft"),
  published_at: isoTimestamp(),
  category: text(),
  tags: text().array().notNull().default(sql`'{}'`),
  seo_title: text(),
  seo_description: text(),
  og_title: text(),
  og_description: text(),
  og_image_url: text(),
  reading_minutes: integer().notNull().default(1),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  index("posts_published_idx").on(t.published_at.desc()).where(sql`${t.status} = 'published'`),
  check("posts_status_check", sql`${t.status} in ('draft', 'published')`),
]);

export const paymentEvents = pgTable("payment_events", {
  id: uuid().primaryKey().defaultRandom(),
  provider: text().notNull(),
  event_type: text(),
  reference: text(),
  payload: jsonb().notNull(),
  created_at: createdAt(),
}, (t) => [index("payment_events_reference_idx").on(t.reference)]);

export const patientProfiles = pgTable("patient_profiles", {
  user_id: uuid().primaryKey().references(() => user.id, { onDelete: "cascade" }),
  full_name: text(),
  age: integer(),
  gender: text().$type<PatientGender>(),
  phone: text(),
  address: text(),
  email: text(),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  check("patient_profiles_age_check", sql`${t.age} between 0 and 130`),
  check("patient_profiles_gender_check", sql`${t.gender} in ('Female', 'Male', 'Other', 'Prefer not to say')`),
]);

export const googleOauthStates = pgTable("google_oauth_states", {
  state: text().primaryKey(),
  admin_user_id: uuid().notNull().references(() => user.id, { onDelete: "cascade" }),
  expires_at: isoTimestamp().notNull(),
  created_at: createdAt(),
});

export const passwordResetGrants = pgTable("password_reset_grants", {
  id: uuid().primaryKey().defaultRandom(),
  user_id: uuid().notNull().references(() => user.id, { onDelete: "cascade" }),
  token_hash: text().notNull().unique(),
  expires_at: isoTimestamp().notNull(),
  used_at: isoTimestamp(),
  created_at: createdAt(),
}, (t) => [
  index("password_reset_grants_active_user_idx").on(t.user_id).where(sql`${t.used_at} is null`),
]);

export const passwordResetRequests = pgTable("password_reset_requests", {
  id: uuid().primaryKey().defaultRandom(),
  user_id: uuid().notNull().references(() => user.id, { onDelete: "cascade" }),
  requested_minute: isoTimestamp().notNull(),
  requested_at: isoTimestamp().notNull().default(sql`now()`),
}, (t) => [
  unique("password_reset_requests_user_id_requested_minute_key").on(t.user_id, t.requested_minute),
  index("password_reset_requests_user_time_idx").on(t.user_id, t.requested_at.desc()),
]);

export const consultationRecords = pgTable("consultation_records", {
  booking_id: uuid().primaryKey().references(() => bookings.id, { onDelete: "restrict" }),
  note_ciphertext: text().notNull(),
  draft_ciphertext: text().notNull(),
  published_ciphertext: text(),
  revision: integer().notNull().default(1),
  published_at: isoTimestamp(),
}, (t) => [
  check("consultation_records_revision_check", sql`${t.revision} > 0`),
  check("consultation_records_published_check", sql`(${t.published_ciphertext} is null) = (${t.published_at} is null)`),
]);

export const seedVersions = pgTable("seed_versions", {
  version: integer().primaryKey(),
  applied_at: isoTimestamp().notNull().default(sql`now()`),
});

export const authAttemptLimits = pgTable("auth_attempt_limits", {
  key: text().primaryKey(),
  attempts: integer().notNull(),
  expires_at: isoTimestamp().notNull(),
}, (t) => [index("auth_attempt_limits_expiry_idx").on(t.expires_at)]);

export const keywordResearchCache = pgTable("keyword_research_cache", {
  countryCode: integer("country_code").notNull(),
  languageCode: text("language_code").notNull(),
  query: text().notNull(),
  target: jsonb().$type<KeywordMarket>().notNull(),
  keywords: jsonb().$type<KeywordMetrics[]>().notNull(),
  fetchedAt: isoTimestamp("fetched_at").notNull().default(sql`now()`),
}, (table) => [primaryKey({ columns: [table.countryCode, table.languageCode, table.query] })]);

// --- Social media studio ---

type SocialProvider = "composio" | "direct";
type SocialSource = "dashboard" | "api" | "mcp" | "article" | "assistant" | "rss";
type IdeaStatus = "inbox" | "used" | "archived";
type InboxKind = "comment" | "dm" | "mention" | "review";
type WebhookDeliveryStatus = "pending" | "delivered" | "failed";

const inList = (values: readonly string[]) =>
  sql.join(values.map((value) => sql.raw(`'${value}'`)), sql`, `);

export const socialAccounts = pgTable("social_accounts", {
  id: uuid().primaryKey().defaultRandom(),
  platform: text().$type<Platform>().notNull(),
  provider: text().$type<SocialProvider>().notNull(),
  connected_account_id: text().notNull(),
  external_id: text(),
  display_name: text().notNull().default(""),
  username: text(),
  avatar_url: text(),
  status: text().$type<AccountStatus>().notNull().default("connected"),
  capabilities: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  access_token_ciphertext: text(),
  refresh_token_ciphertext: text(),
  token_expires_at: isoTimestamp(),
  metadata: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  unique("social_accounts_provider_connected_account_id_key").on(t.provider, t.connected_account_id),
  check("social_accounts_platform_check", sql`${t.platform} in (${inList(PLATFORMS)})`),
  check("social_accounts_provider_check", sql`${t.provider} in ('composio', 'direct')`),
  check("social_accounts_status_check", sql`${t.status} in ('connected', 'expired', 'error', 'disabled')`),
]);

export const socialOauthStates = pgTable("social_oauth_states", {
  state: text().primaryKey(),
  platform: text().$type<Platform>().notNull(),
  admin_user_id: uuid().notNull().references(() => user.id, { onDelete: "cascade" }),
  code_verifier: text(),
  expires_at: isoTimestamp().notNull(),
  created_at: createdAt(),
}, (t) => [
  check("social_oauth_states_platform_check", sql`${t.platform} in (${inList(PLATFORMS)})`),
]);

export const socialPosts = pgTable("social_posts", {
  id: uuid().primaryKey().defaultRandom(),
  title: text().notNull().default(""),
  body: text().notNull().default(""),
  link_url: text(),
  status: text().$type<PostStatus>().notNull().default("draft"),
  scheduled_at: isoTimestamp(),
  timezone: text().notNull().default("Africa/Lagos"),
  article_id: uuid().references(() => posts.id, { onDelete: "set null" }),
  source: text().$type<SocialSource>().notNull().default("dashboard"),
  tags: text().array().notNull().default(sql`'{}'`),
  idempotency_key: text().unique(),
  recycle_every_days: integer(),
  recycled_from: uuid().references((): AnyPgColumn => socialPosts.id, { onDelete: "set null" }),
  metadata: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  index("social_posts_status_scheduled_at_idx").on(t.status, t.scheduled_at),
  check("social_posts_status_check", sql`${t.status} in ('idea', 'draft', 'ready', 'scheduled', 'publishing', 'published', 'partially_published', 'failed', 'cancelled')`),
  check("social_posts_source_check", sql`${t.source} in ('dashboard', 'api', 'mcp', 'article', 'assistant', 'rss')`),
]);

export const socialPostTargets = pgTable("social_post_targets", {
  id: uuid().primaryKey().defaultRandom(),
  post_id: uuid().notNull().references(() => socialPosts.id, { onDelete: "cascade" }),
  account_id: uuid().references(() => socialAccounts.id, { onDelete: "set null" }),
  platform: text().$type<Platform>().notNull(),
  kind: text().$type<TargetKind>().notNull(),
  content: text().notNull().default(""),
  title: text(),
  options: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  status: text().$type<TargetStatus>().notNull().default("draft"),
  scheduled_at: isoTimestamp(),
  provider: text().$type<SocialProvider>(),
  provider_post_id: text(),
  provider_url: text(),
  error: text(),
  attempts: integer().notNull().default(0),
  next_attempt_at: isoTimestamp(),
  published_at: isoTimestamp(),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  unique("social_post_targets_post_id_account_id_kind_key").on(t.post_id, t.account_id, t.kind),
  index("social_post_targets_status_next_attempt_at_idx").on(t.status, t.next_attempt_at),
  check("social_post_targets_platform_check", sql`${t.platform} in (${inList(PLATFORMS)})`),
  check("social_post_targets_kind_check", sql`${t.kind} in (${inList(TARGET_KINDS)})`),
  check("social_post_targets_status_check", sql`${t.status} in ('draft', 'scheduled', 'publishing', 'published', 'failed', 'skipped', 'cancelled')`),
  check("social_post_targets_provider_check", sql`${t.provider} in ('composio', 'direct')`),
]);

export const socialPostMedia = pgTable("social_post_media", {
  id: uuid().primaryKey().defaultRandom(),
  post_id: uuid().notNull().references(() => socialPosts.id, { onDelete: "cascade" }),
  media_id: uuid().notNull().references(() => media.id, { onDelete: "restrict" }),
  position: smallint().notNull().default(0),
  alt: text().notNull().default(""),
}, (t) => [unique("social_post_media_post_id_media_id_key").on(t.post_id, t.media_id)]);

export const socialScheduleSlots = pgTable("social_schedule_slots", {
  id: uuid().primaryKey().defaultRandom(),
  weekday: smallint().notNull(),
  time: time().notNull(),
  platform: text().$type<Platform>(),
  account_id: uuid().references(() => socialAccounts.id, { onDelete: "set null" }),
  capacity: smallint().notNull().default(1),
  active: boolean().notNull().default(true),
}, (t) => [
  check("social_schedule_slots_weekday_check", sql`${t.weekday} between 1 and 7`),
  check("social_schedule_slots_capacity_check", sql`${t.capacity} > 0`),
  check("social_schedule_slots_platform_check", sql`${t.platform} is null or ${t.platform} in (${inList(PLATFORMS)})`),
]);

export const socialIdeas = pgTable("social_ideas", {
  id: uuid().primaryKey().defaultRandom(),
  title: text().notNull(),
  notes: text().notNull().default(""),
  platforms: text().array().$type<Platform[]>().notNull().default(sql`'{}'`),
  status: text().$type<IdeaStatus>().notNull().default("inbox"),
  tags: text().array().notNull().default(sql`'{}'`),
  used_at: isoTimestamp(),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  check("social_ideas_status_check", sql`${t.status} in ('inbox', 'used', 'archived')`),
]);

export const socialFeeds = pgTable("social_feeds", {
  id: uuid().primaryKey().defaultRandom(),
  url: text().notNull().unique(),
  title: text().notNull().default(""),
  targets: jsonb().$type<unknown[]>().notNull().default([]),
  template: text().notNull().default(""),
  active: boolean().notNull().default(true),
  last_checked_at: isoTimestamp(),
  last_seen_guid: text(),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const socialTemplates = pgTable("social_templates", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  kind: text().notNull().default("post"),
  body: text().notNull().default(""),
  platforms: text().array().$type<Platform[]>().notNull().default(sql`'{}'`),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const socialHashtagSets = pgTable("social_hashtag_sets", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  tags: text().array().notNull().default(sql`'{}'`),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const socialAnalytics = pgTable("social_analytics", {
  id: uuid().primaryKey().defaultRandom(),
  target_id: uuid().notNull().references(() => socialPostTargets.id, { onDelete: "cascade" }),
  bucket: date().notNull(),
  metrics: jsonb().$type<Record<string, number>>().notNull().default({}),
  raw: jsonb(),
  captured_at: isoTimestamp("captured_at").notNull().default(sql`now()`),
}, (t) => [
  unique("social_analytics_target_id_bucket_key").on(t.target_id, t.bucket),
]);

export const socialAccountAnalytics = pgTable("social_account_analytics", {
  id: uuid().primaryKey().defaultRandom(),
  account_id: uuid().notNull().references(() => socialAccounts.id, { onDelete: "cascade" }),
  bucket: date().notNull(),
  metrics: jsonb().$type<Record<string, number>>().notNull().default({}),
  raw: jsonb(),
}, (t) => [
  unique("social_account_analytics_account_id_bucket_key").on(t.account_id, t.bucket),
]);

export const socialExternalPosts = pgTable("social_external_posts", {
  id: uuid().primaryKey().defaultRandom(),
  account_id: uuid().references(() => socialAccounts.id, { onDelete: "set null" }),
  platform: text().$type<Platform>().notNull(),
  external_id: text().notNull(),
  body: text().notNull().default(""),
  media: jsonb().$type<unknown[]>().notNull().default([]),
  permalink: text(),
  published_at: isoTimestamp(),
  metrics: jsonb().$type<Record<string, number>>().notNull().default({}),
  fetched_at: isoTimestamp("fetched_at").notNull().default(sql`now()`),
}, (t) => [
  unique("social_external_posts_platform_external_id_key").on(t.platform, t.external_id),
  check("social_external_posts_platform_check", sql`${t.platform} in (${inList(PLATFORMS)})`),
]);

export const socialInboxItems = pgTable("social_inbox_items", {
  id: uuid().primaryKey().defaultRandom(),
  account_id: uuid().notNull().references(() => socialAccounts.id, { onDelete: "cascade" }),
  platform: text().$type<Platform>().notNull(),
  kind: text().$type<InboxKind>().notNull(),
  external_id: text().notNull(),
  author_name: text().notNull().default(""),
  author_avatar: text(),
  body: text().notNull().default(""),
  permalink: text(),
  parent_external_id: text(),
  received_at: isoTimestamp(),
  read: boolean().notNull().default(false),
  replied_at: isoTimestamp(),
  reply_body: text(),
  metadata: jsonb().$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [
  unique("social_inbox_items_platform_external_id_key").on(t.platform, t.external_id),
  index("social_inbox_items_received_at_idx").on(t.received_at.desc()),
  check("social_inbox_items_platform_check", sql`${t.platform} in (${inList(PLATFORMS)})`),
  check("social_inbox_items_kind_check", sql`${t.kind} in ('comment', 'dm', 'mention', 'review')`),
]);

// The secret itself is only ever stored encrypted; the column holds ciphertext.
export const socialWebhooks = pgTable("social_webhooks", {
  id: uuid().primaryKey().defaultRandom(),
  url: text().notNull(),
  secret_ciphertext: text().notNull(),
  events: text().array().notNull().default(sql`'{}'`),
  active: boolean().notNull().default(true),
  last_delivery_at: isoTimestamp(),
  last_status: integer(),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const socialWebhookDeliveries = pgTable("social_webhook_deliveries", {
  id: uuid().primaryKey().defaultRandom(),
  webhook_id: uuid().notNull().references(() => socialWebhooks.id, { onDelete: "cascade" }),
  event: text().notNull(),
  payload: jsonb().$type<Record<string, unknown>>().notNull(),
  status: text().$type<WebhookDeliveryStatus>().notNull().default("pending"),
  attempts: integer().notNull().default(0),
  last_error: text(),
  created_at: createdAt(),
  delivered_at: isoTimestamp(),
}, (t) => [
  index("social_webhook_deliveries_status_created_at_idx").on(t.status, t.created_at),
  check("social_webhook_deliveries_status_check", sql`${t.status} in ('pending', 'delivered', 'failed')`),
]);

export const providerUsage = pgTable("provider_usage", {
  provider: text().notNull(),
  period_start: date().notNull(),
  calls: integer().notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.provider, t.period_start] }),
  check("provider_usage_provider_check", sql`${t.provider} in ('composio', 'direct')`),
]);

// Only the hash and prefix of an API key are stored; the key itself is shown once.
export const apiKeys = pgTable("api_keys", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  prefix: text().notNull().unique(),
  key_hash: text().notNull().unique(),
  scopes: text().array().notNull().default(sql`'{}'`),
  created_at: createdAt(),
  last_used_at: isoTimestamp(),
  revoked_at: isoTimestamp(),
});

export const auditEvents = pgTable("audit_events", {
  id: uuid().primaryKey().defaultRandom(),
  actor: text().notNull(),
  action: text().notNull(),
  resource: text().notNull(),
  resource_id: text(),
  detail: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  ip: text(),
  created_at: createdAt(),
}, (t) => [index("audit_events_created_at_idx").on(t.created_at.desc())]);

// --- Assistant ---

export const assistantConversations = pgTable("assistant_conversations", {
  id: uuid().primaryKey().defaultRandom(),
  title: text().notNull().default("New conversation"),
  hermes_session_id: text(),
  hermes_session_key: text().notNull().unique(),
  model: text(),
  archived: boolean().notNull().default(false),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const assistantMessages = pgTable("assistant_messages", {
  id: uuid().primaryKey().defaultRandom(),
  conversation_id: uuid().notNull().references(() => assistantConversations.id, { onDelete: "cascade" }),
  role: text().notNull(),
  content: text().notNull().default(""),
  parts: jsonb().notNull().default([]),
  hermes_run_id: text(),
  idempotency_key: text().unique(),
  created_at: createdAt(),
}, (t) => [
  index("assistant_messages_conversation_created_at_idx").on(t.conversation_id, t.created_at),
  check("assistant_messages_role_check", sql`${t.role} in ('user', 'assistant', 'system', 'tool')`),
]);

// --- Brand and content layer ---

export const videos = pgTable("videos", {
  id: uuid().primaryKey().defaultRandom(),
  title: text().notNull(),
  description: text().notNull().default(""),
  platform: text().$type<VideoPlatform>().notNull(),
  url: text().notNull(),
  thumbnail_url: text(),
  pillar: text().$type<ContentPillar>(),
  published_at: isoTimestamp(),
  is_featured: boolean().notNull().default(false),
  is_active: boolean().notNull().default(true),
  sort_order: integer().notNull().default(0),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  check("videos_platform_check", sql`${t.platform} in ('youtube','instagram','tiktok','linkedin','x','threads','facebook','other')`),
  check("videos_pillar_check", sql`${t.pillar} is null or ${t.pillar} in ('everyday','condition','family','navigation','profession')`),
  index("videos_public_idx").on(t.is_active, t.sort_order),
]);

export const faqs = pgTable("faqs", {
  id: uuid().primaryKey().defaultRandom(),
  question: text().notNull(),
  answer: text().notNull(),
  category: text(),
  is_active: boolean().notNull().default(true),
  sort_order: integer().notNull().default(0),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [index("faqs_public_idx").on(t.is_active, t.sort_order)]);

export const testimonials = pgTable("testimonials", {
  id: uuid().primaryKey().defaultRandom(),
  author_name: text().notNull(),
  context: text().notNull().default(""),
  quote: text().notNull(),
  consent_confirmed: boolean().notNull().default(false),
  is_active: boolean().notNull().default(true),
  is_featured: boolean().notNull().default(false),
  sort_order: integer().notNull().default(0),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [index("testimonials_public_idx").on(t.is_active, t.consent_confirmed, t.sort_order)]);

export const subscribers = pgTable("subscribers", {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull(),
  name: text(),
  status: text().$type<SubscriberStatus>().notNull().default("pending"),
  source: text().notNull().default("site"),
  confirm_token: text().notNull().unique(),
  unsubscribe_token: text().notNull().unique(),
  confirmed_at: isoTimestamp(),
  unsubscribed_at: isoTimestamp(),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  uniqueIndex("subscribers_email_lower_idx").on(sql`lower(${t.email})`),
  check("subscribers_status_check", sql`${t.status} in ('pending','confirmed','unsubscribed')`),
]);
export const scheduleBlocks = pgTable("schedule_blocks", {
  id: uuid().primaryKey().defaultRandom(),
  scope: text().notNull(), // 'week' | 'month'
  start_date: date().notNull(),
  end_date: date().notNull(),
  label: text(),
  created_at: createdAt(),
  updated_at: updatedAt(),
}, (t) => [
  check("schedule_blocks_scope_check", sql`${t.scope} in ('week','month')`),
  check("schedule_blocks_order_check", sql`${t.end_date} >= ${t.start_date}`),
  check("schedule_blocks_week_check", sql`${t.scope} <> 'week' or ${t.end_date} = ${t.start_date} + 6`),
  check("schedule_blocks_month_check", sql`${t.scope} <> 'month' or (${t.start_date} = date_trunc('month', ${t.start_date})::date and ${t.end_date} = (date_trunc('month', ${t.start_date}) + interval '1 month' - interval '1 day')::date)`),
  index("schedule_blocks_range_idx").on(t.scope, t.start_date, t.end_date),
]);

export const scheduleBlockDays = pgTable("schedule_block_days", {
  id: uuid().primaryKey().defaultRandom(),
  block_id: uuid().notNull().references(() => scheduleBlocks.id, { onDelete: "cascade" }),
  on_date: date().notNull(),
  is_closed: boolean().notNull().default(false),
  note: text(),
}, (t) => [
  unique("schedule_block_days_block_date_uq").on(t.block_id, t.on_date),
  index("schedule_block_days_date_idx").on(t.on_date),
]);

export const scheduleBlockWindows = pgTable("schedule_block_windows", {
  id: uuid().primaryKey().defaultRandom(),
  block_day_id: uuid().notNull().references(() => scheduleBlockDays.id, { onDelete: "cascade" }),
  start_time: time().notNull(),
  end_time: time().notNull(),
}, (t) => [
  check("schedule_block_windows_order", sql`${t.end_time} > ${t.start_time}`),
  check("schedule_block_windows_quarter_hour", sql`
    extract(minute from ${t.start_time}) in (0,15,30,45) and extract(second from ${t.start_time}) = 0
    and extract(minute from ${t.end_time}) in (0,15,30,45) and extract(second from ${t.end_time}) = 0`),
]);
