import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { hermesEndpoint, hermesHealth } from "@/lib/assistant/hermes";

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

/** Reports whether the Hermes gateway is reachable, and where it lives. */
export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) return json({ error: "Sign in to check the assistant." }, 401);
    if (!user.emailVerified || !await isBootstrapAdmin(user.id)) {
      return json({ error: "Administrator access is required." }, 403);
    }

    const { url, model } = hermesEndpoint();
    return json({ status: await hermesHealth(), url, model });
  } catch {
    console.error("Assistant health check failed.");
    return json({ error: "The assistant health check is temporarily unavailable." }, 503);
  }
}
