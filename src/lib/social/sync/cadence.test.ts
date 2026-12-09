import { expect, it } from "vitest";
import {
  DEFAULT_INBOX_WINDOW,
  historyDue,
  inboxDue,
  parseInboxWindow,
  type InboxWindow,
} from "./cadence";

// Africa/Lagos is UTC+1 all year, so local times are easy to reason about.
const LAGOS = "Africa/Lagos";
const WINDOW: InboxWindow = { startHour: 7, endHour: 22, minMinutesBetweenRuns: 60 };

it("is not due at 23:00 local, outside the active window", () => {
  expect(inboxDue("2026-12-08T22:00:00.000Z", LAGOS, WINDOW, null)).toBe(false);
});

it("is due at 08:00 local, inside the active window", () => {
  expect(inboxDue("2026-12-08T07:00:00.000Z", LAGOS, WINDOW, null)).toBe(true);
});

it("treats the window as half-open at both ends", () => {
  expect(inboxDue("2026-12-08T05:59:00.000Z", LAGOS, WINDOW, null)).toBe(false); // 06:59
  expect(inboxDue("2026-12-08T06:00:00.000Z", LAGOS, WINDOW, null)).toBe(true); // 07:00
  expect(inboxDue("2026-12-08T20:59:00.000Z", LAGOS, WINDOW, null)).toBe(true); // 21:59
  expect(inboxDue("2026-12-08T21:00:00.000Z", LAGOS, WINDOW, null)).toBe(false); // 22:00
});

it("waits the minimum minutes between runs", () => {
  const last = "2026-12-08T07:00:00.000Z"; // 08:00 local
  expect(inboxDue("2026-12-08T07:30:00.000Z", LAGOS, WINDOW, last)).toBe(false); // 08:30, 30 min later
  expect(inboxDue("2026-12-08T08:00:00.000Z", LAGOS, WINDOW, last)).toBe(true); // 09:00, exactly 60 min
  expect(inboxDue("2026-12-08T08:01:00.000Z", LAGOS, WINDOW, last)).toBe(true); // 09:01
});

it("runs again when the stored last run is invalid or in the future", () => {
  expect(inboxDue("2026-12-08T07:00:00.000Z", LAGOS, WINDOW, "not a date")).toBe(true);
  expect(inboxDue("2026-12-08T07:00:00.000Z", LAGOS, WINDOW, "2026-12-09T07:00:00.000Z")).toBe(false);
});

it("does not run when the timezone or now is invalid", () => {
  expect(inboxDue("not a date", LAGOS, WINDOW, null)).toBe(false);
  expect(inboxDue("2026-12-08T07:00:00.000Z", "Not/AZone", WINDOW, null)).toBe(false);
});

it("supports an overnight window", () => {
  const overnight = { startHour: 22, endHour: 6, minMinutesBetweenRuns: 0 };
  expect(inboxDue("2026-12-08T22:30:00.000Z", LAGOS, overnight, null)).toBe(true); // 23:30
  expect(inboxDue("2026-12-08T04:30:00.000Z", LAGOS, overnight, null)).toBe(true); // 05:30
  expect(inboxDue("2026-12-08T12:00:00.000Z", LAGOS, overnight, null)).toBe(false); // 13:00
});

it("refreshes history after six hours and always when never fetched", () => {
  const now = "2026-12-08T12:00:00.000Z";
  expect(historyDue(null, now)).toBe(true);
  expect(historyDue("2026-12-08T06:01:00.000Z", now)).toBe(false); // 5h59m
  expect(historyDue("2026-12-08T06:00:00.000Z", now)).toBe(true); // exactly 6h
  expect(historyDue("2026-12-08T05:00:00.000Z", now)).toBe(true); // 7h
  expect(historyDue("2026-12-08T13:00:00.000Z", now)).toBe(false); // future
  expect(historyDue("not a date", now)).toBe(true);
});

it("honours a custom history refresh window", () => {
  expect(historyDue("2026-12-08T11:00:00.000Z", "2026-12-08T12:00:00.000Z", 2)).toBe(false);
  expect(historyDue("2026-12-08T10:00:00.000Z", "2026-12-08T12:00:00.000Z", 2)).toBe(true);
});

it("parses a stored window and falls back to the default", () => {
  expect(parseInboxWindow('{"startHour":8,"endHour":20,"minMinutesBetweenRuns":30}'))
    .toEqual({ startHour: 8, endHour: 20, minMinutesBetweenRuns: 30 });
  expect(parseInboxWindow(null)).toEqual(DEFAULT_INBOX_WINDOW);
  expect(parseInboxWindow("not json")).toEqual(DEFAULT_INBOX_WINDOW);
  expect(parseInboxWindow('{"startHour":25,"endHour":20,"minMinutesBetweenRuns":30}'))
    .toEqual(DEFAULT_INBOX_WINDOW);
  expect(parseInboxWindow('{"startHour":8}')).toEqual(DEFAULT_INBOX_WINDOW);
});
