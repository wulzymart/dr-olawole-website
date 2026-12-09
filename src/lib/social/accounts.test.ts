import { expect, it, vi } from "vitest";
import { accountStatusLabel, callbackUrl, composioAccountDetails, shouldSyncAccounts } from "./accounts";

vi.mock("server-only", () => ({}));

it("labels account states", () => {
  expect(accountStatusLabel("connected")).toBe("Connected");
  expect(accountStatusLabel("expired")).toBe("Needs reconnecting");
});

it("builds the Composio callback URL on the site origin", () => {
  expect(callbackUrl("https://clinic.example", "instagram"))
    .toBe("https://clinic.example/dashboard/social/accounts?connected=instagram");
});

it("reads the platform account id and the handle from a Composio payload", () => {
  expect(composioAccountDetails({
    id: "ca-1",
    status: "ACTIVE",
    alias: null,
    toolkit: { slug: "instagram" },
    state: {
      val: {
        username: "studio_ig",
        account_id: "17841400000000",
        displayName: "Studio",
        avatar_url: "https://img.example/a.png",
      },
    },
  }, "instagram")).toEqual({
    displayName: "Studio",
    username: "studio_ig",
    externalId: "17841400000000",
    avatarUrl: "https://img.example/a.png",
  });
});

it("prefers the Composio alias and keeps a missing id null", () => {
  expect(composioAccountDetails({
    id: "ca-2",
    status: "ACTIVE",
    alias: "My page",
    toolkit: { slug: "facebook" },
    state: { val: { username: "mypage" } },
  }, "facebook")).toMatchObject({ displayName: "My page", username: "mypage", externalId: null });
});

it("consumes the OAuth callback parameter exactly once", () => {
  expect(shouldSyncAccounts({ connected: "x" })).toBe(true);
  expect(shouldSyncAccounts({})).toBe(false);
  // A direct callback already stored the account in the route.
  expect(shouldSyncAccounts({ connected: "x", via: "direct" })).toBe(false);
  // The post-sync clean URL carries only display-only parameters.
  expect(shouldSyncAccounts({ connectedAccount: "x" })).toBe(false);
  expect(shouldSyncAccounts({ connectError: "x" })).toBe(false);
});
