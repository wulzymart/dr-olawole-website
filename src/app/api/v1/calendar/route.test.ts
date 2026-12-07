import { beforeEach, expect, it, vi } from "vitest";
import { generateApiKey } from "@/lib/api/keys";

vi.mock("server-only", () => ({}));

const { listPosts } = vi.hoisted(() => ({ listPosts: vi.fn() }));
vi.mock("@/lib/social/posts", () => ({ listPosts }));

const { key, hash } = generateApiKey();

const lookupFor = (scopes: string[]) => async () => ({ key_hash: hash, scopes, revoked_at: null });
const request = (query = "") => new Request(`http://x/api/v1/calendar${query}`, {
  headers: { authorization: `Bearer ${key}` },
});

beforeEach(() => {
  vi.clearAllMocks();
});

it("requires an API key", async () => {
  const { GET } = await import("./route");
  const response = await GET(new Request("http://x/api/v1/calendar?from=2026-12-01&to=2026-12-31"), {
    lookup: lookupFor(["calendar:read"]),
  });
  expect(response.status).toBe(401);
});

it("enforces the calendar:read scope before running the handler", async () => {
  const { GET } = await import("./route");
  const response = await GET(request("?from=2026-12-01&to=2026-12-31"), { lookup: lookupFor(["accounts:read"]) });
  expect(response.status).toBe(403);
  expect(listPosts).not.toHaveBeenCalled();
});

it("rejects a missing or malformed range", async () => {
  const { GET } = await import("./route");
  for (const query of ["", "?from=2026-12-01", "?from=01-12-2026&to=2026-12-31"]) {
    const response = await GET(request(query), { lookup: lookupFor(["calendar:read"]) });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  }
  expect(listPosts).not.toHaveBeenCalled();
});

it("rejects a reversed range and a range longer than 366 days", async () => {
  const { GET } = await import("./route");
  for (const query of ["?from=2026-12-31&to=2026-12-01", "?from=2026-01-01&to=2027-01-03"]) {
    const response = await GET(request(query), { lookup: lookupFor(["calendar:read"]) });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  }
  expect(listPosts).not.toHaveBeenCalled();
});

it("lists the UTC range and groups posts by UTC day", async () => {
  listPosts.mockResolvedValue([
    { id: "p1", title: "World AIDS Day", status: "scheduled", scheduled_at: "2026-12-02T09:00:00.000Z" },
    { id: "p2", title: "Clinic hours", status: "draft", scheduled_at: "2026-12-02T18:30:00.000Z" },
    { id: "p3", title: "Prevention tips", status: "published", scheduled_at: "2026-12-05T00:30:00.000Z" },
    { id: "p4", title: "No time yet", status: "draft", scheduled_at: null },
  ]);

  const { GET } = await import("./route");
  const response = await GET(request("?from=2026-12-01&to=2026-12-31"), { lookup: lookupFor(["calendar:read"]) });

  expect(listPosts).toHaveBeenCalledWith({
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-31T23:59:59.999Z",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-31T23:59:59.999Z",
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
