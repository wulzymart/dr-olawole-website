import { expect, it } from "vitest";
import { canReply, decodeInboxCursor, encodeInboxCursor, inboxFilter } from "./inbox";

it("offers replies only when the adapter can reply to that kind", () => {
  const adapter = { inboxKinds: () => ["comment" as const], reply: async () => {} };
  expect(canReply(adapter, { kind: "comment", platform: "instagram" })).toBe(true);
  expect(canReply(adapter, { kind: "dm", platform: "instagram" })).toBe(false);
  expect(canReply(null, { kind: "comment", platform: "instagram" })).toBe(false);
  const readOnly = { inboxKinds: () => ["comment" as const] };
  expect(canReply(readOnly, { kind: "comment", platform: "instagram" })).toBe(false);
});

it("round-trips a pagination cursor and rejects a malformed one", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const receivedAt = "2026-12-08T12:00:00.000Z";
  expect(decodeInboxCursor(encodeInboxCursor({ received_at: receivedAt, id }))).toEqual({ receivedAt, id });
  expect(decodeInboxCursor(encodeInboxCursor({ received_at: null, id }))).toEqual({ receivedAt: null, id });
  expect(decodeInboxCursor("not-a-cursor")).toBeNull();
  expect(decodeInboxCursor(undefined)).toBeNull();
});

it("parses the inbox filters from URL text", () => {
  expect(inboxFilter.parse({ kind: "comment", platform: "instagram", unread: "1" }))
    .toEqual({ kind: "comment", platform: "instagram", unread: true });
  expect(inboxFilter.parse({ unread: "false" }).unread).toBe(false);
  expect(inboxFilter.parse({})).toEqual({});
  expect(inboxFilter.safeParse({ kind: "spam" }).success).toBe(false);
  expect(inboxFilter.safeParse({ platform: "myspace" }).success).toBe(false);
});
