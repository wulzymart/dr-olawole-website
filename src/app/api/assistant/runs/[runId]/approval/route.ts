import { z } from "zod";
import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { approveRun } from "@/lib/assistant/hermes";

const decisionSchema = z.object({
  requestId: z.string().min(1).max(200),
  executionGeneration: z.number().int().min(1).optional(),
  choice: z.enum(["once", "deny"]),
});

const UNAVAILABLE = "The assistant is temporarily unavailable.";

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

/** Hermes errors carry the status to surface; anything else is a bad gateway. */
function errorStatus(error: unknown): number {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}

/** Forwards an explicit approval decision for a gated tool call. */
export async function POST(request: Request, context: RouteContext<"/api/assistant/runs/[runId]/approval">) {
  try {
    const user = await getSessionUser();
    if (!user) return json({ error: "Sign in to use the assistant." }, 401);
    if (!user.emailVerified || !await isBootstrapAdmin(user.id)) {
      return json({ error: "Administrator access is required." }, 403);
    }

    if (request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) {
      return json({ error: "Decide approvals from the assistant page." }, 403);
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json({ error: "Send the decision as JSON." }, 415);
    }

    const decision = decisionSchema.safeParse(await request.json().catch(() => null));
    if (!decision.success) return json({ error: "Send a valid approval decision." }, 400);

    const { runId } = await context.params;
    await approveRun(runId, decision.data);
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error("Assistant approval failed.");
    return json({ error: UNAVAILABLE }, errorStatus(error));
  }
}
