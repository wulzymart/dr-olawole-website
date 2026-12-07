import { expect, it } from "vitest";
import { toComposerValues } from "./edit";

it("maps a saved post back into composer values", () => {
  expect(toComposerValues({
    body: "Master",
    targets: [
      { platform: "x", kind: "post", content: "" },
      { platform: "linkedin", kind: "post", content: "Longer" },
    ],
    media: [{ media_id: "m1" }],
  })).toEqual({
    body: "Master",
    channels: [
      { platform: "x", content: "", kind: "post" },
      { platform: "linkedin", content: "Longer", kind: "post" },
    ],
    mediaIds: ["m1"],
  });
});
