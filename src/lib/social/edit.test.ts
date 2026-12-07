import { expect, it } from "vitest";
import { toComposerValues } from "./edit";

it("maps a saved post back into composer values", () => {
  expect(toComposerValues({
    body: "Master",
    targets: [
      { platform: "x", kind: "post", content: "", account_id: "a1" },
      { platform: "linkedin", kind: "post", content: "Longer", account_id: "a2" },
    ],
    media: [{ media_id: "m1" }],
  })).toEqual({
    body: "Master",
    channels: [
      { platform: "x", accountId: "a1", content: "", kind: "post" },
      { platform: "linkedin", accountId: "a2", content: "Longer", kind: "post" },
    ],
    mediaIds: ["m1"],
  });
});
