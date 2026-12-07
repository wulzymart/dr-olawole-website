CREATE TABLE "ai_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"provider" text NOT NULL,
	"protocol" text NOT NULL,
	"model" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_settings_id_check" CHECK ("ai_settings"."id" = 1),
	CONSTRAINT "ai_settings_provider_check" CHECK ("ai_settings"."provider" in ('opencode-zen', 'opencode-go', 'openrouter')),
	CONSTRAINT "ai_settings_protocol_check" CHECK ("ai_settings"."protocol" in ('chat', 'responses'))
);
