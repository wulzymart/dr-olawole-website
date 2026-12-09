import { NextResponse } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { syncFeeds } from "@/lib/social/rss/sync";
import { runWorker } from "@/lib/social/worker";

export const dynamic = "force-dynamic";

/**
 * Runs the publishing worker, then polls RSS feeds best effort. Protected by
 * the same bearer secret as the other crons. The feed poll is a side channel:
 * its failure must never fail the publish run.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !given || !safeEqual(secret, given)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }

  const result = await runWorker();
  let feeds: { feeds: number; drafts: number } | null = null;
  try {
    feeds = await syncFeeds();
  } catch (error) {
    console.error("[cron social] feed poll failed:", error);
  }
  return Response.json({ ...result, feeds });
}
