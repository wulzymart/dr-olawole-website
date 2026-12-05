import "server-only";
import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { MediaError } from "./errors";

export async function withMediaAdmin(
  request: Request,
  handle: (owner: string) => Promise<Response>,
): Promise<Response> {
  function error(status: number, message: string) {
    return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }

  try {
    const user = await getSessionUser();
    if (!user) return error(401, "Sign in to manage media.");
    if (!user.emailVerified || !await isBootstrapAdmin(user.id)) return error(403, "Administrator access is required.");

    const origin = request.headers.get("origin");
    if (request.method !== "GET" && origin && origin !== new URL(process.env.BETTER_AUTH_URL ?? request.url).origin) {
      return error(403, "This upload must come from the dashboard.");
    }

    const response = await handle(user.id);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (failure) {
    if (failure instanceof MediaError) return error(failure.status, failure.message);
    console.error("Editorial media request failed.", failure);
    return error(503, "Media is temporarily unavailable. Please try again.");
  }
}
