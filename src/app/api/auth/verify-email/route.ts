import { getAuth } from "@/lib/better-auth";

// Only verification links reach the HTTP handler. Password operations use the role-checked server actions.
export function GET(request: Request) {
  if (new URL(request.url).pathname !== "/api/auth/verify-email") return new Response(null, { status: 404 });
  return getAuth().handler(request);
}
