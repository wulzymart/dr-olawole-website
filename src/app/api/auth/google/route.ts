import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { authorizeUrl, newOAuthState } from "@/lib/google/oauth";

/** Starts the doctor's Google connect flow: mint a 10-minute state, redirect to Google. */
export async function GET() {
  const { user } = await requireAdmin();
  try {
    const state = await newOAuthState(user.id);
    const url = await authorizeUrl(state);
    return NextResponse.redirect(url);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Could not start the Google sign-in.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
