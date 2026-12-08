import { AiCompletionError } from "@/lib/ai/complete";
import { rateLimit } from "@/lib/api/rate-limit";
import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { AiReplyError, aiActionSchema } from "@/lib/social/ai/contracts";
import { generateSocialAi } from "@/lib/social/ai/generate";

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

/** Errors from the AI layer carry a status; their message is never forwarded unless it is ours. */
function errorStatus(error: unknown): number {
  const status = (error as { status?: unknown } | null)?.status;
  // Only a server-error status is meaningful here; anything else becomes a plain 503.
  return typeof status === "number" && Number.isInteger(status) && status >= 500 && status <= 599 ? status : 503;
}

export async function POST(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return json({ error: "Sign in to use AI in the studio." }, 401);
    if (!user.emailVerified || !await isBootstrapAdmin(user.id)) {
      return json({ error: "Administrator access is required." }, 403);
    }

    if (request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) {
      return json({ error: "Start AI requests from the studio." }, 403);
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json({ error: "Send the AI request as JSON." }, 415);
    }

    const input = aiActionSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) return json({ error: "Describe the content you want help with." }, 400);

    const limit = rateLimit(`social-ai:${user.id}`, 20);
    if (!limit.ok) {
      const response = json({ error: "Too many AI requests. Try again shortly." }, 429);
      response.headers.set("Retry-After", String(limit.retryAfter));
      return response;
    }

    return json({ result: await generateSocialAi(input.data) });
  } catch (error) {
    if (error instanceof AiCompletionError || error instanceof AiReplyError) {
      return json({ error: error.message }, error.status);
    }
    console.error("Social AI request failed.");
    return json({ error: "AI is temporarily unavailable." }, errorStatus(error));
  }
}
