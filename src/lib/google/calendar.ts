import "server-only";
import { DateTime } from "luxon";
import { and, eq, lt } from "drizzle-orm";
import { getDb } from "../db";
import { bookings, privateSettings } from "../db/schema";
import { getSecret, setSecret } from "../secrets";
import { notifyDoctor } from "../notify/send";
import { googleAccountEmail, refreshAccessToken } from "./oauth";
import type { Booking } from "../types";

/**
 * One dedicated Google Calendar mirrors every confirmed booking. Each event
 * carries the patient as attendee with Google's own invites suppressed
 * (`sendUpdates: "none"`) — our confirmation email + .ics is the sole
 * invite. A fresh Meet link is minted per event via `conferenceData`.
 *
 * Failure is never fatal to a booking: the row keeps its confirmed status
 * with `calendar_status: "pending"` and `processCalendarRetries` (cron)
 * picks it up later. Tokens live only in `integration_secrets`; nothing
 * here ever logs token material.
 */

export const RETRY_LIMIT = 25;
/** After this many failed tries the row stops retrying and the doctor is told once. */
export const MAX_RETRIES = 5;
const CALENDAR_API = "https://www.googleapis.com/calendar/v3";

type CachedAccess = { access_token: string; expires_at: string };

async function cachedAccessToken(): Promise<string | null> {
  const [raw, refreshToken] = await Promise.all([getSecret("google_access_token"), getSecret("google_refresh_token")]);
  if (raw) {
    try {
      const cached = JSON.parse(raw) as CachedAccess;
      if (cached.access_token && new Date(cached.expires_at).getTime() > Date.now() + 60_000) {
        return cached.access_token;
      }
    } catch {
      // Corrupt cache: fall through to a refresh.
    }
  }
  if (!refreshToken) return null;
  const fresh = await refreshAccessToken(refreshToken);
  await setSecret(
    "google_access_token",
    JSON.stringify({ access_token: fresh.accessToken, expires_at: new Date(Date.now() + fresh.expiresIn * 1000).toISOString() }),
  );
  return fresh.accessToken;
}

export async function getGoogleStatus(): Promise<{ connected: boolean; email: string | null; calendarId: string | null }> {
  const [data] = await getDb().select({ google_calendar: privateSettings.google_calendar }).from(privateSettings).where(eq(privateSettings.id, 1));
  const link = data?.google_calendar;
  const refreshToken = await getSecret("google_refresh_token");
  const connected = Boolean(refreshToken && link?.calendar_id);
  return { connected, email: link?.connected_email ?? null, calendarId: link?.calendar_id ?? null };
}

async function calendarId(): Promise<string | null> {
  const [data] = await getDb().select({ google_calendar: privateSettings.google_calendar }).from(privateSettings).where(eq(privateSettings.id, 1));
  const link = data?.google_calendar;
  return link?.calendar_id ?? null;
}

function eventBody(b: Booking) {
  const how =
    b.meeting_mode === "phone"
      ? `Phone call — the doctor calls ${b.patient_phone}`
      : b.meeting_mode === "whatsapp"
        ? `WhatsApp call — the doctor calls ${b.patient_whatsapp || b.patient_phone}`
        : "Google Meet video call";
  return {
    summary: `${b.service_name} — ${b.patient_name}`,
    description: `Booking ${b.reference}\n${how}`,
    start: { dateTime: DateTime.fromISO(b.start_at).toUTC().toISO(), timeZone: "UTC" },
    end: { dateTime: DateTime.fromISO(b.end_at).toUTC().toISO(), timeZone: "UTC" },
    attendees: [{ email: b.patient_email }],
    ...(b.meeting_mode === "meet"
      ? {
          conferenceData: {
            createRequest: { requestId: b.reference, conferenceSolutionKey: { type: "hangoutsMeet" } },
          },
        }
      : {}),
  };
}

type GoogleEvent = { id?: string; hangoutLink?: string };

