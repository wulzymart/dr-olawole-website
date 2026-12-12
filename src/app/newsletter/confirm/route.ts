import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { subscribers } from "@/lib/db/schema";
import { siteUrl } from "@/lib/site-url";

/** One click from the confirmation email. Safe to repeat: only a pending row
 * with this exact token changes, and every click lands on a plain notice. */
export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token") ?? "";
  if (token) {
    try {
      const confirmed = await getDb()
        .update(subscribers)
        .set({ status: "confirmed", confirmed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .where(and(eq(subscribers.confirm_token, token), eq(subscribers.status, "pending")))
        .returning({ id: subscribers.id });
      if (confirmed.length > 0) return NextResponse.redirect(`${siteUrl()}/?newsletter=confirmed`, 303);
    } catch {
      console.error("Newsletter confirmation failed.");
    }
  }
  return NextResponse.redirect(`${siteUrl()}/?newsletter=invalid`, 303);
}
