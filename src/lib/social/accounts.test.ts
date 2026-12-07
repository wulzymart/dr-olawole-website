import { expect, it, vi } from "vitest";
import { accountStatusLabel, callbackUrl } from "./accounts";

vi.mock("server-only", () => ({}));

it("labels account states", () => {
  expect(accountStatusLabel("connected")).toBe("Connected");
  expect(accountStatusLabel("expired")).toBe("Needs reconnecting");
});

it("builds the Composio callback URL on the site origin", () => {
  expect(callbackUrl("https://clinic.example", "instagram"))
    .toBe("https://clinic.example/dashboard/social/accounts?connected=instagram");
});
