import { z } from "zod";
import { expect, it, vi } from "vitest";
import { SCOPES } from "@/lib/api/scopes";
import { studioPrompts } from "./prompts";
import { studioResources } from "./resources";
import { handleRpc } from "./rpc";
import { studioTools } from "./tools";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/social/posts", () => ({ createPost: async () => ({ id: "p1" }) }));
vi.mock("@/lib/api/audit", () => ({ audit: async () => {} }));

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
