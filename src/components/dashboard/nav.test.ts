import { expect, it } from "vitest";
import { NAV_GROUPS } from "./nav";

it("has unique dashboard links across groups", () => {
  const hrefs = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.href));
  expect(new Set(hrefs).size).toBe(hrefs.length);
  expect(hrefs.every((href) => href.startsWith("/dashboard"))).toBe(true);
});

it("exposes the studio surfaces", () => {
  const hrefs = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.href));
  for (const href of ["/dashboard/social", "/dashboard/social/bulk", "/dashboard/social/accounts", "/dashboard/assistant"]) {
    expect(hrefs).toContain(href);
  }
});
