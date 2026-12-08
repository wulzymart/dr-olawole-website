import { expect, it, vi } from "vitest";
import { assistantInstructions, brandVoiceInstructions } from "./brand-voice";

vi.mock("server-only", () => ({}));

it("adds the brand voice when present", () => {
  expect(brandVoiceInstructions("Warm, direct, first person."))
    .toBe("Write in the owner's brand voice: Warm, direct, first person.");
  expect(brandVoiceInstructions("   ")).toBe("");
});

it("builds the assistant instructions", () => {
  const text = assistantInstructions("Warm and direct.", "2026-12-08");
  expect(text).toContain("content assistant for a medical practice");
  expect(text).toContain("Warm and direct.");
  expect(text).toContain("2026-12-08");
  expect(text).toContain("studio MCP tools");
});