async function googleFetch(path: string, accessToken: string, init?: RequestInit) {
  return fetch(`${CALENDAR_API}${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
  });
}

async function readGoogleError(res: Response): Promise<string> {
  try {
    const json = (await res.json()) as { error?: { message?: string } };
    return json.error?.message ?? `Google replied ${res.status}.`;
  } catch {
    return `Google replied ${res.status}.`;
  }
}

/** Creates the per-booking event and returns its id + fresh Meet link. */
export async function createConsultEvent(b: Booking): Promise<{ eventId: string; meetUrl: string }> {
  const [calId, accessToken] = await Promise.all([calendarId(), cachedAccessToken()]);
  if (!calId) throw new Error("Google Calendar is not connected. Connect it in Settings first.");
  if (!accessToken) throw new Error("Google needs reconnecting. Reconnect it in Settings.");
  const res = await googleFetch(
    `/calendars/${encodeURIComponent(calId)}/events?sendUpdates=none&conferenceDataVersion=1`,
    accessToken,
    { method: "POST", body: JSON.stringify(eventBody(b)) },
  );
  if (!res.ok) throw new Error(await readGoogleError(res));
  const json = (await res.json()) as GoogleEvent;
  if (!json.id) throw new Error("Google did not return an event id.");
  // Only replace the meeting URL when Google actually minted one: a manually
  // saved link must survive a sync that returns no hangoutLink.
  await getDb().update(bookings).set({
    google_event_id: json.id,
    calendar_status: "synced",
    calendar_attempts: 0,
    ...(json.hangoutLink ? { meeting_url: json.hangoutLink } : {}),
  }).where(eq(bookings.id, b.id));
  return { eventId: json.id, meetUrl: json.hangoutLink ?? "" };
}

/** Updates the mirrored event; a missing event is recreated so the Meet link stays alive. */
export async function updateConsultEvent(b: Booking): Promise<void> {
  const db = getDb();
  if (!b.google_event_id) {
    await db.update(bookings).set({ calendar_status: "synced", calendar_attempts: 0 }).where(eq(bookings.id, b.id));
    return;
  }
  const [calId, accessToken] = await Promise.all([calendarId(), cachedAccessToken()]);
  if (!calId || !accessToken) throw new Error("Google Calendar is not connected.");
  const res = await googleFetch(
    `/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(b.google_event_id)}?sendUpdates=none`,
    accessToken,
    { method: "PATCH", body: JSON.stringify(eventBody(b)) },
  );
  if (res.status === 404 || res.status === 410) {
    // The event was deleted in Google Calendar. Recreate it rather than
    // marking synced, otherwise the stored Meet link points at nothing.
    console.warn("google event missing; recreating", b.reference);
    await db.update(bookings).set({ google_event_id: null, meeting_url: null }).where(eq(bookings.id, b.id));
    await createConsultEvent({ ...b, google_event_id: null, meeting_url: null });
    return;
  }
  if (!res.ok) throw new Error(await readGoogleError(res));
  await db.update(bookings).set({ calendar_status: "synced", calendar_attempts: 0 }).where(eq(bookings.id, b.id));
}

/** Deletes the mirrored event; a missing event resolves silently. */
export async function deleteConsultEvent(b: Booking): Promise<void> {
  if (!b.google_event_id) return;
  const [calId, accessToken] = await Promise.all([calendarId(), cachedAccessToken()]);
  if (!calId || !accessToken) throw new Error("Google Calendar is not connected.");
  const res = await googleFetch(
    `/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(b.google_event_id)}?sendUpdates=none`,
    accessToken,
    { method: "DELETE" },
  );
  if (res.status === 404 || res.status === 410) {
    console.warn("google event already gone; treating delete as success", b.reference);
    return;
  }
  if (!res.ok) throw new Error(await readGoogleError(res));
}

/** Flags a booking for retry. The row itself is the queue — no extra table. */
export async function queueCalendarRetry(bookingId: string, reason: string): Promise<void> {
  await getDb().update(bookings).set({ calendar_status: "pending", calendar_attempts: 0 }).where(eq(bookings.id, bookingId));
  console.warn("calendar retry queued", bookingId, reason);
}

/**
 * Retries up to 25 pending rows (cron calls this). One row's failure never
 * stops the rest. A row that keeps failing stops after MAX_RETRIES with
 * `calendar_status: "failed"` and one alert to the doctor, so a permanently
 * broken row cannot starve the queue. Returns the number of rows synced.
 */
export async function processCalendarRetries(): Promise<number> {
  const db = getDb();
  const rows = await db.select().from(bookings)
    .where(and(eq(bookings.calendar_status, "pending"), lt(bookings.calendar_attempts, MAX_RETRIES)))
    .orderBy(bookings.start_at).limit(RETRY_LIMIT);
  let synced = 0;
  for (const row of rows) {
    try {
      if (row.status === "cancelled") {
        await syncCancelledEvent(row);
      } else if (row.google_event_id) {
        await updateConsultEvent(row);
      } else {
        await createConsultEvent(row);
      }
      synced++;
    } catch (e) {
      const message = e instanceof Error ? e.message : "sync failed";
      const attempts = (row.calendar_attempts ?? 0) + 1;
      if (attempts >= MAX_RETRIES) {
        await db.update(bookings).set({ calendar_attempts: attempts, calendar_status: "failed" }).where(eq(bookings.id, row.id));
        await notifyDoctor(
          `Calendar sync failed: ${row.reference}`,
          `${row.patient_name}'s booking on ${row.start_at} could not be mirrored to Google Calendar after ${attempts} tries (${message}). Check the Google connection in Settings, then set the time again or add the event manually.`,
        );
      } else {
        await db.update(bookings).set({ calendar_attempts: attempts }).where(eq(bookings.id, row.id));
      }
      console.error("calendar retry failed", row.reference, message);
    }
  }
  return synced;
}

