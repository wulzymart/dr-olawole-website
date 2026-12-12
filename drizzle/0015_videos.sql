CREATE TABLE "videos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"platform" text NOT NULL,
	"url" text NOT NULL,
	"thumbnail_url" text,
	"pillar" text,
	"published_at" timestamp with time zone,
	"is_featured" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "videos_platform_check" CHECK ("videos"."platform" in ('youtube','instagram','tiktok','linkedin','x','threads','facebook','other')),
	CONSTRAINT "videos_pillar_check" CHECK ("videos"."pillar" is null or "videos"."pillar" in ('everyday','condition','family','navigation','profession'))
);
--> statement-breakpoint
CREATE INDEX "videos_public_idx" ON "videos" USING btree ("is_active","sort_order");