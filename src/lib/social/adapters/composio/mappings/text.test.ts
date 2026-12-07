import { expect, it } from "vitest";
import { MAPPINGS } from "./index";
import { COMPOSIO_TOOLS } from "../tools";

const base = {
  targetId: "t1", text: "Short post", options: {},
  media: [{ id: "m1", url: "https://media.example/a.jpg", type: "image/jpeg", alt: "Alt" }],
  account: { provider: "composio" as const, connectedAccountId: "ca-1", externalId: "acct-1" },
};

it("maps a single X post with media", () => {
  const mapping = MAPPINGS.x.post!;
  const post = { ...base, platform: "x" as const, kind: "post" as const };
  const steps = mapping.steps(post);
  expect(steps.map((step) => step.tool)).toEqual([COMPOSIO_TOOLS.x.createPost]);
  expect(steps[0].input(post, []))
    .toEqual({ text: "Short post", media_urls: ["https://media.example/a.jpg"], alt_text: ["Alt"] });
});

it("maps a thread as one step per split part", () => {
  const mapping = MAPPINGS.x.thread!;
  const long = { ...base, platform: "x" as const, kind: "thread" as const, text: "a ".repeat(200), media: [] };
  const steps = mapping.steps(long);
  expect(steps.length).toBeGreaterThan(1);
  for (const step of steps) expect((step.input(long, []) as { text: string }).text.length).toBeLessThanOrEqual(280);
});

it("chains thread replies to the previous post id", () => {
  const mapping = MAPPINGS.x.thread!;
  const long = { ...base, platform: "x" as const, kind: "thread" as const, text: "a ".repeat(200), media: [] };
  const steps = mapping.steps(long);
  expect(steps[1].input(long, [{ id: "1" }])).toMatchObject({ reply_in_reply_to_tweet_id: "1" });
});

it("maps a LinkedIn post", () => {
  const mapping = MAPPINGS.linkedin.post!;
  const post = { ...base, platform: "linkedin" as const, kind: "post" as const };
  const steps = mapping.steps(post);
  expect(steps.map((step) => step.tool)).toEqual([COMPOSIO_TOOLS.linkedin.createPost]);
  expect(steps[0].input(post, []))
    .toEqual({ author: "acct-1", commentary: "Short post" });
});
