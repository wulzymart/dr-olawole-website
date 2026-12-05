import { expect, it } from "vitest";
import { sanitizeRich } from "./sanitize";

it.each(["../about", "?category=Prevention", "guides/first", "#summary", "https://example.test", "mailto:editor@example.test"])(
  "preserves safe link destinations in stored markup (%s)", (href) => {
    expect(sanitizeRich(`<p><a href="${href}">Read more</a></p>`)).toContain(`href="${href}"`);
  },
);

it.each(["//example.test", "/\\example.test", "/about&#9;here", "javascript:void(0)", "https://"])(
  "removes disallowed links from stored markup (%s)", (href) => {
    const html = sanitizeRich(`<p><a href="${href}">Read more</a></p>`);
    expect(html).not.toContain("href=");
    expect(html).toContain(">Read more</a>");
  },
);
