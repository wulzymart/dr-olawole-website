import type { SpeakingSettings } from "./speaking";

export type MeetingMode = "meet" | "phone" | "whatsapp";
export type Currency = "NGN" | "USD";

export type BookingStatus =
  | "pending_payment"
  | "awaiting_verification"
  | "confirmed"
  | "completed"
  | "cancelled"
  | "no_show"
  | "expired";

export type PaymentStatus = "unpaid" | "pending_verification" | "paid" | "failed" | "refunded" | "waived";
export type PaymentMethod = "paystack" | "flutterwave" | "bank_transfer" | "free"; // bank_transfer: legacy rows only; new bookings are gateway-only.

export type GatewayDisplayMode = "both" | "paystack_only" | "flutterwave_only";
export type RefundStatus = "none" | "pending" | "succeeded" | "failed" | "manual";
export type CalendarStatus = "none" | "pending" | "synced" | "failed";
export type PatientGender = "Female" | "Male" | "Other" | "Prefer not to say";
export type CancelledBy = "patient" | "doctor";

export interface Titled {
  title: string;
  detail: string;
}

export interface SiteSettings {
  doctor_name: string;
  short_name: string;
  post_nominals: string;
  specialty: string;
  headline: string;
  tagline: string;
  short_bio: string;
  about_html: string;
  credentials: Titled[];
  experience: { role: string; place: string; period: string; summary: string }[];
  education: { title: string; place: string; year: string }[];
  interests: Titled[];
  approach: Titled[];
  engagements: string[];
  mdcn_number: string | null;
  photo_url: string | null;
  contact_email: string | null;
  phone: string | null;
  whatsapp_number: string | null;
  location: string | null;
  socials: Record<string, string>;
  seo_description: string | null;
  timezone: string;
  speaking: SpeakingSettings;
}

export interface PrivateSettings {
  buffer_minutes: number;
  min_notice_hours: number;
  max_advance_days: number;
  hold_minutes: number;
  bank_hold_hours: number;
  default_meet_url: string | null;
  phone_instructions: string | null;
  payments: { paystack: boolean; flutterwave: boolean; display_mode: GatewayDisplayMode };
  bank_details: { bank_name?: string; account_name?: string; account_number?: string; note?: string };
  google_calendar: { connected_email: string | null; calendar_id: string | null } | null;
  notify: { email: boolean; whatsapp: boolean; reminder_hours: number[] };
}

export interface Service {
  id: string;
  name: string;
  slug: string;
  summary: string;
  description: string;
  duration_minutes: number;
  price_ngn_kobo: number;
  price_usd_cents: number;
  modes: MeetingMode[];
  is_active: boolean;
  sort_order: number;
}

export interface Post {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  cover_url: string | null;
  cover_media_id: string | null;
  cover_alt: string | null;
  content_html: string;
  content_json: unknown;
  status: "draft" | "published";
  published_at: string | null;
  category: string | null;
  tags: string[];
  seo_title: string | null;
  seo_description: string | null;
  og_title: string | null;
  og_description: string | null;
  og_image_url: string | null;
  reading_minutes: number;
  created_at: string;
  updated_at: string;
}

export type VideoPlatform = "youtube" | "instagram" | "tiktok" | "linkedin" | "x" | "threads" | "facebook" | "other";
export type ContentPillar = "everyday" | "condition" | "family" | "navigation" | "profession";

export interface Video {
  id: string;
  title: string;
  description: string;
  platform: VideoPlatform;
  url: string;
  thumbnail_url: string | null;
  pillar: ContentPillar | null;
  published_at: string | null;
  is_featured: boolean;
  is_active: boolean;
  sort_order: number;
}

export interface Faq {
  id: string;
  question: string;
  answer: string;
  category: string | null;
  is_active: boolean;
  sort_order: number;
}

export interface Testimonial {
  id: string;
  author_name: string;
  context: string;
  quote: string;
  consent_confirmed: boolean;
  is_active: boolean;
  is_featured: boolean;
  sort_order: number;
}

export type SubscriberStatus = "pending" | "confirmed" | "unsubscribed";

export interface Subscriber {
  id: string;
  email: string;
  name: string | null;
  status: SubscriberStatus;
  source: string;
  confirmed_at: string | null;
  unsubscribed_at: string | null;
  created_at: string;
}

export interface Booking {
  id: string;
  reference: string;
  access_token: string;
  service_id: string | null;
  service_name: string;
  duration_minutes: number;
  amount_minor: number;
  currency: Currency;
  patient_name: string;
  patient_email: string;
  patient_phone: string;
  patient_whatsapp: string | null;
  patient_age: number | null;
  patient_gender: PatientGender | null;
  patient_address: string | null;
  reason: string | null;
  meeting_mode: MeetingMode;
  patient_timezone: string | null;
  user_id: string | null;
  consent_at: string;
  start_at: string;
  end_at: string;
  status: BookingStatus;
  payment_status: PaymentStatus;
  payment_method: PaymentMethod | null;
  payment_reference: string | null;
  paid_at: string | null;
  meeting_url: string | null;
  google_event_id: string | null;
  calendar_status: CalendarStatus;
  hold_expires_at: string | null;
  reminders_sent: Record<string, string>;
  refund_status: RefundStatus;
  refund_amount_minor: number | null;
  cancelled_by: CancelledBy | null;
  cancelled_reason: string | null;
  cancelled_at: string | null;
  created_at: string;
}

export interface PatientProfile {
  user_id: string;
  full_name: string | null;
  age: number | null;
  gender: PatientGender | null;
  phone: string | null;
  address: string | null;
  email: string | null;
  created_at: string;
  updated_at: string;
}

export const MODE_LABEL: Record<MeetingMode, string> = {
  meet: "Google Meet video call",
  phone: "Phone call",
  whatsapp: "WhatsApp call",
};
