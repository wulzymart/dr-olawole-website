import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAuthDepsForTest } from "@/lib/api/auth";
import { generateApiKey } from "@/lib/api/keys";
import { resetRateLimits } from "@/lib/api/rate-limit";
import { MediaError } from "@/lib/media/errors";
import { MAX_MEDIA_SIZE } from "@/lib/media/types";

vi.mock("server-only", () => ({}));

const media = vi.hoisted(() => ({
  initiateUpload: vi.fn(),
  receiveUpload: vi.fn(),
  completeUpload: vi.fn(),
  listEditorialMedia: vi.fn(),
}));
vi.mock("@/lib/media/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/media/storage")>();
  return { ...actual, ...media };
});

const bootstrap = vi.hoisted(() => ({ getBootstrapAdmin: vi.fn() }));
vi.mock("@/lib/auth-bootstrap", () => bootstrap);

const { audit } = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock("@/lib/api/audit", () => ({ audit }));

const { key, prefix, hash } = generateApiKey();
const mediaId = "22222222-2222-4222-8222-222222222222";
const adminId = "11111111-1111-4111-8111-111111111111";
const bytes = Buffer.from("fake-jpeg-bytes");

let scopes: string[] = [];

const request = (path: string, method = "GET", init: RequestInit = {}) =>
  new Request(`http://x${path}`, {
    ...init,
    method,
    headers: { authorization: `Bearer ${key}`, ...(init.headers as Record<string, string> | undefined) },
  });

const context = { params: Promise.resolve({}) };

/** Serializes a multipart body so the request carries a real Content-Length, like a client would. */
const multipartRequest = async (parts: Record<string, string | File>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(parts)) form.set(name, value);
  const encoded = new Request("http://x/api/v1/media", { method: "POST", body: form });
  const body = await encoded.arrayBuffer();
  return new Request("http://x/api/v1/media", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": encoded.headers.get("content-type")!,
      "content-length": String(body.byteLength),
    },
    body,
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  scopes = [];
  setAuthDepsForTest({ lookup: async () => ({ key_hash: hash, scopes, revoked_at: null }) });
  bootstrap.getBootstrapAdmin.mockResolvedValue({ userId: adminId, email: "admin@example.com" });
  media.initiateUpload.mockResolvedValue(mediaId);
  media.receiveUpload.mockResolvedValue(undefined);
  media.completeUpload.mockResolvedValue({ id: mediaId, url: `/media/${mediaId}` });
  media.listEditorialMedia.mockResolvedValue({ items: [], nextPage: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  setAuthDepsForTest(undefined);
});

it("requires an API key", async () => {
  const { GET } = await import("./route");
  const response = await GET(new Request("http://x/api/v1/media"), context);
  expect(response.status).toBe(401);
});

it("enforces media:read before listing", async () => {
  scopes = ["media:write"];
  const { GET } = await import("./route");
  const response = await GET(request("/api/v1/media"), context);
  expect(response.status).toBe(403);
  expect(media.listEditorialMedia).not.toHaveBeenCalled();
});

it("lists media with search, kind and page filters", async () => {
  scopes = ["media:read"];
  media.listEditorialMedia.mockResolvedValue({
    items: [{ id: mediaId, name: "photo.jpg", type: "image/jpeg", size: 10, alt: "", url: `/media/${mediaId}`, createdAt: "2026-12-01T08:00:00.000Z" }],
    nextPage: 3,
  });

  const { GET } = await import("./route");
  const response = await GET(request("/api/v1/media?q=sleep&kind=image&page=2"), context);

  expect(media.listEditorialMedia).toHaveBeenCalledWith("sleep", "image", 2);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ items: [{ id: mediaId }], nextPage: 3 });
});

it("rejects invalid list filters", async () => {
  scopes = ["media:read"];
  const { GET } = await import("./route");
  const response = await GET(request("/api/v1/media?kind=audio"), context);

  expect(response.status).toBe(400);
  expect(media.listEditorialMedia).not.toHaveBeenCalled();
});

it("rejects a request whose declared length exceeds the upload cap without parsing it", async () => {
  scopes = ["media:write"];
  const formData = vi.spyOn(Request.prototype, "formData");
  const { POST } = await import("./route");
  const oversized = new Request("http://x/api/v1/media", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "multipart/form-data; boundary=x",
      "content-length": String(MAX_MEDIA_SIZE + 1024 * 1024 + 1),
    },
    body: "x",
  });
  const response = await POST(oversized, context);

  expect(response.status).toBe(413);
  expect(formData).not.toHaveBeenCalled();
  expect(media.initiateUpload).not.toHaveBeenCalled();
});

it("rejects a request without a Content-Length header", async () => {
  scopes = ["media:write"];
  const { POST } = await import("./route");
  const response = await POST(request("/api/v1/media", "POST", { body: new FormData() }), context);

  expect(response.status).toBe(411);
  expect(await response.json()).toMatchObject({ error: { code: "length_required" } });
  expect(media.initiateUpload).not.toHaveBeenCalled();
});

it("uploads a multipart file and audits it", async () => {
  scopes = ["media:write"];
  const { POST } = await import("./route");
  const response = await POST(await multipartRequest({
    file: new File([bytes], "photo.jpg", { type: "image/jpeg" }),
    alt: "A photo",
  }), context);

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
    action: "media.upload",
    resource: "media",
    resourceId: mediaId,
  }));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ id: mediaId, url: `/media/${mediaId}` });
});

it("rejects an upload without a file", async () => {
  scopes = ["media:write"];
  const { POST } = await import("./route");
  const response = await POST(await multipartRequest({}), context);

  expect(response.status).toBe(400);
  expect(media.initiateUpload).not.toHaveBeenCalled();
});

it("rejects an unsupported file type", async () => {
  scopes = ["media:write"];
  const { POST } = await import("./route");
  const response = await POST(await multipartRequest({ file: new File(["hello"], "notes.txt", { type: "text/plain" }) }), context);

  expect(response.status).toBe(400);
  expect(media.initiateUpload).not.toHaveBeenCalled();
});

it("maps a media pipeline error to its status", async () => {
  scopes = ["media:write"];
  media.receiveUpload.mockRejectedValue(new MediaError(422, "The contents do not match a supported image or video of that type."));
  const { POST } = await import("./route");
  const response = await POST(await multipartRequest({ file: new File([bytes], "photo.jpg", { type: "image/jpeg" }) }), context);

  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ error: { code: "media_error" } });
  expect(audit).not.toHaveBeenCalled();
});
