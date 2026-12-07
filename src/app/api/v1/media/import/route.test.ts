import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthDepsForTest } from "@/lib/api/auth";
import { generateApiKey } from "@/lib/api/keys";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { MediaError } from "@/lib/media/errors";

vi.mock("server-only", () => ({}));

const media = vi.hoisted(() => ({
  initiateUpload: vi.fn(),
  receiveUpload: vi.fn(),
  completeUpload: vi.fn(),
}));
vi.mock("@/lib/media/storage", () => media);

const bootstrap = vi.hoisted(() => ({ getBootstrapAdmin: vi.fn() }));
vi.mock("@/lib/auth-bootstrap", () => bootstrap);

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("node:dns/promises", () => dns);

const { audit } = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock("@/lib/api/audit", () => ({ audit }));

const { key, prefix, hash } = generateApiKey();
const mediaId = "22222222-2222-4222-8222-222222222222";
const adminId = "11111111-1111-4111-8111-111111111111";
const bytes = Buffer.from("fake-jpeg-bytes");

let scopes: string[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

const request = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://x/api/v1/media/import", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const context = { params: Promise.resolve({}) };

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  scopes = [];
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes, revoked_at: null }) });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  bootstrap.getBootstrapAdmin.mockResolvedValue({ userId: adminId, email: "admin@example.com" });
  media.initiateUpload.mockResolvedValue(mediaId);
  media.receiveUpload.mockResolvedValue(undefined);
  media.completeUpload.mockResolvedValue({ id: mediaId, url: `/media/${mediaId}` });
});

afterEach(() => {
  setAuthDepsForTest(undefined);
  vi.unstubAllGlobals();
});

it("requires an API key", async () => {
  const { POST } = await import("./route");
  const response = await POST(new Request("http://x/api/v1/media/import", { method: "POST" }), context);
  expect(response.status).toBe(401);
});

it("enforces media:write before fetching", async () => {
  scopes = ["media:read"];
  const { POST } = await import("./route");
  const response = await POST(request({ url: "https://example.com/a.jpg" }), context);
  expect(response.status).toBe(403);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("rejects a private literal URL without calling fetch", async () => {
  scopes = ["media:write"];
  const { POST } = await import("./route");
  const response = await POST(request({ url: "http://127.0.0.1/a.jpg" }), context);

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(dns.lookup).not.toHaveBeenCalled();
});

it("rejects a hostname that resolves to a private address without calling fetch", async () => {
  scopes = ["media:write"];
  dns.lookup.mockResolvedValue([
    { address: "93.184.216.34", family: 4 },
    { address: "10.0.0.5", family: 4 },
  ]);
  const { POST } = await import("./route");
  const response = await POST(request({ url: "https://example.com/a.jpg" }), context);

  expect(response.status).toBe(400);
  expect(dns.lookup).toHaveBeenCalledWith("example.com", { all: true });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("rejects a redirect to a private address", async () => {
  scopes = ["media:write"];
  dns.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  fetchMock.mockResolvedValue(new Response(null, {
    status: 302,
    headers: { location: "http://169.254.169.254/latest/meta-data" },
  }));
  const { POST } = await import("./route");
  const response = await POST(request({ url: "https://example.com/a.jpg" }), context);

  expect(response.status).toBe(400);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ redirect: "manual" }));
});

it("rejects a response that is not a supported media type", async () => {
  scopes = ["media:write"];
  dns.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  fetchMock.mockResolvedValue(new Response("<html></html>", {
    status: 200,
    headers: { "content-type": "text/html" },
  }));
  const { POST } = await import("./route");
  const response = await POST(request({ url: "https://example.com/page.html" }), context);

  expect(response.status).toBe(415);
  expect(media.initiateUpload).not.toHaveBeenCalled();
});

it("rejects a response over the platform size cap", async () => {
  scopes = ["media:write"];
  dns.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  fetchMock.mockResolvedValue(new Response(null, {
    status: 200,
    headers: { "content-type": "image/jpeg", "content-length": String(50_000_001) },
  }));
  const { POST } = await import("./route");
  const response = await POST(request({ url: "https://example.com/huge.jpg" }), context);

  expect(response.status).toBe(413);
  expect(media.initiateUpload).not.toHaveBeenCalled();
});

it("imports a public media URL through the upload pipeline", async () => {
  scopes = ["media:write"];
  dns.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  fetchMock.mockResolvedValue(new Response(bytes, {
    status: 200,
    headers: { "content-type": "image/jpeg", "content-length": String(bytes.length) },
  }));
  const { POST } = await import("./route");
  const response = await POST(request({ url: "https://example.com/photo.jpg", alt: "A photo" }), context);

  expect(media.initiateUpload).toHaveBeenCalledWith(adminId, {
    name: "photo.jpg",
    type: "image/jpeg",
    size: bytes.length,
    alt: "A photo",
  });
  expect(media.receiveUpload).toHaveBeenCalledWith(mediaId, adminId, expect.any(Request));
  const upload = media.receiveUpload.mock.calls[0][2] as Request;
  expect(upload.headers.get("content-type")).toBe("image/jpeg");
  expect(Buffer.from(await upload.arrayBuffer())).toEqual(bytes);
  expect(media.completeUpload).toHaveBeenCalledWith(mediaId, adminId);
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actor: `api:${prefix}`,
    action: "media.import",
    resource: "media",
    resourceId: mediaId,
  }));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ id: mediaId, url: `/media/${mediaId}` });
});

it("maps a media pipeline error to its status", async () => {
  scopes = ["media:write"];
  dns.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  fetchMock.mockResolvedValue(new Response(bytes, {
    status: 200,
    headers: { "content-type": "image/jpeg" },
  }));
  media.receiveUpload.mockRejectedValue(new MediaError(422, "The contents do not match a supported image or video of that type."));
  const { POST } = await import("./route");
  const response = await POST(request({ url: "https://example.com/photo.jpg" }), context);

  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ error: { code: "media_error" } });
  expect(audit).not.toHaveBeenCalled();
});
