import { expect, it } from "vitest";
import { composerHref, MAX_COMPOSER_BODY } from "./composer";

it("caps the composer body by code point so an emoji is never split", () => {
  const emoji = "😀";
  // The 4000th UTF-16 unit is the emoji's high surrogate, so a unit slice throws.
  const content = `${"a".repeat(MAX_COMPOSER_BODY - 1)}${emoji} and more`;
  expect(() => encodeURIComponent(content.slice(0, MAX_COMPOSER_BODY))).toThrow(URIError);

  const body = new URL(composerHref(content), "http://x").searchParams.get("body");
  expect(body).toBe(`${"a".repeat(MAX_COMPOSER_BODY - 1)}${emoji}`);
});

it("leaves a short reply whole", () => {
  const body = new URL(composerHref("Hi there"), "http://x").searchParams.get("body");
  expect(body).toBe("Hi there");
});
