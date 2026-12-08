import { expect, it, vi } from "vitest";
import { ideaInput, ideaToComposerText } from "./ideas";

vi.mock("server-only", () => ({}));

it("validates ideas", () => {
  expect(ideaInput.safeParse({ title: "" }).success).toBe(false);
  expect(ideaInput.safeParse({ title: "Sleep series", platforms: ["instagram"] }).success).toBe(true);
  expect(ideaInput.safeParse({ title: "x", platforms: ["myspace"] }).success).toBe(false);
});

it("turns an idea into plain composer text", () => {
  expect(ideaToComposerText({ title: "Sleep series", notes: "3 posts on sleep hygiene" }))
    .toBe("Sleep series\n\n3 posts on sleep hygiene");
  expect(ideaToComposerText({ title: "<b>Bold</b>", notes: "" })).toBe("<b>Bold</b>");
});
