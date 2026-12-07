import { expect, it, vi } from "vitest";
import { accountStatusLabel, callbackUrl, shouldSyncAccounts } from "./accounts";

vi.mock("server-only", () => ({}));

it("labels account states", () => {
  expect(accountStatusLabel("connected")).toBe("Connected");
  expect(accountStatusLabel("expired")).toBe("Needs reconnecting");
});

it("builds the Composio callback URL on the site origin", () => {
  expect(callbackUrl("https://clinic.example", "instagram"))
    .toBe("https://clinic.example/dashboard/social/accounts?connected=instagram");
});

it("consumes the OAuth callback parameter exactly once", () => {
  expect(shouldSyncAccounts({ connected: "x" })).toBe(true);
  expect(shouldSyncAccounts({})).toBe(false);
  // The post-sync clean URL carries only display-only parameters.
  expect(shouldSyncAccounts({ connectedAccount: "x" })).toBe(false);
  expect(shouldSyncAccounts({ connectError: "x" })).toBe(false);
});
