CREATE TABLE "provider_usage" (
	"provider" text NOT NULL,
	"period_start" date NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "provider_usage_provider_period_start_pk" PRIMARY KEY("provider","period_start"),
	CONSTRAINT "provider_usage_provider_check" CHECK ("provider_usage"."provider" in ('composio', 'direct'))
);
--> statement-breakpoint
CREATE TABLE "social_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"provider" text NOT NULL,
	"connected_account_id" text NOT NULL,
	"external_id" text,
	"display_name" text DEFAULT '' NOT NULL,
	"username" text,
	"avatar_url" text,
	"status" text DEFAULT 'connected' NOT NULL,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"access_token_ciphertext" text,
	"refresh_token_ciphertext" text,
	"token_expires_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_accounts_provider_connected_account_id_key" UNIQUE("provider","connected_account_id"),
	CONSTRAINT "social_accounts_platform_check" CHECK ("social_accounts"."platform" in ('youtube', 'facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'threads')),
	CONSTRAINT "social_accounts_provider_check" CHECK ("social_accounts"."provider" in ('composio', 'direct')),
	CONSTRAINT "social_accounts_status_check" CHECK ("social_accounts"."status" in ('connected', 'expired', 'error', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "social_post_media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"media_id" uuid NOT NULL,
	"position" smallint DEFAULT 0 NOT NULL,
	"alt" text DEFAULT '' NOT NULL,
	CONSTRAINT "social_post_media_post_id_media_id_key" UNIQUE("post_id","media_id")
);
--> statement-breakpoint
CREATE TABLE "social_post_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"account_id" uuid,
	"platform" text NOT NULL,
	"kind" text NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"title" text,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"provider" text,
	"provider_post_id" text,
	"provider_url" text,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_post_targets_post_id_account_id_kind_key" UNIQUE("post_id","account_id","kind"),
	CONSTRAINT "social_post_targets_platform_check" CHECK ("social_post_targets"."platform" in ('youtube', 'facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'threads')),
	CONSTRAINT "social_post_targets_kind_check" CHECK ("social_post_targets"."kind" in ('post', 'story', 'reel', 'short', 'video', 'thread', 'carousel', 'document')),
	CONSTRAINT "social_post_targets_status_check" CHECK ("social_post_targets"."status" in ('draft', 'scheduled', 'publishing', 'published', 'failed', 'skipped', 'cancelled')),
	CONSTRAINT "social_post_targets_provider_check" CHECK ("social_post_targets"."provider" in ('composio', 'direct'))
);
--> statement-breakpoint
CREATE TABLE "social_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"link_url" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"timezone" text DEFAULT 'Africa/Lagos' NOT NULL,
	"article_id" uuid,
	"source" text DEFAULT 'dashboard' NOT NULL,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"idempotency_key" text,
	"recycle_every_days" integer,
	"recycled_from" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_posts_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "social_posts_status_check" CHECK ("social_posts"."status" in ('idea', 'draft', 'ready', 'scheduled', 'publishing', 'published', 'partially_published', 'failed', 'cancelled')),
	CONSTRAINT "social_posts_source_check" CHECK ("social_posts"."source" in ('dashboard', 'api', 'mcp', 'article', 'assistant', 'rss'))
);
--> statement-breakpoint
CREATE TABLE "social_schedule_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"weekday" smallint NOT NULL,
	"time" time NOT NULL,
	"platform" text,
	"account_id" uuid,
	"capacity" smallint DEFAULT 1 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "social_schedule_slots_weekday_check" CHECK ("social_schedule_slots"."weekday" between 1 and 7),
	CONSTRAINT "social_schedule_slots_capacity_check" CHECK ("social_schedule_slots"."capacity" > 0),
	CONSTRAINT "social_schedule_slots_platform_check" CHECK ("social_schedule_slots"."platform" is null or "social_schedule_slots"."platform" in ('youtube', 'facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'threads'))
);
--> statement-breakpoint
ALTER TABLE "social_post_media" ADD CONSTRAINT "social_post_media_post_id_social_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."social_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_post_media" ADD CONSTRAINT "social_post_media_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_post_targets" ADD CONSTRAINT "social_post_targets_post_id_social_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."social_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_post_targets" ADD CONSTRAINT "social_post_targets_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_article_id_posts_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_recycled_from_social_posts_id_fk" FOREIGN KEY ("recycled_from") REFERENCES "public"."social_posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_schedule_slots" ADD CONSTRAINT "social_schedule_slots_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "social_post_targets_status_next_attempt_at_idx" ON "social_post_targets" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "social_posts_status_scheduled_at_idx" ON "social_posts" USING btree ("status","scheduled_at");