import { expect, it } from "vitest";
import { appendHashtags, buildTargets, insertAtCaret } from "./composer";

it("builds one target per channel, using the master text when no override exists", () => {
  expect(buildTargets([
    { platform: "x", accountId: "a1", content: "" },
    { platform: "linkedin", accountId: "a2", content: "Longer" },
  ], "Master", ["m1"])).toEqual([
    { platform: "x", accountId: "a1", kind: "post", content: "", mediaIds: ["m1"] },
    { platform: "linkedin", accountId: "a2", kind: "post", content: "Longer", mediaIds: ["m1"] },
  ]);
});

it("keeps two accounts on the same platform apart", () => {
  expect(buildTargets([
    { platform: "x", accountId: "a1", content: "" },
    { platform: "x", accountId: "a2", content: "Second voice" },
  ], "Master", [])).toEqual([
    { platform: "x", accountId: "a1", kind: "post", content: "", mediaIds: [] },
    { platform: "x", accountId: "a2", kind: "post", content: "Second voice", mediaIds: [] },
  ]);
});

it("drops channels with neither text nor media", () => {
  expect(buildTargets([{ platform: "x", accountId: "a1", content: "" }], "", [])).toEqual([]);
});

it("keeps a channel with no override when the master text exists", () => {
  expect(buildTargets([{ platform: "x", accountId: "a1", content: "  " }], "Master", [])).toEqual([
    { platform: "x", accountId: "a1", kind: "post", content: "  ", mediaIds: [] },
  ]);
});

it("inserts a snippet at the caret without losing the text around it", () => {
  expect(insertAtCaret("Hello world", "there", 5)).toBe("Hello there world");
  expect(insertAtCaret("Hello world", "there", 6)).toBe("Hello there world");
  expect(insertAtCaret("Hello", "Hi", 0)).toBe("Hi Hello");
  expect(insertAtCaret("one\ntwo", "and", 3)).toBe("one and\ntwo");
});

it("appends a snippet when there is no caret or it sits at the end", () => {
  expect(insertAtCaret("Hello", "world", null)).toBe("Hello\n\nworld");
  expect(insertAtCaret("Hello", "world", 5)).toBe("Hello\n\nworld");
  expect(insertAtCaret("Hello", "world", 99)).toBe("Hello\n\nworld");
  expect(insertAtCaret("", "world", 0)).toBe("world");
  expect(insertAtCaret("  ", "world")).toBe("world");
  expect(insertAtCaret("Hello  ", "world", -3)).toBe("Hello\n\nworld");
});

it("leaves the text alone for an empty snippet", () => {
  expect(insertAtCaret("Hello", "   ", 2)).toBe("Hello");
});

it("appends a hashtag set as normalized tags", () => {
  expect(appendHashtags("Caption", ["#sleep", "sleep", "BP"])).toBe("Caption\n\n#sleep #BP");
  expect(appendHashtags("", ["sleep"])).toBe("#sleep");
  expect(appendHashtags("Caption  ", ["#sleep"])).toBe("Caption\n\n#sleep");
  expect(appendHashtags("Caption", [])).toBe("Caption");
});

it("lets a channel carry its own kind and media", () => {
  expect(buildTargets([
    { platform: "instagram", accountId: "a1", content: "Reel text", kind: "reel", mediaIds: ["m2"] },
  ], "Master", ["m1"])).toEqual([
    { platform: "instagram", accountId: "a1", kind: "reel", content: "Reel text", mediaIds: ["m2"] },
  ]);
});
