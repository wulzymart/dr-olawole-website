import { expect, it, vi } from "vitest";
import { WEBHOOK_EVENTS, webhookInput } from "./service";

vi.mock("server-only", () => ({}));

it("accepts an http(s) url with at least one known event", () => {
  expect(webhookInput.safeParse({ url: "https://hooks.example/studio", events: ["post.published"] }).success).toBe(true);
  expect(webhookInput.safeParse({ url: "http://localhost:3000/hook", events: WEBHOOK_EVENTS }).success).toBe(true);
});

it("rejects urls that are not http(s), unknown events and an empty event list", () => {
  expect(webhookInput.safeParse({ url: "ftp://hooks.example/studio", events: ["post.published"] }).success).toBe(false);
  expect(webhookInput.safeParse({ url: "not a url", events: ["post.published"] }).success).toBe(false);
  expect(webhookInput.safeParse({ url: "https://hooks.example/studio", events: [] }).success).toBe(false);
  expect(webhookInput.safeParse({ url: "https://hooks.example/studio", events: ["post.unknown"] }).success).toBe(false);
});
