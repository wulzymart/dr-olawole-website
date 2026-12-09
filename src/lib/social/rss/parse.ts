import { DOMParser } from "linkedom";

/** One entry of a feed, normalized across RSS and Atom. */
export interface FeedItem {
  /** Stable identity: the item guid/id, or its link when the feed has none. */
  guid: string;
  title: string;
  link: string;
  content: string;
  /** ISO instant, or null when the feed has no usable date. */
  publishedAt: string | null;
}

export interface ParsedFeed {
  title: string;
  items: FeedItem[];
}

/** The trimmed text of one direct child, by its exact tag name. */
function childText(parent: Element, name: string): string {
  for (const child of [...parent.children]) {
    if (child.tagName === name) return (child.textContent ?? "").trim();
  }
  return "";
}

/** A feed date as an ISO instant; an unparseable date is treated as absent. */
function isoDate(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The entry's alternate link, preferring it over self/related links. */
function atomLink(entry: Element): string {
  const links = [...entry.querySelectorAll("link")].filter((link) => link.getAttribute("href"));
  const alternate = links.find((link) => {
    const rel = link.getAttribute("rel");
    return rel === null || rel === "alternate";
  }) ?? links[0];
  return alternate?.getAttribute("href")?.trim() ?? "";
}

function atomItems(feed: Element): FeedItem[] {
  return [...feed.querySelectorAll("entry")].flatMap((entry) => {
    const link = atomLink(entry);
    const guid = childText(entry, "id") || link;
    if (!guid) return [];
    return [{
      guid,
      title: childText(entry, "title"),
      link,
      content: childText(entry, "summary") || childText(entry, "content"),
      publishedAt: isoDate(childText(entry, "updated") || childText(entry, "published")),
    }];
  });
}

function rssItems(channel: Element): FeedItem[] {
  return [...channel.querySelectorAll("item")].flatMap((item) => {
    const link = childText(item, "link");
    const guid = childText(item, "guid") || link;
    if (!guid) return [];
    return [{
      guid,
      title: childText(item, "title"),
      link,
      content: childText(item, "content:encoded") || childText(item, "description"),
      publishedAt: isoDate(childText(item, "pubDate")),
    }];
  });
}

/**
 * Reads an RSS 2.0 or Atom document into plain items. Content stays text:
 * drafts are social posts, not HTML pages.
 */
export function parseFeed(xml: string): ParsedFeed {
  const document = new DOMParser().parseFromString(xml, "text/xml");

  const feed = document.querySelector("feed");
  if (feed) return { title: childText(feed, "title"), items: atomItems(feed) };

  const channel = document.querySelector("channel");
  if (!channel) return { title: "", items: [] };
  return { title: childText(channel, "title"), items: rssItems(channel) };
}

/** The items after the last seen guid, in feed order; all of them when nothing was seen yet. */
export function newFeedItems<T extends { guid: string }>(items: T[], lastSeenGuid: string | null): T[] {
  if (!lastSeenGuid) return items;
  const index = items.findIndex((item) => item.guid === lastSeenGuid);
  return index === -1 ? items : items.slice(index + 1);
}
