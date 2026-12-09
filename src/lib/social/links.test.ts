import { expect, it } from "vitest";
import { safeExternalHref } from "./links";

it("accepts absolute http and https links", () => {
  expect(safeExternalHref("https://instagram.com/p/1")).toBe("https://instagram.com/p/1");
  expect(safeExternalHref("http://example.com/a?b=c")).toBe("http://example.com/a?b=c");
  expect(safeExternalHref("  https://example.com/x  ")).toBe("https://example.com/x");
});

it("rejects script, data and file URLs", () => {
  expect(safeExternalHref("javascript:alert(1)")).toBeNull();
  expect(safeExternalHref("JavaScript:alert(1)")).toBeNull();
  expect(safeExternalHref("data:text/html,<script>alert(1)</script>")).toBeNull();
  expect(safeExternalHref("file:///etc/passwd")).toBeNull();
});

it("rejects anything that is not an absolute URL", () => {
  expect(safeExternalHref(null)).toBeNull();
  expect(safeExternalHref(undefined)).toBeNull();
  expect(safeExternalHref("")).toBeNull();
  expect(safeExternalHref("   ")).toBeNull();
  expect(safeExternalHref("/dashboard/social")).toBeNull();
  expect(safeExternalHref("not a url")).toBeNull();
});
