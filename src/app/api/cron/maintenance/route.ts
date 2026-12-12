import { NextResponse } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { runMaintenance } from "@/lib/maintenance";

/**
 * Manual/external trigger for one maintenance pass (holds, reminders,
 * calendar retries). The app also runs this every minute in production
 * (see src/instrumentation.ts); this endpoint stays for ops and for
 * deployments that prefer an external scheduler.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !given || !safeEqual(secret, given)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }
  return NextResponse.json(await runMaintenance());
}
