import { expect, it, vi } from "vitest";
import { newFeedItems, parseFeed } from "./parse";

vi.mock("server-only", () => ({}));

const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Health Notes</title>
<item><title>Sleep</title><link>https://example.com/sleep</link><guid>g1</guid><description>Better sleep</description></item>
<item><title>Salt</title><link>https://example.com/salt</link><guid>g2</guid><description>Less salt</description></item>
</channel></rss>`;

it("parses RSS into items", () => {
  const feed = parseFeed(rss);
  expect(feed.title).toBe("Health Notes");
  expect(feed.items.map((i) => i.guid)).toEqual(["g1", "g2"]);
  expect(feed.items[0]).toMatchObject({ title: "Sleep", link: "https://example.com/sleep", content: "Better sleep" });
});

it("returns only items after the last seen guid", () => {
  expect(newFeedItems(parseFeed(rss).items, "g1").map((i) => i.guid)).toEqual(["g2"]);
  expect(newFeedItems(parseFeed(rss).items, null)).toHaveLength(2);
});

it("returns the whole feed when the marker is absent from the document", () => {
  // The marker can leave a rolling window; the parser cannot know what already
  // exists, so it hands every item back and the sync dedupes them.
  const items = parseFeed(rss).items;
  expect(newFeedItems(items, "gone")).toEqual(items);
});

it("parses Atom entries with their id, alternate link, summary and updated time", () => {
  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
    <title>Atom Health</title>
    <entry>
      <title>Hydration</title>
      <id>urn:uuid:1</id>
      <link rel="self" href="https://example.com/self"/>
      <link rel="alternate" href="https://example.com/water"/>
      <summary>Drink water</summary>
      <updated>2026-12-01T10:00:00Z</updated>
    </entry>
    <entry>
      <title>No id</title>
      <link href="https://example.com/no-id"/>
      <content>Fallback to the link</content>
      <published>2026-12-02T08:30:00Z</published>
    </entry>
  </feed>`;

  const feed = parseFeed(atom);
  expect(feed.title).toBe("Atom Health");
  expect(feed.items).toEqual([
    {
      guid: "urn:uuid:1",
      title: "Hydration",
      link: "https://example.com/water",
      content: "Drink water",
      publishedAt: "2026-12-01T10:00:00.000Z",
    },
    {
      guid: "https://example.com/no-id",
      title: "No id",
      link: "https://example.com/no-id",
      content: "Fallback to the link",
      publishedAt: "2026-12-02T08:30:00.000Z",
    },
  ]);
});

it("falls back from a missing guid to the link and skips items with neither", () => {
  const feed = parseFeed(`<rss><channel><title>Mixed</title>
    <item><title>Linked</title><link>https://example.com/linked</link></item>
    <item><title>Anonymous</title></item>
  </channel></rss>`);

  expect(feed.items).toHaveLength(1);
  expect(feed.items[0].guid).toBe("https://example.com/linked");
});

it("reads content:encoded over the description and keeps a valid pubDate", () => {
  const feed = parseFeed(`<rss><channel><title>Notes</title><item>
    <title>Both</title>
    <link>https://example.com/both</link>
    <description>Short summary</description>
    <content:encoded><![CDATA[The full note]]></content:encoded>
    <pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate>
  </item></channel></rss>`);

  expect(feed.items[0]).toMatchObject({
    content: "The full note",
    publishedAt: "2026-12-01T10:00:00.000Z",
  });
});

it("leaves the title empty and the date null when the feed omits them", () => {
  const feed = parseFeed(`<rss><channel><item><guid>g1</guid></item></channel></rss>`);

  expect(feed.title).toBe("");
  expect(feed.items).toEqual([{ guid: "g1", title: "", link: "", content: "", publishedAt: null }]);
});
