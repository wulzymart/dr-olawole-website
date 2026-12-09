import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const state = vi.hoisted(() => ({
  accounts: [] as { id: string; platform: string }[],
  /** The fake's social_posts table: idempotency key -> post id. */
  posts: new Map<string, string>(),
}));

vi.mock("@/lib/auth", () => ({ requireAdmin: async () => ({ user: { id: "admin" } }) }));
vi.mock("@/lib/booking/core", () => ({
  loadSettings: async () => ({ site: { timezone: "UTC" }, priv: {} }),
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: async () => [...state.posts.keys()].map((key) => ({ key })),
      }),
    }),
  }),
}));

vi.mock("@/lib/social/accounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/social/accounts")>()),
  listAccounts: async () => state.accounts,
}));

vi.mock("@/lib/social/posts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/social/posts")>();
  return {
    ...actual,
    createPost: async (_input: unknown, _source?: string, options: { idempotencyKey?: string } = {}) => {
      const key = options.idempotencyKey;
      const existing = key ? state.posts.get(key) : undefined;
      if (existing) return { id: existing };
      const id = `post-${state.posts.size + 1}`;
      if (key) state.posts.set(key, id);
      return { id };
    },
  };
});

import { importCsv } from "./actions";

const HEADER = "date,time,platform,kind,content";

beforeEach(() => {
  state.posts.clear();
  state.accounts = [{ id: "x-account", platform: "x" }];
});

it("imports the same CSV once and reports the retry as skipped", async () => {
  const csv = [
    HEADER,
    "2026-12-10,09:00,x,post,Hello",
    "2026-12-11,10:00,x,post,Second",
  ].join("\n");

  await expect(importCsv(csv)).resolves.toEqual({ created: 2, skipped: 0, errors: [] });
  await expect(importCsv(csv)).resolves.toEqual({ created: 0, skipped: 2, errors: [] });
  expect(state.posts.size).toBe(2);
});

it("creates only the fixed row after a partial import", async () => {
  const first = await importCsv([
    HEADER,
    "2026-12-10,09:00,x,post,Hello",
    "2026-12-11,10:00,myspace,post,Broken",
  ].join("\n"));
  expect(first).toMatchObject({ created: 1, skipped: 0 });
  expect(first.errors).toHaveLength(1);

  const second = await importCsv([
    HEADER,
    "2026-12-10,09:00,x,post,Hello",
    "2026-12-11,10:00,x,post,Broken",
  ].join("\n"));
  expect(second).toEqual({ created: 1, skipped: 1, errors: [] });
  expect(state.posts.size).toBe(2);
});

it("treats a corrected row as new", async () => {
  await importCsv(`${HEADER}\n2026-12-10,09:00,x,post,Helo`);
  await expect(importCsv(`${HEADER}\n2026-12-10,09:00,x,post,Hello`))
    .resolves.toEqual({ created: 1, skipped: 0, errors: [] });
});
