CREATE TABLE "media" (
	"id" uuid PRIMARY KEY NOT NULL,
	"object_key" text NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"name" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"alt" text DEFAULT '' NOT NULL,
	"object_etag" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "media_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "media_editorial_key_check" CHECK ("media"."object_key" = 'editorial/' || "media"."id"::text),
	CONSTRAINT "media_type_check" CHECK ("media"."content_type" in ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'video/mp4', 'video/webm')),
	CONSTRAINT "media_size_check" CHECK ("media"."size" between 1 and 52428800),
	CONSTRAINT "media_completion_check" CHECK ("media"."completed_at" is null or "media"."object_etag" is not null)
);
--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_uploaded_by_user_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_completed_order_idx" ON "media" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "media"."completed_at" is not null;