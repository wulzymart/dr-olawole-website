import { NextResponse, type NextRequest } from "next/server";
import { RECOVERY_GRANT_COOKIE, RECOVERY_GRANT_TTL_SECONDS, exchangeRecoveryLink } from "@/lib/recovery-grant";
import { siteUrl } from "@/lib/site-url";

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  const type = request.nextUrl.searchParams.get("type");
  const expired = () => NextResponse.redirect(new URL("/forgot-password?error=expired", siteUrl()));
  if (!token || type !== "recovery") return expired();
  let grant;
  try {
    grant = await exchangeRecoveryLink(token);
  } catch {
    return NextResponse.redirect(new URL("/forgot-password?error=unavailable", siteUrl()));
  }
  if (!grant) return expired();
  const response = NextResponse.redirect(new URL("/reset-password", siteUrl()));
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.cookies.set(RECOVERY_GRANT_COOKIE, grant, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax",
    path: "/reset-password", maxAge: RECOVERY_GRANT_TTL_SECONDS,
  });
  return response;
}
