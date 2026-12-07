import { afterEach, expect, it, vi } from "vitest";

const { runWorker } = vi.hoisted(() => ({
  runWorker: vi.fn(async () => ({ claimed: 0, published: 0, retried: 0, failed: 0 })),
}));
vi.mock("@/lib/social/worker", () => ({ runWorker }));
vi.mock("server-only", () => ({}));

afterEach(() => vi.unstubAllEnvs());

it("requires the cron secret", async () => {
  vi.stubEnv("CRON_SECRET", "s3cret");
  const { GET } = await import("./route");
  expect((await GET(new Request("http://localhost/api/cron/social"))).status).toBe(401);
  expect((await GET(new Request("http://localhost/api/cron/social", { headers: { authorization: "Bearer s3cret" } }))).status).toBe(200);
  expect(runWorker).toHaveBeenCalledTimes(1);
});