/** Disconnects Google: secrets deleted, calendar unlinked, old events kept. */
export async function disconnectGoogle(): Promise<void> {
  await getDb().transaction(async (tx) => {
    await setSecret("google_refresh_token", "", tx);
    await setSecret("google_access_token", "", tx);
    await tx.update(privateSettings).set({ google_calendar: null }).where(eq(privateSettings.id, 1));
  });
}

async function syncCancelledEvent(booking: Booking) {
  await deleteConsultEvent(booking);
  await getDb().update(bookings).set({ calendar_status: "synced", calendar_attempts: 0 }).where(eq(bookings.id, booking.id));
}

/** Wires reschedule and cancel to the calendar sync. */
export const calendarSyncHooks = {
  async onRescheduled(b: Booking): Promise<void> {
    await updateConsultEvent(b);
  },
  async onCancelled(b: Booking): Promise<void> {
    if (b.calendar_status === "pending") await syncCancelledEvent(b);
  },
};

export async function syncAfterConfirmed(b: Booking): Promise<void> {
  const status = await getGoogleStatus();
  if (!status.connected) {
    // Nothing will ever create the link until Google is connected, so say so
    // instead of leaving the patient waiting on a link that will never come.
    if (b.meeting_mode === "meet") {
      await getDb().update(bookings).set({ calendar_status: "failed" }).where(eq(bookings.id, b.id));
      await notifyDoctor(
        `Video link needed: ${b.reference}`,
        `${b.patient_name} is confirmed for ${b.start_at}, but Google Calendar is not connected, so no Meet link was created. Connect Google in Settings, or send the link yourself.`,
      );
    }
    return;
  }
  try {
    await createConsultEvent(b);
  } catch (e) {
    await queueCalendarRetry(b.id, e instanceof Error ? e.message : "create failed");
    await notifyDoctor(
      `Calendar sync needs attention: ${b.reference}`,
      `${b.patient_name} is confirmed for ${b.start_at}, but the Google event could not be created. It will be retried automatically.`,
    );
  }
}

export { googleAccountEmail };
