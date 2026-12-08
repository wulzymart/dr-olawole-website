import { expect, it } from "vitest";
import { QUICK_ACTIONS, quickActionPrompt } from "./quick-actions";

it("maps every quick action to a prompt", () => {
  expect(QUICK_ACTIONS.map((action) => action.id)).toEqual(["plan-week", "article-to-posts", "what-worked", "draft-post"]);
  expect(quickActionPrompt("plan-week")).toContain("content calendar");
  expect(() => quickActionPrompt("nope" as never)).toThrow();
});
