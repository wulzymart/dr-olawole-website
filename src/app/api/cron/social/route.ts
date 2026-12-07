import { NextResponse } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { runWorker } from "@/lib/social/worker";

export const dynamic = "force-dynamic";

/** Runs the publishing worker; protected by the same bearer secret as the other crons. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !given || !safeEqual(secret, given)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }

  return Response.json(await runWorker());
}
