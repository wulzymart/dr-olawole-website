import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthDepsForTest } from "@/lib/api/auth";
import { generateApiKey } from "@/lib/api/keys";
import { socialScheduleSlots } from "@/lib/db/schema";

vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => {
  const values = vi.fn();
  const insert = vi.fn(() => ({ values }));
  const remove = vi.fn();
  const orderBy = vi.fn();
  const select = vi.fn(() => ({ from: () => ({ orderBy }) }));
  const tx = { delete: remove, insert };
  const transaction = vi.fn(async (callback: (handle: typeof tx) => Promise<void>) => callback(tx));
  return { select, orderBy, transaction, values, insert, remove };
});
vi.mock("@/lib/db", () => ({ getDb: () => ({ select: db.select, transaction: db.transaction }) }));

const { audit } = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock("@/lib/api/audit", () => ({ audit }));

const { key, prefix, hash } = generateApiKey();
const context = { params: Promise.resolve({}) };
let scopes: string[] = [];

const request = (method = "GET", body?: unknown) => new Request("http://x/api/v1/slots", {
  method,
  headers: {
    authorization: `Bearer ${key}`,
    ...(body === undefined ? {} : { "content-type": "application/json" }),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

beforeEach(() => {
  vi.clearAllMocks();
  scopes = [];
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes, revoked_at: null }) });
});

afterEach(() => setAuthDepsForTest(undefined));

it("requires an API key", async () => {
  const { GET } = await import("./route");
  const response = await GET(new Request("http://x/api/v1/slots"), context);
  expect(response.status).toBe(401);
});

it("enforces calendar:read on GET and calendar:write on PUT", async () => {
  const { GET, PUT } = await import("./route");

  scopes = ["calendar:write"];
  const read = await GET(request(), context);
  expect(read.status).toBe(403);

  scopes = ["calendar:read"];
  const write = await PUT(request("PUT", { slots: [] }), context);
  expect(write.status).toBe(403);

  expect(db.select).not.toHaveBeenCalled();
  expect(db.transaction).not.toHaveBeenCalled();
});

it("lists queue slots in camelCase", async () => {
  scopes = ["calendar:read"];
  db.orderBy.mockResolvedValue([
    { id: "s1", weekday: 1, time: "09:00:00", platform: "x", account_id: null, capacity: 2, active: true },
    { id: "s2", weekday: 3, time: "17:30:00", platform: null, account_id: "a1", capacity: 1, active: false },
  ]);

  const { GET } = await import("./route");
  const response = await GET(request(), context);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    slots: [
      { weekday: 1, time: "09:00", platform: "x", accountId: null, capacity: 2, active: true },
      { weekday: 3, time: "17:30", platform: null, accountId: "a1", capacity: 1, active: false },
    ],
  });
});

it("rejects an invalid slot before replacing anything", async () => {
  scopes = ["calendar:write"];
  const { PUT } = await import("./route");
  const response = await PUT(request("PUT", { slots: [{ weekday: 0, time: "9:00" }] }), context);

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  expect(db.transaction).not.toHaveBeenCalled();
  expect(audit).not.toHaveBeenCalled();
});

it("replaces every slot in one transaction", async () => {
  scopes = ["calendar:write"];
  const { PUT } = await import("./route");
  const response = await PUT(request("PUT", {
    slots: [
      { weekday: 1, time: "09:00", platform: "x", accountId: "11111111-1111-4111-8111-111111111111", capacity: 2 },
      { weekday: 5, time: "17:30" },
    ],
  }), context);

  expect(response.status).toBe(204);
  expect(db.remove).toHaveBeenCalledWith(socialScheduleSlots);
  expect(db.values).toHaveBeenCalledWith([
    { weekday: 1, time: "09:00", platform: "x", account_id: "11111111-1111-4111-8111-111111111111", capacity: 2, active: true },
    { weekday: 5, time: "17:30", platform: null, account_id: null, capacity: 1, active: true },
  ]);
  expect(audit).toHaveBeenCalledWith({
    actor: `api:${prefix}`,
    action: "slots.replace",
    resource: "social_schedule_slots",
    detail: { count: 2 },
    ip: null,
  });
});
