import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { ensureDefaultAdmin } from "@/lib/auth-bootstrap";
import {
  RECOVERY_GRANT_COOKIE,
  RECOVERY_GRANT_TTL_SECONDS,
  issueRecoveryGrant,
} from "@/lib/recovery-grant";
import { siteUrl } from "@/lib/utils";

function redirect(path: string) {
  return NextResponse.redirect(`${siteUrl()}${path}`);
}

/** Completes a recovery link and authorizes one password change. */
export async function GET(request: NextRequest) {
  const tokenHash = request.nextUrl.searchParams.get("token_hash");
  const type = request.nextUrl.searchParams.get("type");
  if (!tokenHash || type !== "recovery") {
    return redirect("/forgot-password?error=expired");
  }

  const supabase = await createClient();
  const verification = await supabase.auth
    .verifyOtp({ type: "recovery", token_hash: tokenHash })
    .catch(() => null);
  if (!verification || verification.error || !verification.data.user) {
    return redirect("/forgot-password?error=expired");
  }
  const user = verification.data.user;

  const bootstrap = await ensureDefaultAdmin();
  if (!bootstrap.ok) {
    console.error("Password recovery callback failed: unavailable");
    return redirect("/forgot-password?error=unavailable");
  }

  if (user.id !== bootstrap.userId) {
    await supabase.auth.signOut().catch(() => undefined);
    return redirect("/login?error=not-admin");
  }

  let grant: string;
  try {
    grant = await issueRecoveryGrant(user.id);
  } catch {
    console.error("Password recovery callback failed: unavailable");
    return redirect("/forgot-password?error=unavailable");
  }

  const response = redirect("/reset-password");
  response.cookies.set({
    name: RECOVERY_GRANT_COOKIE,
    value: grant,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/reset-password",
    maxAge: RECOVERY_GRANT_TTL_SECONDS,
  });
  return response;
}
