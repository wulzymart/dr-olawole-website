import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { stopRun } from "@/lib/assistant/hermes";

const UNAVAILABLE = "The assistant is temporarily unavailable.";

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

/** Hermes errors carry the status to surface; anything else is a bad gateway. */
function errorStatus(error: unknown): number {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}

/** Stops a running Hermes run. */
export async function POST(request: Request, context: RouteContext<"/api/assistant/runs/[runId]/stop">) {
  try {
    const user = await getSessionUser();
    if (!user) return json({ error: "Sign in to use the assistant." }, 401);
    if (!user.emailVerified || !await isBootstrapAdmin(user.id)) {
      return json({ error: "Administrator access is required." }, 403);
    }

    if (request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) {
      return json({ error: "Stop runs from the assistant page." }, 403);
    }

    const { runId } = await context.params;
    await stopRun(runId);
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error("Assistant stop failed.");
    return json({ error: UNAVAILABLE }, errorStatus(error));
  }
}
