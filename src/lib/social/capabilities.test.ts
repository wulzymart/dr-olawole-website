import { expect, it } from "vitest";
import { MAPPINGS } from "./adapters/composio/mappings";
import { publishableKinds } from "./capabilities";
import { supports } from "./platforms";
import { PLATFORMS, type TargetKind } from "./types";

it("offers exactly the kinds the Composio adapter can publish", () => {
  for (const platform of PLATFORMS) {
    const offered = publishableKinds(platform).sort();
    const mapped = (Object.keys(MAPPINGS[platform]) as TargetKind[])
      .filter((kind) => MAPPINGS[platform][kind] !== undefined)
      .sort();
    expect(offered, platform).toEqual(mapped);
    // The composer never offers a kind the platform rules reject.
    for (const kind of offered) expect(supports(platform, kind), `${platform}:${kind}`).toBe(true);
  }
});

it("hides LinkedIn's unmapped document kinds", () => {
  expect(publishableKinds("linkedin")).toEqual(["post"]);
});
