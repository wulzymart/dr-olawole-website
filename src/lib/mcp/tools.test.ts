import { z } from "zod";
import { beforeEach, expect, it, vi } from "vitest";
import { consumePublishBudget, resetRateLimits } from "@/lib/api/rate-limit";
import { SCOPES } from "@/lib/api/scopes";
import { studioPrompts } from "./prompts";
import { studioResources } from "./resources";
import { handleRpc } from "./rpc";
import { studioTools } from "./tools";

vi.mock("server-only", () => ({}));

const social = vi.hoisted(() => {
  class StudioError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
      super(message);
      this.name = "StudioError";
      this.status = status;
    }
  }
  return {
    StudioError,
    createPost: vi.fn(async () => ({ id: "p1" })),
    listPosts: vi.fn(async () => []),
    getPost: vi.fn(async () => ({ id: "11111111-1111-4111-8111-111111111111", targets: [] })),
    updatePost: vi.fn(async () => undefined),
    cancelPost: vi.fn(async () => undefined),
    publishPost: vi.fn(async () => undefined),
  };
});
vi.mock("@/lib/social/posts", () => social);
vi.mock("@/lib/api/audit", () => ({ audit: async () => {} }));

const postId = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
});

it("defines unique tools with valid scopes and schemas", () => {
  const names = studioTools.map((tool) => tool.name);
  expect(new Set(names).size).toBe(names.length);
  for (const tool of studioTools) {
    expect(SCOPES).toContain(tool.scope);
    expect(tool.input.safeParse({}).success).toBeDefined();
  }
});

it("post_create parses a minimal post and calls the service", async () => {
  const tool = studioTools.find((t) => t.name === "post_create")!;
  const result = await tool.run({ body: "Hello", targets: [{ platform: "x", kind: "post" }] }, { keyId: "k1", prefix: "ab12cd34", scopes: ["posts:write"], ip: null });
  expect(result).toEqual({ id: "p1" });
});

it("describes every tool as valid JSON Schema", () => {
  for (const tool of studioTools) {
    expect(() => z.toJSONSchema(tool.input, { io: "input" })).not.toThrow();
  }
});

it("lists only the tools the caller's scopes allow", async () => {
  const response = await handleRpc(
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { tools: studioTools, resources: [], prompts: [], context: { keyId: "k1", prefix: "ab12cd34", scopes: ["posts:read"], ip: null } },
  );
  const names = (response?.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
  expect(names).toContain("post_get");
  expect(names).not.toContain("post_create");
});

it("registers the studio resources and prompts", () => {
  expect(studioResources.map((resource) => resource.uri)).toEqual([
    "studio://platform-limits",
    "studio://upcoming-calendar",
  ]);
  expect(studioPrompts.map((prompt) => prompt.name)).toEqual(["hook-ideas", "article-to-social", "weekly-plan"]);
});

it("calendar_list accepts ISO dates and full datetimes, capped at 366 days", async () => {
  const tool = studioTools.find((t) => t.name === "calendar_list")!;
  const context = { keyId: "k1", prefix: "ab12cd34", scopes: ["calendar:read" as const], ip: null };

  await tool.run({ from: "2026-12-01", to: "2026-12-31" }, context);
  expect(social.listPosts).toHaveBeenLastCalledWith({
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-31T23:59:59.999Z",
  });

  await tool.run({ from: "2026-12-01T08:00:00Z", to: "2026-12-02T08:00:00Z" }, context);
  expect(social.listPosts).toHaveBeenLastCalledWith({
    from: "2026-12-01T08:00:00.000Z",
    to: "2026-12-02T08:00:00.000Z",
  });

  await expect(tool.run({ from: "2026-01-01", to: "2027-01-03" }, context))
    .rejects.toThrow("The range must be 366 days or fewer.");
});

it("post_schedule accepts an ISO date as a datetime", async () => {
  const tool = studioTools.find((t) => t.name === "post_schedule")!;

  await tool.run(
    { id: postId, scheduledAt: "2026-12-10" },
    { keyId: "k1", prefix: "ab12cd34", scopes: ["calendar:write"], ip: null },
  );

  expect(social.updatePost).toHaveBeenCalledWith(postId, { scheduledAt: "2026-12-10T00:00:00.000Z" });
});

it("refuses the eleventh MCP publish in a minute", async () => {
  const tool = studioTools.find((t) => t.name === "post_publish_now")!;
  const context = { keyId: "k-publish", prefix: "ab12cd34", scopes: ["posts:write" as const], ip: null };

  for (let i = 0; i < 10; i += 1) await tool.run({ id: postId }, context);

  await expect(tool.run({ id: postId }, context))
    .rejects.toThrow("Publish limit reached. Try again in a minute.");
  expect(social.publishPost).toHaveBeenCalledTimes(10);
});

it("shares the publish budget between REST and MCP", async () => {
  const tool = studioTools.find((t) => t.name === "post_publish_now")!;
  const context = { keyId: "k-shared", prefix: "ab12cd34", scopes: ["posts:write" as const], ip: null };

  // The REST publish route consumes the same helper for the same key.
  for (let i = 0; i < 10; i += 1) expect(consumePublishBudget("k-shared").ok).toBe(true);

  await expect(tool.run({ id: postId }, context)).rejects.toThrow("Publish limit reached");
  expect(social.publishPost).not.toHaveBeenCalled();
});
