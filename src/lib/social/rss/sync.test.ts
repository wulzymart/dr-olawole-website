import { expect, it, vi } from "vitest";
import type { PostInput } from "../inputs";
import { feedDue, feedTargetList, syncFeeds, templateBody, type FeedRow, type FeedState, type FeedSyncDeps } from "./sync";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-12-09T10:00:00.000Z");

const feed: FeedRow = {
  id: "f1",
  url: "https://example.com/feed.xml",
  title: "",
  targets: [{ platform: "x", kind: "post" }],
  template: "{{title}} - {{link}}\n{{content}}",
  lastSeenGuid: "g1",
};

const rss = `<rss><channel><title>Health Notes</title>
  <item><title>Sleep</title><link>https://example.com/sleep</link><guid>g1</guid><description>Old</description></item>
  <item><title>Salt</title><link>https://example.com/salt</link><guid>g2</guid><description>Less salt</description></item>
  <item><title>Water</title><link>https://example.com/water</link><guid>g3</guid><description>More water</description></item>
</channel></rss>`;

function deps(overrides: Partial<FeedSyncDeps> = {}): FeedSyncDeps {
  return {
    listFeeds: async () => [feed],
    load: async () => rss,
    findExistingLinks: async () => new Set(),
    create: async () => ({ id: "p1" }),
    save: async () => {},
    now: () => NOW,
    recordFailure: () => {},
    ...overrides,
  };
}

it("creates one draft per new item with the template filled and advances the marker", async () => {
  const created: PostInput[] = [];
  const saved: { id: string; state: FeedState }[] = [];

  const result = await syncFeeds(deps({
    create: async (input) => {
      created.push(input);
      return { id: `p${created.length}` };
    },
    save: async (id, state) => {
      saved.push({ id, state });
    },
  }));

  expect(result).toEqual({ feeds: 1, drafts: 2 });
  expect(created).toEqual([
    {
      title: "Salt",
      body: "Salt - https://example.com/salt\nLess salt",
      linkUrl: "https://example.com/salt",
      scheduledAt: null,
      tags: [],
      targets: [{ platform: "x", kind: "post", content: "Salt - https://example.com/salt\nLess salt", mediaIds: [], options: {} }],
    },
    {
      title: "Water",
      body: "Water - https://example.com/water\nMore water",
      linkUrl: "https://example.com/water",
      scheduledAt: null,
      tags: [],
      targets: [{ platform: "x", kind: "post", content: "Water - https://example.com/water\nMore water", mediaIds: [], options: {} }],
    },
  ]);
  expect(saved).toEqual([{
    id: "f1",
    state: { lastSeenGuid: "g3", checkedAt: NOW.toISOString(), title: "Health Notes" },
  }]);
});

it("polls a feed only when its last check is at least fifteen minutes old", () => {
  expect(feedDue(null, NOW)).toBe(true);
  expect(feedDue("2026-12-09T09:45:01.000Z", NOW)).toBe(false);
  expect(feedDue("2026-12-09T09:45:00.000Z", NOW)).toBe(true);
  expect(feedDue("2026-12-09T09:00:00.000Z", NOW)).toBe(true);
  expect(feedDue("not a date", NOW)).toBe(true);
});

it("creates nothing when the feed has no unseen items", async () => {
  const create = vi.fn();
  const saved: FeedState[] = [];

  const result = await syncFeeds(deps({
    load: async () => `<rss><channel><title>Notes</title><item><guid>g1</guid></item></channel></rss>`,
    create,
    save: async (_id, state) => {
      saved.push(state);
    },
  }));

  expect(result).toEqual({ feeds: 1, drafts: 0 });
  expect(create).not.toHaveBeenCalled();
  expect(saved[0]).toMatchObject({ lastSeenGuid: "g1" });
});

it("stops at a failed item so the next poll retries it, and still records the check", async () => {
  const created: string[] = [];
  const failures: string[] = [];
  const saved: FeedState[] = [];

  const result = await syncFeeds(deps({
    create: async (input) => {
      if (input.title === "Water") throw new Error("account missing");
      created.push(input.title);
      return { id: input.title };
    },
    save: async (_id, state) => {
      saved.push(state);
    },
    recordFailure: (id, error) => failures.push(`${id}:${error instanceof Error ? error.message : ""}`),
  }));

  expect(result).toEqual({ feeds: 1, drafts: 1 });
  expect(created).toEqual(["Salt"]);
  expect(failures).toEqual(["f1:account missing"]);
  expect(saved[0]).toEqual({ lastSeenGuid: "g2", checkedAt: NOW.toISOString(), title: "Health Notes" });
});

