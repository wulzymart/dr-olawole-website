import { expect, it } from "vitest";
import { AiReplyError, aiOutputSchemas, clampToLimit, parseAiJson } from "./contracts";

it("parses fenced JSON and validates it", () => {
  expect(parseAiJson("```json\n{\"hooks\":[\"a\",\"b\",\"c\"]}\n```", aiOutputSchemas.hooks)).toEqual({ hooks: ["a", "b", "c"] });
  expect(parseAiJson("{\"hooks\":[\"a\",\"b\",\"c\"]}", aiOutputSchemas.hooks)).toEqual({ hooks: ["a", "b", "c"] });
});

it("rejects malformed or off-contract replies", () => {
  expect(() => parseAiJson("not json", aiOutputSchemas.hooks)).toThrow("The AI reply was not valid JSON.");
  expect(() => parseAiJson("{\"hooks\":[]}", aiOutputSchemas.hooks)).toThrow("The AI reply did not match the expected shape.");
});

it("accepts variants for only the requested platforms", () => {
  expect(parseAiJson("{\"variants\":{\"x\":\"Short post\"}}", aiOutputSchemas.variants))
    .toEqual({ variants: { x: "Short post" } });
});

it("rejects a degenerate expanded article", () => {
  expect(() => parseAiJson('{"title":"Hi","excerpt":"","contentHtml":"<p>Body</p>"}', aiOutputSchemas.expand))
    .toThrow("The AI reply did not match the expected shape.");
  expect(() => parseAiJson('{"title":"A real title","excerpt":"","contentHtml":"   "}', aiOutputSchemas.expand))
    .toThrow("The AI reply did not match the expected shape.");
  expect(parseAiJson('{"title":"  A real title  ","excerpt":"","contentHtml":" <p>Body</p> "}', aiOutputSchemas.expand))
    .toEqual({ title: "A real title", excerpt: "", contentHtml: "<p>Body</p>" });
});

it("tags reply errors with a 502 status", () => {
  expect.assertions(2);
  try {
    parseAiJson("not json", aiOutputSchemas.hooks);
  } catch (error) {
    expect(error).toBeInstanceOf(AiReplyError);
    expect((error as AiReplyError).status).toBe(502);
  }
});

it("clamps to a limit without cutting a word", () => {
  expect(clampToLimit("hello wonderful world", 13)).toBe("hello");
  expect(clampToLimit("short", 13)).toBe("short");
  expect(clampToLimit("abcdefghijklm", 13)).toBe("abcdefghijklm");
  expect(clampToLimit("abcdefghijklmnop", 13)).toBe("abcdefghijklm");
});
