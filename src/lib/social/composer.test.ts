import { expect, it } from "vitest";
import { buildTargets } from "./composer";

it("builds one target per channel, using the master text when no override exists", () => {
  expect(buildTargets([{ platform: "x", content: "" }, { platform: "linkedin", content: "Longer" }], "Master", ["m1"]))
    .toEqual([
      { platform: "x", kind: "post", content: "", mediaIds: ["m1"] },
      { platform: "linkedin", kind: "post", content: "Longer", mediaIds: ["m1"] },
    ]);
});

it("drops channels with neither text nor media", () => {
  expect(buildTargets([{ platform: "x", content: "" }], "", [])).toEqual([]);
});

it("keeps a channel with no override when the master text exists", () => {
  expect(buildTargets([{ platform: "x", content: "  " }], "Master", [])).toEqual([
    { platform: "x", kind: "post", content: "  ", mediaIds: [] },
  ]);
});

it("lets a channel carry its own kind and media", () => {
  expect(buildTargets([{ platform: "instagram", content: "Reel text", kind: "reel", mediaIds: ["m2"] }], "Master", ["m1"]))
    .toEqual([{ platform: "instagram", kind: "reel", content: "Reel text", mediaIds: ["m2"] }]);
});
