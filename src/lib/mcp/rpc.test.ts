import { z } from "zod";
import { expect, it, vi } from "vitest";
import type { ApiContext } from "@/lib/api/auth";
import { handleRpc } from "./rpc";

vi.mock("server-only", () => ({}));

const context: ApiContext = { keyId: "k1", prefix: "ab12cd34", scopes: ["posts:read"], ip: null };
const tools = [{
  name: "echo", description: "Echo", scope: "posts:read" as const,
  input: z.object({ value: z.string() }),
  run: async (args: { value: string }) => args.value,
}];

it("initializes with tools, resources and prompts capabilities", async () => {
  const response = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { tools, resources: [], prompts: [], context });
  expect(response?.result).toMatchObject({ protocolVersion: expect.any(String), capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: "dr-olawole-studio" } });
});

it("lists tools with JSON schemas", async () => {
  const response = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { tools, resources: [], prompts: [], context });
  expect((response?.result as { tools: { name: string; inputSchema: unknown }[] }).tools[0])
    .toMatchObject({ name: "echo", inputSchema: { type: "object" } });
});

it("calls a tool and enforces scopes", async () => {
  await expect(handleRpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { value: "hi" } } }, { tools, resources: [], prompts: [], context }))
    .resolves.toMatchObject({ result: { content: [{ type: "text", text: "hi" }] } });
  await expect(handleRpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "echo", arguments: { value: "hi" } } }, { tools, resources: [], prompts: [], context: { ...context, scopes: [] } }))
    .resolves.toMatchObject({ error: { code: -32003 } });
});

it("returns protocol errors for unknown tools and bad params", async () => {
  expect(await handleRpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope" } }, { tools, resources: [], prompts: [], context }))
    .toMatchObject({ error: { code: -32602 } });
  expect(await handleRpc({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "echo", arguments: { value: 1 } } }, { tools, resources: [], prompts: [], context }))
    .toMatchObject({ error: { code: -32602 } });
  expect(await handleRpc({ jsonrpc: "2.0", id: 7, method: "nope" }, { tools, resources: [], prompts: [], context }))
    .toMatchObject({ error: { code: -32601 } });
  expect(await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, { tools, resources: [], prompts: [], context })).toBeNull();
});

it("hides tools the caller's scopes do not allow", async () => {
  const mixed = [
    { ...tools[0] },
    { ...tools[0], name: "write", scope: "posts:write" as const },
  ];
  const response = await handleRpc(
    { jsonrpc: "2.0", id: 12, method: "tools/list" },
    { tools: mixed, resources: [], prompts: [], context },
  );
  const names = (response?.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
  expect(names).toEqual(["echo"]);
});

it("enforces a resource's scope", async () => {
  const calendar = { uri: "studio://calendar", name: "Calendar", scope: "calendar:read" as const, read: async () => ({ ok: true }) };
  const deps = { tools: [], resources: [calendar], prompts: [], context };
  const request = { jsonrpc: "2.0", id: 13, method: "resources/read", params: { uri: "studio://calendar" } };

  expect(await handleRpc(request, deps)).toMatchObject({ error: { code: -32003 } });
  expect(await handleRpc(request, { ...deps, context: { ...context, scopes: ["calendar:read"] } }))
    .toMatchObject({ result: { contents: [{ uri: "studio://calendar" }] } });
});

it("lists only the resources the caller's scopes allow", async () => {
  const resources = [
    { uri: "studio://limits", name: "Limits", read: async () => ({}) },
    { uri: "studio://upcoming-calendar", name: "Calendar", scope: "calendar:read" as const, read: async () => ({}) },
  ];

  const listed = await handleRpc(
    { jsonrpc: "2.0", id: 16, method: "resources/list" },
    { tools: [], resources, prompts: [], context },
  );
  expect((listed?.result as { resources: { uri: string }[] }).resources.map((resource) => resource.uri))
    .toEqual(["studio://limits"]);

  const allowed = await handleRpc(
    { jsonrpc: "2.0", id: 17, method: "resources/list" },
    { tools: [], resources, prompts: [], context: { ...context, scopes: ["calendar:read"] } },
  );
  expect((allowed?.result as { resources: { uri: string }[] }).resources.map((resource) => resource.uri))
    .toEqual(["studio://limits", "studio://upcoming-calendar"]);
});

it("requires a prompt's required arguments", async () => {
  const prompt = { name: "hook", arguments: [{ name: "topic", required: true }], get: async () => "Hooks" };
  const response = await handleRpc(
    { jsonrpc: "2.0", id: 15, method: "prompts/get", params: { name: "hook", arguments: {} } },
    { tools: [], resources: [], prompts: [prompt], context },
  );
  expect(response).toMatchObject({ error: { code: -32602 } });
});

it("wraps JSON results, tool failures, resources and prompts", async () => {
  const deps = {
    tools: [
      { name: "object", description: "Object", scope: "posts:read" as const, input: z.object({}), run: async () => ({ ok: true }) },
      { name: "broken", description: "Broken", scope: "posts:read" as const, input: z.object({}), run: async () => { throw new Error("boom"); } },
    ],
    resources: [{ uri: "studio://limits", name: "Limits", mimeType: "application/json", read: async () => ({ x: 280 }) }],
    prompts: [{
      name: "hook", description: "Hook ideas", arguments: [{ name: "topic", required: true }],
      get: async (args: Record<string, string>) => `Hooks about ${args.topic}`,
    }],
    context,
  };

  expect(await handleRpc({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "object" } }, deps))
    .toMatchObject({ result: { content: [{ type: "text", text: '{"ok":true}' }] } });
  expect(await handleRpc({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "broken" } }, deps))
    .toMatchObject({ result: { content: [{ type: "text", text: "boom" }], isError: true } });
  expect(await handleRpc({ jsonrpc: "2.0", id: 10, method: "resources/read", params: { uri: "studio://limits" } }, deps))
    .toMatchObject({ result: { contents: [{ uri: "studio://limits", mimeType: "application/json", text: '{"x":280}' }] } });
  expect(await handleRpc({ jsonrpc: "2.0", id: 11, method: "prompts/get", params: { name: "hook", arguments: { topic: "HIV" } } }, deps))
    .toMatchObject({ result: { messages: [{ role: "user", content: { type: "text", text: "Hooks about HIV" } }] } });
});
