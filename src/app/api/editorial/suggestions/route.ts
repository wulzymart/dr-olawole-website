import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { EditorialAiError, editorialAiRequestSchema, suggestEditorialText } from "@/lib/editorial/ai";

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return json({ error: "Sign in to request an editorial suggestion." }, 401);
    if (!user.emailVerified || !await isBootstrapAdmin(user.id)) {
      return json({ error: "Administrator access is required." }, 403);
    }

    if (request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) {
      return json({ error: "Request suggestions from the article editor." }, 403);
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json({ error: "Send the suggestion request as JSON." }, 415);
    }

    const input = editorialAiRequestSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) return json({ error: "Enter article text within the field limit to request a suggestion." }, 400);
    return json({ suggestion: await suggestEditorialText(input.data) });
  } catch (error) {
    if (error instanceof EditorialAiError) return json({ error: error.message }, error.status);
    console.error("Editorial AI request failed.");
    return json({ error: "Editorial AI is temporarily unavailable." }, 503);
  }
}
