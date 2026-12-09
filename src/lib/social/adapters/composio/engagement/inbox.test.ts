import { expect, it } from "vitest";
import { INBOX_MAPPINGS } from "./inbox";

it("maps Instagram comments and replies", () => {
  const mapping = INBOX_MAPPINGS.instagram!;
  expect(mapping.kinds).toContain("comment");
  const items = mapping.items({ data: [
    { id: "c1", text: "Great post", username: "ada", timestamp: "2026-12-01T10:00:00Z" },
    { id: "c2", text: "Thanks", username: "dr", timestamp: "2026-12-01T11:00:00Z", parent_id: "c1" },
  ] }, "instagram");
  expect(items).toEqual([
    { externalId: "c1", kind: "comment", authorName: "ada", body: "Great post", parentExternalId: null, receivedAt: "2026-12-01T10:00:00Z", permalink: null },
    expect.objectContaining({ externalId: "c2", parentExternalId: "c1" }),
  ]);
  expect(mapping.replyInput(items[0], "Thank you")).toEqual({ ig_comment_id: "c1", message: "Thank you" });
});

it("declares no reply tool where the network cannot reply", () => {
  expect(INBOX_MAPPINGS.tiktok?.replyTool ?? null).toBeNull();
});

it("skips entries without an id or timestamp", () => {
  const items = INBOX_MAPPINGS.instagram!.items({ data: [
    { text: "missing id", timestamp: "2026-12-01T10:00:00Z" },
    { id: "c3" },
    null,
    {},
    { id: "c4", text: "kept", timestamp: "2026-12-01T12:00:00Z" },
  ] }, "instagram");
  expect(items).toEqual([
    expect.objectContaining({ externalId: "c4", body: "kept" }),
  ]);
  expect(INBOX_MAPPINGS.instagram!.items(null, "instagram")).toEqual([]);
});

it("maps Facebook comments with the Graph comment fields", () => {
  expect(INBOX_MAPPINGS.facebook!.items({ data: [
    {
      id: "f1",
      message: "Nice one",
      created_time: "2026-12-01T12:00:00Z",
      from: { name: "Ada" },
      parent: { id: "f0" },
      permalink_url: "https://facebook.example/f1",
    },
  ] }, "facebook")).toEqual([
    {
      externalId: "f1",
      kind: "comment",
      authorName: "Ada",
      body: "Nice one",
      permalink: "https://facebook.example/f1",
      parentExternalId: "f0",
      receivedAt: "2026-12-01T12:00:00Z",
    },
  ]);
});

it("maps X mentions using the author expansion", () => {
  expect(INBOX_MAPPINGS.x!.items({
    data: [
      {
        id: "t1",
        text: "hello",
        author_id: "u1",
        created_at: "2026-12-01T10:00:00Z",
        referenced_tweets: [{ type: "replied_to", id: "t0" }],
      },
    ],
    includes: { users: [{ id: "u1", name: "Ada", username: "ada", profile_image_url: "https://img.example/ada" }] },
  }, "x")).toEqual([
    {
      externalId: "t1",
      kind: "mention",
      authorName: "Ada",
      authorAvatar: "https://img.example/ada",
      body: "hello",
      permalink: "https://x.com/ada/status/t1",
      parentExternalId: "t0",
      receivedAt: "2026-12-01T10:00:00Z",
    },
  ]);
});

it("maps Threads mentions and builds the reply payload", () => {
  const items = INBOX_MAPPINGS.threads!.items({ data: [
    {
      id: "th1",
      text: "hello there",
      username: "ada",
      timestamp: "2026-12-01T09:00:00Z",
      permalink: "https://threads.net/th1",
    },
  ] }, "threads");
  expect(items).toEqual([
    {
      externalId: "th1",
      kind: "mention",
      authorName: "ada",
      body: "hello there",
      permalink: "https://threads.net/th1",
      parentExternalId: null,
      receivedAt: "2026-12-01T09:00:00Z",
    },
  ]);
  expect(INBOX_MAPPINGS.threads!.replyInput(items[0], "thanks")).toEqual({
    reply_to_id: "th1",
    reply_source: "mention",
    media_type: "TEXT",
    text: "thanks",
  });
});

/** Narrows a mapping by its declared scope so its list input can be called. */
function postMapping(platform: "instagram" | "facebook") {
  const mapping = INBOX_MAPPINGS[platform]!;
  if (mapping.scope !== "post") throw new Error(`${platform} should be post-scoped`);
  return mapping;
}

function accountMapping(platform: "x" | "threads") {
  const mapping = INBOX_MAPPINGS[platform]!;
  if (mapping.scope !== "account") throw new Error(`${platform} should be account-scoped`);
  return mapping;
}

it("builds list inputs from the connected account, the post and the sync window", () => {
  expect(postMapping("instagram").listInput(
    { externalId: "ig-user" },
    { providerPostId: "m1" },
    "2026-12-01T00:00:00Z",
  )).toMatchObject({ ig_media_id: "m1" });
  expect(postMapping("facebook").listInput(
    { externalId: "page-1" },
    { providerPostId: "p1" },
    "2026-12-01T00:00:00Z",
  )).toMatchObject({ object_id: "p1", page_id: "page-1" });
  // X and Threads read the whole account, so their input never takes a post.
  expect(accountMapping("x").listInput({ externalId: "u1" }, "2026-12-01T00:00:00Z")).toMatchObject({
    id: "u1",
    start_time: "2026-12-01T00:00:00Z",
  });
  expect(() => accountMapping("x").listInput({ externalId: null }, "2026-12-01T00:00:00Z")).toThrow();
});

it("declares whether each inbox read is account or post scoped", () => {
  expect(INBOX_MAPPINGS.instagram!.scope).toBe("post");
  expect(INBOX_MAPPINGS.facebook!.scope).toBe("post");
  expect(INBOX_MAPPINGS.x!.scope).toBe("account");
  expect(INBOX_MAPPINGS.threads!.scope).toBe("account");
});
