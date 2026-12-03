import { getBookingByToken, loadSettings } from "@/lib/booking/core";
import { buildIcs } from "@/lib/booking/calendar";

export async function GET(request: Request, ctx: { params: Promise<{ reference: string }> }) {
  const { reference } = await ctx.params;
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const b = await getBookingByToken(reference, token);
  if (!b || b.status !== "confirmed") return new Response("Not found", { status: 404 });
  const { site } = await loadSettings();

  return new Response(buildIcs(b, site), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${b.reference}.ics"`,
      "Cache-Control": "private, no-store",
    },
  });
}
