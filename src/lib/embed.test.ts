import { expect, it } from "vitest";
import { toEmbedUrl } from "./embed";
import { sanitizeRich } from "./sanitize";

it("normalizes YouTube watch, short, Shorts and live links to the approved embed host", () => {
  for (const input of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://www.youtube.com/live/dQw4w9WgXcQ",
  ]) {
    expect(toEmbedUrl(input)).toEqual({ kind: "iframe", src: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" });
  }
  expect(toEmbedUrl("https://youtu.be/dQw4w9WgXcQ?t=40s")?.src)
    .toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=40");
});

it("drops an unapproved embed URL from both the frame and its saved editor attributes", () => {
  const bad = "https://videos.example/embed/dQw4w9WgXcQ";
  const good = "https://player.vimeo.com/video/123456789";
  const html = sanitizeRich(`<div data-video-embed="" data-kind="iframe" data-src="${bad}"><iframe src="${bad}"></iframe></div>
    <div data-video-embed="" data-kind="iframe" data-src="${good}"><iframe src="${good}"></iframe></div>`);
  expect(html).not.toContain(bad);
  expect(html).toContain(`src="${good}"`);
});