it("records a load failure, marks the feed checked and keeps its marker", async () => {
  const failures: string[] = [];
  const saved: FeedState[] = [];

  const result = await syncFeeds(deps({
    load: async () => {
      throw new Error("offline");
    },
    save: async (_id, state) => {
      saved.push(state);
    },
    recordFailure: (id) => failures.push(id),
  }));

  expect(result).toEqual({ feeds: 0, drafts: 0 });
  expect(failures).toEqual(["f1"]);
  expect(saved).toEqual([{ lastSeenGuid: "g1", checkedAt: NOW.toISOString() }]);
});

it("reads a newest-first feed from its older end so new items are not missed", async () => {
  const newestFirst = `<rss><channel><title>Notes</title>
    <item><guid>g4</guid><title>Newest</title><pubDate>Wed, 03 Dec 2026 10:00:00 GMT</pubDate></item>
    <item><guid>g3</guid><title>Older</title><pubDate>Tue, 02 Dec 2026 10:00:00 GMT</pubDate></item>
    <item><guid>g2</guid><title>Oldest seen</title><pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate></item>
  </channel></rss>`;
  const created: string[] = [];
  const saved: FeedState[] = [];

  await syncFeeds(deps({
    listFeeds: async () => [{ ...feed, lastSeenGuid: "g2" }],
    load: async () => newestFirst,
    create: async (input) => {
      created.push(input.title);
      return { id: input.title };
    },
    save: async (_id, state) => {
      saved.push(state);
    },
  }));

  expect(created).toEqual(["Older", "Newest"]);
  expect(saved[0]).toMatchObject({ lastSeenGuid: "g4" });
});

it("skips an item whose link already has a post when the marker is gone", async () => {
  const created: string[] = [];
  const asked: string[][] = [];

  const result = await syncFeeds(deps({
    listFeeds: async () => [{ ...feed, lastSeenGuid: "gone" }],
    findExistingLinks: async (keys) => {
      asked.push(keys);
      return new Set(keys.filter((key) => key === "https://example.com/salt"));
    },
    create: async (input) => {
      created.push(input.title);
      return { id: input.title };
    },
  }));

  expect(asked).toEqual([["https://example.com/sleep", "https://example.com/salt", "https://example.com/water"]]);
  expect(created).toEqual(["Sleep", "Water"]);
  expect(result).toEqual({ feeds: 1, drafts: 2 });
});

it("imports every item when the marker is gone and nothing exists yet", async () => {
  const created: string[] = [];

  const result = await syncFeeds(deps({
    listFeeds: async () => [{ ...feed, lastSeenGuid: "gone" }],
    create: async (input) => {
      created.push(input.title);
      return { id: input.title };
    },
  }));

  expect(created).toEqual(["Sleep", "Salt", "Water"]);
  expect(result).toEqual({ feeds: 1, drafts: 3 });
});

it("matches an item without a link on its stored title", async () => {
  const xml = `<rss><channel><title>Notes</title>
    <item><guid>n1</guid><title>Already drafted</title></item>
    <item><guid>n2</guid><title>New one</title></item>
  </channel></rss>`;
  const created: string[] = [];

  await syncFeeds(deps({
    listFeeds: async () => [{ ...feed, lastSeenGuid: "gone" }],
    load: async () => xml,
    findExistingLinks: async (keys) => new Set(keys.filter((key) => key === "Already drafted")),
    create: async (input) => {
      created.push(input.title);
      return { id: input.title };
    },
  }));

  expect(created).toEqual(["New one"]);
});

it("does not import the same link twice within one feed document", async () => {
  const xml = `<rss><channel><title>Notes</title>
    <item><guid>d1</guid><title>First copy</title><link>https://example.com/same</link></item>
    <item><guid>d2</guid><title>Second copy</title><link>https://example.com/same</link></item>
  </channel></rss>`;
  const created: string[] = [];
  const saved: FeedState[] = [];

  await syncFeeds(deps({
    listFeeds: async () => [{ ...feed, lastSeenGuid: null }],
    load: async () => xml,
    create: async (input) => {
      created.push(input.title);
      return { id: input.title };
    },
    save: async (_id, state) => {
      saved.push(state);
    },
  }));

  expect(created).toEqual(["First copy"]);
  expect(saved[0]).toMatchObject({ lastSeenGuid: "d2" });
});

it("keeps only well-formed stored targets", () => {
  expect(feedTargetList([
    { platform: "x" },
    { platform: "nope" },
    { platform: "linkedin", kind: "document" },
  ])).toEqual([
    { platform: "x", kind: "post" },
    { platform: "linkedin", kind: "document" },
  ]);
  expect(feedTargetList(null)).toEqual([]);
});

it("uses a readable default body when the feed has no template", () => {
  expect(templateBody("", { guid: "g", title: "T", link: "L", content: "C", publishedAt: null }))
    .toBe("T\n\nC\n\nL");
  expect(templateBody("{{title}} only", { guid: "g", title: "T", link: "L", content: "C", publishedAt: null }))
    .toBe("T only");
});
