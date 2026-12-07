import { expect, it, vi } from "vitest";
import { resolvePublishMedia } from "./media";

vi.mock("server-only", () => ({}));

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
