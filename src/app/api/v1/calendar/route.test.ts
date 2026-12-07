import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthDepsForTest } from "@/lib/api/auth";
import { generateApiKey } from "@/lib/api/keys";

vi.mock("server-only", () => ({}));

const { listPosts } = vi.hoisted(() => ({ listPosts: vi.fn() }));
vi.mock("@/lib/social/posts", () => ({ listPosts }));

const { loadSettings } = vi.hoisted(() => ({
  loadSettings: vi.fn(async () => ({ site: { timezone: "Africa/Lagos" } })),
}));
vi.mock("@/lib/booking/core", () => ({ loadSettings }));

const { key, hash } = generateApiKey();
const context = { params: Promise.resolve({}) };
let scopes: string[] = [];

const request = (query = "") => new Request(`http://x/api/v1/calendar${query}`, {
  headers: { authorization: `Bearer ${key}` },
});

beforeEach(() => {
  vi.clearAllMocks();
  scopes = [];
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes, revoked_at: null }) });
});

afterEach(() => setAuthDepsForTest(undefined));

it("requires an API key", async () => {
  const { GET } = await import("./route");
  const response = await GET(new Request("http://x/api/v1/calendar?from=2026-12-01&to=2026-12-31"), context);
  expect(response.status).toBe(401);
});

it("enforces the calendar:read scope before running the handler", async () => {
  scopes = ["accounts:read"];
  const { GET } = await import("./route");
  const response = await GET(request("?from=2026-12-01&to=2026-12-31"), context);
  expect(response.status).toBe(403);
  expect(listPosts).not.toHaveBeenCalled();
});

it("rejects a missing or malformed range", async () => {
  scopes = ["calendar:read"];
  const { GET } = await import("./route");
  for (const query of ["", "?from=2026-12-01", "?from=01-12-2026&to=2026-12-31"]) {
    const response = await GET(request(query), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  }
  expect(listPosts).not.toHaveBeenCalled();
  expect(loadSettings).not.toHaveBeenCalled();
});

it("rejects a reversed range and a range longer than 366 days", async () => {
  scopes = ["calendar:read"];
  const { GET } = await import("./route");
  for (const query of ["?from=2026-12-31&to=2026-12-01", "?from=2026-01-01&to=2027-01-03"]) {
    const response = await GET(request(query), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  }
  expect(listPosts).not.toHaveBeenCalled();
});

it("lists the site-timezone range and groups posts by local day", async () => {
  scopes = ["calendar:read"];
  listPosts.mockResolvedValue([
    { id: "p1", title: "World AIDS Day", status: "scheduled", scheduled_at: "2026-12-02T09:00:00.000Z" },
    { id: "p2", title: "Clinic hours", status: "draft", scheduled_at: "2026-12-02T18:30:00.000Z" },
    { id: "p3", title: "Prevention tips", status: "published", scheduled_at: "2026-12-05T00:30:00.000Z" },
    { id: "p4", title: "No time yet", status: "draft", scheduled_at: null },
  ]);

  const { GET } = await import("./route");
  const response = await GET(request("?from=2026-12-01&to=2026-12-31"), context);

  expect(listPosts).toHaveBeenCalledWith({
    from: "2026-11-30T23:00:00.000Z",
    to: "2026-12-31T22:59:59.999Z",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    from: "2026-11-30T23:00:00.000Z",
    to: "2026-12-31T22:59:59.999Z",
    timezone: "Africa/Lagos",
    days: {
      "2026-12-02": [
        { id: "p1", title: "World AIDS Day", status: "scheduled", scheduledAt: "2026-12-02T09:00:00.000Z" },
        { id: "p2", title: "Clinic hours", status: "draft", scheduledAt: "2026-12-02T18:30:00.000Z" },
      ],
      "2026-12-05": [
        { id: "p3", title: "Prevention tips", status: "published", scheduledAt: "2026-12-05T00:30:00.000Z" },
      ],
    },
  });
});

it("puts a late-UTC post on the next local day and inside that day's range", async () => {
  scopes = ["calendar:read"];
  listPosts.mockResolvedValue([
    { id: "p1", title: "Late night", status: "scheduled", scheduled_at: "2026-12-01T23:30:00.000Z" },
  ]);

  const { GET } = await import("./route");
  const response = await GET(request("?from=2026-12-02&to=2026-12-02"), context);

  expect(listPosts).toHaveBeenCalledWith({
    from: "2026-12-01T23:00:00.000Z",
    to: "2026-12-02T22:59:59.999Z",
  });
  expect(await response.json()).toEqual({
    from: "2026-12-01T23:00:00.000Z",
    to: "2026-12-02T22:59:59.999Z",
    timezone: "Africa/Lagos",
    days: {
      "2026-12-02": [
        { id: "p1", title: "Late night", status: "scheduled", scheduledAt: "2026-12-01T23:30:00.000Z" },
      ],
    },
  });
});
