import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { subscribers } from "@/lib/db/schema";
import { siteUrl } from "@/lib/site-url";

/** One click from any mail client, no JavaScript and no sign-in. The token is
 * unguessable, and signing up again issues fresh tokens. */
export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token") ?? "";
  if (token) {
    try {
      const unsubscribed = await getDb()
        .update(subscribers)
        .set({ status: "unsubscribed", unsubscribed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .where(eq(subscribers.unsubscribe_token, token))
        .returning({ id: subscribers.id });
      if (unsubscribed.length > 0) return NextResponse.redirect(`${siteUrl()}/?newsletter=unsubscribed`, 303);
    } catch {
      console.error("Newsletter unsubscribe failed.");
    }
  }
  return NextResponse.redirect(`${siteUrl()}/?newsletter=invalid`, 303);
}
