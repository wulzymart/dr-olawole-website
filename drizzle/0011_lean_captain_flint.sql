CREATE TABLE "social_account_analytics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"bucket" date NOT NULL,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"raw" jsonb,
	CONSTRAINT "social_account_analytics_account_id_bucket_key" UNIQUE("account_id","bucket")
);
--> statement-breakpoint
CREATE TABLE "social_analytics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_id" uuid NOT NULL,
	"bucket" date NOT NULL,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"raw" jsonb,
	CONSTRAINT "social_analytics_target_id_bucket_key" UNIQUE("target_id","bucket")
);
--> statement-breakpoint
CREATE TABLE "social_external_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"media" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"permalink" text,
	"published_at" timestamp with time zone,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_external_posts_platform_external_id_key" UNIQUE("platform","external_id"),
	CONSTRAINT "social_external_posts_platform_check" CHECK ("social_external_posts"."platform" in ('youtube', 'facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'threads'))
);
--> statement-breakpoint
CREATE TABLE "social_inbox_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"author_name" text DEFAULT '' NOT NULL,
	"author_avatar" text,
	"body" text DEFAULT '' NOT NULL,
	"permalink" text,
	"parent_external_id" text,
	"received_at" timestamp with time zone,
	"read" boolean DEFAULT false NOT NULL,
	"replied_at" timestamp with time zone,
	"reply_body" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "social_inbox_items_platform_external_id_key" UNIQUE("platform","external_id"),
	CONSTRAINT "social_inbox_items_platform_check" CHECK ("social_inbox_items"."platform" in ('youtube', 'facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'threads')),
	CONSTRAINT "social_inbox_items_kind_check" CHECK ("social_inbox_items"."kind" in ('comment', 'dm', 'mention', 'review'))
);
--> statement-breakpoint
CREATE TABLE "social_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"webhook_id" uuid NOT NULL,
	"event" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "social_webhook_deliveries_status_check" CHECK ("social_webhook_deliveries"."status" in ('pending', 'delivered', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "social_webhooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"url" text NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"events" text[] DEFAULT '{}' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_delivery_at" timestamp with time zone,
	"last_status" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "social_account_analytics" ADD CONSTRAINT "social_account_analytics_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_analytics" ADD CONSTRAINT "social_analytics_target_id_social_post_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."social_post_targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_external_posts" ADD CONSTRAINT "social_external_posts_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_inbox_items" ADD CONSTRAINT "social_inbox_items_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_webhook_deliveries" ADD CONSTRAINT "social_webhook_deliveries_webhook_id_social_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."social_webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "social_inbox_items_received_at_idx" ON "social_inbox_items" USING btree ("received_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "social_webhook_deliveries_status_created_at_idx" ON "social_webhook_deliveries" USING btree ("status","created_at");