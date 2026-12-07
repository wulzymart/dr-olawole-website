import { afterEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { resolvePublishMedia, targetMedia } from "./media";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

const row = { id: "m1", content_type: "video/mp4", alt: "A clip", completed_at: "2026-12-07T10:00:00.000Z" };

it("uses the public media origin when configured", async () => {
  await expect(resolvePublishMedia([row as never], { publicOrigin: "https://cdn.example" }))
    .resolves.toEqual([{ id: "m1", url: "https://cdn.example/media/m1", type: "video/mp4", alt: "A clip" }]);
});

it("signs a short-lived URL at publish time otherwise", async () => {
  const signed = await resolvePublishMedia([row as never], { sign: async (id) => `https://s3.example/${id}?sig=x` });
  expect(signed[0].url).toBe("https://s3.example/m1?sig=x");
});

it("rejects incomplete media", async () => {
  await expect(resolvePublishMedia([{ ...row, completed_at: null } as never], { publicOrigin: "https://cdn.example" }))
    .rejects.toThrow("Media m1 is not ready.");
});

it("returns target media in the requested order, not database order", async () => {
  const rows = [
    { ...row, id: "m3", alt: "third" },
    { ...row, id: "m1", alt: "first" },
    { ...row, id: "m2", alt: "second" },
  ];
  vi.mocked(getDb).mockReturnValue({
    select: () => ({ from: () => ({ where: async () => rows }) }),
  } as never);
  vi.stubEnv("MEDIA_PUBLIC_ORIGIN", "https://cdn.example");

  await expect(targetMedia(["m2", "m1", "m3"])).resolves.toEqual([
    { id: "m2", url: "https://cdn.example/media/m2", type: "video/mp4", alt: "second" },
    { id: "m1", url: "https://cdn.example/media/m1", type: "video/mp4", alt: "first" },
    { id: "m3", url: "https://cdn.example/media/m3", type: "video/mp4", alt: "third" },
  ]);
});
