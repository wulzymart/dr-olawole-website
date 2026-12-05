CREATE TABLE "auth_attempt_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"attempts" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "auth_attempt_limits_expiry_idx" ON "auth_attempt_limits" USING btree ("expires_at");