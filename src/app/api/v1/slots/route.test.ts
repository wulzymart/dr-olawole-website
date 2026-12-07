import { beforeEach, expect, it, vi } from "vitest";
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

const { key, hash } = generateApiKey();

const lookupFor = (scopes: string[]) => async () => ({ key_hash: hash, scopes, revoked_at: null });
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
});

it("requires an API key", async () => {
  const { GET } = await import("./route");
  const response = await GET(new Request("http://x/api/v1/slots"), { lookup: lookupFor(["calendar:read"]) });
  expect(response.status).toBe(401);
});

it("enforces calendar:read on GET and calendar:write on PUT", async () => {
  const { GET, PUT } = await import("./route");

  const read = await GET(request(), { lookup: lookupFor(["calendar:write"]) });
  expect(read.status).toBe(403);

  const write = await PUT(request("PUT", { slots: [] }), { lookup: lookupFor(["calendar:read"]) });
  expect(write.status).toBe(403);

  expect(db.select).not.toHaveBeenCalled();
  expect(db.transaction).not.toHaveBeenCalled();
});

it("lists queue slots in camelCase", async () => {
  db.orderBy.mockResolvedValue([
    { id: "s1", weekday: 1, time: "09:00:00", platform: "x", account_id: null, capacity: 2, active: true },
    { id: "s2", weekday: 3, time: "17:30:00", platform: null, account_id: "a1", capacity: 1, active: false },
  ]);

  const { GET } = await import("./route");
  const response = await GET(request(), { lookup: lookupFor(["calendar:read"]) });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    slots: [
      { weekday: 1, time: "09:00", platform: "x", accountId: null, capacity: 2, active: true },
      { weekday: 3, time: "17:30", platform: null, accountId: "a1", capacity: 1, active: false },
    ],
  });
});

it("rejects an invalid slot before replacing anything", async () => {
  const { PUT } = await import("./route");
  const response = await PUT(request("PUT", { slots: [{ weekday: 0, time: "9:00" }] }), {
    lookup: lookupFor(["calendar:write"]),
  });

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  expect(db.transaction).not.toHaveBeenCalled();
});

it("replaces every slot in one transaction", async () => {
  const { PUT } = await import("./route");
  const response = await PUT(request("PUT", {
    slots: [
      { weekday: 1, time: "09:00", platform: "x", accountId: "11111111-1111-4111-8111-111111111111", capacity: 2 },
      { weekday: 5, time: "17:30" },
    ],
  }), { lookup: lookupFor(["calendar:write"]) });

  expect(response.status).toBe(204);
  expect(db.remove).toHaveBeenCalledWith(socialScheduleSlots);
  expect(db.values).toHaveBeenCalledWith([
    { weekday: 1, time: "09:00", platform: "x", account_id: "11111111-1111-4111-8111-111111111111", capacity: 2, active: true },
    { weekday: 5, time: "17:30", platform: null, account_id: null, capacity: 1, active: true },
  ]);
});
