import "server-only";
import { DateTime } from "luxon";
import { createAdminClient } from "../supabase/admin";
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
  const { data } = await createAdminClient().from("private_settings").select("google_calendar").eq("id", 1).maybeSingle();
  const link = (data?.google_calendar ?? null) as { connected_email?: string | null; calendar_id?: string | null } | null;
  const refreshToken = await getSecret("google_refresh_token");
  const connected = Boolean(refreshToken && link?.calendar_id);
  return connected
    ? { connected: true, email: link?.connected_email ?? null, calendarId: link?.calendar_id ?? null }
    : { connected: false, email: link?.connected_email ?? null, calendarId: link?.calendar_id ?? null };
}

async function calendarId(): Promise<string | null> {
  const { data } = await createAdminClient().from("private_settings").select("google_calendar").eq("id", 1).maybeSingle();
  const link = (data?.google_calendar ?? null) as { calendar_id?: string | null } | null;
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
  await createAdminClient()
    .from("bookings")
    .update({ google_event_id: json.id, meeting_url: json.hangoutLink ?? null, calendar_status: "synced" })
    .eq("id", b.id);
  return { eventId: json.id, meetUrl: json.hangoutLink ?? "" };
}

/** Updates the mirrored event; a missing event resolves and marks synced. */
export async function updateConsultEvent(b: Booking): Promise<void> {
  const db = createAdminClient();
  if (!b.google_event_id) {
    await db.from("bookings").update({ calendar_status: "synced" }).eq("id", b.id);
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
    console.warn("google event missing; treating update as success", b.reference);
    await db.from("bookings").update({ calendar_status: "synced" }).eq("id", b.id);
    return;
  }
  if (!res.ok) throw new Error(await readGoogleError(res));
  await db.from("bookings").update({ calendar_status: "synced" }).eq("id", b.id);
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
  await createAdminClient().from("bookings").update({ calendar_status: "pending" }).eq("id", bookingId);
  console.warn("calendar retry queued", bookingId, reason);
}

/**
 * Retries up to 25 pending rows (cron calls this). One row's failure never
 * stops the rest. Returns the number of rows flipped to synced.
 */
export async function processCalendarRetries(): Promise<number> {
  const db = createAdminClient();
  const { data } = await db.from("bookings").select("*").eq("calendar_status", "pending").limit(RETRY_LIMIT);
  const rows = ((data ?? []) as Booking[]).slice(0, RETRY_LIMIT);
  let synced = 0;
  for (const row of rows) {
    try {
      if (row.status === "cancelled") {
        await deleteConsultEvent(row);
      } else if (row.google_event_id) {
        await updateConsultEvent(row);
      } else {
        await createConsultEvent(row);
      }
      synced++;
    } catch (e) {
      console.error("calendar retry failed", row.reference, e instanceof Error ? e.message : e);
    }
  }
  return synced;
}

/** Disconnects Google: secrets deleted, calendar unlinked, old events kept. */
export async function disconnectGoogle(): Promise<void> {
  await setSecret("google_refresh_token", "");
  await setSecret("google_access_token", "");
  await createAdminClient().from("private_settings").update({ google_calendar: null }).eq("id", 1);
}

/** Wires Task 4's reschedule/cancel ports to the sync functions. */
export const calendarSyncHooks = {
  async onRescheduled(b: Booking): Promise<void> {
    await updateConsultEvent(b);
  },
  async onCancelled(b: Booking): Promise<void> {
    await deleteConsultEvent(b);
  },
};

export async function syncAfterConfirmed(b: Booking): Promise<void> {
  const status = await getGoogleStatus();
  if (!status.connected) return;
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
