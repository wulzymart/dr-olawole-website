import { expect, it } from "vitest";
import { apiKeyInput } from "./key-input";

it("requires a name and at least one known scope", () => {
  expect(apiKeyInput.safeParse({ name: "", scopes: [] }).success).toBe(false);
  expect(apiKeyInput.safeParse({ name: "n8n", scopes: ["nope"] }).success).toBe(false);
  expect(apiKeyInput.safeParse({ name: "n8n", scopes: ["posts:read"] }).success).toBe(true);
});
