import { z } from "zod";
import { expect, it, vi } from "vitest";
import { apiError, ApiHttpError, readJson } from "./http";

vi.mock("server-only", () => ({}));

it("uses the documented error envelope", async () => {
  const response = apiError(403, "forbidden", "This key lacks posts:write.", { scope: "posts:write" });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    error: { code: "forbidden", message: "This key lacks posts:write.", details: { scope: "posts:write" } },
  });
  expect(response.headers.get("cache-control")).toBe("no-store");
});

it("rejects wrong content types and invalid bodies", async () => {
  const schema = z.object({ title: z.string().min(1) });
  await expect(readJson(new Request("http://x", { method: "POST", body: "{}" }), schema))
    .rejects.toMatchObject({ status: 415 });
  await expect(readJson(new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), schema))
    .rejects.toBeInstanceOf(ApiHttpError);
  await expect(readJson(new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: "{\"title\":\"ok\"}" }), schema))
    .resolves.toEqual({ title: "ok" });
});
