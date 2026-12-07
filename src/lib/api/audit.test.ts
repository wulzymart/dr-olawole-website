import { expect, it, vi } from "vitest";
import { audit } from "./audit";

vi.mock("server-only", () => ({}));

const fakeDb = () => {
  const rows: Record<string, unknown>[] = [];
  const db = {
    insert: () => ({
      values: async (row: Record<string, unknown>) => {
        rows.push(row);
      },
    }),
  };
  return { db, rows };
};

it("stores the event without secrets", async () => {
  const { db, rows } = fakeDb();
  await audit({ actor: "api:ab12cd34", action: "post.create", resource: "social_post", resourceId: "p1", ip: "127.0.0.1" }, db as never);
  expect(rows[0]).toMatchObject({ actor: "api:ab12cd34", action: "post.create", resource: "social_post", resource_id: "p1" });
});

it("caps oversized detail at 4,000 characters", async () => {
  const { db, rows } = fakeDb();
  await audit({ actor: "admin", action: "post.create", resource: "social_post", detail: { body: "x".repeat(10_000) } }, db as never);
  const detail = rows[0].detail as { truncated: string };
  expect(detail.truncated).toHaveLength(4_000);
  expect(detail.truncated.startsWith('{"body":"xxx')).toBe(true);
});

it("defaults optional columns", async () => {
  const { db, rows } = fakeDb();
  await audit({ actor: "admin", action: "post.create", resource: "social_post" }, db as never);
  expect(rows[0]).toMatchObject({ detail: {}, ip: null, resource_id: null });
});
