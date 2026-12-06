CREATE TABLE "schedule_block_days" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"block_id" uuid NOT NULL,
	"on_date" date NOT NULL,
	"is_closed" boolean DEFAULT false NOT NULL,
	"note" text,
	CONSTRAINT "schedule_block_days_block_date_uq" UNIQUE("block_id","on_date")
);
--> statement-breakpoint
CREATE TABLE "schedule_block_windows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"block_day_id" uuid NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	CONSTRAINT "schedule_block_windows_order" CHECK ("schedule_block_windows"."end_time" > "schedule_block_windows"."start_time"),
	CONSTRAINT "schedule_block_windows_quarter_hour" CHECK (
    extract(minute from "schedule_block_windows"."start_time") in (0,15,30,45) and extract(second from "schedule_block_windows"."start_time") = 0
    and extract(minute from "schedule_block_windows"."end_time") in (0,15,30,45) and extract(second from "schedule_block_windows"."end_time") = 0)
);
--> statement-breakpoint
CREATE TABLE "schedule_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schedule_blocks_scope_check" CHECK ("schedule_blocks"."scope" in ('week','month')),
	CONSTRAINT "schedule_blocks_order_check" CHECK ("schedule_blocks"."end_date" >= "schedule_blocks"."start_date"),
	CONSTRAINT "schedule_blocks_week_check" CHECK ("schedule_blocks"."scope" <> 'week' or "schedule_blocks"."end_date" = "schedule_blocks"."start_date" + 6),
	CONSTRAINT "schedule_blocks_month_check" CHECK ("schedule_blocks"."scope" <> 'month' or ("schedule_blocks"."start_date" = date_trunc('month', "schedule_blocks"."start_date")::date and "schedule_blocks"."end_date" = (date_trunc('month', "schedule_blocks"."start_date") + interval '1 month' - interval '1 day')::date))
);
--> statement-breakpoint
ALTER TABLE "schedule_block_days" ADD CONSTRAINT "schedule_block_days_block_id_schedule_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."schedule_blocks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_block_windows" ADD CONSTRAINT "schedule_block_windows_block_day_id_schedule_block_days_id_fk" FOREIGN KEY ("block_day_id") REFERENCES "public"."schedule_block_days"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "schedule_block_days_date_idx" ON "schedule_block_days" USING btree ("on_date");--> statement-breakpoint
CREATE INDEX "schedule_blocks_range_idx" ON "schedule_blocks" USING btree ("scope","start_date","end_date");