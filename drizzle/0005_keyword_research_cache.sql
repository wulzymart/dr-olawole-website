CREATE TABLE "keyword_research_cache" (
	"country_code" integer NOT NULL,
	"language_code" text NOT NULL,
	"query" text NOT NULL,
	"target" jsonb NOT NULL,
	"keywords" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "keyword_research_cache_country_code_language_code_query_pk" PRIMARY KEY("country_code","language_code","query")
);
