import { desc } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { subscribers } from "@/lib/db/schema";
import { absoluteSiteUrl } from "@/lib/site-metadata";

function csvField(value: string | null): string {
  return `"${(value ?? "").replace(/"/g, '""')}"`;
}

/** Admin-only. The unsubscribe token is included on purpose: the doctor needs
 * a working opt-out link for every person in the file they export. */
export async function GET() {
  await requireAdmin();
  const rows = await getDb()
    .select()
    .from(subscribers)
    .orderBy(desc(subscribers.created_at), desc(subscribers.id));
  const header = ["email", "name", "status", "source", "confirmed_at", "unsubscribed_at", "created_at", "unsubscribe_url"];
  const lines = [header.map(csvField).join(",")];
  for (const row of rows) {
    lines.push([
      row.email,
      row.name,
      row.status,
      row.source,
      row.confirmed_at,
      row.unsubscribed_at,
      row.created_at,
      absoluteSiteUrl(`/newsletter/unsubscribe?token=${row.unsubscribe_token}`),
    ].map(csvField).join(","));
  }
  return new Response(`${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="subscribers.csv"',
      "Cache-Control": "no-store",
    },
  });
}
