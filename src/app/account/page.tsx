import Link from "next/link";
import {
  getPatientBookings,
  getPatientProfile,
  partitionBookings,
  requirePatient,
  safeNextPath,
  tryClaimGuestBookingsForEmail,
} from "@/lib/patient-auth";
import { getSite } from "@/lib/data";
import { BookingList } from "@/components/account/account-client";

export const dynamic = "force-dynamic";

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const params = await searchParams;
  const next = safeNextPath(params.next, "/account");
  const claimed = params.next !== undefined;
  const { supabase, user } = await requirePatient(next);
  // Best-effort claim on every account visit: a newly verified patient may
  // have guest bookings from before their account existed, and no later
  // `afterConfirmed` may ever run for them. Never blocks rendering.
  try {
    if (user.email) await tryClaimGuestBookingsForEmail(user.email);
  } catch {
    // Best-effort only: the account page must render regardless.
  }
  const [bookings, profile] = await Promise.all([getPatientBookings(supabase, user.id), getPatientProfile(user.id)]);
  const { upcoming, past } = partitionBookings(bookings);
  const site = await getSite();
  const greeting = profile?.full_name || user.email;

  return (
    <div className="grid gap-10">
      <div>
        <h1 className="display-2">Welcome{greeting ? `, ${greeting}` : ""}</h1>
        <p className="lede mt-3">
          {claimed && upcoming.length === 0 && past.length === 0
            ? "Your email is confirmed. Bookings you make with this address will appear here."
            : "Manage your upcoming visits and look back at past ones."}
        </p>
      </div>

      <section aria-labelledby="upcoming">
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 id="upcoming" className="font-display text-2xl font-semibold">
            Upcoming ({upcoming.length})
          </h2>
          <Link href="/book" className="text-sm font-semibold text-pine-800 underline underline-offset-4">
            Book a consultation
          </Link>
        </div>
        <BookingList bookings={upcoming} timezone={site.timezone} empty="No upcoming appointments. When you book, your visits will show here." />
      </section>

      {past.length > 0 && (
        <section aria-labelledby="past">
          <h2 id="past" className="mb-4 font-display text-2xl font-semibold">
            Past ({past.length})
          </h2>
          <BookingList bookings={past} timezone={site.timezone} empty="" />
        </section>
      )}
    </div>
  );
}
