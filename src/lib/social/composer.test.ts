import { expect, it } from "vitest";
import { buildTargets } from "./composer";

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

it("lets a channel carry its own kind and media", () => {
  expect(buildTargets([
    { platform: "instagram", accountId: "a1", content: "Reel text", kind: "reel", mediaIds: ["m2"] },
  ], "Master", ["m1"])).toEqual([
    { platform: "instagram", accountId: "a1", kind: "reel", content: "Reel text", mediaIds: ["m2"] },
  ]);
});
