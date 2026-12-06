import { z } from "zod";
import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { KeywordResearchError } from "@/lib/seo/free-provider";
import { getKeywordCatalogue, readKeywordReport, refreshKeywordReport } from "@/lib/seo/keyword-research";
import { MAX_KEYWORD_LENGTH, normalizeKeyword } from "@/lib/seo/keyword-types";

const lookupSchema = z.object({
  countryCode: z.coerce.number().int().positive().max(2_147_483_647),
  languageCode: z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/),
  query: z.string().max(200).transform(normalizeKeyword).pipe(
    z.string().min(1).max(MAX_KEYWORD_LENGTH).refine((value) => !/\p{Cc}/u.test(value)),
  ),
});

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

async function withResearchAdmin(handle: () => Promise<Response>) {
  try {
    const user = await getSessionUser();
    if (!user) return json({ error: "Sign in to research keywords." }, 401);
    if (!user.emailVerified || !await isBootstrapAdmin(user.id)) {
      return json({ error: "Administrator access is required." }, 403);
    }
    return await handle();
  } catch (error) {
    if (error instanceof KeywordResearchError) return json({ error: error.message }, error.status);
    console.error("Keyword research request failed.");
    return json({ error: "Keyword research is temporarily unavailable." }, 503);
  }
}

export async function GET(request: Request) {
  return withResearchAdmin(async () => {
    const params = new URL(request.url).searchParams;
    if (params.size === 0) return json(await getKeywordCatalogue());
    const lookup = lookupSchema.safeParse(Object.fromEntries(params));
    if (!lookup.success) return json({ error: "Enter a keyword and select a country and language." }, 400);
    return json(await readKeywordReport(lookup.data));
  });
}

export async function POST(request: Request) {
  return withResearchAdmin(async () => {
    if (request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) {
      return json({ error: "Start live lookups from the article editor." }, 403);
    }
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
      return json({ error: "Send the lookup as JSON." }, 415);
    }
    const lookup = lookupSchema.safeParse(await request.json().catch(() => null));
    if (!lookup.success) return json({ error: "Enter a keyword and select a country and language." }, 400);
    return json(await refreshKeywordReport(lookup.data));
  });
}
